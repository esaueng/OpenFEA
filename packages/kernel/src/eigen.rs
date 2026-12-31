//! Block Lanczos for the extreme eigenpairs of `op = A⁻¹ B`, where `A` is the
//! factored matrix.
//!
//! Two structural problems share it:
//! - vibration, `K φ = λ M φ`: `A = K + σM`, `B = M`, inner product `M`;
//! - linear buckling, `K φ = λ (-K_G) φ`: `A = K`, `B = -K_G`, inner product `K`.
//!
//! In both, `op` is self-adjoint in the stated inner product and the physically
//! interesting modes are its largest eigenvalues `θ`. Full reorthogonalization
//! keeps the basis clean, and a block of four finds repeated modes, such as the
//! bending pair of a square bar, without relying on rounding noise.

use crate::dense::symmetric_eigen;
use crate::factor::{CsrView, Factor};
use crate::host;
use crate::symbolic::{Symbolic, GROUP};

pub const BLOCK: usize = 4;

/// A vector that keeps less than this share of its norm outside the basis
/// belongs to it.
const DEGENERATE: f64 = 1e-10;

/// A symmetric operator given as a sparse matrix or a diagonal.
#[derive(Clone, Copy)]
pub enum Operator<'a> {
    Diagonal(&'a [f64]),
    Sparse(CsrView<'a>),
}

impl Operator<'_> {
    pub fn apply(&self, x: &[f64], out: &mut [f64]) {
        match self {
            Operator::Diagonal(values) => {
                for ((o, v), x) in out.iter_mut().zip(*values).zip(x) {
                    *o = v * x;
                }
            }
            Operator::Sparse(matrix) => csr_apply(*matrix, x, out),
        }
    }

    /// `|x|ᵀ |B| |x|`, which the rounding errors of `xᵀ B x` are a share of.
    fn magnitude(&self, x: &[f64]) -> f64 {
        match self {
            Operator::Diagonal(values) => values.iter().zip(x).map(|(v, x)| v.abs() * x * x).sum(),
            Operator::Sparse(matrix) => (0..x.len())
                .map(|row| {
                    let entries =
                        matrix.row_offsets[row] as usize..matrix.row_offsets[row + 1] as usize;
                    let sum: f64 = entries
                        .map(|entry| {
                            (matrix.values[entry] * x[matrix.columns[entry] as usize]).abs()
                        })
                        .sum();
                    sum * x[row].abs()
                })
                .sum(),
        }
    }

    /// As the masses of a vibration. No vector gives zero, so no eigenvalue is.
    fn is_positive_diagonal(&self) -> bool {
        matches!(self, Operator::Diagonal(values) if values.iter().all(|v| *v > 0.0))
    }
}

pub fn csr_apply(matrix: CsrView, x: &[f64], out: &mut [f64]) {
    for (row, value) in out.iter_mut().enumerate() {
        let mut sum = 0.0;
        for entry in matrix.row_offsets[row] as usize..matrix.row_offsets[row + 1] as usize {
            sum += matrix.values[entry] * x[matrix.columns[entry] as usize];
        }
        *value = sum;
    }
}

pub struct EigenResult {
    /// Eigenvalues of `op`, largest first.
    pub values: Vec<f64>,
    /// Vectors one after another, normalised in the inner product.
    pub vectors: Vec<f64>,
    /// `|op φ - θ φ| / |θ|` in the inner product, per returned pair. Infinite
    /// for a pair that may as well belong to a zero.
    pub residuals: Vec<f64>,
    pub converged: usize,
    pub basis: usize,
}

/// Why an eigensolution ended without a result.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unfinished {
    /// The host asked to stop.
    Stopped,
    OutOfMemory,
}

/// `length` zeros. The basis can outgrow the memory that was set aside for it,
/// so every array with a value per unknown is requested like this.
fn zeros(length: usize) -> Result<Vec<f64>, Unfinished> {
    let mut values = Vec::new();
    values
        .try_reserve_exact(length)
        .map_err(|_| Unfinished::OutOfMemory)?;
    values.resize(length, 0.0);
    Ok(values)
}

/// `vector` times `factor`.
fn scaled(vector: &[f64], factor: f64) -> Result<Vec<f64>, Unfinished> {
    let mut out = zeros(vector.len())?;
    for (o, v) in out.iter_mut().zip(vector) {
        *o = v * factor;
    }
    Ok(out)
}

/// Finds the `wanted` algebraically largest eigenvalues of `op`.
///
/// `b` is `B`; `inner` is the inner-product matrix. For vibration both are `M`.
pub fn block_lanczos(
    symbolic: &Symbolic,
    factor: &Factor,
    b: Operator,
    inner: Operator,
    wanted: usize,
    tolerance: f64,
    max_basis: usize,
) -> Result<EigenResult, Unfinished> {
    let n = symbolic.unknowns;
    let wanted = wanted.min(n);
    let max_basis = max_basis.clamp((wanted + BLOCK).min(n), n);
    // basis[j] and its image under the inner-product matrix, so each
    // orthogonalization is a plain dot product.
    let mut basis: Vec<Vec<f64>> = Vec::new();
    let mut images: Vec<Vec<f64>> = Vec::new();
    // projected[j][i] = <basis_i, op basis_j>
    let mut projected: Vec<Vec<f64>> = Vec::new();
    // left_out[j] = norm of what `op basis_j` has outside a full basis
    let mut left_out: Vec<f64> = Vec::new();
    let mut state = 0x2545_F491_4F6C_DD1Du64;
    let mut random = move || {
        state ^= state >> 12;
        state ^= state << 25;
        state ^= state >> 27;
        (state.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 11) as f64 / (1u64 << 53) as f64 - 0.5
    };

    // Start inside the range of op so constrained-out noise never enters.
    let mut work = zeros(n * GROUP)?;
    let mut image = zeros(n)?;
    let mut block = zeros(n * BLOCK)?;
    block.fill_with(&mut random);
    apply_op(symbolic, factor, b, &mut block, &mut image, &mut work);
    let mut fresh = append_block(
        &mut block,
        &mut basis,
        &mut images,
        max_basis,
        inner,
        &mut vec![Vec::new(); BLOCK],
        &mut [0.0; BLOCK],
        &mut image,
    )?;
    while fresh < BLOCK.min(max_basis)
        && append_start_vector(
            symbolic,
            factor,
            b,
            &mut block[..n],
            &mut basis,
            &mut images,
            inner,
            &mut image,
            &mut work,
            &mut random,
        )?
    {
        fresh += 1;
    }

    let mut theta: Vec<f64> = Vec::new();
    let mut coefficients: Vec<f64> = Vec::new();
    let mut order: Vec<usize> = Vec::new();
    let mut residuals: Vec<f64> = Vec::new();
    let mut converged = 0usize;
    let mut solved = 0usize;
    let mut next_check = 0usize;

    while fresh > 0 {
        let begin = basis.len() - fresh;
        let next = &mut block[..n * fresh];
        for (target, vector) in next.chunks_exact_mut(n).zip(&basis[begin..]) {
            target.copy_from_slice(vector);
        }
        apply_op(symbolic, factor, b, next, &mut image, &mut work);
        let mut columns: Vec<Vec<f64>> = vec![Vec::new(); fresh];
        let known = basis.len();
        let first = projected.len();
        left_out.resize(known, 0.0);
        fresh = append_block(
            next,
            &mut basis,
            &mut images,
            max_basis,
            inner,
            &mut columns,
            &mut left_out[first..],
            &mut image,
        )?;
        projected.extend(columns);
        solved = projected.len();

        // The projected problem costs O(m³), so test at geometric intervals.
        if fresh > 0 && (solved < wanted || solved < next_check) {
            continue;
        }
        next_check = solved + (solved / 6).max(BLOCK);
        if host::should_stop(converged as f64 / wanted as f64) {
            return Err(Unfinished::Stopped);
        }
        let mut matrix = zeros(solved * solved)?;
        let mut vectors = zeros(solved * solved)?;
        for (j, column) in projected.iter().enumerate() {
            for i in 0..=j.min(solved - 1) {
                // The projection is symmetric; average both computed halves.
                let mirrored = projected[i].get(j).copied().unwrap_or(column[i]);
                let value = 0.5 * (column[i] + mirrored);
                matrix[i * solved + j] = value;
                matrix[j * solved + i] = value;
            }
        }
        let values = symmetric_eigen(&mut matrix, &mut vectors, solved);
        order = (0..solved).collect();
        order.sort_by(|&x, &y| values[y].total_cmp(&values[x]));
        // What `op` takes out of the span of the vectors solved for: into the
        // block appended last, and into what a full basis had no room for.
        let coupling: Vec<f64> = projected
            .iter()
            .zip(&left_out)
            .enumerate()
            .map(|(j, (column, left_out))| {
                let into_last = if j < first { &[] } else { &column[known..] };
                into_last.iter().map(|v| v * v).sum::<f64>().sqrt() + left_out
            })
            .collect();
        residuals = order
            .iter()
            .take(wanted)
            .map(|&pair| {
                let mut sum = 0.0;
                for (j, coupling) in coupling.iter().enumerate() {
                    let term = coupling * vectors[j * solved + pair];
                    sum += term.abs();
                }
                sum / values[pair].abs().max(f64::MIN_POSITIVE)
            })
            .collect();
        theta = values;
        coefficients = vectors;
        converged = residuals.iter().take_while(|&&r| r <= tolerance).count();
        if converged >= wanted {
            break;
        }
    }

    let count = wanted.min(solved);
    let mut values = Vec::with_capacity(count);
    let mut out = zeros(n * count)?;
    for (slot, &pair) in order.iter().take(count).enumerate() {
        values.push(theta[pair]);
        let target = &mut out[slot * n..(slot + 1) * n];
        for (j, vector) in basis.iter().take(solved).enumerate() {
            let c = coefficients[j * solved + pair];
            for (t, v) in target.iter_mut().zip(vector) {
                *t += c * v;
            }
        }
    }
    residuals.truncate(count);
    // The masses of a vibration leave no zeros. Its eigenvalues are far more
    // accurate than this check can show, so all of them stay.
    if !b.is_positive_diagonal() {
        let refused = (0..converged).find(|&slot| {
            let vector = &out[slot * n..(slot + 1) * n];
            let error = &mut block[..n];
            !is_no_zero(
                symbolic,
                factor,
                b,
                inner,
                values[slot],
                vector,
                error,
                &mut image,
                &mut work,
            )
        });
        if let Some(slot) = refused {
            residuals[slot] = f64::INFINITY;
            converged = slot;
        }
    }
    Ok(EigenResult {
        values,
        vectors: out,
        residuals,
        converged,
        basis: solved,
    })
}

/// Whether `op` has an eigenvalue of the sign of `theta`, and not just a zero.
///
/// The residual of the iteration holds what leaves the basis, not the rounding
/// errors of `op` itself. They turn zeros into small eigenvalues of either
/// sign, and buckling takes every positive one for a load factor. Two things
/// have to hold, and each lets through what only the other stops:
///
/// - `φᵀ B φ` has the sign of `theta` beyond the rounding errors of the sum. It
///   needs no solve, so the condition of the matrix does not matter. Without
///   this, a zero passes when its rounding error happens to be parallel to `φ`.
/// - `|op φ - θ φ| < |θ|`, because an eigenvalue lies within that distance of
///   `theta`. Without this, a zero passes on the trace of another mode in `φ`.
///
/// Modes that are lost to the second lie far beyond the others. On random
/// matrices they were below 1e-10 of the largest eigenvalue at a condition of
/// 1e6, and below 1e-5 at 1e12.
#[allow(clippy::too_many_arguments)]
fn is_no_zero(
    symbolic: &Symbolic,
    factor: &Factor,
    b: Operator,
    inner: Operator,
    theta: f64,
    vector: &[f64],
    error: &mut [f64],
    image: &mut [f64],
    work: &mut [f64],
) -> bool {
    b.apply(vector, error);
    let rounding = (vector.len() + 8) as f64 * f64::EPSILON * b.magnitude(vector);
    if !(dot(vector, error) * theta.signum() > rounding) {
        return false;
    }
    factor.solve_many_with(symbolic, error, 1, work);
    axpy(-theta, vector, error);
    inner.apply(error, image);
    dot(error, image).max(0.0).sqrt() < theta.abs()
}

fn apply_op(
    symbolic: &Symbolic,
    factor: &Factor,
    b: Operator,
    block: &mut [f64],
    image: &mut [f64],
    work: &mut [f64],
) {
    let n = image.len();
    for vector in block.chunks_exact_mut(n) {
        b.apply(vector, image);
        vector.copy_from_slice(image);
    }
    factor.solve_many_with(symbolic, block, block.len() / n, work);
}

/// Adds one more start vector in place of a degenerate one. False when the
/// operator has nothing to offer outside the basis.
///
/// One eigenvalue far above the others leaves all start vectors parallel. The
/// iteration would then end with that one pair, or find repeated ones only
/// once. The dominant direction is therefore removed before the operator is
/// applied, which would drown everything else in it, and not only afterwards.
/// `vector` is scratch.
#[allow(clippy::too_many_arguments)]
fn append_start_vector(
    symbolic: &Symbolic,
    factor: &Factor,
    b: Operator,
    vector: &mut [f64],
    basis: &mut Vec<Vec<f64>>,
    images: &mut Vec<Vec<f64>>,
    inner: Operator,
    image: &mut [f64],
    work: &mut [f64],
    random: &mut dyn FnMut() -> f64,
) -> Result<bool, Unfinished> {
    let mut unused = vec![0.0; basis.len()];
    vector.fill_with(random);
    let (before, norm) = orthogonalize(vector, basis, images, inner, &mut unused, image);
    if !(norm > DEGENERATE * before) {
        return Ok(false);
    }
    vector.iter_mut().for_each(|v| *v /= norm);
    apply_op(symbolic, factor, b, vector, image, work);
    let (before, norm) = orthogonalize(vector, basis, images, inner, &mut unused, image);
    if !(norm > DEGENERATE * before) {
        return Ok(false);
    }
    basis.push(scaled(vector, 1.0 / norm)?);
    images.push(scaled(image, 1.0 / norm)?);
    Ok(true)
}

/// Orthonormalises each vector of `block` against the basis and appends what is
/// not degenerate, up to `limit` vectors in all. `columns[j]` receives the
/// projections, new directions included, and `left_out[j]` the norm of the rest
/// that no longer fits. `image` is scratch for one vector.
#[allow(clippy::too_many_arguments)]
fn append_block(
    block: &mut [f64],
    basis: &mut Vec<Vec<f64>>,
    images: &mut Vec<Vec<f64>>,
    limit: usize,
    inner: Operator,
    columns: &mut [Vec<f64>],
    left_out: &mut [f64],
    image: &mut [f64],
) -> Result<usize, Unfinished> {
    let known = basis.len();
    let count = columns.len();
    for (index, vector) in block.chunks_exact_mut(image.len()).enumerate() {
        let mut column = vec![0.0; known + count];
        let (before, norm) = orthogonalize(vector, basis, images, inner, &mut column, image);
        if basis.len() == limit {
            left_out[index] = norm;
        } else if norm > DEGENERATE * before {
            column[basis.len()] = norm;
            let scale = 1.0 / norm;
            basis.push(scaled(vector, scale)?);
            images.push(scaled(image, scale)?);
        }
        columns[index] = column;
    }
    Ok(basis.len() - known)
}

/// Removes the basis from `vector`, adds the projections to `column` and leaves
/// the image of the rest in `image`. Returns the norms before and after.
fn orthogonalize(
    vector: &mut [f64],
    basis: &[Vec<f64>],
    images: &[Vec<f64>],
    inner: Operator,
    column: &mut [f64],
    image: &mut [f64],
) -> (f64, f64) {
    inner.apply(vector, image);
    let before = dot(vector, image).max(0.0).sqrt();
    project_out(vector, basis, images, column);
    inner.apply(vector, image);
    (before, dot(vector, image).max(0.0).sqrt())
}

/// Twice, because once leaves rounding errors of the size of what it removed.
fn project_out(vector: &mut [f64], basis: &[Vec<f64>], images: &[Vec<f64>], column: &mut [f64]) {
    for _ in 0..2 {
        for (i, other) in images.iter().enumerate() {
            let projection = dot(vector, other);
            column[i] += projection;
            axpy(-projection, &basis[i], vector);
        }
    }
}

fn dot(a: &[f64], b: &[f64]) -> f64 {
    let mut lanes = [0.0f64; 4];
    let mut a_chunks = a.chunks_exact(4);
    let mut b_chunks = b.chunks_exact(4);
    for (x, y) in (&mut a_chunks).zip(&mut b_chunks) {
        for lane in 0..4 {
            lanes[lane] += x[lane] * y[lane];
        }
    }
    let tail: f64 = a_chunks
        .remainder()
        .iter()
        .zip(b_chunks.remainder())
        .map(|(x, y)| x * y)
        .sum();
    (lanes[0] + lanes[2]) + (lanes[1] + lanes[3]) + tail
}

fn axpy(factor: f64, x: &[f64], y: &mut [f64]) {
    for (y, x) in y.iter_mut().zip(x) {
        *y += factor * x;
    }
}
