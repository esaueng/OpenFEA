//! Iterative refinement with an honest residual.

use crate::eigen::csr_apply;
use crate::factor::{CsrView, Factor};
use crate::symbolic::Symbolic;

#[derive(Clone, Copy, Debug)]
pub struct Refined {
    /// True `|b - Ax| / |b|`.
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
        .fold(0.0, f64::max);
    let b_max = max_abs(b);
    let b_norm = b.iter().map(|v| v * v).sum::<f64>().sqrt();
    let mut residual = vec![0.0; b.len()];
    let measure = |x: &[f64], residual: &mut [f64]| {
        csr_apply(matrix, x, residual);
        for (r, b) in residual.iter_mut().zip(b) {
            *r = b - *r;
        }
        let relative = if b_norm > 0.0 {
            residual.iter().map(|v| v * v).sum::<f64>().sqrt() / b_norm
        } else {
            0.0
        };
        let scale = norm * max_abs(x) + b_max;
        let backward = if scale > 0.0 {
            max_abs(residual) / scale
        } else {
            0.0
        };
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

fn max_abs(values: &[f64]) -> f64 {
    values.iter().fold(0.0, |max, v| f64::max(max, v.abs()))
}
