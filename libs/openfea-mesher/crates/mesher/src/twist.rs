//! How stiff a straight piece of the mesh is in twist.
//!
//! If a bar is twisted by an angle that grows along it, a place in its section
//! moves by the product of its distance along the bar and its distance from
//! the middle. In a ten-node element with straight sides that is a function of
//! second order, which the element has exactly, however long it is. In one that
//! goes around a curve the distance from the middle alone is of second order
//! already, and the product is not in it. The error is in proportion to the
//! length of the element times the distance between its curved side and the
//! chord, and it has to be small beside what the twist itself does across the
//! wall. In a pipe or a closed section it is. In a thin section that is open it
//! can be larger than the twist.
//!
//! So this is not left to a rule. One layer of the elements is twisted here,
//! with the integration the ten-node elements of the analysis have, and the
//! result is compared with the torsion constant of the section (de Saint-Venant's
//! problem, solved on the triangles of the section and on finer ones). Every
//! layer is the mirror image of the next, so the places of the section do not
//! move across the bar on the plane between two of them, but may move along it.

use openfea_tetra::math::HashMap;

use crate::elements::{Equations, Layer, Sheet, centre};
use crate::section::Flat;

/// The torsion constant of a section, from its triangles and the middle of
/// each side that is curved.
///
/// Elements of second order on the triangles give a little too much, and with
/// each divided into four less so. What is left then is guessed from the
/// difference.
pub fn constant(places: &[Flat], triangles: &[[u32; 3]], middles: &HashMap<[u32; 2], Flat>) -> f64 {
    let coarse = Sheet::new(places, triangles, middles);
    let fine = coarse.divided();
    let (coarse, fine) = (of_sheet(&coarse), of_sheet(&fine));
    fine - 0.2 * (coarse - fine)
}

/// The torsion constant with these elements, from how the section warps.
fn of_sheet(sheet: &Sheet) -> f64 {
    let middle = centre(&sheet.places);
    let mut equations = Equations::<1>::new(sheet.places.len());
    let mut stiff = 0.0;
    for t in &sheet.triangles {
        let mut own = [[0.0; 6]; 6];
        let mut load = [0.0; 6];
        for inside in sheet.inside(t) {
            let (part, slope) = (inside.part, inside.slopes);
            let at = [0, 1].map(|c| inside.at[c] - middle[c]);
            stiff += part * at[0].mul_add(at[0], at[1] * at[1]);
            for i in 0..6 {
                load[i] += part * slope[i][0].mul_add(at[1], -(slope[i][1] * at[0]));
                for j in 0..=i {
                    own[i][j] += part * slope[i][0].mul_add(slope[j][0], slope[i][1] * slope[j][1]);
                }
            }
        }
        for i in 0..6 {
            equations.load[t[i] as usize][0] += load[i];
            for j in 0..=i {
                equations.add(t[i], t[j], own[i][j]);
            }
        }
    }
    stiff - equations.work()[0][0]
}

/// What the torsion constant of a layer of ten-node elements is.
pub fn of_layer(layer: &Layer) -> f64 {
    let around = layer.middle;
    // Only what is not on one of the two planes moves across.
    let mut count = 0;
    let numbers: Vec<[u32; 3]> = layer
        .places
        .iter()
        .map(|p| {
            let free = layer.is_between(p);
            [free, free, true].map(|free| {
                count += u32::from(free);
                if free { count - 1 } else { u32::MAX }
            })
        })
        .collect();
    let mut equations = Equations::<1>::new(count as usize);
    let mut stiff = 0.0;
    for t in &layer.elements {
        let own = layer.stiffness(t);
        let turned = t.map(|v| {
            let [x, y, z] = layer.places[v as usize].0;
            [-z * (y - around[1]), z * (x - around[0]), 0.0]
        });
        let number = |i: usize| numbers[t[i / 3] as usize][i % 3];
        for i in 0..30 {
            let push: f64 = (0..30).map(|j| own[i][j] * turned[j / 3][j % 3]).sum();
            stiff += turned[i / 3][i % 3] * push;
            let row = number(i);
            if row == u32::MAX {
                continue;
            }
            equations.load[row as usize][0] -= push;
            for j in 0..30 {
                let column = number(j);
                if column <= row {
                    equations.add_half(row, column, own[i][j]);
                }
            }
        }
    }
    (stiff - equations.work()[0][0]) / layer.height
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    /// Triangles over a grid of `n` by `m` cells of a unit square.
    fn grid(n: u32, m: u32) -> (Vec<Flat>, Vec<[u32; 3]>) {
        let at = |i: u32, j: u32| j * (n + 1) + i;
        let share = |i: u32, n: u32| f64::from(i) / f64::from(n);
        let all = (0..=m).flat_map(|j| (0..=n).map(move |i| [share(i, n), share(j, m)]));
        let cells = (0..m).flat_map(|j| (0..n).map(move |i| [i, j]));
        let halves = cells.flat_map(|[i, j]| {
            let [a, b] = [at(i, j), at(i + 1, j)];
            let [c, d] = [at(i, j + 1), at(i + 1, j + 1)];
            [[a, b, d], [a, d, c]]
        });
        (all.collect(), halves.collect())
    }

    #[test]
    fn the_torsion_constant_of_known_sections() {
        // A square of side one, and strips as in every handbook.
        for (wide, thick, n, m, exact) in [
            (1.0, 1.0, 3, 3, 0.140_577),
            (4.0, 1.0, 6, 2, 4.0 * 0.280_81),
            (
                20.0,
                0.5,
                20,
                1,
                20.0 * 0.125 * (1.0 / 3.0) * (1.0 - 0.630 / 40.0),
            ),
        ] {
            let (places, triangles) = grid(n, m);
            let places: Vec<Flat> = places.iter().map(|p| [p[0] * wide, p[1] * thick]).collect();
            let got = constant(&places, &triangles, &HashMap::default());
            assert!((got / exact - 1.0).abs() < 2e-3, "{got} {exact}");
        }
    }
}
