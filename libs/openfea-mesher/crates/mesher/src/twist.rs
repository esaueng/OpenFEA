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

use openfea_tetra::math::{HashMap, HashSet, Point3, Vec3};

use crate::section::Flat;

/// Shear modulus and the other constant of Lame for a Poisson's ratio of 0.3,
/// both over the shear modulus.
const LAME: [f64; 2] = [1.5, 1.0];

/// The torsion constant of a section, from its triangles and the middle of
/// each side that is curved.
///
/// Elements of second order on the triangles give a little too much, and with
/// each divided into four less so. What is left then is guessed from the
/// difference.
pub fn constant(places: &[Flat], triangles: &[[u32; 3]], middles: &HashMap<[u32; 2], Flat>) -> f64 {
    let coarse = Sheet::new(places, triangles, middles);
    let fine = coarse.divided();
    let (coarse, fine) = (coarse.constant(), fine.constant());
    fine - 0.2 * (coarse - fine)
}

/// Six-node triangles in the plane.
struct Sheet {
    places: Vec<Flat>,
    /// Three corners, then the middles of the sides from each of them to the
    /// next.
    triangles: Vec<[u32; 6]>,
}

impl Sheet {
    fn new(places: &[Flat], triangles: &[[u32; 3]], middles: &HashMap<[u32; 2], Flat>) -> Self {
        let mut out = Self {
            places: places.to_vec(),
            triangles: Vec::with_capacity(triangles.len()),
        };
        let mut known: HashMap<[u32; 2], u32> = HashMap::default();
        for &[a, b, c] in triangles {
            let [d, e, f] = [[a, b], [b, c], [c, a]].map(|side| {
                let key = sorted(side);
                *known.entry(key).or_insert_with(|| {
                    let [p, q] = key.map(|v| places[v as usize]);
                    let middle = [f64::midpoint(p[0], q[0]), f64::midpoint(p[1], q[1])];
                    out.places
                        .push(middles.get(&key).copied().unwrap_or(middle));
                    out.places.len() as u32 - 1
                })
            });
            out.triangles.push([a, b, c, d, e, f]);
        }
        out
    }

    /// Every triangle divided into four.
    fn divided(&self) -> Self {
        /// Corners and middles of the four, on the corners and middles of the
        /// one.
        const PARTS: [[usize; 3]; 4] = [[0, 3, 5], [3, 1, 4], [5, 4, 2], [3, 4, 5]];
        const SHARES: [[f64; 2]; 6] = [
            [1.0, 0.0],
            [0.0, 1.0],
            [0.0, 0.0],
            [0.5, 0.5],
            [0.0, 0.5],
            [0.5, 0.0],
        ];
        let mut out = Self {
            places: self.places.clone(),
            triangles: Vec::with_capacity(4 * self.triangles.len()),
        };
        let mut known: HashMap<[u32; 2], u32> = HashMap::default();
        for t in &self.triangles {
            for part in PARTS {
                let mut new = [0; 6];
                for k in 0..3 {
                    let [i, j] = [part[k], part[(k + 1) % 3]];
                    new[k] = t[i];
                    new[k + 3] = *known.entry(sorted([t[i], t[j]])).or_insert_with(|| {
                        let share = [0, 1].map(|c| f64::midpoint(SHARES[i][c], SHARES[j][c]));
                        let (shape, _) = six(share);
                        out.places.push([0, 1].map(|c| {
                            let nodes = t.iter().zip(shape);
                            nodes.map(|(&v, n)| self.places[v as usize][c] * n).sum()
                        }));
                        out.places.len() as u32 - 1
                    });
                }
                out.triangles.push(new);
            }
        }
        out
    }

    /// The torsion constant with these elements, from how the section warps.
    fn constant(&self) -> f64 {
        let middle = centre(&self.places);
        let mut equations = Equations::new(self.places.len());
        let mut stiff = 0.0;
        for t in &self.triangles {
            let mut own = [[0.0; 6]; 6];
            let mut load = [0.0; 6];
            for (share, weight) in SEVEN {
                let (shape, slopes) = six(share);
                let mut at = [0.0; 2];
                let mut frame = [[0.0; 2]; 2];
                for (k, &v) in t.iter().enumerate() {
                    for c in 0..2 {
                        let x = self.places[v as usize][c] - middle[c];
                        at[c] += shape[k] * x;
                        frame[c][0] += slopes[k][0] * x;
                        frame[c][1] += slopes[k][1] * x;
                    }
                }
                let area = frame[0][0].mul_add(frame[1][1], -(frame[0][1] * frame[1][0]));
                let part = 0.5 * weight * area;
                let slope = slopes.map(|[s, t]| {
                    [
                        frame[1][1].mul_add(s, -(frame[1][0] * t)) / area,
                        frame[0][0].mul_add(t, -(frame[0][1] * s)) / area,
                    ]
                });
                stiff += part * at[0].mul_add(at[0], at[1] * at[1]);
                for i in 0..6 {
                    load[i] += part * slope[i][0].mul_add(at[1], -(slope[i][1] * at[0]));
                    for j in 0..=i {
                        own[i][j] +=
                            part * slope[i][0].mul_add(slope[j][0], slope[i][1] * slope[j][1]);
                    }
                }
            }
            for i in 0..6 {
                equations.load[t[i] as usize] += load[i];
                for j in 0..=i {
                    equations.add(t[i], t[j], own[i][j]);
                }
            }
        }
        stiff - equations.work()
    }
}

/// Shape functions of a six-node triangle and their slopes, at a place given by
/// its shares of the first two corners.
fn six([a, b]: [f64; 2]) -> ([f64; 6], [[f64; 2]; 6]) {
    let c = 1.0 - a - b;
    (
        [
            a * (2.0 * a - 1.0),
            b * (2.0 * b - 1.0),
            c * (2.0 * c - 1.0),
            4.0 * a * b,
            4.0 * b * c,
            4.0 * c * a,
        ],
        [
            [4.0 * a - 1.0, 0.0],
            [0.0, 4.0 * b - 1.0],
            [1.0 - 4.0 * c, 1.0 - 4.0 * c],
            [4.0 * b, 4.0 * a],
            [-4.0 * b, 4.0 * (c - b)],
            [4.0 * (c - a), -4.0 * a],
        ],
    )
}

/// Seven places in a triangle and their weights, exact up to the fifth order.
const SEVEN: [([f64; 2], f64); 7] = {
    const NEAR: [f64; 3] = [
        0.059_715_871_789_77,
        0.470_142_064_105_115,
        0.132_394_152_788_506,
    ];
    const FAR: [f64; 3] = [
        0.797_426_985_353_087,
        0.101_286_507_323_456,
        0.125_939_180_544_827,
    ];
    const THIRD: f64 = 1.0 / 3.0;
    [
        ([THIRD, THIRD], 0.225),
        ([NEAR[0], NEAR[1]], NEAR[2]),
        ([NEAR[1], NEAR[0]], NEAR[2]),
        ([NEAR[1], NEAR[1]], NEAR[2]),
        ([FAR[0], FAR[1]], FAR[2]),
        ([FAR[1], FAR[0]], FAR[2]),
        ([FAR[1], FAR[1]], FAR[2]),
    ]
};

/// What the torsion constant of a layer of ten-node elements is.
///
/// `corners` are from zero to `height` in the last direction; `middle` gives the
/// middle of a side between two of them if it is not halfway.
pub fn of_layer(
    corners: &[Point3],
    tets: &[[u32; 4]],
    height: f64,
    middle: impl Fn([u32; 2]) -> Option<Point3>,
) -> f64 {
    const SIDES: [[usize; 2]; 6] = [[0, 1], [1, 2], [2, 0], [0, 3], [1, 3], [2, 3]];
    let mut places = corners.to_vec();
    let mut known: HashMap<[u32; 2], u32> = HashMap::default();
    let elements: Vec<[u32; 10]> = tets
        .iter()
        .map(|t| {
            let mut all = [0; 10];
            all[..4].copy_from_slice(t);
            for (k, [i, j]) in SIDES.into_iter().enumerate() {
                let key = sorted([t[i], t[j]]);
                all[4 + k] = *known.entry(key).or_insert_with(|| {
                    let [p, q] = key.map(|v| corners[v as usize]);
                    places.push(middle(key).unwrap_or_else(|| p + (q - p) * 0.5));
                    places.len() as u32 - 1
                });
            }
            all
        })
        .collect();
    let around = centre(&corners.iter().map(|p| [p.0[0], p.0[1]]).collect::<Vec<_>>());
    // Only what is not on one of the two planes moves across.
    let is_free = |p: &Point3| p.0[2] > 1e-9 * height && p.0[2] < (1.0 - 1e-9) * height;
    let mut count = 0;
    let numbers: Vec<[u32; 3]> = places
        .iter()
        .map(|p| {
            [is_free(p), is_free(p), true].map(|free| {
                count += u32::from(free);
                if free { count - 1 } else { u32::MAX }
            })
        })
        .collect();
    let mut equations = Equations::new(count as usize);
    let mut stiff = 0.0;
    for t in &elements {
        let at = t.map(|v| places[v as usize]);
        let own = ten_nodes(&at);
        let turned = at.map(|p| {
            let [x, y, z] = p.0;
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
            equations.load[row as usize] -= push;
            for j in 0..30 {
                let column = number(j);
                if column <= row {
                    equations.add_half(row, column, own[i][j]);
                }
            }
        }
    }
    (stiff - equations.work()) / height
}

/// The stiffness of a ten-node element, with four places of integration.
fn ten_nodes(at: &[Point3; 10]) -> Box<[[f64; 30]; 30]> {
    const NEAR: f64 = 0.138_196_601_125_010_5;
    let mut out = Box::new([[0.0; 30]; 30]);
    for place in 0..4 {
        let mut share = [NEAR; 4];
        share[place] = 1.0 - 3.0 * NEAR;
        let ends = [[0, 1], [1, 2], [2, 0], [0, 3], [1, 3], [2, 3]];
        // Slopes by the shares of the first three corners.
        let slope = |i: usize, c: usize| {
            if i == 3 {
                -1.0
            } else {
                f64::from(u8::from(i == c))
            }
        };
        let slopes: [Vec3; 10] = std::array::from_fn(|k| {
            Vec3([0, 1, 2].map(|c| {
                if k < 4 {
                    (4.0 * share[k] - 1.0) * slope(k, c)
                } else {
                    let [i, j] = ends[k - 4];
                    4.0 * share[i].mul_add(slope(j, c), share[j] * slope(i, c))
                }
            }))
        });
        let mut frame = [Vec3([0.0; 3]); 3];
        for (p, s) in at.iter().zip(&slopes) {
            for (c, axis) in frame.iter_mut().enumerate() {
                *axis += Vec3(p.0) * s.0[c];
            }
        }
        let [a, b, c] = frame;
        let size = a.dot(b.cross(c));
        let across = [b.cross(c), c.cross(a), a.cross(b)].map(|v| v * (1.0 / size));
        let slopes = slopes.map(|s| across[0] * s.0[0] + across[1] * s.0[1] + across[2] * s.0[2]);
        let part = size.abs() / 24.0;
        for (i, g) in slopes.iter().enumerate() {
            for (j, h) in slopes.iter().enumerate() {
                let both = LAME[1] * g.dot(*h);
                for a in 0..3 {
                    for b in 0..3 {
                        let same = if a == b { both } else { 0.0 };
                        let more = LAME[0] * g.0[a] * h.0[b] + LAME[1] * g.0[b] * h.0[a];
                        out[3 * i + a][3 * j + b] += part * (more + same);
                    }
                }
            }
        }
    }
    out
}

fn sorted([a, b]: [u32; 2]) -> [u32; 2] {
    [a.min(b), a.max(b)]
}

fn centre(places: &[Flat]) -> Flat {
    [0, 1].map(|c| places.iter().map(|p| p[c]).sum::<f64>() / places.len() as f64)
}

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}

/// Linear equations with a symmetric matrix. It may be singular, because a piece
/// of the section can move along the bar as a whole, if the load does nothing
/// for that.
struct Equations {
    load: Vec<f64>,
    /// Below the diagonal and on it.
    entries: HashMap<[u32; 2], f64>,
}

impl Equations {
    fn new(count: usize) -> Self {
        Self {
            load: vec![0.0; count],
            entries: HashMap::default(),
        }
    }

    fn add(&mut self, i: u32, j: u32, value: f64) {
        self.add_half(i.max(j), i.min(j), value);
    }

    fn add_half(&mut self, row: u32, column: u32, value: f64) {
        *self.entries.entry([row, column]).or_default() += value;
    }

    /// The load times the solution.
    fn work(&self) -> f64 {
        /// Less than this part of an entry on the diagonal is rounding.
        const NOTHING: f64 = 1e-12;
        let count = self.load.len();
        let place = self.order();
        // The part of each row from its first entry on.
        let mut first: Vec<usize> = (0..count).collect();
        let pairs = || {
            self.entries.iter().map(|([i, j], value)| {
                let [i, j] = [*i, *j].map(|v| place[v as usize]);
                ([i.max(j), i.min(j)], *value)
            })
        };
        for ([row, column], _) in pairs() {
            first[row] = first[row].min(column);
        }
        let mut rows: Vec<Vec<f64>> = (0..count).map(|i| vec![0.0; i + 1 - first[i]]).collect();
        for ([row, column], value) in pairs() {
            rows[row][column - first[row]] += value;
        }
        let mut load = vec![0.0; count];
        for (v, value) in self.load.iter().enumerate() {
            load[place[v]] = *value;
        }
        // Cholesky, row by row. The first half of the solution is enough: the
        // sum of its squares is the work.
        for i in 0..count {
            let (above, below) = rows.split_at_mut(i);
            let row = &mut below[0];
            let start = first[i];
            for j in start..i {
                let other = &above[j];
                let from = start.max(first[j]);
                let shared = &other[from - first[j]..j - first[j]];
                let sum = dot(&row[from - start..], shared);
                row[j - start] = (row[j - start] - sum) / other[j - first[j]];
            }
            let whole = row[i - start];
            let left = whole - dot(&row[..i - start], &row[..i - start]);
            // The last unknown of a piece that can move stays where it is.
            let is_held = left <= NOTHING * whole;
            row[i - start] = if is_held { f64::INFINITY } else { left.sqrt() };
            load[i] = (load[i] - dot(&row[..i - start], &load[start..i])) / row[i - start];
        }
        load.iter().map(|x| x * x).sum()
    }

    /// The place of each unknown in an order in which those of one equation are
    /// close together (Cuthill and McKee, "Reducing the bandwidth of sparse
    /// symmetric matrices", 1969).
    fn order(&self) -> Vec<usize> {
        let count = self.load.len();
        let mut near: Vec<Vec<u32>> = vec![Vec::new(); count];
        for [i, j] in self.entries.keys() {
            if i != j {
                near[*i as usize].push(*j);
                near[*j as usize].push(*i);
            }
        }
        let weights: Vec<usize> = near.iter().map(Vec::len).collect();
        for list in &mut near {
            list.sort_unstable_by_key(|v| (weights[*v as usize], *v));
        }
        let from = |start: u32, seen: &mut HashSet<u32>| {
            let mut list = vec![start];
            seen.insert(start);
            let mut next = 0;
            while next < list.len() {
                for v in &near[list[next] as usize] {
                    if seen.insert(*v) {
                        list.push(*v);
                    }
                }
                next += 1;
            }
            list
        };
        let mut place = vec![usize::MAX; count];
        let mut seen = HashSet::default();
        let mut done = 0;
        for start in 0..count as u32 {
            if seen.contains(&start) {
                continue;
            }
            // From one end of what hangs together, which is found by going to
            // the farthest one twice.
            let mut end = start;
            for _ in 0..2 {
                end = from(end, &mut HashSet::default()).pop().unwrap_or(start);
            }
            for v in from(end, &mut seen).into_iter().rev() {
                place[v as usize] = done;
                done += 1;
            }
        }
        place
    }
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

    #[test]
    fn equations_are_solved_in_any_order() {
        // A chain whose ends hang on nothing, numbered at random.
        let count = 40_u32;
        let number = |i: u32| i * 17 % count;
        let mut equations = Equations::new(count as usize);
        for i in 0..count - 1 {
            let (a, b) = (number(i), number(i + 1));
            equations.add(a, a, 2.0);
            equations.add(b, b, 2.0);
            equations.add(a, b, -2.0);
        }
        equations.load[number(0) as usize] = -3.0;
        equations.load[number(count - 1) as usize] = 3.0;
        // Every link of the 39 gets longer by 3 / 2.
        assert!((equations.work() - 39.0 * 1.5 * 3.0).abs() < 1e-9);
    }
}
