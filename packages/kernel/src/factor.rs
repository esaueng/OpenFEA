//! Left-looking supernodal LDLᵀ factorization and triangular solves.
//!
//! No numerical pivoting: finite element tangents are symmetric and either
//! positive definite or quasi-definite, so the diagonal order chosen for
//! sparsity is kept. A pivot that vanishes relative to its original diagonal is
//! reported, not hidden, because in this product it means an unconstrained
//! rigid-body motion or a broken mesh.

use crate::host;
use crate::pool;
use crate::simd::{gemm4x4, gemv4, subtract_gemv_transposed4, subtract_outer4};
use crate::symbolic::{round_up, Panel, Symbolic, GROUP, MAX_PANEL_COLUMNS, NONE};
use core::ops::Range;
use core::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering::*};
use std::sync::Mutex;

/// A symmetric matrix in CSR form. Both triangles must be stored.
#[derive(Clone, Copy)]
pub struct CsrView<'a> {
    pub row_offsets: &'a [u32],
    pub columns: &'a [u32],
    pub values: &'a [f64],
}

#[derive(Clone, Copy, Debug, Default)]
pub struct FactorInfo {
    /// Pivots below zero. Equals the number of eigenvalues below the shift.
    pub negative_pivots: u32,
    /// Pivots replaced because they vanished relative to the matrix diagonal.
    pub perturbed_pivots: u32,
    /// Lowest original index of a perturbed pivot, or `u32::MAX`. The first one
    /// met would depend on how the work is split across threads.
    pub first_perturbed: u32,
    /// Smallest |pivot| / |original diagonal| seen. Near machine precision
    /// means the matrix is numerically singular.
    pub min_pivot_ratio: f64,
}

/// Pivots smaller than this multiple of their original diagonal are perturbed.
const PIVOT_THRESHOLD: f64 = 1e-13;
const STORAGE_CHUNK: usize = 4 << 20;
/// A panel whose own work is below this many flops is not worth splitting
/// across threads.
const PARALLEL_PANEL_FLOPS: f64 = 1.5e6;
/// Flops between progress reports, a few hundredths of a second of work.
const REPORT_FLOPS: u64 = 200_000_000;
/// Subtrees handed out per thread, so uneven subtrees still balance.
const SUBTREES_PER_THREAD: usize = 6;

pub struct Factor {
    /// Packed panel values. Chunked, because one wasm32 allocation is capped at 2 GiB.
    storage: Vec<Vec<f64>>,
    base: Vec<*mut f64>,
    diagonal: Vec<f64>,
    pub info: FactorInfo,
}

// Threads write disjoint panels, or disjoint row ranges of one panel, and read
// only panels that were finished before they were handed work.
unsafe impl Sync for Factor {}
unsafe impl Send for Factor {}

impl FactorInfo {
    fn empty() -> FactorInfo {
        FactorInfo {
            first_perturbed: NONE,
            min_pivot_ratio: f64::INFINITY,
            ..FactorInfo::default()
        }
    }

    fn merge(&mut self, other: &FactorInfo) {
        self.negative_pivots += other.negative_pivots;
        self.perturbed_pivots += other.perturbed_pivots;
        self.first_perturbed = self.first_perturbed.min(other.first_perturbed);
        self.min_pivot_ratio = self.min_pivot_ratio.min(other.min_pivot_ratio);
    }
}

/// Work finished by all threads, and whether the host asked to stop.
struct Progress {
    done: AtomicU64,
    reported: AtomicU64,
    total: f64,
    stopped: AtomicBool,
}

impl Progress {
    /// Counts finished work. False means the factorization must be abandoned.
    fn advance(&self, flops: f64, reports: bool) -> bool {
        let done = self.done.fetch_add(flops as u64, Relaxed) + flops as u64;
        if reports && done - self.reported.load(Relaxed) >= REPORT_FLOPS {
            self.reported.store(done, Relaxed);
            if host::should_stop((done as f64 / self.total).min(1.0)) {
                self.stopped.store(true, Relaxed);
            }
        }
        !self.stopped.load(Relaxed)
    }
}

/// Per-thread scratch for the numeric factorization.
pub struct Workspace {
    local_row: Vec<u32>,
    packed: Vec<f64>,
    unscaled: Vec<f64>,
}

impl Workspace {
    pub fn new(unknowns: usize) -> Workspace {
        Workspace {
            local_row: vec![NONE; unknowns],
            packed: vec![0.0; MAX_PANEL_COLUMNS * MAX_PANEL_COLUMNS],
            unscaled: vec![0.0; GROUP * MAX_PANEL_COLUMNS],
        }
    }
}

impl Factor {
    /// Returns `None` when the factor does not fit in memory.
    pub fn allocate(symbolic: &Symbolic) -> Option<Factor> {
        let mut storage: Vec<Vec<f64>> = Vec::new();
        let mut placement: Vec<(usize, usize)> = Vec::with_capacity(symbolic.panels.len());
        let mut used = 0usize;
        let mut pending: Vec<usize> = Vec::new();
        for panel in &symbolic.panels {
            let length = panel.stored_len();
            if used > 0 && used + length > STORAGE_CHUNK {
                pending.push(used);
                used = 0;
            }
            placement.push((pending.len(), used));
            used += length;
        }
        pending.push(used);
        for length in pending {
            let mut chunk: Vec<f64> = Vec::new();
            chunk.try_reserve_exact(length).ok()?;
            chunk.resize(length, 0.0);
            storage.push(chunk);
        }
        let base = placement
            .iter()
            .map(|&(chunk, offset)| unsafe { storage[chunk].as_mut_ptr().add(offset) })
            .collect();
        Some(Factor {
            storage,
            base,
            diagonal: vec![0.0; symbolic.unknowns],
            info: FactorInfo::default(),
        })
    }

    pub fn factorize(symbolic: &Symbolic, matrix: CsrView) -> Factor {
        let mut factor = Factor::allocate(symbolic).expect("factor storage");
        factor.refactorize(symbolic, matrix);
        factor
    }

    /// Returns false when the host stopped it; the factor is then unusable.
    pub fn refactorize(&mut self, symbolic: &Symbolic, matrix: CsrView) -> bool {
        for chunk in &mut self.storage {
            chunk.fill(0.0);
        }
        let threads = pool::threads();
        let (subtrees, top) = split_tree(symbolic, threads);
        let total = Mutex::new(FactorInfo::empty());
        let progress = Progress {
            done: AtomicU64::new(0),
            reported: AtomicU64::new(0),
            total: symbolic.panel_flops.iter().sum::<f64>().max(1.0),
            stopped: AtomicBool::new(false),
        };
        let this = &*self;
        // All scratch memory comes from the calling thread. A helper that ran
        // out of it would end without a word, and the caller would wait forever.
        let workspaces: Vec<Mutex<Workspace>> = (0..threads)
            .map(|_| Mutex::new(Workspace::new(symbolic.unknowns)))
            .collect();
        if !subtrees.is_empty() {
            let next = AtomicUsize::new(0);
            pool::run(|thread| {
                let mut workspace = workspaces[thread].lock().unwrap();
                let mut info = FactorInfo::empty();
                'work: loop {
                    let index = next.fetch_add(1, Relaxed);
                    let Some(range) = subtrees.get(index) else {
                        break;
                    };
                    for panel in range.clone() {
                        unsafe {
                            this.factor_panel(symbolic, matrix, panel, &mut workspace, &mut info)
                        };
                        if !progress.advance(symbolic.panel_flops[panel], thread == 0) {
                            break 'work;
                        }
                    }
                }
                total.lock().unwrap().merge(&info);
            });
        }
        let mut info = total.into_inner().unwrap();
        let mut workspaces: Vec<Workspace> = workspaces
            .into_iter()
            .map(|workspace| workspace.into_inner().unwrap())
            .collect();
        for panel in top {
            if progress.stopped.load(Relaxed) {
                break;
            }
            unsafe {
                if threads > 1 && symbolic.panel_flops[panel] > PARALLEL_PANEL_FLOPS {
                    this.factor_panel_parallel(symbolic, matrix, panel, &mut workspaces, &mut info);
                } else {
                    this.factor_panel(symbolic, matrix, panel, &mut workspaces[0], &mut info);
                }
            }
            progress.advance(symbolic.panel_flops[panel], true);
        }
        if symbolic.panels.is_empty() {
            info.min_pivot_ratio = 1.0;
        }
        self.info = info;
        !progress.stopped.load(Relaxed)
    }

    unsafe fn factor_panel(
        &self,
        symbolic: &Symbolic,
        matrix: CsrView,
        index: usize,
        workspace: &mut Workspace,
        info: &mut FactorInfo,
    ) {
        let panel = &symbolic.panels[index];
        map_rows(symbolic, panel, &mut workspace.local_row);
        let original = self.scatter_matrix(symbolic, matrix, index, &workspace.local_row);
        let stored = 0..round_up(panel.columns()) + round_up(panel.sub_rows());
        self.apply_updates(
            symbolic,
            index,
            stored,
            &workspace.local_row,
            &mut workspace.packed,
        );
        self.factor_diagonal(symbolic, index, &original, &mut workspace.unscaled, info);
        self.solve_sub_rows(symbolic, index, 0..panel.sub_rows().div_ceil(GROUP));
        unmap_rows(symbolic, panel, &mut workspace.local_row);
    }

    /// One panel on every thread. Rows are split into chunks; whichever thread
    /// owns a chunk applies all updates to it and then its triangular solve.
    unsafe fn factor_panel_parallel(
        &self,
        symbolic: &Symbolic,
        matrix: CsrView,
        index: usize,
        workspaces: &mut [Workspace],
        info: &mut FactorInfo,
    ) {
        let panel = &symbolic.panels[index];
        let stride = round_up(panel.columns());
        let mut local_row = std::mem::take(&mut workspaces[0].local_row);
        map_rows(symbolic, panel, &mut local_row);
        let original = self.scatter_matrix(symbolic, matrix, index, &local_row);
        let groups = panel.sub_rows().div_ceil(GROUP);
        let chunk = groups.div_ceil(pool::threads() * 4).max(4);
        let next = AtomicUsize::new(0);
        let ready = AtomicU32::new(0);
        let rows = &local_row;
        let result = Mutex::new(FactorInfo::empty());
        let scratch: Vec<Mutex<&mut Workspace>> = workspaces.iter_mut().map(Mutex::new).collect();
        pool::run(|thread| {
            let mut own_scratch = scratch[thread].lock().unwrap();
            let packed = &mut own_scratch.packed;
            if thread == 0 {
                let mut unscaled = [0.0; GROUP * MAX_PANEL_COLUMNS];
                let mut own = FactorInfo::empty();
                self.apply_updates(symbolic, index, 0..stride, rows, packed);
                self.factor_diagonal(symbolic, index, &original, &mut unscaled, &mut own);
                ready.store(1, Release);
                pool::notify_all(&ready);
                *result.lock().unwrap() = own;
            }
            loop {
                let begin = next.fetch_add(chunk, Relaxed);
                if begin >= groups {
                    break;
                }
                let end = (begin + chunk).min(groups);
                let stored = stride + begin * GROUP..stride + end * GROUP;
                self.apply_updates(symbolic, index, stored, rows, packed);
                pool::wait_until(&ready, |value| value != 0);
                self.solve_sub_rows(symbolic, index, begin..end);
            }
        });
        info.merge(&result.into_inner().unwrap());
        unmap_rows(symbolic, panel, &mut local_row);
        workspaces[0].local_row = local_row;
    }

    /// Adds the original matrix entries of a panel; returns its diagonal.
    unsafe fn scatter_matrix(
        &self,
        symbolic: &Symbolic,
        matrix: CsrView,
        index: usize,
        local_row: &[u32],
    ) -> [f64; MAX_PANEL_COLUMNS] {
        let panel = &symbolic.panels[index];
        let stride = round_up(panel.columns());
        let base = self.base[index];
        let mut original = [0.0f64; MAX_PANEL_COLUMNS];
        for column in panel.begin..panel.end {
            let local_column = (column - panel.begin) as usize;
            let old = symbolic.permutation[column as usize] as usize;
            for entry in matrix.row_offsets[old] as usize..matrix.row_offsets[old + 1] as usize {
                let row = symbolic.inverse[matrix.columns[entry] as usize];
                if row < column {
                    continue;
                }
                let local = local_row[row as usize] as usize;
                assert!(local != NONE as usize, "entry outside the analysed pattern");
                *base.add((local >> 2) * stride * GROUP + local_column * GROUP + (local & 3)) +=
                    matrix.values[entry];
                if row == column {
                    original[local_column] += matrix.values[entry];
                }
            }
        }
        for padding in panel.columns()..stride {
            *base.add((padding >> 2) * stride * GROUP + padding * GROUP + (padding & 3)) = 1.0;
        }
        original
    }

    /// Applies every descendant update to the stored rows in `stored`.
    unsafe fn apply_updates(
        &self,
        symbolic: &Symbolic,
        index: usize,
        stored: Range<usize>,
        local_row: &[u32],
        packed: &mut [f64],
    ) {
        let begin = symbolic.updates_begin[index] as usize;
        let end = symbolic.updates_begin[index + 1] as usize;
        for update in &symbolic.updates[begin..end] {
            self.apply_update(symbolic, index, update, &stored, local_row, packed);
        }
    }

    unsafe fn apply_update(
        &self,
        symbolic: &Symbolic,
        index: usize,
        update: &crate::symbolic::Update,
        stored: &Range<usize>,
        local_row: &[u32],
        packed: &mut [f64],
    ) {
        let target = &symbolic.panels[index];
        let stride = round_up(target.columns());
        let base = self.base[index];
        let source_index = update.source as usize;
        let source = &symbolic.panels[source_index];
        let depth = round_up(source.columns());
        let columns = source.columns();
        let rows = &symbolic.row_index[source.rows_begin..source.rows_end];
        let sub = self.base[source_index].add(depth * depth);
        let begin = update.row_begin as usize;
        let end = update.row_end as usize;
        // Source rows are sorted, so the rows that land in `stored` are contiguous.
        let tail = &rows[begin..];
        let from =
            begin + tail.partition_point(|&row| (local_row[row as usize] as usize) < stored.start);
        let to =
            begin + tail.partition_point(|&row| (local_row[row as usize] as usize) < stored.end);
        if from == to {
            return;
        }
        let width = end - begin;
        let diagonal = self.diagonal.as_ptr().add(source.begin as usize);

        // Pack D * L(target columns)ᵀ into four-wide micro-panels.
        let packed = packed.as_mut_ptr();
        let micro_panels = width.div_ceil(GROUP);
        for micro in 0..micro_panels {
            let out = packed.add(micro * columns * GROUP);
            for lane in 0..GROUP {
                let row = begin + micro * GROUP + lane;
                if row < end {
                    let from = sub.add((row >> 2) * depth * GROUP + (row & 3));
                    for column in 0..columns {
                        *out.add(column * GROUP + lane) =
                            *from.add(column * GROUP) * *diagonal.add(column);
                    }
                } else {
                    for column in 0..columns {
                        *out.add(column * GROUP + lane) = 0.0;
                    }
                }
            }
        }

        let first_column = target.begin;
        let mut result = [0.0f64; 16];
        for group in (from >> 2)..to.div_ceil(GROUP) {
            let left = sub.add(group * depth * GROUP);
            // Destination of each lane's row, or null for lanes outside the update.
            let mut lanes = [core::ptr::null_mut::<f64>(); GROUP];
            let mut last_row = 0usize;
            for (lane, slot) in lanes.iter_mut().enumerate() {
                let row = group * GROUP + lane;
                if row >= from && row < to {
                    let local = local_row[rows[row] as usize] as usize;
                    *slot = base.add((local >> 2) * stride * GROUP + (local & 3));
                    last_row = row;
                }
            }
            for micro in 0..micro_panels {
                let first = begin + micro * GROUP;
                if first > last_row {
                    break;
                }
                gemm4x4(
                    left,
                    packed.add(micro * columns * GROUP),
                    columns,
                    &mut result,
                );
                for column in 0..GROUP.min(end - first) {
                    let offset = (rows[first + column] - first_column) as usize * GROUP;
                    for (lane, &slot) in lanes.iter().enumerate() {
                        if !slot.is_null() {
                            *slot.add(offset) -= result[column * GROUP + lane];
                        }
                    }
                }
            }
        }
    }

    unsafe fn factor_diagonal(
        &self,
        symbolic: &Symbolic,
        index: usize,
        original: &[f64; MAX_PANEL_COLUMNS],
        unscaled: &mut [f64],
        info: &mut FactorInfo,
    ) {
        let panel = &symbolic.panels[index];
        let stride = round_up(panel.columns());
        let base = self.base[index];
        let diagonal = self.diagonal.as_ptr() as *mut f64;
        let blocks = stride / GROUP;
        let columns = panel.columns();
        let mut pivots = [1.0f64; MAX_PANEL_COLUMNS];
        let mut result = [0.0f64; 16];
        let unscaled = unscaled.as_mut_ptr();

        for group in 0..blocks {
            let rows = base.add(group * stride * GROUP);
            solve_group(base, stride, rows, group);
            for column in 0..group * GROUP {
                for lane in 0..GROUP {
                    let value = *rows.add(column * GROUP + lane);
                    *unscaled.add(column * GROUP + lane) = value;
                    *rows.add(column * GROUP + lane) = value / pivots[column];
                }
            }
            gemm4x4(unscaled, rows, group * GROUP, &mut result);
            let block = rows.add(group * GROUP * GROUP);
            for (index, value) in result.iter().enumerate() {
                *block.add(index) -= value;
            }
            // Unpivoted LDLᵀ of the 4x4 diagonal block.
            for column in 0..GROUP {
                let global = group * GROUP + column;
                let mut pivot = *block.add(column * GROUP + column);
                if global < columns {
                    let reference = original[global].abs();
                    let ratio = if reference > 0.0 {
                        pivot.abs() / reference
                    } else {
                        0.0
                    };
                    if !(ratio > PIVOT_THRESHOLD) {
                        info.perturbed_pivots += 1;
                        let old = symbolic.permutation[panel.begin as usize + global];
                        info.first_perturbed = info.first_perturbed.min(old);
                        let magnitude =
                            PIVOT_THRESHOLD.sqrt() * if reference > 0.0 { reference } else { 1.0 };
                        pivot = if pivot < 0.0 { -magnitude } else { magnitude };
                    }
                    if ratio < info.min_pivot_ratio {
                        info.min_pivot_ratio = ratio;
                    }
                    if pivot < 0.0 {
                        info.negative_pivots += 1;
                    }
                    *diagonal.add(panel.begin as usize + global) = pivot;
                }
                pivots[global] = pivot;
                for row in column + 1..GROUP {
                    let factor = *block.add(column * GROUP + row) / pivot;
                    for other in column + 1..=row {
                        *block.add(other * GROUP + row) -=
                            factor * *block.add(column * GROUP + other);
                    }
                }
                for row in column + 1..GROUP {
                    *block.add(column * GROUP + row) /= pivot;
                }
                *block.add(column * GROUP + column) = 1.0;
                for row in 0..column {
                    *block.add(column * GROUP + row) = 0.0;
                }
            }
        }
    }

    /// Turns updated sub rows into L for the given row groups.
    unsafe fn solve_sub_rows(&self, symbolic: &Symbolic, index: usize, groups: Range<usize>) {
        let panel = &symbolic.panels[index];
        let columns = panel.columns();
        let stride = round_up(columns);
        let base = self.base[index];
        let mut inverse = [0.0f64; MAX_PANEL_COLUMNS];
        for (column, value) in inverse[..columns].iter_mut().enumerate() {
            *value = 1.0 / self.diagonal[panel.begin as usize + column];
        }
        let sub = base.add(stride * stride);
        for group in groups {
            let rows = sub.add(group * stride * GROUP);
            solve_group(base, stride, rows, stride / GROUP);
            for (column, value) in inverse[..columns].iter().enumerate() {
                for lane in 0..GROUP {
                    *rows.add(column * GROUP + lane) *= value;
                }
            }
        }
    }

    /// Solves `A x = b` in place for one right-hand side in original ordering.
    pub fn solve(&self, symbolic: &Symbolic, rhs: &mut [f64]) {
        self.solve_with(symbolic, rhs, &mut vec![0.0; symbolic.unknowns]);
    }

    /// `solve` with scratch memory for one value per unknown.
    fn solve_with(&self, symbolic: &Symbolic, rhs: &mut [f64], work: &mut [f64]) {
        for (value, &old) in work.iter_mut().zip(&symbolic.permutation) {
            *value = rhs[old as usize];
        }
        unsafe {
            for index in 0..symbolic.panels.len() {
                self.forward_one(symbolic, index, work);
            }
            for (value, pivot) in work.iter_mut().zip(&self.diagonal) {
                *value /= pivot;
            }
            for index in (0..symbolic.panels.len()).rev() {
                self.backward_one(symbolic, index, work);
            }
        }
        for (new, &old) in symbolic.permutation.iter().enumerate() {
            rhs[old as usize] = work[new];
        }
    }

    /// Solves for many right-hand sides stored one after another.
    pub fn solve_many(&self, symbolic: &Symbolic, rhs: &mut [f64], count: usize) {
        let lanes = if count > 1 { GROUP } else { 1 };
        let mut work = vec![0.0; symbolic.unknowns * lanes];
        self.solve_many_with(symbolic, rhs, count, &mut work);
    }

    /// `solve_many` with scratch memory for `GROUP` values per unknown, or one
    /// for a single right-hand side.
    pub fn solve_many_with(
        &self,
        symbolic: &Symbolic,
        rhs: &mut [f64],
        count: usize,
        work: &mut [f64],
    ) {
        let unknowns = symbolic.unknowns;
        let mut done = 0usize;
        while count - done > 1 {
            let lanes = (count - done).min(GROUP);
            for (new, &old) in symbolic.permutation.iter().enumerate() {
                for lane in 0..GROUP {
                    work[new * GROUP + lane] = if lane < lanes {
                        rhs[(done + lane) * unknowns + old as usize]
                    } else {
                        0.0
                    };
                }
            }
            unsafe {
                for index in 0..symbolic.panels.len() {
                    self.forward_four(symbolic, index, work);
                }
                for (row, pivot) in work.chunks_exact_mut(GROUP).zip(&self.diagonal) {
                    for value in row {
                        *value /= pivot;
                    }
                }
                for index in (0..symbolic.panels.len()).rev() {
                    self.backward_four(symbolic, index, work);
                }
            }
            for (new, &old) in symbolic.permutation.iter().enumerate() {
                for lane in 0..lanes {
                    rhs[(done + lane) * unknowns + old as usize] = work[new * GROUP + lane];
                }
            }
            done += lanes;
        }
        if done < count {
            let last = &mut rhs[done * unknowns..(done + 1) * unknowns];
            self.solve_with(symbolic, last, &mut work[..unknowns]);
        }
    }

    unsafe fn forward_one(&self, symbolic: &Symbolic, index: usize, work: &mut [f64]) {
        let panel = &symbolic.panels[index];
        let columns = panel.columns();
        let stride = round_up(columns);
        let base = self.base[index];
        let mut local = [0.0f64; MAX_PANEL_COLUMNS];
        let begin = panel.begin as usize;
        local[..columns].copy_from_slice(&work[begin..begin + columns]);
        for group in 0..stride / GROUP {
            let rows = base.add(group * stride * GROUP);
            let sums = gemv4(rows, local.as_ptr(), group * GROUP);
            let block = rows.add(group * GROUP * GROUP);
            for row in 0..GROUP {
                let mut value = local[group * GROUP + row] - sums[row];
                for column in 0..row {
                    value -= *block.add(column * GROUP + row) * local[group * GROUP + column];
                }
                local[group * GROUP + row] = value;
            }
        }
        work[begin..begin + columns].copy_from_slice(&local[..columns]);
        let rows = &symbolic.row_index[panel.rows_begin..panel.rows_end];
        let sub = base.add(stride * stride);
        for (group, targets) in rows.chunks(GROUP).enumerate() {
            let sums = gemv4(sub.add(group * stride * GROUP), local.as_ptr(), columns);
            for (lane, &row) in targets.iter().enumerate() {
                work[row as usize] -= sums[lane];
            }
        }
    }

    unsafe fn backward_one(&self, symbolic: &Symbolic, index: usize, work: &mut [f64]) {
        let panel = &symbolic.panels[index];
        let columns = panel.columns();
        let stride = round_up(columns);
        let base = self.base[index];
        let mut local = [0.0f64; MAX_PANEL_COLUMNS];
        let begin = panel.begin as usize;
        local[..columns].copy_from_slice(&work[begin..begin + columns]);
        let rows = &symbolic.row_index[panel.rows_begin..panel.rows_end];
        let sub = base.add(stride * stride);
        for (group, targets) in rows.chunks(GROUP).enumerate() {
            let mut gathered = [0.0f64; GROUP];
            for (lane, &row) in targets.iter().enumerate() {
                gathered[lane] = work[row as usize];
            }
            subtract_gemv_transposed4(
                sub.add(group * stride * GROUP),
                &gathered,
                columns,
                local.as_mut_ptr(),
            );
        }
        for group in (0..stride / GROUP).rev() {
            let rows = base.add(group * stride * GROUP);
            let block = rows.add(group * GROUP * GROUP);
            let mut solved = [0.0f64; GROUP];
            for row in (0..GROUP).rev() {
                let mut value = local[group * GROUP + row];
                for below in row + 1..GROUP {
                    value -= *block.add(row * GROUP + below) * solved[below];
                }
                solved[row] = value;
                local[group * GROUP + row] = value;
            }
            subtract_gemv_transposed4(rows, &solved, group * GROUP, local.as_mut_ptr());
        }
        work[begin..begin + columns].copy_from_slice(&local[..columns]);
    }

    unsafe fn forward_four(&self, symbolic: &Symbolic, index: usize, work: &mut [f64]) {
        let panel = &symbolic.panels[index];
        let columns = panel.columns();
        let stride = round_up(columns);
        let base = self.base[index];
        let mut local = [0.0f64; MAX_PANEL_COLUMNS * GROUP];
        let begin = panel.begin as usize * GROUP;
        local[..columns * GROUP].copy_from_slice(&work[begin..begin + columns * GROUP]);
        let mut sums = [0.0f64; 16];
        for group in 0..stride / GROUP {
            let rows = base.add(group * stride * GROUP);
            gemm4x4(rows, local.as_ptr(), group * GROUP, &mut sums);
            let block = rows.add(group * GROUP * GROUP);
            for row in 0..GROUP {
                for lane in 0..GROUP {
                    let mut value =
                        local[(group * GROUP + row) * GROUP + lane] - sums[lane * GROUP + row];
                    for column in 0..row {
                        value -= *block.add(column * GROUP + row)
                            * local[(group * GROUP + column) * GROUP + lane];
                    }
                    local[(group * GROUP + row) * GROUP + lane] = value;
                }
            }
        }
        work[begin..begin + columns * GROUP].copy_from_slice(&local[..columns * GROUP]);
        let rows = &symbolic.row_index[panel.rows_begin..panel.rows_end];
        let sub = base.add(stride * stride);
        for (group, targets) in rows.chunks(GROUP).enumerate() {
            gemm4x4(
                sub.add(group * stride * GROUP),
                local.as_ptr(),
                columns,
                &mut sums,
            );
            for (slot, &row) in targets.iter().enumerate() {
                let at = row as usize * GROUP;
                for lane in 0..GROUP {
                    work[at + lane] -= sums[lane * GROUP + slot];
                }
            }
        }
    }

    unsafe fn backward_four(&self, symbolic: &Symbolic, index: usize, work: &mut [f64]) {
        let panel = &symbolic.panels[index];
        let columns = panel.columns();
        let stride = round_up(columns);
        let base = self.base[index];
        let mut local = [0.0f64; MAX_PANEL_COLUMNS * GROUP];
        let begin = panel.begin as usize * GROUP;
        local[..columns * GROUP].copy_from_slice(&work[begin..begin + columns * GROUP]);
        let rows = &symbolic.row_index[panel.rows_begin..panel.rows_end];
        let sub = base.add(stride * stride);
        for (group, targets) in rows.chunks(GROUP).enumerate() {
            let mut gathered = [0.0f64; 16];
            for (slot, &row) in targets.iter().enumerate() {
                let at = row as usize * GROUP;
                gathered[slot * GROUP..slot * GROUP + GROUP].copy_from_slice(&work[at..at + GROUP]);
            }
            subtract_outer4(
                sub.add(group * stride * GROUP),
                &gathered,
                columns,
                local.as_mut_ptr(),
            );
        }
        for group in (0..stride / GROUP).rev() {
            let rows = base.add(group * stride * GROUP);
            let block = rows.add(group * GROUP * GROUP);
            let mut solved = [0.0f64; 16];
            for row in (0..GROUP).rev() {
                for lane in 0..GROUP {
                    let mut value = local[(group * GROUP + row) * GROUP + lane];
                    for below in row + 1..GROUP {
                        value -= *block.add(row * GROUP + below) * solved[below * GROUP + lane];
                    }
                    solved[row * GROUP + lane] = value;
                    local[(group * GROUP + row) * GROUP + lane] = value;
                }
            }
            subtract_outer4(rows, &solved, group * GROUP, local.as_mut_ptr());
        }
        work[begin..begin + columns * GROUP].copy_from_slice(&local[..columns * GROUP]);
    }
}

/// Solves `Y L11ᵀ = A` for one row group over the first `blocks` column blocks.
#[inline(always)]
unsafe fn solve_group(base: *const f64, stride: usize, rows: *mut f64, blocks: usize) {
    let mut result = [0.0f64; 16];
    for block in 0..blocks {
        let lower = base.add(block * stride * GROUP);
        gemm4x4(rows, lower, block * GROUP, &mut result);
        let target = rows.add(block * GROUP * GROUP);
        let triangle = lower.add(block * GROUP * GROUP);
        for column in 0..GROUP {
            for lane in 0..GROUP {
                let mut value = *target.add(column * GROUP + lane) - result[column * GROUP + lane];
                for left in 0..column {
                    value -=
                        *target.add(left * GROUP + lane) * *triangle.add(left * GROUP + column);
                }
                *target.add(column * GROUP + lane) = value;
            }
        }
    }
}

fn map_rows(symbolic: &Symbolic, panel: &Panel, local_row: &mut [u32]) {
    let stride = round_up(panel.columns());
    for column in panel.begin..panel.end {
        local_row[column as usize] = column - panel.begin;
    }
    for (position, &row) in symbolic.row_index[panel.rows_begin..panel.rows_end]
        .iter()
        .enumerate()
    {
        local_row[row as usize] = (stride + position) as u32;
    }
}

fn unmap_rows(symbolic: &Symbolic, panel: &Panel, local_row: &mut [u32]) {
    // Only needed so that `scatter_matrix` catches a stale position instead of
    // silently reusing it.
    for column in panel.begin..panel.end {
        local_row[column as usize] = NONE;
    }
    for &row in &symbolic.row_index[panel.rows_begin..panel.rows_end] {
        local_row[row as usize] = NONE;
    }
}

/// Splits the panel tree into independent subtrees of similar work and the
/// remaining panels above them, in elimination order.
fn split_tree(symbolic: &Symbolic, threads: usize) -> (Vec<Range<usize>>, Vec<usize>) {
    let count = symbolic.panels.len();
    if threads <= 1 {
        return (Vec::new(), (0..count).collect());
    }
    let mut work = symbolic.panel_flops.clone();
    let mut first: Vec<usize> = (0..count).collect();
    let mut children: Vec<Vec<u32>> = vec![Vec::new(); count];
    let mut heap = std::collections::BinaryHeap::new();
    let mut total = 0.0;
    // Panels are postordered, so a subtree is the range from its first descendant.
    for index in 0..count {
        let parent = symbolic.panels[index].parent;
        if parent == NONE {
            heap.push((work[index] as u64, index));
            total += work[index];
        } else {
            let parent = parent as usize;
            work[parent] += work[index];
            first[parent] = first[parent].min(first[index]);
            children[parent].push(index as u32);
        }
    }
    let limit = (total / (threads * SUBTREES_PER_THREAD) as f64) as u64;
    let mut top = Vec::new();
    while let Some(&(largest, index)) = heap.peek() {
        if largest <= limit || children[index].is_empty() {
            break;
        }
        heap.pop();
        top.push(index);
        for &child in &children[index] {
            heap.push((work[child as usize] as u64, child as usize));
        }
    }
    top.sort_unstable();
    let subtrees = heap
        .into_sorted_vec()
        .into_iter()
        .rev()
        .map(|(_, index)| first[index]..index + 1)
        .collect();
    (subtrees, top)
}
