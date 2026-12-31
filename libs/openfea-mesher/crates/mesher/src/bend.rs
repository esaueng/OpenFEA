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
//!
//! What gives most decides under such a load, and a thin flange that sticks out
//! of a hollow section would hide the walls of that. So pressure in each hollow is
//! a load as well, and each thin flat wall that has no hollow beside it has one of
//! its own: forces square to it, one way at both ends and the other way in the
//! middle.

use openfea_tetra::math::HashSet;

use crate::elements::{Equations, Inside, Layer, SIDES, Sheet, stiffness};
use crate::section::{Flat, Wall};

/// A load that gives less than this part of what the largest one gives bends no
/// walls, and is not looked at.
const STIFF: f64 = 0.01;

/// How much stiffer the walls are in `layer` than in the section it stands on, as
/// a part of that: the most for any of the loads. `over` has the triangle of the
/// section each element of the layer stands on, `of` the corner of the section
/// each corner of the layer is on, and `hollows` the corners around each hollow.
pub fn stiffer(
    layer: &Layer,
    [over, of]: [&[u32]; 2],
    sheet: &Sheet,
    walls: &[Wall],
    hollows: &[Vec<u32>],
) -> f64 {
    let corners = |t: &[u32; 6]| [t[0], t[1], t[2]];
    let triangles: Vec<[u32; 3]> = sheet.triangles.iter().map(corners).collect();
    let walls: Vec<On> = walls
        .iter()
        .filter(|wall| wall.is_free && triangles.contains(&wall.triangles[0]))
        .map(|wall| {
            let own: HashSet<[u32; 3]> = wall.triangles.iter().copied().collect();
            let on = triangles.iter().map(|t| own.contains(t)).collect();
            On { way: wall.way, on }
        })
        .collect();
    let used: HashSet<u32> = triangles.iter().flatten().copied().collect();
    let hollows: Vec<HashSet<u32>> = hollows
        .iter()
        .filter(|hollow| used.contains(&hollow[0]))
        .map(|hollow| hollow.iter().copied().collect())
        .collect();
    let exact = of_sheet(sheet, &walls, &hollows);
    let own = of_layer(layer, [over, of], &walls, &hollows);
    let first = |i: usize| [0, 1, 2].map(|j| exact[i][j]);
    let (gives, loads) = principal([0, 1, 2].map(first));
    let largest = gives.iter().copied().fold(0.0, f64::max);
    let of = |load: [f64; 3]| {
        let sum = |i: usize| (0..3).map(|j| own[i][j] * load[j]).sum::<f64>();
        (0..3).map(|i| load[i] * sum(i)).sum::<f64>()
    };
    let used = gives.into_iter().zip(loads);
    let section = used
        .filter(|(give, _)| *give >= STIFF * largest)
        .map(|(give, load)| give / of(load) - 1.0);
    let others = (3..exact.len()).map(|i| exact[i][i] / own[i][i] - 1.0);
    section.chain(others).fold(0.0, f64::max)
}

/// A wall and which triangles of the section are in it.
struct On {
    way: Flat,
    on: Vec<bool>,
}

/// The loads that do no work on each other's displacements, and the work each does
/// on its own (Jacobi's method).
fn principal(give: [[f64; 3]; 3]) -> ([f64; 3], [[f64; 3]; 3]) {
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

/// A place of integration with the triangle of the section it is in.
type Place = (u32, Flat, f64);

/// The loads on a section with these places of integration.
struct Loads<'a> {
    middle: Flat,
    /// What it takes for each load to turn nothing.
    turn: [f64; 2],
    walls: Vec<Single<'a>>,
}

/// The load on a wall: the square of the distance along it from its middle, less
/// so many times the distance and so much, so that it moves and turns nothing.
struct Single<'a> {
    on: &'a On,
    middle: Flat,
    less: [f64; 2],
}

impl<'a> Loads<'a> {
    fn new(all: &[Place], walls: &'a [On]) -> Self {
        // Area, and its moments of first and second order.
        let mut sums = [0.0; 6];
        for (_, [x, y], part) in all {
            for (sum, one) in sums.iter_mut().zip([1.0, *x, *y, x * x, x * y, y * y]) {
                *sum += part * one;
            }
        }
        let [area, x, y, xx, xy, yy] = sums;
        let middle = [x / area, y / area];
        let [xx, xy, yy] = [xx - x * middle[0], xy - x * middle[1], yy - y * middle[1]];
        let single = |on: &'a On| {
            let places = || all.iter().filter(|(t, ..)| on.on[*t as usize]);
            let mut sums = [0.0; 3];
            for (_, at, part) in places() {
                for (sum, one) in sums.iter_mut().zip([1.0, at[0], at[1]]) {
                    *sum += part * one;
                }
            }
            let area = sums[0];
            let middle = [sums[1] / area, sums[2] / area];
            let mut sums = [0.0; 2];
            for (_, at, part) in places() {
                let along = along(on.way, middle, *at);
                sums[0] += part * along.powi(2);
                sums[1] += part * along.powi(3);
            }
            let less = [sums[1] / sums[0], sums[0] / area];
            Single { on, middle, less }
        };
        Self {
            middle,
            turn: [-2.0 * xy / (xx + yy), (xx - yy) / (xx + yy)],
            walls: walls.iter().map(single).collect(),
        }
    }

    /// The force of each load at a place, by direction.
    fn at(&self, triangle: u32, at: Flat) -> impl Iterator<Item = (usize, Flat)> {
        let [x, y] = [at[0] - self.middle[0], at[1] - self.middle[1]];
        let [a, b] = self.turn;
        let section = [
            [x, y],
            [a.mul_add(y, x), -a.mul_add(x, y)],
            [b.mul_add(y, y), b.mul_add(-x, x)],
        ];
        let walls = self.walls.iter().enumerate();
        let walls = walls.filter(move |(_, wall)| wall.on.on[triangle as usize]);
        let walls = walls.map(move |(k, wall)| {
            let way = wall.on.way;
            let along = along(way, wall.middle, at);
            let force = along * (along - wall.less[0]) - wall.less[1];
            (3 + k, [-way[1] * force, way[0] * force])
        });
        section.into_iter().enumerate().chain(walls)
    }

    /// Add the loads on the nodes of an element. `numbers` are their unknowns.
    fn add<const D: usize, const N: usize>(
        &self,
        equations: &mut Equations,
        triangle: u32,
        inside: &Inside<D, N>,
        numbers: impl Fn(usize) -> [u32; 2],
    ) {
        for (load, force) in self.at(triangle, [inside.at[0], inside.at[1]]) {
            for (i, shape) in inside.shape.iter().enumerate() {
                for (row, force) in numbers(i).into_iter().zip(force) {
                    if row != u32::MAX {
                        equations.push(row, load, inside.part * shape * force);
                    }
                }
            }
        }
    }
}

/// How far a place is from the middle along a wall.
fn along(way: Flat, middle: Flat, at: Flat) -> f64 {
    way[0].mul_add(at[0] - middle[0], way[1] * (at[1] - middle[1]))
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

/// Add the pressure in a hollow on the nodes of an element. It is one on the
/// boundary of the hollow and nothing on the others, by `value` at the nodes: what
/// it does on the boundary is the divergence of it times the displacement, summed
/// over the element.
fn press<const D: usize, const N: usize>(
    equations: &mut Equations,
    load: usize,
    inside: &Inside<D, N>,
    value: [f64; N],
    numbers: impl Fn(usize) -> [u32; 2],
) {
    let sum = |parts: [f64; N]| value.iter().zip(parts).map(|(v, n)| v * n).sum::<f64>();
    let here = sum(inside.shape);
    let slope = [0, 1].map(|c| sum(inside.slopes.map(|s| s[c])));
    for i in 0..N {
        for (c, row) in numbers(i).into_iter().enumerate() {
            if row != u32::MAX {
                let force = here * inside.slopes[i][c] + slope[c] * inside.shape[i];
                equations.push(row, load, inside.part * force);
            }
        }
    }
}

/// Work done by each load on the displacements of each, in the section with every
/// triangle divided into sixteen.
fn of_sheet(sheet: &Sheet, walls: &[On], hollows: &[HashSet<u32>]) -> Vec<Vec<f64>> {
    const EACH: usize = 16;
    let once = sheet.divided();
    let twice = once.divided();
    // A middle is halfway between its ends, whose values are known before.
    let values: Vec<Vec<f64>> = hollows
        .iter()
        .map(|hollow| {
            let on = |v: usize| f64::from(u8::from(hollow.contains(&(v as u32))));
            let mut out: Vec<f64> = (0..twice.places.len()).map(on).collect();
            for t in [sheet, &once, &twice].iter().flat_map(|s| &s.triangles) {
                for k in 0..3 {
                    let [i, j] = [t[k], t[(k + 1) % 3]].map(|v| out[v as usize]);
                    out[t[k + 3] as usize] = f64::midpoint(i, j);
                }
            }
            out
        })
        .collect();
    let sheet = &twice;
    let all: Vec<(u32, &[u32; 6], [Inside<2, 6>; 7])> = sheet
        .triangles
        .iter()
        .enumerate()
        .map(|(i, t)| ((i / EACH) as u32, t, sheet.inside(t)))
        .collect();
    let places = |(over, _, inside): &(u32, _, [Inside<2, 6>; 7])| {
        let over = *over;
        inside
            .each_ref()
            .map(|inside| (over, inside.at, inside.part))
    };
    let loads = Loads::new(&all.iter().flat_map(places).collect::<Vec<_>>(), walls);
    let (numbers, count) = numbers(&sheet.places, |_| [true; 2]);
    let first = 3 + walls.len();
    let mut equations = Equations::new(count, first + hollows.len());
    for (over, t, inside) in &all {
        for inside in inside {
            for i in 0..6 {
                let rows = numbers[t[i] as usize];
                for j in 0..6 {
                    let own = stiffness(inside.slopes[i], inside.slopes[j]);
                    let columns = numbers[t[j] as usize];
                    fill(&mut equations, rows, columns, own, inside.part);
                }
            }
            let numbers = |i: usize| numbers[t[i] as usize];
            loads.add(&mut equations, *over, inside, numbers);
            for (k, values) in values.iter().enumerate() {
                let value = t.map(|v| values[v as usize]);
                press(&mut equations, first + k, inside, value, numbers);
            }
        }
    }
    equations.work()
}

/// The same in the layer, for a unit of its height.
fn of_layer(
    layer: &Layer,
    [over, of]: [&[u32]; 2],
    walls: &[On],
    hollows: &[HashSet<u32>],
) -> Vec<Vec<f64>> {
    let points = points();
    let all: Vec<(u32, &[u32; 10], Vec<Inside<3, 10>>)> = over
        .iter()
        .zip(&layer.elements)
        .map(|(over, t)| {
            let points = points.iter();
            let inside = points.map(|&(share, weight)| layer.inside(t, share, weight));
            (*over, t, inside.collect())
        })
        .collect();
    let places = |(over, _, inside): &(u32, _, Vec<Inside<3, 10>>)| {
        let over = *over;
        let place = |inside: &Inside<3, 10>| (over, [inside.at[0], inside.at[1]], inside.part);
        inside.iter().map(place).collect::<Vec<_>>()
    };
    let loads = Loads::new(&all.iter().flat_map(places).collect::<Vec<_>>(), walls);
    let flat: Vec<Flat> = layer.places.iter().map(|p| [p.0[0], p.0[1]]).collect();
    // The next layer is the mirror image of this one.
    let may = |i: usize| [true, true, layer.is_between(&layer.places[i])];
    let (numbers, count) = numbers(&flat, may);
    let first = 3 + walls.len();
    let mut equations = Equations::new(count, first + hollows.len());
    for (over, t, inside) in &all {
        let own = layer.stiffness(t);
        for i in 0..10 {
            for j in 0..10 {
                let part =
                    std::array::from_fn(|a| std::array::from_fn(|b| own[3 * i + a][3 * j + b]));
                let [rows, columns] = [i, j].map(|i| numbers[t[i] as usize]);
                fill(&mut equations, rows, columns, part, 1.0);
            }
        }
        let numbers = |i: usize| {
            let [x, y, _] = numbers[t[i] as usize];
            [x, y]
        };
        for inside in inside {
            loads.add(&mut equations, *over, inside, numbers);
            for (k, hollow) in hollows.iter().enumerate() {
                let on = |v: u32| f64::from(u8::from(hollow.contains(&of[v as usize])));
                let value = std::array::from_fn(|i| match i.checked_sub(4) {
                    None => on(t[i]),
                    Some(side) => {
                        let [i, j] = SIDES[side];
                        f64::midpoint(on(t[i]), on(t[j]))
                    }
                });
                press(&mut equations, first + k, inside, value, numbers);
            }
        }
    }
    let mut work = equations.work();
    for value in work.iter_mut().flatten() {
        *value /= layer.height;
    }
    work
}

fn fill<const D: usize>(
    equations: &mut Equations,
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
        let sheet = Sheet::new(&places, &triangles, &middles);
        let give = of_sheet(&sheet, &[], &[(n..2 * n).collect()]);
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
        // Pressure inside moves them out by R^2 / (E' t).
        let exact = 2.0 * PI * radius.powi(3) / (2.0 / 0.7 * thick);
        assert!(
            (give[3][3] / exact - 1.0).abs() < 0.03,
            "{} {exact}",
            give[3][3]
        );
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
            let layer = layer(&places, &triangles, 20.0);
            let over: Vec<u32> = (0..layer.elements.len() as u32).map(|e| e / 3).collect();
            let of: Vec<u32> = (0..2).flat_map(|_| 0..places.len() as u32).collect();
            let hollow = (24..48).collect();
            stiffer(&layer, [&over, &of], &sheet, &[], &[hollow])
        });
        assert!(facing < 0.4 && turns > 3.0 * facing, "{facing} {turns}");
    }
}
