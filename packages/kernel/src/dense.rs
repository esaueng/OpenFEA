//! Small dense symmetric eigenproblem used by the projected Lanczos system.

/// Cyclic Jacobi. `matrix` is `n x n` and is destroyed. Returns the eigenvalues,
/// unsorted, and fills `vectors`, which must be zero, with the column
/// eigenvectors (`vectors[row * n + column]`).
pub fn symmetric_eigen(matrix: &mut [f64], vectors: &mut [f64], n: usize) -> Vec<f64> {
    for i in 0..n {
        vectors[i * n + i] = 1.0;
    }
    for _ in 0..60 {
        let mut off = 0.0;
        let mut diagonal = 0.0;
        for i in 0..n {
            diagonal += matrix[i * n + i] * matrix[i * n + i];
            for j in i + 1..n {
                off += matrix[i * n + j] * matrix[i * n + j];
            }
        }
        if off <= 1e-32 * diagonal || off == 0.0 {
            break;
        }
        for p in 0..n {
            for q in p + 1..n {
                let apq = matrix[p * n + q];
                let app = matrix[p * n + p];
                let aqq = matrix[q * n + q];
                if apq.abs() <= 1e-18 * (app.abs() * aqq.abs()).sqrt() {
                    continue;
                }
                let theta = (aqq - app) / (2.0 * apq);
                let t = theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt());
                let t = if theta == 0.0 { 1.0 } else { t };
                let c = 1.0 / (t * t + 1.0).sqrt();
                let s = t * c;
                for k in 0..n {
                    let a = matrix[p * n + k];
                    let b = matrix[q * n + k];
                    matrix[p * n + k] = c * a - s * b;
                    matrix[q * n + k] = s * a + c * b;
                }
                for k in 0..n {
                    let a = matrix[k * n + p];
                    let b = matrix[k * n + q];
                    matrix[k * n + p] = c * a - s * b;
                    matrix[k * n + q] = s * a + c * b;
                }
                for k in 0..n {
                    let a = vectors[k * n + p];
                    let b = vectors[k * n + q];
                    vectors[k * n + p] = c * a - s * b;
                    vectors[k * n + q] = s * a + c * b;
                }
            }
        }
    }
    (0..n).map(|i| matrix[i * n + i]).collect()
}
