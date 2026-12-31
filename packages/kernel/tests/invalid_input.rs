//! What must be refused or reported rather than answered.
#![allow(clippy::needless_range_loop)]

mod common;

use common::clamped;
use openfea_kernel::{
    dense::symmetric_eigen,
    eigen::{block_lanczos, EigenResult, Operator},
    factor::{CsrView, Factor},
    meshgen::bar,
    pattern::{check_pattern, InvalidPattern, OneSided},
    refine::solve_refined,
    symbolic::analyze,
};

/// A chain of unknowns, each coupled to the next.
fn chain(n: usize) -> (Vec<u32>, Vec<u32>, Vec<f64>) {
    let (mut offsets, mut columns, mut values) = (vec![0u32], Vec::new(), Vec::new());
    for row in 0..n {
        for column in row.saturating_sub(1)..(row + 2).min(n) {
            columns.push(column as u32);
            values.push(if column == row { 4.0 } else { -1.0 });
        }
        offsets.push(columns.len() as u32);
    }
    (offsets, columns, values)
}

fn each_its_own_block(n: usize) -> Vec<u32> {
    (0..n as u32).collect()
}

#[test]
fn a_load_that_is_not_finite_has_no_small_residual() {
    let mesh = bar([4.0, 2.0, 2.0], [4, 2, 2], false);
    let system = clamped(&mesh, |x| x > 1e-9);
    let symbolic = system.analyze();
    let factor = Factor::factorize(&symbolic, system.view());
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let mut b = vec![1.0; system.block_of.len()];
        b[7] = bad;
        let mut x = vec![0.0; b.len()];
        let refined = solve_refined(&symbolic, &factor, system.view(), &b, &mut x, 3);
        assert!(refined.relative_residual.is_nan(), "{bad}: {refined:?}");
        assert!(refined.backward_error.is_nan(), "{bad}: {refined:?}");
    }
}

/// The squares of these loads are too large for a floating-point number, but
/// the solution is not.
#[test]
fn a_load_with_squares_out_of_range_is_still_measured() {
    let n = 30;
    let (offsets, columns, values) = chain(n);
    let symbolic = analyze(&offsets, &columns, &each_its_own_block(n), n).unwrap();
    let view = CsrView {
        row_offsets: &offsets,
        columns: &columns,
        values: &values,
    };
    let factor = Factor::factorize(&symbolic, view);
    let solve = |size: f64| {
        let b: Vec<f64> = (0..n).map(|i| size * (1.0 + (i % 7) as f64)).collect();
        let mut x = vec![0.0; n];
        (solve_refined(&symbolic, &factor, view, &b, &mut x, 3), x)
    };
    let (_, unit) = solve(1.0);
    for size in [1e155, 1e200, 1e306] {
        let (refined, x) = solve(size);
        assert!(refined.relative_residual < 1e-15, "{size}: {refined:?}");
        assert!(refined.backward_error < 1e-15, "{size}: {refined:?}");
        for (large, unit) in x.iter().zip(&unit) {
            assert!((large / size / unit - 1.0).abs() < 1e-13);
        }
    }
}

#[test]
fn a_zero_load_is_solved_exactly() {
    let (offsets, columns, values) = chain(30);
    let symbolic = analyze(&offsets, &columns, &each_its_own_block(30), 30).unwrap();
    let view = CsrView {
        row_offsets: &offsets,
        columns: &columns,
        values: &values,
    };
    let factor = Factor::factorize(&symbolic, view);
    let mut x = vec![1.0; 30];
    let refined = solve_refined(&symbolic, &factor, view, &[0.0; 30], &mut x, 3);
    assert_eq!(
        (refined.relative_residual, refined.backward_error),
        (0.0, 0.0)
    );
    assert!(x.iter().all(|&value| value == 0.0));
}

#[test]
fn offsets_and_columns_must_lie_inside_the_matrix() {
    let (offsets, columns, _) = chain(5);
    assert_eq!(check_pattern(&offsets, &columns), Ok(()));
    assert_eq!(check_pattern(&[0], &[]), Ok(()));

    let mut reversed = columns.clone();
    reversed.reverse();
    let mut mirrored: Vec<u32> = offsets.iter().map(|o| columns.len() as u32 - o).collect();
    mirrored.reverse();
    assert_eq!(
        check_pattern(&mirrored, &reversed),
        Ok(()),
        "columns may come in any order"
    );

    let mut outside = columns.clone();
    outside[4] = 5;
    assert_eq!(
        check_pattern(&offsets, &outside),
        Err(InvalidPattern::Column { row: 1, column: 5 })
    );
    for (at, value, row) in [(0, 1, 0), (2, 1, 1), (3, 100, 2)] {
        let mut broken = offsets.clone();
        broken[at] = value;
        assert_eq!(
            check_pattern(&broken, &columns),
            Err(InvalidPattern::Offsets { row })
        );
    }
}

#[test]
fn coupling_must_be_stored_on_both_sides() {
    let n = 60;
    let (offsets, columns, _) = chain(n);
    let blocks = each_its_own_block(n);
    let without = |row: usize, column: u32| {
        let at = (offsets[row]..offsets[row + 1])
            .find(|&entry| columns[entry as usize] == column)
            .unwrap() as usize;
        let mut kept = columns.clone();
        kept.remove(at);
        let shifted: Vec<u32> = offsets
            .iter()
            .map(|&o| o - (o as usize > at) as u32)
            .collect();
        (shifted, kept)
    };
    for (row, column) in [(20usize, 21u32), (21, 20), (0, 1), (59, 58)] {
        let (offsets, columns) = without(row, column);
        assert_eq!(
            analyze(&offsets, &columns, &blocks, n).unwrap_err(),
            OneSided {
                row: column,
                column: row as u32
            }
        );
    }
    // Within a pair of blocks that stays coupled, single entries may be absent,
    // and so may the diagonal.
    let pairs: Vec<u32> = (0..n as u32).map(|i| i / 2).collect();
    for (row, column) in [(20usize, 21u32), (30, 30)] {
        let (offsets, columns) = without(row, column);
        assert!(analyze(&offsets, &columns, &pairs, n / 2).is_ok());
    }
}

/// The lowest eigenvalues of this unit-mass system are 1e-12 and twice 1. The
/// soft one draws all start vectors onto itself, and the search used to end
/// there with that one mode.
#[test]
fn modes_beside_a_very_soft_one_are_found() {
    let n = 400;
    let stiffness: Vec<f64> = (0..n)
        .map(|i| match i {
            0 => 1e-12,
            1 | 2 => 1.0,
            _ => i as f64,
        })
        .collect();
    let offsets: Vec<u32> = (0..=n as u32).collect();
    let columns = each_its_own_block(n);
    let view = CsrView {
        row_offsets: &offsets,
        columns: &columns,
        values: &stiffness,
    };
    let symbolic = analyze(&offsets, &columns, &columns, n).unwrap();
    let factor = Factor::factorize(&symbolic, view);
    let mass = vec![1.0; n];
    let unit = Operator::Diagonal(&mass);
    let result = block_lanczos(&symbolic, &factor, unit, unit, 4, 1e-8, 240).unwrap();
    let found: Vec<f64> = result.values.iter().map(|theta| 1.0 / theta).collect();
    assert_eq!(result.converged, 4, "{found:?}");
    assert!((found[0] / 1e-12 - 1.0).abs() < 1e-8, "{found:?}");
    for (value, expected) in found[1..].iter().zip([1.0, 1.0, 3.0]) {
        assert!((value / expected - 1.0).abs() < 1e-8, "{found:?}");
    }
}

/// An operator of low rank has fewer eigenvalues than a block has vectors.
#[test]
fn an_operator_of_rank_one_has_one_eigenvalue() {
    let n = 30;
    let (offsets, columns, values) = chain(n);
    let view = CsrView {
        row_offsets: &offsets,
        columns: &columns,
        values: &values,
    };
    let symbolic = analyze(&offsets, &columns, &each_its_own_block(n), n).unwrap();
    let factor = Factor::factorize(&symbolic, view);
    let mut single = vec![0.0; n];
    single[10] = 1.0;
    let mut unit = single.clone();
    factor.solve(&symbolic, &mut unit);
    let operator = Operator::Diagonal(&single);
    for inner in [operator, Operator::Sparse(view)] {
        let result = block_lanczos(&symbolic, &factor, operator, inner, 3, 1e-9, n).unwrap();
        assert!(
            (result.values[0] / unit[10] - 1.0).abs() < 1e-12,
            "{:?}",
            result.values
        );
        assert!(
            result.values[1..].iter().all(|theta| theta.abs() < 1e-12),
            "{:?}",
            result.values
        );
    }
}

struct Dense {
    n: usize,
    a: Vec<f64>,
    b: Vec<f64>,
}

impl Dense {
    /// A positive definite `a` and a symmetric `b` of the given rank, with
    /// eigenvalues of both signs or, when `negative`, none above zero.
    fn random(n: usize, rank: usize, negative: bool, seed: u64) -> Dense {
        let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
        let mut random = move || {
            state ^= state >> 12;
            state ^= state << 25;
            state ^= state >> 27;
            (state.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 11) as f64 / (1u64 << 53) as f64 - 0.5
        };
        let (mut a, mut b) = (vec![0.0; n * n], vec![0.0; n * n]);
        for term in 0..n + rank {
            let vector: Vec<f64> = (0..n).map(|_| random()).collect();
            let (target, weight) = match term {
                _ if term < n => (&mut a, 1.0),
                _ if negative || term % 2 == 1 => (&mut b, -1.0),
                _ => (&mut b, 1.0),
            };
            for i in 0..n {
                for j in 0..n {
                    target[i * n + j] += weight * vector[i] * vector[j];
                }
            }
        }
        for i in 0..n {
            a[i * n + i] += 1.0;
        }
        Dense { n, a, b }
    }

    /// The same `b` with an `a` whose eigenvalues span the given condition.
    fn conditioned(mut self, condition: f64, seed: u64) -> Dense {
        let n = self.n;
        let mirrors = Dense::random(n, n, false, seed).b;
        self.a.fill(0.0);
        for i in 0..n {
            self.a[i * n + i] = condition.powf(-(i as f64) / (n - 1) as f64);
        }
        // Three reflections, each applied to the columns and then to the rows.
        for mirror in mirrors.chunks(n).take(3).flat_map(|v| [v, v]) {
            let square: f64 = mirror.iter().map(|v| v * v).sum();
            let mut turned = vec![0.0; n * n];
            for j in 0..n {
                let along: f64 = (0..n).map(|i| mirror[i] * self.a[i * n + j]).sum();
                for i in 0..n {
                    turned[j * n + i] = self.a[i * n + j] - 2.0 * along / square * mirror[i];
                }
            }
            self.a = turned;
        }
        for i in 0..n {
            for j in 0..i {
                self.a[j * n + i] = self.a[i * n + j];
            }
        }
        self
    }

    fn diagonal(b: &[f64]) -> Dense {
        let n = b.len();
        let mut dense = Dense {
            n,
            a: vec![0.0; n * n],
            b: vec![0.0; n * n],
        };
        for i in 0..n {
            dense.a[i * n + i] = 1.0;
            dense.b[i * n + i] = b[i];
        }
        dense
    }

    /// Eigenvalues of A⁻¹B, largest first, without the Lanczos iteration.
    fn eigenvalues(&self) -> Vec<f64> {
        let n = self.n;
        let mut lower = self.a.clone();
        for j in 0..n {
            for k in 0..j {
                for i in j..n {
                    lower[i * n + j] -= lower[i * n + k] * lower[j * n + k];
                }
            }
            let pivot = lower[j * n + j].sqrt();
            for i in j..n {
                lower[i * n + j] /= pivot;
            }
        }
        // L⁻¹ B, then L⁻¹ (L⁻¹ B)ᵀ.
        let mut reduced = self.b.clone();
        for _ in 0..2 {
            for column in 0..n {
                for i in 0..n {
                    for k in 0..i {
                        reduced[i * n + column] -= lower[i * n + k] * reduced[k * n + column];
                    }
                    reduced[i * n + column] /= lower[i * n + i];
                }
            }
            for i in 0..n {
                for j in 0..i {
                    reduced.swap(i * n + j, j * n + i);
                }
            }
        }
        let mut values = symmetric_eigen(&mut reduced, &mut vec![0.0; n * n], n);
        values.sort_by(|x, y| y.total_cmp(x));
        values
    }

    /// All modes with the given masses in place of `b`.
    fn vibration(&self, masses: &[f64]) -> EigenResult {
        let n = self.n;
        let offsets: Vec<u32> = (0..=n).map(|row| (row * n) as u32).collect();
        let columns: Vec<u32> = (0..n * n).map(|entry| (entry % n) as u32).collect();
        let matrix = CsrView {
            row_offsets: &offsets,
            columns: &columns,
            values: &self.a,
        };
        let symbolic = analyze(&offsets, &columns, &each_its_own_block(n), n).unwrap();
        let factor = Factor::factorize(&symbolic, matrix);
        let masses = Operator::Diagonal(masses);
        block_lanczos(&symbolic, &factor, masses, masses, n, 1e-9, 240).unwrap()
    }

    /// The result of the iteration in the inner product of A, and the true
    /// relative residual of every pair.
    fn lanczos(&self, wanted: usize, max_basis: usize) -> (EigenResult, Vec<f64>) {
        let n = self.n;
        let offsets: Vec<u32> = (0..=n).map(|row| (row * n) as u32).collect();
        let columns: Vec<u32> = (0..n * n).map(|entry| (entry % n) as u32).collect();
        let view = |values| CsrView {
            row_offsets: &offsets,
            columns: &columns,
            values,
        };
        let symbolic = analyze(&offsets, &columns, &each_its_own_block(n), n).unwrap();
        let factor = Factor::factorize(&symbolic, view(&self.a));
        let (a, b) = (
            Operator::Sparse(view(&self.a)),
            Operator::Sparse(view(&self.b)),
        );
        let result = block_lanczos(&symbolic, &factor, b, a, wanted, 1e-8, max_basis).unwrap();
        let residuals = result
            .values
            .iter()
            .zip(result.vectors.chunks(n))
            .map(|(theta, vector)| {
                let (mut image, mut energy) = (vec![0.0; n], vec![0.0; n]);
                b.apply(vector, &mut image);
                factor.solve(&symbolic, &mut image);
                for (i, v) in image.iter_mut().zip(vector) {
                    *i -= theta * v;
                }
                a.apply(&image, &mut energy);
                let square: f64 = image.iter().zip(&energy).map(|(x, y)| x * y).sum();
                square.max(0.0).sqrt() / theta.abs()
            })
            .collect();
        (result, residuals)
    }
}

/// The dimension is rarely a multiple of the block, and the search must use all
/// of it.
#[test]
fn small_problems_are_solved_completely() {
    for n in 1..=12 {
        for seed in 1..=20 {
            let dense = Dense::random(n, n, false, seed);
            let expected = dense.eigenvalues();
            let size = expected.iter().fold(0.0f64, |most, v| most.max(v.abs()));
            for wanted in 1..=n {
                let (result, _) = dense.lanczos(wanted, 240);
                assert_eq!(result.converged, wanted, "n {n} seed {seed}: {expected:?}");
                for (value, expected) in result.values.iter().zip(&expected) {
                    assert!((value - expected).abs() < 1e-12 * size, "n {n} seed {seed}");
                }
            }
        }
    }
}

#[test]
fn small_modes_beside_a_large_one_are_all_found() {
    let spectrum: Vec<f64> = (0..7)
        .map(|i| if i == 0 { 1.0 } else { i as f64 * 1e-12 })
        .collect();
    let (result, _) = Dense::diagonal(&spectrum).lanczos(3, 240);
    assert_eq!(result.converged, 3, "{:?}", result.values);
    for (value, expected) in result.values.iter().zip([1.0, 6e-12, 5e-12]) {
        assert!((value / expected - 1.0).abs() < 1e-8, "{:?}", result.values);
    }
}

/// Where the basis ends within a block, what no longer fits still counts.
#[test]
fn a_basis_that_ends_within_a_block_hides_no_error() {
    let mut unfinished = 0;
    for seed in 1..=10 {
        let dense = Dense::random(30, 30, false, seed);
        let expected = dense.eigenvalues();
        for max_basis in 7..=30 {
            let (result, residuals) = dense.lanczos(3, max_basis);
            assert_eq!(result.basis, max_basis.min(result.basis));
            assert!(result.converged == 3 || result.basis == max_basis);
            unfinished += (result.converged < 3) as usize;
            for (pair, truth) in residuals.iter().enumerate() {
                let claimed = result.residuals[pair];
                assert!(
                    *truth < 1.0001 * claimed + 1e-12,
                    "seed {seed} basis {max_basis}: claimed {claimed:e}, is {truth:e}"
                );
                if pair < result.converged {
                    assert!((result.values[pair] / expected[pair] - 1.0).abs() < 1e-7);
                }
            }
        }
    }
    assert!(unfinished > 50, "{unfinished}");
}

/// How many eigenvalues above zero count as converged.
fn positive(result: &EigenResult) -> usize {
    let found = &result.values[..result.converged];
    found.iter().filter(|&&theta| theta > 0.0).count()
}

/// Rounding errors turn a zero into a small eigenvalue of either sign. The
/// first case misses by only 188 times its value.
#[test]
fn zeros_never_come_out_as_modes() {
    let mut dense = Dense::random(13, 9, true, 15).conditioned(1e6, 1015);
    dense.b.fill(0.0);
    for i in 0..9 {
        dense.b[i * 13 + i] = -10f64.powf(-6.0 * i as f64 / 8.0);
    }
    for wanted in [3, 6] {
        let (result, _) = dense.lanczos(wanted, 240);
        assert_eq!(positive(&result), 0, "{:?}", result.values);
    }

    for condition in [1.0, 1e2, 1e4, 1e6, 1e8, 1e10, 1e12] {
        for (n, seed) in [2, 3, 4, 6, 9, 13, 24]
            .into_iter()
            .flat_map(|n| (1..=12).map(move |s| (n, s)))
        {
            for rank in 1..n.min(8) {
                // Of random directions, and graded over six decades.
                let random = Dense::random(n, rank, true, seed).conditioned(condition, seed + 1000);
                let mut graded = Dense {
                    n,
                    a: random.a.clone(),
                    b: vec![0.0; n * n],
                };
                for i in 0..rank {
                    graded.b[i * n + i] = -10f64.powf(-6.0 * i as f64 / rank as f64);
                }
                for mut dense in [random, graded] {
                    for sign in [-1.0, 1.0] {
                        let (result, _) = dense.lanczos(n, 240);
                        let found = &result.values[..result.converged];
                        assert!(
                            found.iter().all(|theta| theta * sign > 0.0),
                            "condition {condition:e} n {n} rank {rank} seed {seed}: {found:?}"
                        );
                        dense.b.iter_mut().for_each(|v| *v = -*v);
                    }
                }
            }
        }
    }
}

/// With eigenvalues of both signs, a zero can also pass on the trace of a mode.
#[test]
fn modes_beside_zeros_are_found_and_counted_once() {
    for condition in [1.0, 1e2, 1e4, 1e6, 1e8, 1e10, 1e12] {
        for (n, seed) in [2, 3, 4, 6, 9, 13, 24]
            .into_iter()
            .flat_map(|n| (1..=12).map(move |s| (n, s)))
        {
            for rank in 1..=n.min(8) {
                let dense = Dense::random(n, rank, false, seed).conditioned(condition, seed + 1000);
                let modes = (n..n + rank).filter(|term| term % 2 == 0).count();
                let (result, _) = dense.lanczos(n, 240);
                let found = positive(&result);
                let size = result
                    .values
                    .iter()
                    .fold(0.0f64, |most, v| most.max(v.abs()));
                assert!(
                    found == modes || (found < modes && result.values[found] < 1e-5 * size),
                    "condition {condition:e} n {n} rank {rank} seed {seed}: {found} of {modes} in {:?}",
                    result.values
                );
                assert!(found == modes || condition > 1e4);
            }
        }
    }
}

#[test]
fn a_mode_beside_one_far_larger_is_found() {
    for spectrum in [[-1e14, 1.0], [-1.0, 1e-14], [1.0, 1e-14]] {
        let (result, _) = Dense::diagonal(&spectrum).lanczos(2, 240);
        let mut expected = spectrum;
        expected.sort_by(|x, y| y.total_cmp(x));
        assert_eq!((result.converged, &result.values[..]), (2, &expected[..]));
    }
}

/// The masses of a vibration leave no zeros, however soft the lowest mode is.
#[test]
fn vibrations_lose_no_mode() {
    let result = Dense::diagonal(&[0.0, 0.0]).vibration(&[1.0, 1e-20]);
    assert_eq!(
        (result.converged, &result.values[..]),
        (2, &[1.0, 1e-20][..])
    );

    for condition in [1e2, 1e4, 1e6, 1e8, 1e10, 1e12] {
        for (n, seed) in [2, 3, 5, 8, 13, 24]
            .into_iter()
            .flat_map(|n| (1..=12).map(move |s| (n, s)))
        {
            let mut dense = Dense::random(n, n, false, seed).conditioned(condition, seed + 1000);
            let masses: Vec<f64> = (0..n)
                .map(|i| 10f64.powi(-((i * 5 % n) as i32 % 4)))
                .collect();
            for (entry, value) in dense.a.iter_mut().enumerate() {
                *value *= (masses[entry / n] * masses[entry % n]).sqrt();
            }
            let result = dense.vibration(&masses);
            assert_eq!(
                result.converged, n,
                "condition {condition:e} n {n} seed {seed}"
            );
            for (pair, value) in result.values.iter().enumerate() {
                let share = condition.powf(-(pair as f64) / (n - 1) as f64);
                // The matrix itself only holds its softest modes this well.
                let accuracy = 1e-8 + 1e-14 * condition * share;
                let expected = condition * share;
                assert!(
                    (value / expected - 1.0).abs() < accuracy,
                    "condition {condition:e} n {n} seed {seed} mode {pair}: {value:e} for {expected:e}"
                );
            }
        }
    }
}

/// Buckling takes every positive eigenvalue for a load factor, so rounding
/// errors of the eigenvalues that are zero must never count as found.
#[test]
fn directions_the_operator_removes_are_no_modes() {
    let mut cases: Vec<Dense> = [
        vec![-1.0, -2.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        vec![-1.0, 0.0, 0.0],
        vec![-1.0, -1e-3, -1e-6, -1e-9, -1e-12, 0.0, 0.0, 0.0, 0.0],
    ]
    .iter()
    .map(|b| Dense::diagonal(b))
    .collect();
    for n in 2..=12 {
        for rank in 1..n {
            cases.extend((1..=5).map(|seed| Dense::random(n, rank, true, seed)));
        }
    }
    for (index, dense) in cases.iter().enumerate() {
        for wanted in 1..=dense.n {
            let (result, _) = dense.lanczos(wanted, 240);
            let found = &result.values[..result.converged];
            assert!(
                found.iter().all(|&theta| theta < 0.0),
                "case {index}, {wanted} wanted: {found:?}"
            );
        }
    }
    // The ones that are there are still found beside the zeros.
    for n in 3..=12 {
        for seed in 1..=5 {
            let dense = Dense::random(n, 2, false, seed);
            let expected = dense.eigenvalues();
            let (result, _) = dense.lanczos(1, 240);
            assert_eq!(result.converged, 1, "n {n} seed {seed}: {expected:?}");
            assert!((result.values[0] / expected[0] - 1.0).abs() < 1e-10);
        }
    }
}
