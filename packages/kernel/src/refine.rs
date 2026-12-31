//! Iterative refinement with an honest residual.

use crate::eigen::csr_apply;
use crate::factor::{CsrView, Factor};
use crate::symbolic::Symbolic;

#[derive(Clone, Copy, Debug)]
pub struct Refined {
    /// True `|b - Ax| / |b|`. NaN, like the backward error, when the numbers are
    /// not finite.
    pub relative_residual: f64,
    /// Normwise backward error `|b - Ax|_inf / (|A|_inf |x|_inf + |b|_inf)`.
    ///
    /// On slender models this reaches rounding level while the relative
    /// residual cannot, because `Kx` is a cancellation of terms far larger than
    /// the load. It is the measure that says whether the solve is finished.
    pub backward_error: f64,
    pub steps: u32,
}

/// Solves `A x = b`, refining until neither error measure improves.
pub fn solve_refined(
    symbolic: &Symbolic,
    factor: &Factor,
    matrix: CsrView,
    b: &[f64],
    x: &mut [f64],
    max_steps: u32,
) -> Refined {
    x.copy_from_slice(b);
    factor.solve(symbolic, x);
    let norm = (0..b.len())
        .map(|row| {
            matrix.values[matrix.row_offsets[row] as usize..matrix.row_offsets[row + 1] as usize]
                .iter()
                .map(|v| v.abs())
                .sum::<f64>()
        })
        .fold(0.0, largest);
    let b_max = max_abs(b);
    let b_norm = euclidean(b);
    let mut residual = vec![0.0; b.len()];
    let measure = |x: &[f64], residual: &mut [f64]| {
        csr_apply(matrix, x, residual);
        for (r, b) in residual.iter_mut().zip(b) {
            *r = b - *r;
        }
        let relative = share(euclidean(residual), b_norm);
        let backward = share(max_abs(residual), norm * max_abs(x) + b_max);
        (relative, backward)
    };
    let (mut relative, mut backward) = measure(x, &mut residual);
    let mut steps = 0;
    let mut candidate = vec![0.0; b.len()];
    while steps < max_steps && backward > f64::EPSILON && backward.is_finite() {
        let mut correction = residual.clone();
        factor.solve(symbolic, &mut correction);
        for ((c, x), d) in candidate.iter_mut().zip(x.iter()).zip(&correction) {
            *c = x + d;
        }
        let mut next = vec![0.0; b.len()];
        let (new_relative, new_backward) = measure(&candidate, &mut next);
        steps += 1;
        if !(new_backward < 0.5 * backward) && !(new_relative < 0.5 * relative) {
            if new_relative < relative {
                x.copy_from_slice(&candidate);
                relative = new_relative;
                backward = new_backward;
            }
            break;
        }
        x.copy_from_slice(&candidate);
        residual = next;
        relative = new_relative;
        backward = new_backward;
    }
    Refined {
        relative_residual: relative,
        backward_error: backward,
        steps,
    }
}

/// `part / whole`, which is 0 when both are and NaN when either is not finite:
/// a solution that cannot be measured must never look exact.
pub fn share(part: f64, whole: f64) -> f64 {
    if !part.is_finite() || !whole.is_finite() {
        f64::NAN
    } else if whole > 0.0 {
        part / whole
    } else {
        0.0
    }
}

/// Only where the plain sum of squares overflows are the values divided by the
/// largest one first, because that changes the last digits.
fn euclidean(values: &[f64]) -> f64 {
    let plain = values.iter().map(|v| v * v).sum::<f64>().sqrt();
    let most = max_abs(values);
    if plain.is_finite() || !most.is_finite() {
        return plain;
    }
    let scaled = values.iter().map(|v| (v / most) * (v / most)).sum::<f64>();
    most * scaled.sqrt()
}

pub fn max_abs(values: &[f64]) -> f64 {
    values.iter().fold(0.0, |max, v| largest(max, v.abs()))
}

/// Unlike `f64::max`, keeps a NaN from either side.
fn largest(max: f64, value: f64) -> f64 {
    if value > max || value.is_nan() {
        value
    } else {
        max
    }
}
