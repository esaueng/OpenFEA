mod common;

use common::{clamped, reduce};
use openfea_kernel::{
    assembly::{
        add_thermal_load, assemble_geometric, assemble_stiffness, assemble_tangent,
        quadrature_points, update_plastic_strain, Csr, ElementBlock, Fields,
    },
    eigen::{block_lanczos, csr_apply, Operator},
    elements::isotropic,
    factor::{CsrView, Factor},
    meshgen::{bar, Mesh},
    plasticity::{Hardening, PlasticPoint},
};

fn block(mesh: &Mesh, expansion: f64) -> ElementBlock<'_> {
    ElementBlock {
        nodes_per_element: mesh.nodes_per_element,
        connectivity: &mesh.connectivity,
        material: isotropic(200e3, 0.3),
        expansion,
        hardening: None,
    }
}

fn cold(displacement: &[f64]) -> Fields<'_> {
    Fields {
        displacement,
        temperature_change: None,
    }
}

#[test]
fn plastic_tangent_is_the_derivative_of_the_internal_force() {
    let mesh = bar([10.0, 3.0, 2.0], [2, 1, 1], true);
    let curve = Hardening(vec![[0.0, 250.0], [0.1, 400.0]]);
    let mut yielding = block(&mesh, 1.2e-5);
    yielding.hardening = Some(&curve);
    let blocks = [yielding];
    let unknowns = mesh.coordinates.len();
    let temperature: Vec<f64> = (0..unknowns / 3).map(|node| (node % 7) as f64).collect();
    let elastic = assemble_stiffness(&mesh.coordinates, &blocks).unwrap();
    let start = vec![PlasticPoint::default(); quadrature_points(&blocks)];
    // Internal force: K u less what the plastic strain relieves.
    let internal = |displacement: &[f64]| {
        let fields = Fields {
            displacement,
            temperature_change: Some(&temperature),
        };
        let mut end = start.clone();
        let mut relieved = vec![0.0; unknowns];
        update_plastic_strain(
            &mesh.coordinates,
            &blocks,
            fields,
            &start,
            &mut end,
            &mut relieved,
        )
        .unwrap();
        assert!(end.iter().any(|point| point.equivalent > 0.0));
        let mut force = vec![0.0; unknowns];
        csr_apply(view(&elastic), displacement, &mut force);
        for (force, relieved) in force.iter_mut().zip(&relieved) {
            *force -= relieved;
        }
        force
    };
    let shape = |at: usize| ((at * 7919) % 101) as f64 / 101.0 - 0.5;
    let displacement: Vec<f64> = (0..unknowns)
        .map(|at| 0.004 * mesh.coordinates[at] + 0.002 * shape(at))
        .collect();
    let direction: Vec<f64> = (0..unknowns).map(|at| shape(at + 13)).collect();
    let moved = |step: f64| -> Vec<f64> {
        let ahead = displacement.iter().zip(&direction);
        internal(&ahead.map(|(u, d)| u + step * d).collect::<Vec<_>>())
    };
    let step = 1e-7;
    let (ahead, behind) = (moved(step), moved(-step));
    let fields = Fields {
        displacement: &displacement,
        temperature_change: Some(&temperature),
    };
    let tangent = assemble_tangent(&mesh.coordinates, &blocks, Some((fields, &start))).unwrap();
    assert_eq!(tangent.columns, elastic.columns);
    let mut predicted = vec![0.0; unknowns];
    csr_apply(view(&tangent), &direction, &mut predicted);
    let scale = predicted.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    for at in 0..unknowns {
        let slope = (ahead[at] - behind[at]) / (2.0 * step);
        assert!((slope - predicted[at]).abs() < 1e-5 * scale);
    }
}

fn view(matrix: &Csr) -> CsrView<'_> {
    CsrView {
        row_offsets: &matrix.row_offsets,
        columns: &matrix.columns,
        values: &matrix.values,
    }
}

#[test]
fn free_thermal_expansion_is_in_equilibrium() {
    for quadratic in [false, true] {
        let mesh = bar([10.0, 3.0, 2.0], [4, 2, 2], quadratic);
        let blocks = [block(&mesh, 1.2e-5)];
        let nodes = mesh.coordinates.len() / 3;
        // A linear temperature field strains a free body without stress.
        let temperature: Vec<f64> = vec![50.0; nodes];
        let displacement: Vec<f64> = mesh.coordinates.iter().map(|x| x * 1.2e-5 * 50.0).collect();
        let mut load = vec![0.0; nodes * 3];
        add_thermal_load(&mesh.coordinates, &blocks, &temperature, &mut load).unwrap();
        let k = assemble_stiffness(&mesh.coordinates, &blocks).unwrap();
        let mut internal = vec![0.0; nodes * 3];
        csr_apply(view(&k), &displacement, &mut internal);
        let scale = load.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        assert!(scale > 1.0);
        for (a, b) in internal.iter().zip(&load) {
            assert!((a - b).abs() < 1e-10 * scale);
        }
        // Stress-free state has no geometric stiffness.
        let g = assemble_geometric(
            &mesh.coordinates,
            &blocks,
            Fields {
                displacement: &displacement,
                temperature_change: Some(&temperature),
            },
        )
        .unwrap();
        let hot = assemble_geometric(&mesh.coordinates, &blocks, cold(&displacement)).unwrap();
        let size = |v: &[f64]| v.iter().fold(0.0f64, |m, v| m.max(v.abs()));
        assert!(size(&g.values) < 1e-10 * size(&hot.values));
    }
}

#[test]
fn cantilever_column_buckles_at_the_euler_load() {
    let (length, side) = (100.0, 4.0);
    let mesh = bar([length, side, side], [25, 2, 2], true);
    let system = clamped(&mesh, |x| x > 1e-9);
    let symbolic = system.analyze();
    let factor = Factor::factorize(&symbolic, system.view());
    // Unit compression through consistent end traction.
    let total = 1000.0;
    let mut full_load = vec![0.0; mesh.coordinates.len()];
    let traction = total / (side * side);
    for element in mesh.connectivity.chunks_exact(10) {
        for face in [
            [0, 1, 2, 4, 5, 6],
            [0, 1, 3, 4, 8, 7],
            [1, 2, 3, 5, 9, 8],
            [0, 2, 3, 6, 9, 7],
        ] {
            let n = face.map(|i| element[i] as usize);
            if n[..3]
                .iter()
                .all(|&i| mesh.coordinates[i * 3] > length - 1e-9)
            {
                let p = |i: usize| {
                    [
                        mesh.coordinates[n[i] * 3 + 1],
                        mesh.coordinates[n[i] * 3 + 2],
                    ]
                };
                let (a, b, c) = (p(0), p(1), p(2));
                let area =
                    0.5 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs();
                // Consistent Tri6 load of a constant traction sits on the mid-sides.
                for &middle in &n[3..] {
                    full_load[middle * 3] -= traction * area / 3.0;
                }
            }
        }
    }
    let mut u: Vec<f64> = system
        .free_nodes
        .iter()
        .flat_map(|&node| (0..3).map(move |a| (node, a)))
        .map(|(node, a)| full_load[node * 3 + a])
        .collect();
    factor.solve(&symbolic, &mut u);
    let mut full = vec![0.0; mesh.coordinates.len()];
    for (index, &node) in system.free_nodes.iter().enumerate() {
        full[node * 3..node * 3 + 3].copy_from_slice(&u[index * 3..index * 3 + 3]);
    }
    let kg = assemble_geometric(&mesh.coordinates, &[block(&mesh, 0.0)], cold(&full)).unwrap();
    let (row_offsets, columns, mut values) = reduce(&kg, &system.free_nodes);
    for v in &mut values {
        *v = -*v;
    }
    let minus_kg = CsrView {
        row_offsets: &row_offsets,
        columns: &columns,
        values: &values,
    };
    let result = block_lanczos(
        &symbolic,
        &factor,
        Operator::Sparse(minus_kg),
        Operator::Sparse(system.view()),
        2,
        1e-9,
        120,
    )
    .expect("finished");
    assert_eq!(result.converged, 2, "{:?}", result.residuals);
    let inertia = side.powi(4) / 12.0;
    let euler = std::f64::consts::PI.powi(2) * 200e3 * inertia / (4.0 * length * length);
    for theta in &result.values {
        let critical = total / theta;
        // Shear flexibility lowers the solid result slightly below Euler.
        assert!(
            (critical / euler - 1.0).abs() < 0.01,
            "{critical} vs {euler}"
        );
    }
    // Both bending planes of a square column buckle together.
    assert!((result.values[0] / result.values[1] - 1.0).abs() < 1e-3);
}

#[test]
fn inverted_element_is_located() {
    let mut mesh = bar([2.0, 1.0, 1.0], [2, 1, 1], false);
    mesh.connectivity.swap(7 * 4, 7 * 4 + 1);
    let error = assemble_stiffness(&mesh.coordinates, &[block(&mesh, 0.0)])
        .err()
        .unwrap();
    assert_eq!(error.0, 7);
}
