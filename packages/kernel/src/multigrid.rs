//! Conjugate gradients with a multigrid preconditioner. It needs little more
//! memory than the matrix, and its work grows with the number of unknowns
//! where that of the factorization grows with the square.
//!
//! A quadratic mesh first goes to its corner nodes: a linear element is what
//! remains of a quadratic one without its mid-edge nodes. From there on the
//! coarse levels are built from the matrix, by smoothed aggregation (Vaněk,
//! Mandel, Brezina 1996): clusters of nodes that move as rigid bodies. A
//! factorization solves the coarsest level.
//!
//! The smoother is a fourth-kind Chebyshev polynomial in the block-Jacobi
//! iteration (Lottes 2022). Unlike Gauss-Seidel it does not depend on how the
//! rows are split across threads.

use crate::blocks::{
    dot, filled, for_rows, sum_rows, with_block_size, BlockMatrix, Disjoint, OutOfMemory,
};
use crate::dense::symmetric_eigen;
use crate::factor::{CsrView, Factor};
use crate::host;
use crate::refine::{max_abs, share};
use crate::symbolic::{analyze, Symbolic};

const NONE: u32 = u32::MAX;
/// Smoothing steps before and after each coarse correction.
const SMOOTHING_STEPS: usize = 3;
/// A level this small is factorized.
const COARSEST_UNKNOWNS: usize = 3000;
/// Coupling below this share of the stiffness of both nodes does not join them.
const WEAK_COUPLING: f64 = 0.02;
/// Room above the estimate of the largest eigenvalue, which comes from below.
const EIGENVALUE_MARGIN: f64 = 1.1;
/// The rounding of `Ax` is a share of `|A| |x|`. Measured on slender bars and
/// thin plates it is a quarter of the machine precision, so an updated residual
/// this small has no more to give.
const NOISE: f64 = 0.25 * f64::EPSILON;
/// What one equation may be off by, as a share of `|A| |x| + |b|` in its own
/// row, and still count as solved. Each row has its own allowance: a stiff part
/// must not hide an error in a soft one.
const ROUNDED: f64 = 8.0 * f64::EPSILON;
/// The solution has settled once a step changes it by less than this share. The
/// residual alone does not show it: a small load on a soft part is lost in the
/// norm beside a large one on a stiff part.
const SETTLED: f64 = 1e-8;
/// A solution whose largest number is below this loses digits of the others:
/// they come near the smallest numbers that can be stored in full.
const SMALLEST: f64 = f64::MIN_POSITIVE / f64::EPSILON;

/// The mesh behind a matrix.
#[derive(Clone, Copy)]
pub struct Nodes<'a> {
    /// Unknowns a free node has: three displacements or one temperature.
    pub fields: usize,
    /// `node * fields + axis` of every unknown.
    pub unknowns: &'a [u32],
    /// x, y, z per node.
    pub coordinates: &'a [f64],
    /// The two ends of the edge a node is the middle of, or twice `u32::MAX`.
    pub ends: &'a [u32],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failure {
    OutOfMemory,
    /// The host asked to stop.
    Stopped,
    /// The matrix is too small, not positive definite, or no coarse level can
    /// be made of it.
    Unsuitable,
    /// The description of the nodes contradicts itself or the matrix.
    Malformed,
}

impl From<OutOfMemory> for Failure {
    fn from(_: OutOfMemory) -> Self {
        Failure::OutOfMemory
    }
}

struct Level {
    matrix: BlockMatrix,
    /// Inverse of every diagonal block.
    inverse: Vec<f64>,
    /// Upper bound of the eigenvalues of the block-Jacobi iteration.
    bound: f64,
    prolongation: BlockMatrix,
    restriction: BlockMatrix,
    solution: Vec<f64>,
    residual: Vec<f64>,
    step: Vec<f64>,
    next: Vec<f64>,
}

struct Coarsest {
    symbolic: Symbolic,
    factor: Factor,
    values: Vec<f64>,
}

/// A matrix by nodes, with what is known of them, before its coarse levels.
pub struct Finest {
    matrix: BlockMatrix,
    /// Where each unknown stands in it.
    place: Vec<u32>,
    free: Vec<bool>,
    shape: Vec<f64>,
    ends: Vec<u32>,
}

pub struct Multigrid {
    place: Vec<u32>,
    /// Sum of the absolute values in each row of the finest level.
    row_sums: Vec<f64>,
    levels: Vec<Level>,
    coarsest: Coarsest,
}

#[derive(Clone, Copy, Debug)]
pub struct Solved {
    pub iterations: u32,
    /// True `|b - Ax| / |b|`.
    pub relative_residual: f64,
    /// `|b - Ax|_inf / (|A|_inf |x|_inf + |b|_inf)`.
    pub backward_error: f64,
    /// The residual met the tolerance, or is down to rounding.
    pub converged: bool,
}

impl Finest {
    pub fn new(matrix: CsrView, nodes: Nodes) -> Result<Finest, Failure> {
        check(matrix, nodes)?;
        let order = visiting_order(matrix, nodes)?;
        let (by_node, place) = fine_matrix(matrix, nodes, &order)?;
        let mut free = filled(by_node.rows() * nodes.fields, false)?;
        for &at in &place {
            free[at as usize] = true;
        }
        Ok(Finest {
            matrix: by_node,
            free,
            shape: near_null_space(nodes, &order, &place)?,
            ends: renumbered_ends(nodes, &order)?,
            place,
        })
    }
}

impl Multigrid {
    pub fn new(finest: Finest) -> Result<Multigrid, Failure> {
        let Finest {
            matrix: mut current,
            place,
            free,
            mut shape,
            ends,
        } = finest;
        let unknowns = |matrix: &BlockMatrix| matrix.rows() * matrix.height;
        let motions = if current.height == 3 { 6 } else { 1 };
        let all = unknowns(&current);
        if all <= COARSEST_UNKNOWNS {
            return Err(Failure::Unsuitable);
        }
        let row_sums = absolute_row_sums(&current)?;
        let quadratic = ends.iter().any(|&end| end != NONE);
        let mut levels: Vec<Level> = Vec::new();
        while unknowns(&current) > COARSEST_UNKNOWNS {
            let length = unknowns(&current);
            if host::should_stop(1.0 - length as f64 / all as f64) {
                return Err(Failure::Stopped);
            }
            let inverse = invert_diagonal(&current)?;
            let bound = EIGENVALUE_MARGIN * largest_eigenvalue(&current, &inverse)?;
            let (prolongation, coarse_shape) = if quadratic && levels.is_empty() {
                corner_level(&ends, &free, &shape, current.height)?
            } else {
                aggregated_level(&current, &inverse, bound, &shape)?
            };
            let width = prolongation.width;
            let coarse_rows = coarse_shape.len() / (width * motions);
            if coarse_rows * width * 10 > length * 9 {
                return Err(Failure::Unsuitable);
            }
            let restriction = prolongation.transposed(coarse_rows)?;
            let mut coarse = {
                let product = current.multiply(&prolongation, coarse_rows)?;
                restriction.multiply(&product, coarse_rows)?
            };
            hold_absent(&mut coarse, &coarse_shape);
            levels.push(Level {
                matrix: core::mem::replace(&mut current, coarse),
                inverse,
                bound,
                prolongation,
                restriction,
                solution: filled(length, 0.0)?,
                residual: filled(length, 0.0)?,
                step: filled(length, 0.0)?,
                next: filled(length, 0.0)?,
            });
            shape = coarse_shape;
        }
        Ok(Multigrid {
            place,
            row_sums,
            levels,
            coarsest: Coarsest::new(&current)?,
        })
    }

    pub fn unknowns(&self) -> usize {
        self.place.len()
    }

    /// Levels, the factorized one included.
    pub fn depth(&self) -> usize {
        self.levels.len() + 1
    }

    /// Smallest pivot of the coarsest level relative to its diagonal. Free
    /// motion of a whole body survives every coarsening, so it shows up here.
    pub fn min_pivot_ratio(&self) -> f64 {
        let info = &self.coarsest.factor.info;
        if info.negative_pivots > 0 || info.perturbed_pivots > 0 {
            0.0
        } else {
            info.min_pivot_ratio
        }
    }

    /// Solves `A x = b` until the residual is below `tolerance` times the load
    /// or cannot fall further.
    pub fn solve(
        &mut self,
        b: &[f64],
        x: &mut [f64],
        tolerance: f64,
        max_iterations: u32,
    ) -> Result<Solved, Failure> {
        let length = self.levels[0].solution.len();
        let height = self.levels[0].matrix.height;
        // Loads far from one would overflow or vanish when squared.
        let unit = power_of_two(max_abs(b));
        let mut load = filled(length, 0.0)?;
        for (&at, b) in self.place.iter().zip(b) {
            load[at as usize] = b * (1.0 / unit);
        }
        let load_norm = dot(&load, &load).sqrt();
        let mut solution = filled(length, 0.0)?;
        let mut residual = filled(length, 0.0)?;
        residual.copy_from_slice(&load);
        let mut direction = filled(length, 0.0)?;
        let mut image = filled(length, 0.0)?;
        let mut solved = Solved {
            iterations: 0,
            relative_residual: share(load_norm, load_norm),
            backward_error: 0.0,
            converged: load_norm == 0.0,
        };
        let mut energy = 0.0;
        let mut restart = true;
        let mut last_excess = f64::INFINITY;
        let mut check_below = f64::INFINITY;
        let mut done = 0.0f64;
        while !solved.converged && solved.iterations < max_iterations {
            done = done
                .max(solved.relative_residual.ln() / tolerance.ln())
                .min(1.0);
            if host::should_stop(done) {
                return Err(Failure::Stopped);
            }
            self.levels[0].residual.copy_from_slice(&residual);
            cycle(&mut self.levels, &mut self.coarsest);
            let finest = &self.levels[0];
            let next_energy = dot(&residual, &finest.solution);
            // Nothing is left to improve. The energy alone could have vanished
            // in the multiplication.
            let exact = next_energy == 0.0 && max_abs(&residual) == 0.0;
            let mut settled = exact;
            let mut check = exact;
            if !exact {
                let keep = if restart { 0.0 } else { next_energy / energy };
                restart = false;
                energy = next_energy;
                combine(&finest.solution, keep, &mut direction, height);
                finest.matrix.multiply_add(&direction, 0.0, &mut image);
                let curvature = dot(&direction, &image);
                if !(curvature > 0.0) || !(energy > 0.0) {
                    return Err(Failure::Unsuitable);
                }
                let step = energy / curvature;
                let [residual_square, product_square, change_square, solution_square] = advance(
                    step,
                    (&direction, &image),
                    &mut solution,
                    &mut residual,
                    &self.row_sums,
                );
                solved.iterations += 1;
                solved.relative_residual = residual_square.sqrt() / load_norm;
                let noise = NOISE * product_square.sqrt() / load_norm;
                settled = change_square.sqrt() < SETTLED * solution_square.sqrt();
                check =
                    settled && solved.relative_residual <= tolerance.max(noise).min(check_below);
            }
            let last = solved.iterations == max_iterations;
            if check || last {
                // Rounding makes the residual that was updated all along drift
                // away from the true one, which alone decides.
                let mut updated = solved.relative_residual;
                let [square, excess] = residual_of(&finest.matrix, &load, &solution, &mut image);
                solved.relative_residual = share(square.sqrt(), load_norm);
                let excess = share(excess.sqrt(), load_norm);
                settled |= max_abs(&image) == 0.0;
                solved.converged = settled && excess <= tolerance;
                if solved.converged || last || !(excess <= 0.7 * last_excess) {
                    residual.copy_from_slice(&image);
                    break;
                }
                last_excess = excess;
                if exact || excess > 2.0 * updated {
                    residual.copy_from_slice(&image);
                    restart = true;
                    updated = solved.relative_residual;
                }
                check_below = updated * (tolerance / excess).min(0.3);
            }
        }
        let norm = max_abs(&self.row_sums);
        solved.backward_error = share(
            max_abs(&residual),
            norm * max_abs(&solution) + max_abs(&load),
        );
        for (&at, x) in self.place.iter().zip(&mut *x) {
            *x = solution[at as usize] * unit;
        }
        // Scaling back may leave numbers too large or too small to store.
        let largest = max_abs(x);
        let stored = largest.is_finite() && (largest >= SMALLEST || max_abs(&solution) == 0.0);
        if !stored {
            solved.relative_residual = f64::NAN;
            solved.backward_error = f64::NAN;
            solved.converged = false;
        }
        Ok(solved)
    }
}

/// The power of two at or just below a number, so that dividing by it changes
/// no digits. One for zero and for what is not a finite number.
fn power_of_two(value: f64) -> f64 {
    if value > 0.0 && value.is_finite() {
        f64::from_bits(value.max(f64::MIN_POSITIVE).to_bits() & !(u64::MAX >> 12))
    } else {
        1.0
    }
}

/// `solution += step * direction` and `residual -= step * image`. Returns the
/// squares of the norms of the residual, of `row_sums * solution`, which is close
/// to `|A| |x|` where the solution is smooth, of the change and of the solution.
fn advance(
    step: f64,
    (direction, image): (&[f64], &[f64]),
    solution: &mut [f64],
    residual: &mut [f64],
    row_sums: &[f64],
) -> [f64; 4] {
    let length = solution.len();
    let solution = Disjoint::new(solution);
    let residual = Disjoint::new(residual);
    sum_rows(length, |range| {
        let solution = unsafe { solution.slice(range.clone()) };
        let residual = unsafe { residual.slice(range.clone()) };
        let changes = direction[range.clone()].iter().zip(&image[range.clone()]);
        let mut sums = [0.0; 4];
        for (((x, r), (p, q)), row_sum) in solution
            .iter_mut()
            .zip(residual)
            .zip(changes)
            .zip(&row_sums[range])
        {
            let change = step * p;
            *x += change;
            *r -= step * q;
            sums[0] += *r * *r;
            sums[1] += (row_sum * *x) * (row_sum * *x);
            sums[2] += change * change;
            sums[3] += *x * *x;
        }
        sums
    })
}

/// `out = b - A x`. Returns the square of its norm, and that of what is left
/// once every row is allowed its own rounding.
fn residual_of(matrix: &BlockMatrix, b: &[f64], x: &[f64], out: &mut [f64]) -> [f64; 2] {
    fn run<const H: usize, const W: usize>(
        matrix: &BlockMatrix,
        b: &[f64],
        x: &[f64],
        out: &mut [f64],
    ) -> [f64; 2] {
        let out = Disjoint::new(out);
        sum_rows(matrix.rows(), |rows| {
            let mut sums = [0.0; 2];
            let out = unsafe { out.slice(rows.start * H..rows.end * H) };
            for (row, out) in rows.zip(out.chunks_exact_mut(H)) {
                let b = &b[row * H..(row + 1) * H];
                let image = matrix.apply_row::<H, W>(row, x);
                let mut size = [0.0; H];
                for entry in matrix.row(row) {
                    let begin = matrix.columns[entry] as usize * W;
                    for (size, values) in size.iter_mut().zip(matrix.block(entry).chunks_exact(W)) {
                        for (value, x) in values.iter().zip(&x[begin..begin + W]) {
                            *size += (value * x).abs();
                        }
                    }
                }
                for i in 0..H {
                    out[i] = b[i] - image[i];
                    let excess = out[i].abs() - ROUNDED * (size[i] + b[i].abs());
                    sums[0] += out[i] * out[i];
                    // Written so that a value that is no number stays one.
                    sums[1] += if excess <= 0.0 { 0.0 } else { excess * excess };
                }
            }
            sums
        })
    }
    with_block_size!(matrix.height, matrix.width, run(matrix, b, x, out))
}

fn absolute_row_sums(matrix: &BlockMatrix) -> Result<Vec<f64>, OutOfMemory> {
    let size = matrix.height;
    let mut sums = filled(matrix.rows() * size, 0.0)?;
    for (row, sums) in sums.chunks_exact_mut(size).enumerate() {
        for entry in matrix.row(row) {
            for (sum, values) in sums.iter_mut().zip(matrix.block(entry).chunks_exact(size)) {
                *sum += values.iter().map(|value| value.abs()).sum::<f64>();
            }
        }
    }
    Ok(sums)
}

/// Everything below indexes arrays with these numbers.
fn check(matrix: CsrView, nodes: Nodes) -> Result<(), Failure> {
    if !matches!(nodes.fields, 1 | 3) {
        return Err(Failure::Malformed);
    }
    let count = nodes.coordinates.len() / 3;
    let mut seen = filled(count * nodes.fields, false)?;
    let sound = nodes.unknowns.len() == matrix.row_offsets.len() - 1
        && nodes.ends.len() == count * 2
        && nodes.unknowns.iter().all(|&at| {
            (at as usize) < seen.len() && !core::mem::replace(&mut seen[at as usize], true)
        })
        && nodes.ends.chunks_exact(2).all(|pair| {
            let corner = |end: u32| {
                (end as usize) < count && nodes.ends[end as usize * 2..][..2] == [NONE, NONE]
            };
            pair == [NONE, NONE] || (corner(pair[0]) && corner(pair[1]))
        })
        && nodes.coordinates.iter().all(|value| value.is_finite());
    if sound {
        Ok(())
    } else {
        Err(Failure::Malformed)
    }
}

/// `out = x + factor * out`.
fn combine(x: &[f64], factor: f64, out: &mut [f64], height: usize) {
    let out = Disjoint::new(out);
    for_rows(x.len() / height, |_, rows| {
        let range = rows.start * height..rows.end * height;
        for (out, x) in unsafe { out.slice(range.clone()) }
            .iter_mut()
            .zip(&x[range])
        {
            *out = x + factor * *out;
        }
    });
}

/// One V-cycle for `levels[0].residual`, whose result is `levels[0].solution`.
fn cycle(levels: &mut [Level], coarsest: &mut Coarsest) {
    let (level, below) = levels.split_first_mut().expect("a level");
    level.start_smoothing();
    for step in 2..=SMOOTHING_STEPS {
        level.smooth(step);
    }
    // The residual after the last step.
    let Level {
        matrix,
        residual,
        step,
        ..
    } = level;
    subtract_image(matrix, step, residual);
    match below.first_mut() {
        Some(next) => {
            level
                .restriction
                .multiply_add(&level.residual, 0.0, &mut next.residual);
            cycle(below, coarsest);
            level
                .prolongation
                .multiply_add(&below[0].solution, 0.0, &mut level.step);
        }
        None => {
            level
                .restriction
                .multiply_add(&level.residual, 0.0, &mut coarsest.values);
            coarsest
                .factor
                .solve(&coarsest.symbolic, &mut coarsest.values);
            level
                .prolongation
                .multiply_add(&coarsest.values, 0.0, &mut level.step);
        }
    }
    combine(&level.step, 1.0, &mut level.solution, level.matrix.height);
    for step in 1..=SMOOTHING_STEPS {
        level.smooth(step);
    }
}

fn subtract_image(matrix: &BlockMatrix, x: &[f64], out: &mut [f64]) {
    fn run<const H: usize, const W: usize>(matrix: &BlockMatrix, x: &[f64], out: &mut [f64]) {
        let out = Disjoint::new(out);
        for_rows(matrix.rows(), |_, rows| {
            let out = unsafe { out.slice(rows.start * H..rows.end * H) };
            for (row, out) in rows.zip(out.chunks_exact_mut(H)) {
                let sum = matrix.apply_row::<H, W>(row, x);
                for (out, sum) in out.iter_mut().zip(sum) {
                    *out -= sum;
                }
            }
        });
    }
    with_block_size!(matrix.height, matrix.width, run(matrix, x, out))
}

impl Level {
    /// First step from a zero solution.
    fn start_smoothing(&mut self) {
        fn run<const B: usize, const W: usize>(level: &mut Level) {
            let factor = 4.0 / (3.0 * level.bound);
            let solution = Disjoint::new(&mut level.solution);
            let step = Disjoint::new(&mut level.step);
            let (residual, inverse) = (&level.residual, &level.inverse);
            for_rows(residual.len() / B, |_, rows| {
                let range = rows.start * B..rows.end * B;
                let solution = unsafe { solution.slice(range.clone()) };
                let step = unsafe { step.slice(range) };
                for (index, row) in rows.enumerate() {
                    let scaled = block_times::<B>(inverse, row, &residual[row * B..(row + 1) * B]);
                    for i in 0..B {
                        step[index * B + i] = factor * scaled[i];
                        solution[index * B + i] = factor * scaled[i];
                    }
                }
            });
        }
        with_block_size!(self.matrix.height, self.matrix.width, run(self))
    }

    /// Step `number` of the polynomial: takes the last change of the solution
    /// out of the residual and makes the next one.
    fn smooth(&mut self, number: usize) {
        fn run<const B: usize, const W: usize>(level: &mut Level, number: usize) {
            let k = number as f64;
            let keep = if number == 1 {
                0.0
            } else {
                (2.0 * k - 3.0) / (2.0 * k + 1.0)
            };
            let factor = (8.0 * k - 4.0) / ((2.0 * k + 1.0) * level.bound);
            {
                let solution = Disjoint::new(&mut level.solution);
                let residual = Disjoint::new(&mut level.residual);
                let next = Disjoint::new(&mut level.next);
                let (matrix, step, inverse) = (&level.matrix, &level.step, &level.inverse);
                for_rows(matrix.rows(), |_, rows| {
                    let range = rows.start * B..rows.end * B;
                    let solution = unsafe { solution.slice(range.clone()) };
                    let residual = unsafe { residual.slice(range.clone()) };
                    let next = unsafe { next.slice(range) };
                    for (index, row) in rows.enumerate() {
                        let own = index * B..(index + 1) * B;
                        let image = matrix.apply_row::<B, B>(row, step);
                        let residual = &mut residual[own.clone()];
                        for i in 0..B {
                            residual[i] -= image[i];
                        }
                        let scaled = block_times::<B>(inverse, row, residual);
                        let (solution, next) = (&mut solution[own.clone()], &mut next[own]);
                        for i in 0..B {
                            next[i] = keep * step[row * B + i] + factor * scaled[i];
                            solution[i] += next[i];
                        }
                    }
                });
            }
            core::mem::swap(&mut level.step, &mut level.next);
        }
        with_block_size!(self.matrix.height, self.matrix.width, run(self, number))
    }
}

#[inline(always)]
fn block_times<const B: usize>(blocks: &[f64], row: usize, x: &[f64]) -> [f64; B] {
    let block = &blocks[row * B * B..(row + 1) * B * B];
    core::array::from_fn(|i| {
        let mut sum = 0.0;
        for j in 0..B {
            sum += block[i * B + j] * x[j];
        }
        sum
    })
}

impl Coarsest {
    fn new(matrix: &BlockMatrix) -> Result<Coarsest, Failure> {
        let size = matrix.height;
        let mut row_offsets = vec![0u32];
        let mut columns = Vec::new();
        let mut values = Vec::new();
        for row in 0..matrix.rows() {
            for i in 0..size {
                for entry in matrix.row(row) {
                    for j in 0..size {
                        columns.push(matrix.columns[entry] * size as u32 + j as u32);
                        values.push(matrix.block(entry)[i * size + j]);
                    }
                }
                row_offsets.push(columns.len() as u32);
            }
        }
        let block_of: Vec<u32> = (0..matrix.rows() as u32)
            .flat_map(|row| core::iter::repeat_n(row, size))
            .collect();
        let symbolic = analyze(&row_offsets, &columns, &block_of, matrix.rows())
            .map_err(|_| Failure::Unsuitable)?;
        let mut factor = Factor::allocate(&symbolic).ok_or(Failure::OutOfMemory)?;
        let finished = factor.refactorize(
            &symbolic,
            CsrView {
                row_offsets: &row_offsets,
                columns: &columns,
                values: &values,
            },
        );
        if !finished {
            return Err(Failure::Stopped);
        }
        Ok(Coarsest {
            values: filled(symbolic.unknowns, 0.0)?,
            symbolic,
            factor,
        })
    }
}

/// Nodes in breadth-first order from one end of the mesh, which keeps
/// neighbours close in memory. Nodes without unknowns come last.
fn visiting_order(matrix: CsrView, nodes: Nodes) -> Result<Vec<u32>, OutOfMemory> {
    let count = nodes.coordinates.len() / 3;
    let fields = nodes.fields as u32;
    let mut unknown_at = filled(count * nodes.fields, NONE)?;
    for (unknown, &at) in nodes.unknowns.iter().enumerate() {
        unknown_at[at as usize] = unknown as u32;
    }
    let mut order: Vec<u32> = filled(count, 0)?;
    let mut seen = filled(count, false)?;
    let walk = |order: &mut Vec<u32>, seen: &mut Vec<bool>, start: u32| {
        let mut done = order.len();
        order.push(start);
        seen[start as usize] = true;
        while done < order.len() {
            let node = order[done] as usize;
            done += 1;
            for axis in 0..nodes.fields {
                let unknown = unknown_at[node * nodes.fields + axis];
                if unknown == NONE {
                    continue;
                }
                let row = unknown as usize;
                for &column in &matrix.columns
                    [matrix.row_offsets[row] as usize..matrix.row_offsets[row + 1] as usize]
                {
                    let other = nodes.unknowns[column as usize] / fields;
                    if !seen[other as usize] {
                        seen[other as usize] = true;
                        order.push(other);
                    }
                }
            }
        }
    };
    order.clear();
    for &at in nodes.unknowns {
        let node = at / fields;
        if seen[node as usize] {
            continue;
        }
        // The last node reached is far out, and a better place to start from.
        let begin = order.len();
        walk(&mut order, &mut seen, node);
        let far = order[order.len() - 1];
        for &visited in &order[begin..] {
            seen[visited as usize] = false;
        }
        order.truncate(begin);
        walk(&mut order, &mut seen, far);
    }
    for node in 0..count {
        if !seen[node] {
            order.push(node as u32);
        }
    }
    Ok(order)
}

/// The matrix by nodes, with a one on the diagonal wherever a node is held,
/// and the place of every unknown in it.
fn fine_matrix(
    matrix: CsrView,
    nodes: Nodes,
    order: &[u32],
) -> Result<(BlockMatrix, Vec<u32>), OutOfMemory> {
    let fields = nodes.fields;
    let count = order.len();
    let mut rank = filled(count, 0u32)?;
    for (new, &old) in order.iter().enumerate() {
        rank[old as usize] = new as u32;
    }
    let mut place = filled(nodes.unknowns.len(), 0u32)?;
    let mut unknown_at = filled(count * fields, NONE)?;
    for (unknown, &at) in nodes.unknowns.iter().enumerate() {
        let at = rank[at as usize / fields] * fields as u32 + at % fields as u32;
        place[unknown] = at;
        unknown_at[at as usize] = unknown as u32;
    }
    let entries_of = |at: usize| {
        let unknown = unknown_at[at];
        if unknown == NONE {
            0..0
        } else {
            matrix.row_offsets[unknown as usize] as usize
                ..matrix.row_offsets[unknown as usize + 1] as usize
        }
    };
    let mut marker = filled(count, NONE)?;
    let mut row_offsets = filled(count + 1, 0u32)?;
    for row in 0..count {
        marker[row] = row as u32;
        let mut found = 1;
        for axis in 0..fields {
            for entry in entries_of(row * fields + axis) {
                let column = place[matrix.columns[entry] as usize] as usize / fields;
                if marker[column] != row as u32 {
                    marker[column] = row as u32;
                    found += 1;
                }
            }
        }
        row_offsets[row + 1] = row_offsets[row] + found;
    }
    let entries = row_offsets[count] as usize;
    let size = fields * fields;
    let mut columns = filled(entries, 0u32)?;
    let mut values = filled(entries * size, 0.0)?;
    marker.fill(NONE);
    for row in 0..count {
        let begin = row_offsets[row] as usize;
        let mut used = begin + 1;
        marker[row] = begin as u32;
        columns[begin] = row as u32;
        for axis in 0..fields {
            if unknown_at[row * fields + axis] == NONE {
                values[begin * size + axis * (fields + 1)] = 1.0;
            }
            for entry in entries_of(row * fields + axis) {
                let at = place[matrix.columns[entry] as usize] as usize;
                let column = at / fields;
                let known = marker[column];
                let slot = if known != NONE && known as usize >= begin {
                    known as usize
                } else {
                    marker[column] = used as u32;
                    columns[used] = column as u32;
                    used += 1;
                    used - 1
                };
                values[slot * size + axis * fields + at % fields] += matrix.values[entry];
            }
        }
    }
    Ok((
        BlockMatrix {
            height: fields,
            width: fields,
            row_offsets,
            columns,
            values,
        },
        place,
    ))
}

/// Per node a block of `fields` rows and one column for each motion that costs
/// next to no energy: six rigid motions, or a constant temperature. Rows of
/// held unknowns are zero.
fn near_null_space(nodes: Nodes, order: &[u32], place: &[u32]) -> Result<Vec<f64>, OutOfMemory> {
    if nodes.fields == 1 {
        let mut shape = filled(order.len(), 0.0)?;
        for &at in place {
            shape[at as usize] = 1.0;
        }
        return Ok(shape);
    }
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for point in nodes.coordinates.chunks_exact(3) {
        for axis in 0..3 {
            low[axis] = low[axis].min(point[axis]);
            high[axis] = high[axis].max(point[axis]);
        }
    }
    let size = (0..3).fold(0.0f64, |most, axis| most.max(high[axis] - low[axis]));
    let scale = if size > 0.0 { 1.0 / size } else { 1.0 };
    let mut shape = filled(order.len() * 18, 0.0)?;
    for &at in place {
        let (row, axis) = (at as usize / 3, at as usize % 3);
        let node = order[row] as usize;
        let [x, y, z]: [f64; 3] = core::array::from_fn(|a| {
            (nodes.coordinates[node * 3 + a] - 0.5 * (low[a] + high[a])) * scale
        });
        let motions = [
            [1.0, 0.0, 0.0, 0.0, z, -y],
            [0.0, 1.0, 0.0, -z, 0.0, x],
            [0.0, 0.0, 1.0, y, -x, 0.0],
        ];
        shape[row * 18 + axis * 6..row * 18 + axis * 6 + 6].copy_from_slice(&motions[axis]);
    }
    Ok(shape)
}

fn renumbered_ends(nodes: Nodes, order: &[u32]) -> Result<Vec<u32>, OutOfMemory> {
    let mut rank = filled(order.len(), 0u32)?;
    for (new, &old) in order.iter().enumerate() {
        rank[old as usize] = new as u32;
    }
    let mut ends = filled(order.len() * 2, NONE)?;
    for (new, &old) in order.iter().enumerate() {
        for side in 0..2 {
            let end = nodes.ends[old as usize * 2 + side];
            if end != NONE {
                ends[new * 2 + side] = rank[end as usize];
            }
        }
    }
    Ok(ends)
}

/// Mid-edge nodes take the mean of the two ends of their edge.
fn corner_level(
    ends: &[u32],
    free: &[bool],
    shape: &[f64],
    fields: usize,
) -> Result<(BlockMatrix, Vec<f64>), OutOfMemory> {
    let rows = ends.len() / 2;
    let mut coarse_of = filled(rows, NONE)?;
    let mut corners = 0;
    for row in 0..rows {
        if ends[row * 2] == NONE {
            coarse_of[row] = corners;
            corners += 1;
        }
    }
    let per_row = shape.len() / rows;
    let mut coarse_shape = filled(corners as usize * per_row, 0.0)?;
    let mut row_offsets = filled(rows + 1, 0u32)?;
    let middles = rows - corners as usize;
    let entries = corners as usize + 2 * middles;
    let mut columns = filled(entries, 0u32)?;
    let mut values = filled(entries * fields * fields, 0.0)?;
    let mut used = 0;
    for row in 0..rows {
        let own = [row as u32];
        let (sources, weight) = if ends[row * 2] == NONE {
            let coarse = coarse_of[row] as usize;
            coarse_shape[coarse * per_row..(coarse + 1) * per_row]
                .copy_from_slice(&shape[row * per_row..(row + 1) * per_row]);
            (&own[..], 1.0)
        } else {
            (&ends[row * 2..row * 2 + 2], 0.5)
        };
        for &source in sources {
            columns[used] = coarse_of[source as usize];
            for axis in 0..fields {
                if free[row * fields + axis] && free[source as usize * fields + axis] {
                    values[used * fields * fields + axis * (fields + 1)] = weight;
                }
            }
            used += 1;
        }
        row_offsets[row + 1] = used as u32;
    }
    Ok((
        BlockMatrix {
            height: fields,
            width: fields,
            row_offsets,
            columns,
            values,
        },
        coarse_shape,
    ))
}

/// Clusters of neighbouring nodes, by greedy choice in the order of the rows.
fn aggregate(matrix: &BlockMatrix) -> Result<(Vec<u32>, usize), OutOfMemory> {
    let rows = matrix.rows();
    let norm = |entry: usize| matrix.block(entry).iter().map(|v| v * v).sum::<f64>();
    let mut diagonal = filled(rows, 0.0)?;
    for row in 0..rows {
        for entry in matrix.row(row) {
            if matrix.columns[entry] as usize == row {
                diagonal[row] = norm(entry).sqrt();
            }
        }
    }
    let limit = WEAK_COUPLING * WEAK_COUPLING;
    let strong = |row: usize, entry: usize| {
        let column = matrix.columns[entry] as usize;
        let size = norm(entry);
        column != row && size > 0.0 && size >= limit * diagonal[row] * diagonal[column]
    };
    let mut cluster = filled(rows, NONE)?;
    let mut count = 0u32;
    for row in 0..rows {
        if cluster[row] != NONE {
            continue;
        }
        let mut neighbours = 0;
        let mut open = true;
        for entry in matrix.row(row) {
            if strong(row, entry) {
                neighbours += 1;
                open &= cluster[matrix.columns[entry] as usize] == NONE;
            }
        }
        if neighbours == 0 || !open {
            continue;
        }
        cluster[row] = count;
        for entry in matrix.row(row) {
            if strong(row, entry) {
                cluster[matrix.columns[entry] as usize] = count;
            }
        }
        count += 1;
    }
    // Leftovers join the cluster they are tied to most.
    let first = count;
    let mut joined = filled(rows, NONE)?;
    for row in 0..rows {
        if cluster[row] != NONE {
            continue;
        }
        let mut most = 0.0;
        for entry in matrix.row(row) {
            let other = cluster[matrix.columns[entry] as usize];
            if other < first && strong(row, entry) {
                let column = matrix.columns[entry] as usize;
                let strength = norm(entry) / diagonal[column];
                if strength > most {
                    most = strength;
                    joined[row] = other;
                }
            }
        }
    }
    for row in 0..rows {
        if joined[row] != NONE {
            cluster[row] = joined[row];
        }
    }
    for row in 0..rows {
        if cluster[row] != NONE {
            continue;
        }
        let mut alone = true;
        for entry in matrix.row(row) {
            if strong(row, entry) && cluster[matrix.columns[entry] as usize] == NONE {
                alone = false;
                cluster[matrix.columns[entry] as usize] = count;
            }
        }
        if !alone {
            cluster[row] = count;
            count += 1;
        }
    }
    Ok((cluster, count as usize))
}

/// Smoothed aggregation: every cluster keeps the low-energy motions, made
/// orthonormal, and one step of damped Jacobi smooths their edges.
fn aggregated_level(
    matrix: &BlockMatrix,
    inverse: &[f64],
    bound: f64,
    shape: &[f64],
) -> Result<(BlockMatrix, Vec<f64>), Failure> {
    let rows = matrix.rows();
    let height = matrix.height;
    let width = shape.len() / (rows * height);
    let (cluster, count) = aggregate(matrix)?;
    let mut offsets = filled(count + 1, 0u32)?;
    for &own in cluster.iter().filter(|&&own| own != NONE) {
        offsets[own as usize + 1] += 1;
    }
    for index in 0..count {
        offsets[index + 1] += offsets[index];
    }
    let mut cursor = filled(count, 0u32)?;
    cursor.copy_from_slice(&offsets[..count]);
    let mut members = filled(offsets[count] as usize, 0u32)?;
    for (row, &own) in cluster.iter().enumerate() {
        if own != NONE {
            members[cursor[own as usize] as usize] = row as u32;
            cursor[own as usize] += 1;
        }
    }
    let size = height * width;
    let mut row_offsets = filled(rows + 1, 0u32)?;
    for row in 0..rows {
        row_offsets[row + 1] = row_offsets[row] + (cluster[row] != NONE) as u32;
    }
    let mut columns = filled(members.len(), 0u32)?;
    let mut values = filled(members.len() * size, 0.0)?;
    let mut coarse_shape = filled(count * width * width, 0.0)?;
    let mut local: Vec<f64> = Vec::new();
    for own in 0..count {
        let nodes = &members[offsets[own] as usize..offsets[own + 1] as usize];
        local.clear();
        for &row in nodes {
            local.extend_from_slice(&shape[row as usize * size..(row as usize + 1) * size]);
        }
        let triangle = &mut coarse_shape[own * width * width..(own + 1) * width * width];
        orthonormalize(&mut local, width, triangle);
        for (index, &row) in nodes.iter().enumerate() {
            let at = row_offsets[row as usize] as usize;
            columns[at] = own as u32;
            values[at * size..(at + 1) * size]
                .copy_from_slice(&local[index * size..(index + 1) * size]);
        }
    }
    let rigid = BlockMatrix {
        height,
        width,
        row_offsets,
        columns,
        values,
    };
    let mut smooth = matrix.multiply(&rigid, count)?;
    let damping = 4.0 / (3.0 * bound);
    let mut block = [0.0; 36];
    for row in 0..rows {
        for entry in smooth.row(row) {
            let out = &mut smooth.values[entry * size..(entry + 1) * size];
            let block = &mut block[..size];
            block.copy_from_slice(out);
            for i in 0..height {
                for j in 0..width {
                    out[i * width + j] = -damping
                        * (0..height)
                            .map(|k| {
                                inverse[(row * height + i) * height + k] * block[k * width + j]
                            })
                            .sum::<f64>();
                }
            }
            if smooth.columns[entry] == cluster[row] {
                for (out, own) in out.iter_mut().zip(rigid.block(rigid.row(row).start)) {
                    *out += own;
                }
            }
        }
    }
    Ok((smooth, coarse_shape))
}

/// Gram-Schmidt on the columns of a row-major array. `triangle` receives the
/// factors that restore it. A column that adds nothing becomes zero.
fn orthonormalize(values: &mut [f64], width: usize, triangle: &mut [f64]) {
    let product = |values: &[f64], a: usize, b: usize| {
        values
            .chunks_exact(width)
            .map(|row| row[a] * row[b])
            .sum::<f64>()
    };
    for column in 0..width {
        let before = product(values, column, column).sqrt();
        // Twice, since columns are almost dependent far from the origin.
        for _ in 0..2 {
            for earlier in 0..column {
                let share = product(values, earlier, column);
                triangle[earlier * width + column] += share;
                for row in values.chunks_exact_mut(width) {
                    row[column] -= share * row[earlier];
                }
            }
        }
        let after = product(values, column, column).sqrt();
        let keep = after > 1e-10 * before;
        for row in values.chunks_exact_mut(width) {
            row[column] = if keep { row[column] / after } else { 0.0 };
        }
        triangle[column * width + column] = if keep { after } else { 0.0 };
    }
}

/// Holds coarse unknowns that move nothing, such as those of held nodes. Their
/// `shape` is zero. Any other zero on the diagonal is a motion that meets no
/// resistance, and has to stay one.
fn hold_absent(matrix: &mut BlockMatrix, shape: &[f64]) {
    let size = matrix.height;
    let motions = shape.len() / (matrix.rows() * size);
    for row in 0..matrix.rows() {
        for entry in matrix.row(row) {
            if matrix.columns[entry] as usize == row {
                for axis in 0..size {
                    let at = (row * size + axis) * motions;
                    if shape[at..at + motions].iter().all(|&part| part == 0.0) {
                        matrix.values[entry * size * size + axis * (size + 1)] = 1.0;
                    }
                }
            }
        }
    }
}

fn invert_diagonal(matrix: &BlockMatrix) -> Result<Vec<f64>, Failure> {
    let size = matrix.height;
    let mut inverse = filled(matrix.rows() * size * size, 0.0)?;
    for row in 0..matrix.rows() {
        let entry = matrix
            .row(row)
            .find(|&entry| matrix.columns[entry] as usize == row)
            .ok_or(Failure::Unsuitable)?;
        let out = &mut inverse[row * size * size..(row + 1) * size * size];
        if !invert(matrix.block(entry), out, size) {
            return Err(Failure::Unsuitable);
        }
    }
    Ok(inverse)
}

/// Inverse of a positive definite block by Gauss-Jordan elimination.
fn invert(block: &[f64], out: &mut [f64], size: usize) -> bool {
    let mut work = [0.0; 36];
    work[..size * size].copy_from_slice(block);
    out.fill(0.0);
    for i in 0..size {
        out[i * size + i] = 1.0;
    }
    for k in 0..size {
        let pivot = work[k * size + k];
        if !(pivot > 0.0) {
            return false;
        }
        for j in 0..size {
            work[k * size + j] /= pivot;
            out[k * size + j] /= pivot;
        }
        for i in 0..size {
            let factor = work[i * size + k];
            if i != k && factor != 0.0 {
                for j in 0..size {
                    work[i * size + j] -= factor * work[k * size + j];
                    out[i * size + j] -= factor * out[k * size + j];
                }
            }
        }
    }
    true
}

/// Largest eigenvalue of the block-Jacobi iteration, from below, by the
/// Lanczos process that conjugate gradients carry with them.
fn largest_eigenvalue(matrix: &BlockMatrix, inverse: &[f64]) -> Result<f64, Failure> {
    const STEPS: usize = 15;
    fn precondition<const B: usize, const W: usize>(inverse: &[f64], r: &[f64], z: &mut [f64]) {
        let z = Disjoint::new(z);
        for_rows(r.len() / B, |_, rows| {
            let out = unsafe { z.slice(rows.start * B..rows.end * B) };
            for (row, out) in rows.zip(out.chunks_exact_mut(B)) {
                out.copy_from_slice(&block_times::<B>(inverse, row, &r[row * B..(row + 1) * B]));
            }
        });
    }
    let size = matrix.height;
    let length = matrix.rows() * size;
    let mut state = 0x2545_F491_4F6C_DD1Du64;
    let mut residual = filled(length, 0.0)?;
    for value in &mut residual {
        state ^= state >> 12;
        state ^= state << 25;
        state ^= state >> 27;
        *value =
            (state.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 11) as f64 / (1u64 << 53) as f64 - 0.5;
    }
    let mut improved = filled(length, 0.0)?;
    let mut direction = filled(length, 0.0)?;
    let mut image = filled(length, 0.0)?;
    let mut projected = [0.0; STEPS * STEPS];
    let mut used = 0;
    let mut energy = 0.0;
    let mut last = (0.0, 0.0);
    for step in 0..STEPS {
        with_block_size!(size, size, precondition(inverse, &residual, &mut improved));
        let next = dot(&residual, &improved);
        if !(next > 0.0) {
            break;
        }
        let share = if step == 0 { 0.0 } else { next / energy };
        energy = next;
        combine(&improved, share, &mut direction, size);
        matrix.multiply_add(&direction, 0.0, &mut image);
        let curvature = dot(&direction, &image);
        if !(curvature > 0.0) {
            return Err(Failure::Unsuitable);
        }
        let alpha = energy / curvature;
        projected[step * STEPS + step] = 1.0 / alpha;
        if step > 0 {
            let (alpha_before, _) = last;
            projected[step * STEPS + step] += share / alpha_before;
            let beside = share.sqrt() / alpha_before;
            projected[step * STEPS + step - 1] = beside;
            projected[(step - 1) * STEPS + step] = beside;
        }
        last = (alpha, share);
        for (r, q) in residual.iter_mut().zip(&image) {
            *r -= alpha * q;
        }
        used = step + 1;
    }
    if used == 0 {
        return Err(Failure::Unsuitable);
    }
    let mut small: Vec<f64> = (0..used)
        .flat_map(|i| projected[i * STEPS..i * STEPS + used].to_vec())
        .collect();
    let mut vectors = vec![0.0; used * used];
    let values = symmetric_eigen(&mut small, &mut vectors, used);
    Ok(values.into_iter().fold(0.0, f64::max))
}
