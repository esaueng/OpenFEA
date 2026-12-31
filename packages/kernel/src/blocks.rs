//! Sparse matrices of small dense blocks, and loops over rows on every thread.
//!
//! Threads write disjoint rows and sums are formed from fixed chunks, so every
//! result has the same bits for any number of threads.

use crate::pool;
use core::marker::PhantomData;
use core::ops::Range;
use core::sync::atomic::{AtomicUsize, Ordering::*};

const NONE: u32 = u32::MAX;
/// Rows handled at a time, and the length of a partial sum.
const CHUNK: usize = 256;
/// Fewer rows than this are not worth waking the helper threads for.
const PARALLEL_ROWS: usize = 2 * CHUNK;

/// Rows and columns count blocks of `height` by `width` numbers.
pub struct BlockMatrix {
    pub height: usize,
    pub width: usize,
    pub row_offsets: Vec<u32>,
    pub columns: Vec<u32>,
    /// Row-major blocks in the order of `columns`.
    pub values: Vec<f64>,
}

/// The memory ran out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OutOfMemory;

/// `length` copies of `value`, or the news that they do not fit.
pub fn filled<T: Clone>(length: usize, value: T) -> Result<Vec<T>, OutOfMemory> {
    let mut values = Vec::new();
    values.try_reserve_exact(length).map_err(|_| OutOfMemory)?;
    values.resize(length, value);
    Ok(values)
}

/// An array that several threads write, each in places of its own.
pub struct Disjoint<'a, T> {
    pointer: *mut T,
    length: usize,
    owner: PhantomData<&'a mut [T]>,
}

unsafe impl<T: Send> Sync for Disjoint<'_, T> {}

impl<'a, T> Disjoint<'a, T> {
    pub fn new(values: &'a mut [T]) -> Self {
        Disjoint {
            pointer: values.as_mut_ptr(),
            length: values.len(),
            owner: PhantomData,
        }
    }

    /// # Safety
    /// No two live slices may overlap.
    #[allow(clippy::mut_from_ref)]
    #[inline(always)]
    pub unsafe fn slice(&self, range: Range<usize>) -> &mut [T] {
        assert!(range.start <= range.end && range.end <= self.length);
        core::slice::from_raw_parts_mut(self.pointer.add(range.start), range.end - range.start)
    }
}

/// Calls `work` with the thread and a chunk of `0..rows`, until all are done.
pub fn for_rows(rows: usize, work: impl Fn(usize, Range<usize>) + Sync) {
    let chunks = rows.div_ceil(CHUNK);
    let chunk = |index: usize| index * CHUNK..((index + 1) * CHUNK).min(rows);
    if rows < PARALLEL_ROWS || pool::threads() == 1 {
        for index in 0..chunks {
            work(0, chunk(index));
        }
        return;
    }
    let next = AtomicUsize::new(0);
    pool::run(|thread| loop {
        let index = next.fetch_add(1, Relaxed);
        if index >= chunks {
            break;
        }
        work(thread, chunk(index));
    });
}

/// Adds up what `work` returns for every chunk of `0..rows`, in their order.
pub fn sum_rows<const N: usize>(
    rows: usize,
    work: impl Fn(Range<usize>) -> [f64; N] + Sync,
) -> [f64; N] {
    let mut parts = vec![[0.0; N]; rows.div_ceil(CHUNK)];
    let shared = Disjoint::new(&mut parts);
    for_rows(rows, |_, range| {
        let index = range.start / CHUNK;
        unsafe { shared.slice(index..index + 1)[0] = work(range) };
    });
    core::array::from_fn(|i| parts.iter().map(|part| part[i]).sum())
}

pub fn dot(a: &[f64], b: &[f64]) -> f64 {
    let [sum] = sum_rows(a.len(), |range| {
        let pairs = a[range.clone()].iter().zip(&b[range]);
        [pairs.map(|(a, b)| a * b).sum()]
    });
    sum
}

/// Calls a function that takes the block size as a constant.
macro_rules! with_block_size {
    ($height:expr, $width:expr, $function:ident($($argument:expr),* $(,)?)) => {
        match ($height, $width) {
            (1, 1) => $function::<1, 1>($($argument),*),
            (3, 3) => $function::<3, 3>($($argument),*),
            (3, 6) => $function::<3, 6>($($argument),*),
            (6, 3) => $function::<6, 3>($($argument),*),
            (6, 6) => $function::<6, 6>($($argument),*),
            _ => unreachable!("no blocks of this size"),
        }
    };
}

pub(crate) use with_block_size;

impl BlockMatrix {
    pub fn rows(&self) -> usize {
        self.row_offsets.len() - 1
    }

    #[inline(always)]
    pub fn row(&self, row: usize) -> Range<usize> {
        self.row_offsets[row] as usize..self.row_offsets[row + 1] as usize
    }

    #[inline(always)]
    pub fn block(&self, entry: usize) -> &[f64] {
        let size = self.height * self.width;
        &self.values[entry * size..(entry + 1) * size]
    }

    /// `out[row] = row of A x` for the given rows; `out` starts at the first.
    #[inline(always)]
    pub fn apply_row<const H: usize, const W: usize>(&self, row: usize, x: &[f64]) -> [f64; H] {
        let mut sum = [0.0; H];
        for entry in self.row(row) {
            let block = &self.values[entry * H * W..(entry + 1) * H * W];
            let begin = self.columns[entry] as usize * W;
            let x = &x[begin..begin + W];
            for i in 0..H {
                for j in 0..W {
                    sum[i] += block[i * W + j] * x[j];
                }
            }
        }
        sum
    }

    /// `out = factor * out + A x`.
    pub fn multiply_add(&self, x: &[f64], factor: f64, out: &mut [f64]) {
        fn run<const H: usize, const W: usize>(
            a: &BlockMatrix,
            x: &[f64],
            factor: f64,
            out: &mut [f64],
        ) {
            let out = Disjoint::new(out);
            for_rows(a.rows(), |_, rows| {
                let out = unsafe { out.slice(rows.start * H..rows.end * H) };
                for (row, out) in rows.zip(out.chunks_exact_mut(H)) {
                    let sum = a.apply_row::<H, W>(row, x);
                    for (out, sum) in out.iter_mut().zip(sum) {
                        *out = factor * *out + sum;
                    }
                }
            });
        }
        with_block_size!(self.height, self.width, run(self, x, factor, out))
    }

    /// The transposed matrix, with `columns` columns of blocks in this one.
    pub fn transposed(&self, columns: usize) -> Result<BlockMatrix, OutOfMemory> {
        let (height, width) = (self.height, self.width);
        let size = height * width;
        let mut row_offsets = filled(columns + 1, 0u32)?;
        for &column in &self.columns {
            row_offsets[column as usize + 1] += 1;
        }
        for column in 0..columns {
            row_offsets[column + 1] += row_offsets[column];
        }
        let mut cursor = filled(columns, 0u32)?;
        cursor.copy_from_slice(&row_offsets[..columns]);
        let mut rows = filled(self.columns.len(), 0u32)?;
        let mut values = filled(self.values.len(), 0.0)?;
        for row in 0..self.rows() {
            for entry in self.row(row) {
                let place = &mut cursor[self.columns[entry] as usize];
                rows[*place as usize] = row as u32;
                let out = &mut values[*place as usize * size..(*place as usize + 1) * size];
                let block = self.block(entry);
                for i in 0..height {
                    for j in 0..width {
                        out[j * height + i] = block[i * width + j];
                    }
                }
                *place += 1;
            }
        }
        Ok(BlockMatrix {
            height: width,
            width: height,
            row_offsets,
            columns: rows,
            values,
        })
    }

    /// `A B`, where `B` has `columns` columns of blocks.
    pub fn multiply(&self, b: &BlockMatrix, columns: usize) -> Result<BlockMatrix, OutOfMemory> {
        let rows = self.rows();
        // Scratch memory comes from this thread: a helper cannot report a lack of it.
        let mut markers = filled(pool::threads() * columns, NONE)?;
        let mut row_offsets = filled(rows + 1, 0u32)?;
        {
            let markers = Disjoint::new(&mut markers);
            let counts = Disjoint::new(&mut row_offsets[1..]);
            for_rows(rows, |thread, range| {
                let marker = unsafe { markers.slice(thread * columns..(thread + 1) * columns) };
                let counts = unsafe { counts.slice(range.clone()) };
                for (row, count) in range.zip(counts) {
                    for entry in self.row(row) {
                        for &column in &b.columns[b.row(self.columns[entry] as usize)] {
                            if marker[column as usize] != row as u32 {
                                marker[column as usize] = row as u32;
                                *count += 1;
                            }
                        }
                    }
                }
            });
        }
        for row in 0..rows {
            row_offsets[row + 1] += row_offsets[row];
        }
        let entries = row_offsets[rows] as usize;
        let mut product = BlockMatrix {
            height: self.height,
            width: b.width,
            row_offsets,
            columns: filled(entries, 0u32)?,
            values: filled(entries * self.height * b.width, 0.0)?,
        };
        markers.fill(NONE);
        match (self.height, self.width, b.width) {
            (1, 1, 1) => fill::<1, 1, 1>(self, b, columns, &mut markers, &mut product),
            (3, 3, 3) => fill::<3, 3, 3>(self, b, columns, &mut markers, &mut product),
            (3, 3, 6) => fill::<3, 3, 6>(self, b, columns, &mut markers, &mut product),
            (6, 3, 6) => fill::<6, 3, 6>(self, b, columns, &mut markers, &mut product),
            (6, 6, 6) => fill::<6, 6, 6>(self, b, columns, &mut markers, &mut product),
            _ => unreachable!("no blocks of this size"),
        }
        Ok(product)
    }
}

/// Numbers of `product = a b`, whose row offsets are known. A marker holds the
/// place of a column in the current row, which lies past that of every earlier
/// row the same thread has done.
fn fill<const H: usize, const K: usize, const W: usize>(
    a: &BlockMatrix,
    b: &BlockMatrix,
    columns: usize,
    markers: &mut [u32],
    product: &mut BlockMatrix,
) {
    let rows = a.rows();
    let offsets = &product.row_offsets;
    let markers = Disjoint::new(markers);
    let out_columns = Disjoint::new(&mut product.columns);
    let out_values = Disjoint::new(&mut product.values);
    for_rows(rows, |thread, range| {
        let marker = unsafe { markers.slice(thread * columns..(thread + 1) * columns) };
        for row in range {
            let (begin, end) = (offsets[row] as usize, offsets[row + 1] as usize);
            let own_columns = unsafe { out_columns.slice(begin..end) };
            let own_values = unsafe { out_values.slice(begin * H * W..end * H * W) };
            let mut used = 0;
            for entry in a.row(row) {
                let left = &a.values[entry * H * K..(entry + 1) * H * K];
                for other in b.row(a.columns[entry] as usize) {
                    let column = b.columns[other] as usize;
                    let mut place = (marker[column] as usize).wrapping_sub(begin);
                    if place >= used || own_columns[place] != column as u32 {
                        place = used;
                        own_columns[place] = column as u32;
                        marker[column] = (begin + place) as u32;
                        used += 1;
                    }
                    let right = &b.values[other * K * W..(other + 1) * K * W];
                    let out = &mut own_values[place * H * W..(place + 1) * H * W];
                    for i in 0..H {
                        for k in 0..K {
                            let factor = left[i * K + k];
                            for j in 0..W {
                                out[i * W + j] += factor * right[k * W + j];
                            }
                        }
                    }
                }
            }
        }
    });
}
