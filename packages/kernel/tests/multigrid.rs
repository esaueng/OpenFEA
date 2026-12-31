#![allow(clippy::needless_range_loop)]

mod common;

use common::{held_system, HeldSystem};
use openfea_kernel::{
    blocks::BlockMatrix,
    elements::isotropic,
    factor::{CsrView, Factor},
    meshgen::bar,
    multigrid::{Failure, Finest, Multigrid, Nodes, Solved},
    refine::solve_refined,
};

const TOLERANCE: f64 = 1e-10;

fn solve(system: &HeldSystem, b: &[f64]) -> (Vec<f64>, Solved) {
    let finest = Finest::new(system.view(), system.nodes()).expect("nodes");
    let mut multigrid = Multigrid::new(finest).expect("levels");
    let mut x = vec![0.0; b.len()];
    let solved = multigrid
        .solve(b, &mut x, TOLERANCE, 500)
        .expect("a solution");
    (x, solved)
}

fn direct(system: &HeldSystem, b: &[f64]) -> Vec<f64> {
    let symbolic = system.analyze();
    let factor = Factor::factorize(&symbolic, system.view());
    let mut x = vec![0.0; b.len()];
    solve_refined(&symbolic, &factor, system.view(), b, &mut x, 3);
    x
}

fn difference(x: &[f64], y: &[f64]) -> f64 {
    let most = y.iter().fold(0.0f64, |most, v| most.max(v.abs()));
    x.iter()
        .zip(y)
        .fold(0.0f64, |worst, (x, y)| worst.max((x - y).abs()))
        / most
}

/// A block, a slender bar, a thin plate and a nearly incompressible block, each
/// with a transverse load at the free end.
#[test]
fn agrees_with_the_factorization() {
    let steel = isotropic(200e3, 0.3);
    let rubber = isotropic(5.0, 0.49);
    for (size, cells, quadratic, material, most_iterations, accuracy) in [
        ([200.0, 100.0, 100.0], [10, 5, 5], true, steel, 25, 1e-11),
        ([200.0, 100.0, 100.0], [24, 12, 12], false, steel, 25, 1e-11),
        ([1000.0, 20.0, 20.0], [60, 2, 2], true, steel, 40, 1e-7),
        ([200.0, 200.0, 4.0], [20, 20, 1], true, steel, 80, 1e-9),
        ([200.0, 100.0, 100.0], [10, 5, 5], true, rubber, 90, 1e-10),
    ] {
        let mesh = bar(size, cells, quadratic);
        let system = held_system(&mesh, material, |point, _| point[0] < 1e-9);
        let b = system.load(|point, axis| {
            if axis == 2 && point[0] > size[0] - 1e-6 {
                1.0
            } else {
                0.0
            }
        });
        let (x, solved) = solve(&system, &b);
        assert!(solved.converged, "{size:?}: {solved:?}");
        assert!(solved.iterations <= most_iterations, "{size:?}: {solved:?}");
        assert!(solved.backward_error < 1e-14, "{size:?}: {solved:?}");
        let off = difference(&x, &direct(&system, &b));
        assert!(off < accuracy, "{size:?}: off by {off:e}");
    }
}

/// What makes it pay: eight times the unknowns take about as many iterations.
#[test]
fn iterations_do_not_grow_with_the_mesh() {
    let iterations = [6, 12].map(|n| {
        let mesh = bar([200.0, 100.0, 100.0], [2 * n, n, n], true);
        let system = held_system(&mesh, isotropic(200e3, 0.3), |p, _| p[0] < 1e-9);
        let b = system.load(|_, axis| if axis == 2 { 1.0 } else { 0.1 });
        let (_, solved) = solve(&system, &b);
        assert!(solved.converged);
        solved.iterations
    });
    assert!(iterations[1] <= iterations[0] + 3, "{iterations:?}");
}

/// Symmetry planes and sliding supports hold some directions of a node only.
#[test]
fn nodes_may_be_held_in_part() {
    let mesh = bar([100.0, 100.0, 100.0], [6, 6, 6], true);
    let system = held_system(&mesh, isotropic(200e3, 0.3), |point, axis| {
        point[axis] < 1e-9
    });
    let b = system.load(|point, axis| {
        if axis == 0 && point[0] > 100.0 - 1e-6 {
            1.0
        } else {
            0.0
        }
    });
    let (x, solved) = solve(&system, &b);
    assert!(solved.converged && solved.iterations <= 25, "{solved:?}");
    assert!(difference(&x, &direct(&system, &b)) < 1e-11);
}

#[test]
fn joins_materials_of_very_different_stiffness() {
    let mesh = bar([200.0, 100.0, 100.0], [12, 6, 6], true);
    let half = mesh.connectivity.len() / 20 * 10;
    let blocks = [
        (&mesh.connectivity[..half], isotropic(200e3, 0.3)),
        (&mesh.connectivity[half..], isotropic(20.0, 0.45)),
    ];
    let system = HeldSystem::new(&mesh, &blocks, |point, _| point[0] < 1e-9);
    let b = system.load(|_, axis| if axis == 2 { 1.0 } else { 0.0 });
    let (x, solved) = solve(&system, &b);
    assert!(solved.converged && solved.iterations <= 80, "{solved:?}");
    assert!(difference(&x, &direct(&system, &b)) < 1e-7);
}

/// A seven-point heat equation, with one unknown per node.
#[test]
fn solves_for_a_temperature() {
    let n = 24usize;
    let count = n * n * n;
    let (mut row_offsets, mut columns, mut values) = (vec![0u32], Vec::new(), Vec::new());
    let mut coordinates = Vec::new();
    for k in 0..n {
        for j in 0..n {
            for i in 0..n {
                coordinates.extend([i as f64, j as f64, k as f64]);
                let row = (k * n + j) * n + i;
                columns.push(row as u32);
                values.push(if i == 0 { 6.5 } else { 6.0 });
                for (at, stride) in [(i, 1), (j, n), (k, n * n)] {
                    let diagonal = row_offsets[row] as usize;
                    if at > 0 {
                        columns.push((row - stride) as u32);
                        values.push(-1.0);
                    } else {
                        values[diagonal] -= 1.0;
                    }
                    if at + 1 < n {
                        columns.push((row + stride) as u32);
                        values.push(-1.0);
                    } else {
                        values[diagonal] -= 1.0;
                    }
                }
                row_offsets.push(columns.len() as u32);
            }
        }
    }
    let matrix = CsrView {
        row_offsets: &row_offsets,
        columns: &columns,
        values: &values,
    };
    let unknowns: Vec<u32> = (0..count as u32).collect();
    let ends = vec![u32::MAX; 2 * count];
    let nodes = Nodes {
        fields: 1,
        unknowns: &unknowns,
        coordinates: &coordinates,
        ends: &ends,
    };
    let mut multigrid = Multigrid::new(Finest::new(matrix, nodes).unwrap()).unwrap();
    let expected: Vec<f64> = (0..count).map(|i| 20.0 + (i % 17) as f64).collect();
    let b: Vec<f64> = (0..count)
        .map(|row| {
            (row_offsets[row] as usize..row_offsets[row + 1] as usize)
                .map(|entry| values[entry] * expected[columns[entry] as usize])
                .sum()
        })
        .collect();
    let mut x = vec![0.0; count];
    let solved = multigrid.solve(&b, &mut x, TOLERANCE, 100).unwrap();
    assert!(solved.converged && solved.iterations <= 25, "{solved:?}");
    assert!(difference(&x, &expected) < 1e-8);
}

#[test]
fn a_free_body_shows_in_the_coarsest_pivots() {
    let mesh = bar([200.0, 100.0, 100.0], [10, 5, 5], true);
    let ratio = |held: bool| {
        let system = held_system(&mesh, isotropic(200e3, 0.3), |point, _| {
            held && point[0] < 1e-9
        });
        Multigrid::new(Finest::new(system.view(), system.nodes()).unwrap())
            .unwrap()
            .min_pivot_ratio()
    };
    assert!(ratio(true) > 1e-3);
    assert!(ratio(false) < 1e-12, "{:e}", ratio(false));
}

/// Rods along a line, one unknown per node: each `(length, held)` is a chain of
/// springs of stiffness one, and a held one has a spring to the ground at every
/// node. `extra` adds unknowns of their own with that stiffness.
struct Line {
    row_offsets: Vec<u32>,
    columns: Vec<u32>,
    values: Vec<f64>,
    unknowns: Vec<u32>,
    coordinates: Vec<f64>,
    ends: Vec<u32>,
}

impl Line {
    fn new(rods: &[(usize, bool)], extra: &[f64]) -> Line {
        let (mut row_offsets, mut columns, mut values) = (vec![0u32], Vec::new(), Vec::new());
        for &(length, held) in rods {
            let first = row_offsets.len() - 1;
            for row in first..first + length {
                let beside = [
                    row.checked_sub(1).filter(|&at| at >= first),
                    Some(row + 1).filter(|&at| at < first + length),
                ];
                columns.push(row as u32);
                values.push(beside.iter().flatten().count() as f64 + held as u32 as f64);
                for at in beside.into_iter().flatten() {
                    columns.push(at as u32);
                    values.push(-1.0);
                }
                row_offsets.push(columns.len() as u32);
            }
        }
        for &stiffness in extra {
            if stiffness != 0.0 {
                columns.push(row_offsets.len() as u32 - 1);
                values.push(stiffness);
            }
            row_offsets.push(columns.len() as u32);
        }
        let count = row_offsets.len() - 1;
        Line {
            row_offsets,
            columns,
            values,
            unknowns: (0..count as u32).collect(),
            coordinates: (0..count).flat_map(|i| [i as f64, 0.0, 0.0]).collect(),
            ends: vec![u32::MAX; 2 * count],
        }
    }

    fn multigrid(&self) -> Result<Multigrid, Failure> {
        let matrix = CsrView {
            row_offsets: &self.row_offsets,
            columns: &self.columns,
            values: &self.values,
        };
        let nodes = Nodes {
            fields: 1,
            unknowns: &self.unknowns,
            coordinates: &self.coordinates,
            ends: &self.ends,
        };
        Multigrid::new(Finest::new(matrix, nodes)?)
    }

    /// Solves for `load` on the first unknown and `beside` on the last.
    fn solve(&self, load: f64, beside: f64) -> (Vec<f64>, Solved) {
        let mut b = vec![0.0; self.unknowns.len()];
        b[0] = load;
        *b.last_mut().unwrap() += beside;
        let mut x = vec![0.0; b.len()];
        let mut multigrid = self.multigrid().expect("levels");
        let solved = multigrid
            .solve(&b, &mut x, TOLERANCE, 300)
            .expect("a solution");
        (x, solved)
    }
}

/// Displacement `at` nodes from the loaded end of a held rod: each is
/// `(3 - sqrt 5) / 2` of the one before.
fn decay(at: i32) -> f64 {
    let share = (3.0 - 5.0f64.sqrt()) / 2.0;
    share.powi(at) / (2.0 - share)
}

#[test]
fn a_very_stiff_part_does_not_hide_errors_elsewhere() {
    // The stiff unknown at rest, and moving more than the rod.
    for (stiffness, load) in [(1e14, 0.0), (1e14, 1e14), (1e8, 1e10)] {
        let line = Line::new(&[(5000, true)], &[stiffness]);
        let (x, solved) = line.solve(1.0, load);
        for at in 0..20 {
            let off = (x[at] - decay(at as i32)).abs() / decay(0);
            assert!(off < 1e-8, "{load:e}: {off:e} at {at}");
        }
        assert!(solved.converged, "{load:e}: {solved:?}");
    }
}

#[test]
fn the_size_of_the_load_does_not_matter() {
    let line = Line::new(&[(5000, true)], &[]);
    let (expected, _) = line.solve(1.0, 0.0);
    for load in [1e-290, 1e-180, 1e-20, 1e20, 1e180, 1e300] {
        let (x, solved) = line.solve(load, 0.0);
        assert!(solved.converged, "{load:e}: {solved:?}");
        assert!(solved.relative_residual <= TOLERANCE && solved.relative_residual > 0.0);
        for (x, expected) in x.iter().zip(&expected).take(20) {
            assert!((x / load / expected - 1.0).abs() < 1e-8, "{load:e}");
        }
    }
}

#[test]
fn a_solution_that_cannot_be_stored_is_none() {
    let line = Line::new(&[(5000, true)], &[0.25]);
    let (x, solved) = line.solve(1e308, 1e308);
    assert!(x.last().unwrap().is_infinite());
    assert!(!solved.converged && solved.relative_residual.is_nan());

    let mut line = Line::new(&[(5000, true)], &[]);
    for value in &mut line.values {
        *value *= 1e145;
    }
    let (x, solved) = line.solve(1e-180, 0.0);
    assert!(x.iter().all(|&x| x == 0.0));
    assert!(!solved.converged && solved.relative_residual.is_nan());

    // Only some of the numbers vanish: the largest one is stored exactly.
    let smallest = f64::from_bits(1);
    let line = Line::new(&[(5000, true)], &[1.0, 2.0]);
    let mut b = vec![0.0; 5002];
    b[5000..].fill(smallest);
    let mut x = vec![0.0; b.len()];
    let solved = line
        .multigrid()
        .unwrap()
        .solve(&b, &mut x, TOLERANCE, 300)
        .unwrap();
    assert_eq!(x[5000..], [smallest, 0.0]);
    assert!(!solved.converged && solved.relative_residual.is_nan());
}

/// The first step is exact where the loaded unknown is on its own.
#[test]
fn an_exact_step_ends_the_solve() {
    let line = Line::new(&[(5000, true)], &[1.0]);
    let (x, solved) = line.solve(0.0, 1.0);
    assert!(solved.converged && solved.iterations <= 2, "{solved:?}");
    assert_eq!(*x.last().unwrap(), 1.0);
    assert_eq!(solved.relative_residual, 0.0);
    // Also where no second one is allowed.
    let mut b = vec![0.0; x.len()];
    b[5000] = 1.0;
    let mut again = vec![0.0; x.len()];
    let solved = line
        .multigrid()
        .unwrap()
        .solve(&b, &mut again, TOLERANCE, 1)
        .unwrap();
    assert!(solved.converged && again == x, "{solved:?}");
}

/// Next to a load of one, what is left on a very soft rod under a tiny load
/// becomes zero when it is squared.
#[test]
fn a_residual_too_small_to_square_is_not_zero() {
    for power in [-275, -350] {
        let soft = 2.0f64.powi(power);
        let mut line = Line::new(&[(5000, true)], &[1.0 / (soft * soft)]);
        for value in &mut line.values {
            *value *= soft;
        }
        let mut b = vec![0.0; 5001];
        (b[0], b[5000]) = (soft * soft, 1.0);
        for most in 1..=20 {
            let mut x = vec![0.0; b.len()];
            let mut multigrid = line.multigrid().unwrap();
            let converged = multigrid
                .solve(&b, &mut x, TOLERANCE, most)
                .is_ok_and(|solved| solved.converged);
            let off = (x[0] / soft - decay(0)).abs() / decay(0);
            assert!(!converged || off < 1e-7, "{power}: {off:e} after {most}");
        }
    }
}

#[test]
fn an_unknown_that_nothing_holds_is_refused() {
    // One without a single entry in its row.
    let line = Line::new(&[(5000, true)], &[0.0]);
    assert_eq!(line.multigrid().err(), Some(Failure::Unsuitable));
    // A free rod: the short one becomes a single coarse unknown without any
    // stiffness, the long one leaves rounding.
    for length in [2, 4096] {
        let line = Line::new(&[(5000, true), (length, false)], &[]);
        let ratio = line
            .multigrid()
            .map(|multigrid| multigrid.min_pivot_ratio());
        assert!(
            matches!(ratio, Err(Failure::Unsuitable)) || ratio.is_ok_and(|ratio| ratio < 1e-12),
            "{length}: {ratio:?}"
        );
    }
}

/// A steel block on a soft footing moves as a whole, which leaves a rounding
/// error in its own rows far above the tolerance. The footing has none, so it
/// has to be exact all the same.
#[test]
fn rounding_in_a_stiff_part_does_not_excuse_a_soft_one() {
    let mesh = bar([200.0, 100.0, 100.0], [12, 6, 6], true);
    let (footing, block): (Vec<&[u32]>, Vec<&[u32]>) =
        mesh.connectivity.chunks_exact(10).partition(|element| {
            let x = |node: u32| mesh.coordinates[node as usize * 3];
            element[..4].iter().map(|&node| x(node)).sum::<f64>() < 4.0 * 100.0
        });
    let (footing, block) = (footing.concat(), block.concat());
    let blocks = [
        (&footing[..], isotropic(0.02, 0.3)),
        (&block[..], isotropic(200e3, 0.3)),
    ];
    let system = HeldSystem::new(&mesh, &blocks, |point, _| point[0] < 1e-9);
    let b = system.load(|point, axis| {
        if axis == 2 && point[0] > 200.0 - 1e-6 {
            1.0
        } else {
            0.0
        }
    });
    let (x, solved) = solve(&system, &b);
    assert!(solved.converged, "{solved:?}");
    assert!(solved.relative_residual > 1e4 * TOLERANCE, "{solved:?}");
    let matrix = system.view();
    let mut worst = 0.0f64;
    for (row, load) in b.iter().enumerate() {
        let (mut residual, mut size) = (*load, load.abs());
        for entry in matrix.row_offsets[row] as usize..matrix.row_offsets[row + 1] as usize {
            let part = matrix.values[entry] * x[matrix.columns[entry] as usize];
            residual -= part;
            size += part.abs();
        }
        worst = worst.max(residual.abs() - 1e-14 * size);
    }
    assert!(worst < TOLERANCE, "{worst:e}");
}

#[test]
fn stops_at_the_iteration_limit_without_claiming_success() {
    let mesh = bar([200.0, 100.0, 100.0], [10, 5, 5], true);
    let system = held_system(&mesh, isotropic(200e3, 0.3), |p, _| p[0] < 1e-9);
    let b = system.load(|_, axis| if axis == 2 { 1.0 } else { 0.0 });
    let finest = Finest::new(system.view(), system.nodes()).unwrap();
    let mut multigrid = Multigrid::new(finest).unwrap();
    let mut x = vec![0.0; b.len()];
    let solved = multigrid.solve(&b, &mut x, TOLERANCE, 3).unwrap();
    assert_eq!(solved.iterations, 3);
    assert!(!solved.converged && solved.relative_residual > TOLERANCE);
    // No load, no displacement.
    let zero = vec![0.0; b.len()];
    let solved = multigrid.solve(&zero, &mut x, TOLERANCE, 3).unwrap();
    assert!(solved.converged && solved.iterations == 0 && x == zero);
}

#[test]
fn refuses_what_it_cannot_solve() {
    let mesh = bar([200.0, 100.0, 100.0], [10, 5, 5], true);
    let mut system = held_system(&mesh, isotropic(200e3, 0.3), |p, _| p[0] < 1e-9);
    let nodes = system.nodes();
    let refused = |nodes: Nodes| Finest::new(system.view(), nodes).err();
    let mut twice = system.unknowns.clone();
    twice[1] = twice[0];
    let mut outside = system.unknowns.clone();
    outside[0] = u32::MAX;
    let mut chained = system.ends.clone();
    let middle = (0..chained.len() / 2)
        .find(|&node| chained[2 * node] != u32::MAX)
        .unwrap();
    let corner = chained[2 * middle] as usize;
    chained[2 * corner..2 * corner + 2].copy_from_slice(&[0, 1]);
    for malformed in [
        Nodes {
            unknowns: &twice,
            ..nodes
        },
        Nodes {
            unknowns: &outside,
            ..nodes
        },
        Nodes {
            ends: &chained,
            ..nodes
        },
        Nodes {
            unknowns: &system.unknowns[1..],
            ..nodes
        },
        Nodes { fields: 2, ..nodes },
        Nodes { fields: 0, ..nodes },
    ] {
        assert_eq!(refused(malformed), Some(Failure::Malformed));
    }

    // Not positive definite.
    for value in &mut system.values {
        *value = -*value;
    }
    let finest = Finest::new(system.view(), system.nodes()).unwrap();
    assert_eq!(Multigrid::new(finest).err(), Some(Failure::Unsuitable));

    // The factorization is faster than any iteration here.
    let small = bar([2.0, 1.0, 1.0], [2, 1, 1], true);
    let system = held_system(&small, isotropic(200e3, 0.3), |p, _| p[0] < 1e-9);
    let finest = Finest::new(system.view(), system.nodes()).unwrap();
    assert_eq!(Multigrid::new(finest).err(), Some(Failure::Unsuitable));
}

/// `(AB)ᵀ` by blocks against sums of products.
#[test]
fn block_products_match_dense_ones() {
    let mut state = 7u64;
    let mut random = move |below: u64| {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (state >> 33) % below
    };
    let mut sparse = |rows: usize, columns: usize, height: usize, width: usize| {
        let mut matrix = BlockMatrix {
            height,
            width,
            row_offsets: vec![0],
            columns: Vec::new(),
            values: Vec::new(),
        };
        for _ in 0..rows {
            for column in 0..columns {
                if random(3) == 0 {
                    matrix.columns.push(column as u32);
                    for _ in 0..height * width {
                        matrix.values.push(random(9) as f64 - 4.0);
                    }
                }
            }
            matrix.row_offsets.push(matrix.columns.len() as u32);
        }
        matrix
    };
    let dense = |matrix: &BlockMatrix, columns: usize| {
        let (height, width) = (matrix.height, matrix.width);
        let mut out = vec![vec![0.0; columns * width]; matrix.rows() * height];
        for row in 0..matrix.rows() {
            for entry in matrix.row(row) {
                for i in 0..height {
                    for j in 0..width {
                        out[row * height + i][matrix.columns[entry] as usize * width + j] +=
                            matrix.block(entry)[i * width + j];
                    }
                }
            }
        }
        out
    };
    let a = sparse(700, 9, 3, 3);
    let b = sparse(9, 8, 3, 6);
    let product = a.multiply(&b, 8).unwrap();
    let transposed = dense(&product.transposed(8).unwrap(), 700);
    let (a, b) = (dense(&a, 9), dense(&b, 8));
    for row in 0..a.len() {
        for column in 0..b[0].len() {
            let expected: f64 = (0..b.len()).map(|k| a[row][k] * b[k][column]).sum();
            assert_eq!(transposed[column][row], expected);
        }
    }
}
