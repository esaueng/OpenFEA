//! What must be refused or reported rather than answered.
#![allow(clippy::needless_range_loop)]

mod common;

use common::clamped;
use openfea_kernel::{
    eigen::{block_lanczos, Operator},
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
