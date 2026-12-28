//! How stiff the walls of a straight piece are where they bend across it.
//!
//! Pressure inside a hollow section, or a load on two opposite walls, changes the
//! shape of the section, and its walls bend. If they are thin and their elements
//! large, those can not follow without shear, and the walls are too stiff
//! ([`crate::opposite`]). Neither bending nor pull nor twist of the piece shows
//! that.
//!
//! So one layer of the elements is loaded here in the plane of the section, the
//! same at every height, and so is the section alone with much smaller elements
//! (plane strain). The loads are forces that grow in proportion to the distance
//! from the middle: outwards everywhere, which bends the walls as pressure
//! inside does, or outwards one way and inwards the other, along any two
//! directions. They hold each other in balance.

use crate::elements::{Equations, Inside, Layer, Sheet, stiffness};
use crate::section::Flat;

/// Work done by each of the three loads on the displacements of each.
type Give = [[f64; 3]; 3];

/// A load that gives less than this part of what the largest one gives bends no
/// walls, and is not looked at.
const STIFF: f64 = 0.01;

/// How much stiffer the walls are in `layer` than in the section it stands on, as
/// a part of that: the most for any of the loads.
pub fn stiffer(layer: &Layer, sheet: &Sheet) -> f64 {
    let exact = of_sheet(&sheet.divided().divided());
    let own = of_layer(layer);
    let (gives, loads) = principal(exact);
    let largest = gives.iter().copied().fold(0.0, f64::max);
    let of = |load: [f64; 3]| {
        let sum = |i: usize| (0..3).map(|j| own[i][j] * load[j]).sum::<f64>();
        (0..3).map(|i| load[i] * sum(i)).sum::<f64>()
    };
    let used = gives.into_iter().zip(loads);
    used.filter(|(give, _)| *give >= STIFF * largest)
        .map(|(give, load)| give / of(load) - 1.0)
        .fold(0.0, f64::max)
}

/// The loads that do no work on each other's displacements, and the work each does
/// on its own (Jacobi's method).
fn principal(give: Give) -> ([f64; 3], [[f64; 3]; 3]) {
    let mut left = give;
    let mut loads = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    for _ in 0..12 {
        for (i, j) in [(0, 1), (0, 2), (1, 2)] {
            let angle = 0.5 * (2.0 * left[i][j]).atan2(left[i][i] - left[j][j]);
            let (sine, cosine) = angle.sin_cos();
            let turn = |a: f64, b: f64| [cosine * a + sine * b, cosine * b - sine * a];
            for row in &mut left {
                [row[i], row[j]] = turn(row[i], row[j]);
            }
            for k in 0..3 {
                [left[i][k], left[j][k]] = turn(left[i][k], left[j][k]);
                [loads[i][k], loads[j][k]] = turn(loads[i][k], loads[j][k]);
            }
        }
    }
    ([left[0][0], left[1][1], left[2][2]], loads)
}

/// Places of integration in a tetrahedron and their weights, three in each
/// direction: a load that changes along an element several times longer than it is
/// thick must not depend on them.
fn points() -> Vec<([f64; 4], f64)> {
    let away = 0.15_f64.sqrt();
    let line = [(0.5 - away, 5.0), (0.5, 8.0), (0.5 + away, 5.0)].map(|(x, w)| (x, w / 18.0));
    let mut out = Vec::with_capacity(27);
    for (u, p) in line {
        for (v, q) in line {
            for (w, r) in line {
                let [a, b] = [u, v * (1.0 - u)];
                let c = w * (1.0 - a - b);
                let part = p * q * r * (1.0 - u).powi(2) * (1.0 - v);
                out.push(([a, b, c, 1.0 - a - b - c], part));
            }
        }
    }
    out
}

/// The loads on a section with these places of integration.
struct Loads {
    middle: Flat,
    /// What it takes for each load to turn nothing.
    turn: [f64; 3],
}

impl Loads {
    fn new<const D: usize, const N: usize>(all: impl Iterator<Item = Inside<D, N>>) -> Self {
        // Area, and its moments of first and second order.
        let mut sums = [0.0; 6];
        for inside in all {
            let [x, y] = [inside.at[0], inside.at[1]];
            for (sum, one) in sums.iter_mut().zip([1.0, x, y, x * x, x * y, y * y]) {
                *sum += inside.part * one;
            }
        }
        let [area, x, y, xx, xy, yy] = sums;
        let middle = [x / area, y / area];
        let [xx, xy, yy] = [xx - x * middle[0], xy - x * middle[1], yy - y * middle[1]];
        Self {
            middle,
            turn: [0.0, -2.0 * xy / (xx + yy), (xx - yy) / (xx + yy)],
        }
    }

    /// The force of each load at a place, by direction.
    fn at(&self, x: f64, y: f64) -> [[f64; 3]; 2] {
        let [x, y] = [x - self.middle[0], y - self.middle[1]];
        let [_, a, b] = self.turn;
        [
            [x, a.mul_add(y, x), b.mul_add(y, y)],
            [y, -a.mul_add(x, y), b.mul_add(-x, x)],
        ]
    }

    /// Add the loads on a node of an element. `numbers` are its unknowns.
    fn add<const D: usize, const N: usize>(
        &self,
        equations: &mut Equations<3>,
        inside: &Inside<D, N>,
        numbers: impl Fn(usize) -> [u32; 2],
    ) {
        let force = self.at(inside.at[0], inside.at[1]);
        for (i, shape) in inside.shape.iter().enumerate() {
            for (row, force) in numbers(i).into_iter().zip(force) {
                if row != u32::MAX {
                    for (sum, force) in equations.load[row as usize].iter_mut().zip(force) {
                        *sum += inside.part * shape * force;
                    }
                }
            }
        }
    }
}

/// Unknowns of each node, by direction: `may` says which it has at all. One node
/// is held, and another one far from it square to the way there, so that nothing
/// moves as a whole.
fn numbers<const D: usize>(
    places: &[Flat],
    may: impl Fn(usize) -> [bool; D],
) -> (Vec<[u32; D]>, usize) {
    let away = |p: &Flat| (p[0] - places[0][0]).hypot(p[1] - places[0][1]);
    let far = |a: &(usize, &Flat), b: &(usize, &Flat)| away(a.1).total_cmp(&away(b.1));
    let (far, to) = places
        .iter()
        .enumerate()
        .max_by(far)
        .map_or((0, places[0]), |(i, p)| (i, *p));
    let square = usize::from((to[0] - places[0][0]).abs() > (to[1] - places[0][1]).abs());
    let mut count = 0;
    let numbers = (0..places.len())
        .map(|i| {
            let mut free = may(i);
            if i == 0 {
                free[..2].fill(false);
            } else if i == far {
                free[square] = false;
            }
            free.map(|free| {
                count += u32::from(free);
                if free { count - 1 } else { u32::MAX }
            })
        })
        .collect();
    (numbers, count as usize)
}

fn of_sheet(sheet: &Sheet) -> Give {
    let inside = || sheet.triangles.iter().flat_map(|t| sheet.inside(t));
    let loads = Loads::new(inside());
    let (numbers, count) = numbers(&sheet.places, |_| [true; 2]);
    let mut equations = Equations::new(count);
    for t in &sheet.triangles {
        for inside in sheet.inside(t) {
            for i in 0..6 {
                let rows = numbers[t[i] as usize];
                for j in 0..6 {
                    let own = stiffness(inside.slopes[i], inside.slopes[j]);
                    let columns = numbers[t[j] as usize];
                    fill(&mut equations, rows, columns, own, inside.part);
                }
            }
            loads.add(&mut equations, &inside, |i| numbers[t[i] as usize]);
        }
    }
    equations.work()
}

fn of_layer(layer: &Layer) -> Give {
    let points = points();
    let inside = |t: &[u32; 10]| {
        let points = points.iter();
        points
            .map(|&(share, weight)| layer.inside(t, share, weight))
            .collect::<Vec<_>>()
    };
    let loads = Loads::new(layer.elements.iter().flat_map(inside));
    let flat: Vec<Flat> = layer.places.iter().map(|p| [p.0[0], p.0[1]]).collect();
    // The next layer is the mirror image of this one.
    let may = |i: usize| [true, true, layer.is_between(&layer.places[i])];
    let (numbers, count) = numbers(&flat, may);
    let mut equations = Equations::new(count);
    for t in &layer.elements {
        let own = layer.stiffness(t);
        for i in 0..10 {
            for j in 0..10 {
                let part =
                    std::array::from_fn(|a| std::array::from_fn(|b| own[3 * i + a][3 * j + b]));
                let [rows, columns] = [i, j].map(|i| numbers[t[i] as usize]);
                fill(&mut equations, rows, columns, part, 1.0);
            }
        }
        for inside in inside(t) {
            loads.add(&mut equations, &inside, |i| {
                let [x, y, _] = numbers[t[i] as usize];
                [x, y]
            });
        }
    }
    equations.work().map(|row| row.map(|x| x / layer.height))
}

fn fill<const D: usize>(
    equations: &mut Equations<3>,
    rows: [u32; D],
    columns: [u32; D],
    own: [[f64; D]; D],
    part: f64,
) {
    for (row, own) in rows.into_iter().zip(own) {
        for (column, value) in columns.into_iter().zip(own) {
            if row != u32::MAX && column <= row {
                equations.add_half(row, column, part * value);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::f64::consts::PI;

    use openfea_tetra::math::{HashMap, Point3};

    use super::*;

    /// A ring of cells between the places of two closed lines, each cell of two
    /// triangles.
    fn ring(outer: &[Flat], inner: &[Flat]) -> (Vec<Flat>, Vec<[u32; 3]>) {
        let n = outer.len() as u32;
        let cells = (0..n).map(|i| [i, (i + 1) % n]);
        let halves = cells.flat_map(|[i, j]| [[i, j, n + i], [j, n + j, n + i]]);
        ([outer, inner].concat(), halves.collect())
    }

    /// One layer of prisms over the triangles, of three tetrahedra each.
    fn layer(places: &[Flat], triangles: &[[u32; 3]], height: f64) -> Layer {
        let n = places.len() as u32;
        let at = |z: f64| places.iter().map(move |p| Point3::new(p[0], p[1], z));
        let corners: Vec<Point3> = at(0.0).chain(at(height)).collect();
        let tets = triangles.iter().flat_map(|t| {
            let mut t = *t;
            t.sort_unstable();
            let [a, b, c] = t;
            [
                [a, b, c, n + c],
                [a, b, n + b, n + c],
                [a, n + a, n + b, n + c],
            ]
        });
        Layer::new(&corners, &tets.collect::<Vec<_>>(), height, |_| None)
    }

    /// A thin ring that is pushed in on two sides and pulled out on the others.
    #[test]
    fn the_give_of_a_thin_ring_is_that_of_the_theory() {
        let [radius, thick] = [20.0, 0.5_f64];
        let n = 48_u32;
        let at = |r: f64, i: f64| {
            let (sine, cosine) = (2.0 * PI * i / f64::from(n)).sin_cos();
            [r * cosine, r * sine]
        };
        let [outer, inner] = [0.5, -0.5].map(|side| radius + side * thick);
        let line = |r: f64| (0..n).map(|i| at(r, f64::from(i))).collect::<Vec<_>>();
        let (places, triangles) = ring(&line(outer), &line(inner));
        let mut middles: HashMap<[u32; 2], Flat> = HashMap::default();
        for (from, r) in [(0, outer), (n, inner)] {
            for i in 0..n {
                let ends = [from + i, from + (i + 1) % n];
                let key = [ends[0].min(ends[1]), ends[0].max(ends[1])];
                middles.insert(key, at(r, f64::from(i) + 0.5));
            }
        }
        let sheet = Sheet::new(&places, &triangles, &middles).divided();
        let give = of_sheet(&sheet);
        // The walls keep their length and move by W cos 2a outwards and by half
        // of W sin 2a along: W = t R^5 / (6 E' I), and the load does 1.5 pi t R^2 W.
        let bending = 2.0 / 0.7 * thick.powi(3) / 12.0;
        let out = thick * radius.powi(5) / (6.0 * bending);
        let exact = 1.5 * PI * thick * radius.powi(2) * out;
        for k in [1, 2] {
            assert!(
                (give[k][k] / exact - 1.0).abs() < 0.01,
                "{} {exact}",
                give[k][k]
            );
            assert!(give[0][k].abs() < 1e-3 * exact);
        }
    }

    /// A square tube of 40 x 2 with six elements along each wall, with the nodes
    /// of its two sides across from each other, and with those outside moved on
    /// by half a step.
    #[test]
    fn walls_are_too_stiff_if_their_nodes_take_turns() {
        // Along the four sides, from the corner on.
        let line = |half: f64, shift: f64| {
            let ways = [[1.0, 0.0], [0.0, 1.0], [-1.0, 0.0], [0.0, -1.0]];
            let places = ways.into_iter().flat_map(|[x, y]| {
                (0..6).map(move |i| {
                    let inside = 6.0 * f64::from(i) - 18.0 + shift;
                    let s = if i == 0 { -half } else { inside };
                    [x * s + y * half, y * s - x * half]
                })
            });
            places.collect::<Vec<_>>()
        };
        let [facing, turns] = [0.0, 3.0].map(|shift| {
            let (places, triangles) = ring(&line(20.0, shift), &line(18.0, 0.0));
            let sheet = Sheet::new(&places, &triangles, &HashMap::default());
            stiffer(&layer(&places, &triangles, 20.0), &sheet)
        });
        assert!(facing < 0.4 && turns > 3.0 * facing, "{facing} {turns}");
    }
}
