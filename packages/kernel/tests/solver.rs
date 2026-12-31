#![allow(clippy::needless_range_loop)]

mod common;

use common::{clamped, System};
use openfea_kernel::{
    eigen::{block_lanczos, Operator},
    factor::{CsrView, Factor},
    meshgen::{bar, Mesh},
    refine::solve_refined,
};

fn lumped_mass(mesh: &Mesh, system: &System, volume: f64, density: f64) -> Vec<f64> {
    // Equal nodal mass is enough here: these tests check the eigensolver, not lumping.
    let nodes = mesh.coordinates.len() / 3;
    vec![volume * density / nodes as f64; system.free_nodes.len() * 3]
}

/// Dense LDLᵀ as an independent reference.
fn dense_solve(system: &System, b: &[f64]) -> Vec<f64> {
    let n = b.len();
    let mut a = vec![0.0; n * n];
    for row in 0..n {
        for e in system.row_offsets[row] as usize..system.row_offsets[row + 1] as usize {
            a[row * n + system.columns[e] as usize] += system.values[e];
        }
    }
    let mut x = b.to_vec();
    for k in 0..n {
        for i in k + 1..n {
            let f = a[i * n + k] / a[k * n + k];
            if f != 0.0 {
                for j in k..n {
                    a[i * n + j] -= f * a[k * n + j];
                }
                x[i] -= f * x[k];
            }
        }
    }
    for i in (0..n).rev() {
        for j in i + 1..n {
            x[i] -= a[i * n + j] * x[j];
        }
        x[i] /= a[i * n + i];
    }
    x
}

#[test]
fn matches_dense_elimination() {
    for quadratic in [false, true] {
        let mesh = bar([4.0, 2.0, 2.0], [4, 2, 2], quadratic);
        let system = clamped(&mesh, |x| x > 1e-9);
        let n = system.block_of.len();
        let b: Vec<f64> = (0..n).map(|i| ((i * 37 % 11) as f64) - 5.0).collect();
        let reference = dense_solve(&system, &b);
        let symbolic = system.analyze();
        let factor = Factor::factorize(&symbolic, system.view());
        let mut x = b.clone();
        factor.solve(&symbolic, &mut x);
        let scale = reference.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        for (a, b) in x.iter().zip(&reference) {
            assert!((a - b).abs() <= 1e-10 * scale, "{a} vs {b}");
        }
        assert_eq!(factor.info.negative_pivots, 0);
        assert_eq!(factor.info.perturbed_pivots, 0);

        // Every multi-RHS remainder path returns the single-RHS answer.
        for count in 1..=6 {
            let mut many: Vec<f64> = (0..count)
                .flat_map(|c| b.iter().map(move |v| v * (c + 1) as f64))
                .collect();
            factor.solve_many(&symbolic, &mut many, count);
            for c in 0..count {
                for i in 0..n {
                    let expected = reference[i] * (c + 1) as f64;
                    assert!((many[c * n + i] - expected).abs() <= 1e-9 * scale * (c + 1) as f64);
                }
            }
        }
    }
}

#[test]
fn slender_bar_is_backward_stable_and_matches_beam_theory() {
    let mesh = bar([1000.0, 20.0, 20.0], [50, 2, 2], true);
    let system = clamped(&mesh, |x| x > 1e-9);
    let symbolic = system.analyze();
    let factor = Factor::factorize(&symbolic, system.view());
    let tip: Vec<usize> = (0..system.free_nodes.len())
        .filter(|&i| mesh.coordinates[system.free_nodes[i] * 3] > 999.999)
        .collect();
    let mut b = vec![0.0; system.block_of.len()];
    for &i in &tip {
        b[i * 3 + 2] = -100.0 / tip.len() as f64;
    }
    let mut x = vec![0.0; b.len()];
    let refined = solve_refined(&symbolic, &factor, system.view(), &b, &mut x, 3);
    assert!(refined.backward_error < 1e-15, "{refined:?}");
    let deflection = -tip.iter().map(|&i| x[i * 3 + 2]).sum::<f64>() / tip.len() as f64;
    let inertia = 20f64.powi(4) / 12.0;
    let shear = 100.0 * 1000.0 / (5.0 / 6.0 * 400.0 * 200e3 / 2.6);
    let theory = 100.0 * 1000f64.powi(3) / (3.0 * 200e3 * inertia) + shear;
    assert!(
        (deflection / theory - 1.0).abs() < 0.01,
        "{deflection} vs {theory}"
    );
}

#[test]
fn unconstrained_body_is_reported_as_singular() {
    let mesh = bar([4.0, 2.0, 2.0], [4, 2, 2], false);
    let system = clamped(&mesh, |_| true);
    let symbolic = system.analyze();
    let factor = Factor::factorize(&symbolic, system.view());
    assert!(factor.info.min_pivot_ratio < 1e-12, "{:?}", factor.info);
}

#[test]
fn inertia_counts_eigenvalues_below_a_shift() {
    let mesh = bar([10.0, 1.0, 1.0], [10, 1, 1], true);
    let system = clamped(&mesh, |x| x > 1e-9);
    let mass = lumped_mass(&mesh, &system, 10.0, 7.85e-9);
    let symbolic = system.analyze();
    let factor = Factor::factorize(&symbolic, system.view());
    let result = block_lanczos(
        &symbolic,
        &factor,
        Operator::Diagonal(&mass),
        Operator::Diagonal(&mass),
        6,
        1e-9,
        60,
    )
    .expect("finished");
    assert_eq!(result.converged, 6, "{:?}", result.residuals);
    let lambda: Vec<f64> = result.values.iter().map(|t| 1.0 / t).collect();
    assert!(lambda.windows(2).all(|w| w[0] <= w[1] * (1.0 + 1e-12)));
    for count in [0usize, 2, 4, 6] {
        // Shift between consecutive distinct eigenvalues.
        let shift = if count == 0 {
            0.5 * lambda[0]
        } else {
            lambda[count - 1] * 1.0001
        };
        let mut shifted = system.values.clone();
        for row in 0..mass.len() {
            for e in system.row_offsets[row] as usize..system.row_offsets[row + 1] as usize {
                if system.columns[e] as usize == row {
                    shifted[e] -= shift * mass[row];
                }
            }
        }
        let view = CsrView {
            values: &shifted,
            ..system.view()
        };
        let count_below = lambda.iter().filter(|&&l| l < shift).count();
        assert_eq!(
            Factor::factorize(&symbolic, view).info.negative_pivots as usize,
            count_below
        );
    }
    // Eigenpairs satisfy K φ = λ M φ and are M-orthonormal.
    let n = mass.len();
    for i in 0..6 {
        let phi = &result.vectors[i * n..(i + 1) * n];
        let mut k_phi = vec![0.0; n];
        Operator::Sparse(system.view()).apply(phi, &mut k_phi);
        let error: f64 = (0..n)
            .map(|r| (k_phi[r] - lambda[i] * mass[r] * phi[r]).powi(2))
            .sum::<f64>()
            .sqrt();
        let scale: f64 = (0..n).map(|r| k_phi[r].powi(2)).sum::<f64>().sqrt();
        assert!(error < 1e-6 * scale, "mode {i}: {error} / {scale}");
        for j in 0..=i {
            let other = &result.vectors[j * n..(j + 1) * n];
            let product: f64 = (0..n).map(|r| phi[r] * mass[r] * other[r]).sum();
            let expected = if i == j { 1.0 } else { 0.0 };
            assert!((product - expected).abs() < 1e-10);
        }
    }
}
