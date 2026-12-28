//! The elements with which a section and one layer over it are solved, to see how
//! stiff the layer is in twist ([`crate::twist`]) and across ([`crate::bend`]),
//! and the equations they lead to.

use openfea_tetra::math::{HashMap, HashSet, Point3, Vec3};

use crate::section::Flat;

/// Poisson's ratio.
const POISSON: f64 = 0.3;
/// Shear modulus and the other constant of Lame for that, both over the shear
/// modulus.
pub const LAME: [f64; 2] = [2.0 * POISSON / (1.0 - 2.0 * POISSON), 1.0];

/// Six-node triangles in the plane.
pub struct Sheet {
    pub places: Vec<Flat>,
    /// Three corners, then the middles of the sides from each of them to the
    /// next.
    pub triangles: Vec<[u32; 6]>,
}

impl Sheet {
    pub fn new(places: &[Flat], triangles: &[[u32; 3]], middles: &HashMap<[u32; 2], Flat>) -> Self {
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
    pub fn divided(&self) -> Self {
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

    /// The places of integration in a triangle.
    pub fn inside(&self, t: &[u32; 6]) -> [Inside<2, 6>; 7] {
        SEVEN.map(|(share, weight)| {
            let (shape, slopes) = six(share);
            let mut at = [0.0; 2];
            let mut frame = [[0.0; 2]; 2];
            for (k, &v) in t.iter().enumerate() {
                for c in 0..2 {
                    let x = self.places[v as usize][c];
                    at[c] += shape[k] * x;
                    frame[c][0] += slopes[k][0] * x;
                    frame[c][1] += slopes[k][1] * x;
                }
            }
            let area = frame[0][0].mul_add(frame[1][1], -(frame[0][1] * frame[1][0]));
            Inside {
                at,
                part: 0.5 * weight * area,
                shape,
                slopes: slopes.map(|[s, t]| {
                    [
                        frame[1][1].mul_add(s, -(frame[1][0] * t)) / area,
                        frame[0][0].mul_add(t, -(frame[0][1] * s)) / area,
                    ]
                }),
            }
        })
    }
}

/// A place of integration in an element with `N` nodes in `D` dimensions.
pub struct Inside<const D: usize, const N: usize> {
    pub at: [f64; D],
    /// The area or volume it stands for.
    pub part: f64,
    pub shape: [f64; N],
    pub slopes: [[f64; D]; N],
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

/// Ten-node tetrahedra between two planes across a straight piece.
pub struct Layer {
    pub places: Vec<Point3>,
    pub elements: Vec<[u32; 10]>,
    /// The middle of the corners in the plane.
    pub middle: Flat,
    pub height: f64,
}

/// The corners between which the middle nodes are.
pub const SIDES: [[usize; 2]; 6] = [[0, 1], [1, 2], [2, 0], [0, 3], [1, 3], [2, 3]];

impl Layer {
    /// `corners` are from zero to `height` in the last direction; `middle` gives
    /// the middle of a side between two of them if it is not halfway.
    pub fn new(
        corners: &[Point3],
        tets: &[[u32; 4]],
        height: f64,
        middle: impl Fn([u32; 2]) -> Option<Point3>,
    ) -> Self {
        let mut places = corners.to_vec();
        let mut known: HashMap<[u32; 2], u32> = HashMap::default();
        let elements = tets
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
        Self {
            middle: centre(&corners.iter().map(|p| [p.0[0], p.0[1]]).collect::<Vec<_>>()),
            places,
            elements,
            height,
        }
    }

    /// Whether a place is on neither of the two planes.
    pub fn is_between(&self, p: &Point3) -> bool {
        p.0[2] > 1e-9 * self.height && p.0[2] < (1.0 - 1e-9) * self.height
    }

    /// The places in an element that have these shares of its corners.
    pub fn inside(&self, t: &[u32; 10], share: [f64; 4], weight: f64) -> Inside<3, 10> {
        // Slopes by the shares of the first three corners.
        let slope = |i: usize, c: usize| {
            if i == 3 {
                -1.0
            } else {
                f64::from(u8::from(i == c))
            }
        };
        let shape = std::array::from_fn(|k| {
            if k < 4 {
                share[k] * (2.0 * share[k] - 1.0)
            } else {
                let [i, j] = SIDES[k - 4];
                4.0 * share[i] * share[j]
            }
        });
        let slopes: [Vec3; 10] = std::array::from_fn(|k| {
            Vec3([0, 1, 2].map(|c| {
                if k < 4 {
                    (4.0 * share[k] - 1.0) * slope(k, c)
                } else {
                    let [i, j] = SIDES[k - 4];
                    4.0 * share[i].mul_add(slope(j, c), share[j] * slope(i, c))
                }
            }))
        });
        let mut at = Vec3([0.0; 3]);
        let mut frame = [Vec3([0.0; 3]); 3];
        for ((&v, s), n) in t.iter().zip(&slopes).zip(shape) {
            let p = Vec3(self.places[v as usize].0);
            at += p * n;
            for (c, axis) in frame.iter_mut().enumerate() {
                *axis += p * s.0[c];
            }
        }
        let [a, b, c] = frame;
        let size = a.dot(b.cross(c));
        let across = [b.cross(c), c.cross(a), a.cross(b)].map(|v| v * (1.0 / size));
        Inside {
            at: at.0,
            part: size.abs() * weight,
            shape,
            slopes: slopes
                .map(|s| (across[0] * s.0[0] + across[1] * s.0[1] + across[2] * s.0[2]).0),
        }
    }

    /// The stiffness of an element, with four places of integration.
    pub fn stiffness(&self, t: &[u32; 10]) -> Box<[[f64; 30]; 30]> {
        const NEAR: f64 = 0.138_196_601_125_010_5;
        let mut out = Box::new([[0.0; 30]; 30]);
        for place in 0..4 {
            let mut share = [NEAR; 4];
            share[place] = 1.0 - 3.0 * NEAR;
            let inside = self.inside(t, share, 1.0 / 24.0);
            for (i, g) in inside.slopes.iter().enumerate() {
                for (j, h) in inside.slopes.iter().enumerate() {
                    let own = stiffness(*g, *h);
                    for a in 0..3 {
                        for b in 0..3 {
                            out[3 * i + a][3 * j + b] += inside.part * own[a][b];
                        }
                    }
                }
            }
        }
        out
    }
}

/// What two nodes with these slopes of their shape functions do to each other, by
/// direction.
pub fn stiffness<const D: usize>(g: [f64; D], h: [f64; D]) -> [[f64; D]; D] {
    let both: f64 = LAME[1] * g.iter().zip(h).map(|(g, h)| g * h).sum::<f64>();
    std::array::from_fn(|a| {
        std::array::from_fn(|b| {
            let same = if a == b { both } else { 0.0 };
            LAME[0] * g[a] * h[b] + LAME[1] * g[b] * h[a] + same
        })
    })
}

fn sorted([a, b]: [u32; 2]) -> [u32; 2] {
    [a.min(b), a.max(b)]
}

pub fn centre(places: &[Flat]) -> Flat {
    [0, 1].map(|c| places.iter().map(|p| p[c]).sum::<f64>() / places.len() as f64)
}

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}

/// Linear equations with a symmetric matrix. It may be singular, because a piece
/// of the section can move along the bar as a whole, if the load does nothing
/// for that.
pub struct Equations {
    loads: usize,
    /// By unknown, for each of the loads.
    load: Vec<f64>,
    /// Below the diagonal and on it.
    entries: HashMap<[u32; 2], f64>,
}

impl Equations {
    pub fn new(count: usize, loads: usize) -> Self {
        Self {
            loads,
            load: vec![0.0; loads * count],
            entries: HashMap::default(),
        }
    }

    /// Add to one of the loads on an unknown.
    pub fn push(&mut self, row: u32, load: usize, value: f64) {
        self.load[self.loads * row as usize + load] += value;
    }

    pub fn add(&mut self, i: u32, j: u32, value: f64) {
        self.add_half(i.max(j), i.min(j), value);
    }

    pub fn add_half(&mut self, row: u32, column: u32, value: f64) {
        *self.entries.entry([row, column]).or_default() += value;
    }

    /// Each load times the solution for each.
    pub fn work(&self) -> Vec<Vec<f64>> {
        /// Less than this part of an entry on the diagonal is rounding.
        const NOTHING: f64 = 1e-12;
        let place = self.order();
        let count = place.len();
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
        // By load, for one to be read in a row.
        let mut load = vec![vec![0.0; count]; self.loads];
        for (row, values) in self.load.chunks(self.loads).enumerate() {
            for (load, value) in load.iter_mut().zip(values) {
                load[place[row]] = *value;
            }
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
            for load in &mut load {
                let sum = dot(row, &load[start..i]);
                load[i] = (load[i] - sum) / row[i - start];
            }
        }
        let works = |a: &Vec<f64>| load.iter().map(|b| dot(a, b)).collect();
        load.iter().map(works).collect()
    }

    /// The place of each unknown in an order in which those of one equation are
    /// close together (Cuthill and McKee, "Reducing the bandwidth of sparse
    /// symmetric matrices", 1969).
    fn order(&self) -> Vec<usize> {
        let count = self.load.len() / self.loads;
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

    #[test]
    fn equations_are_solved_in_any_order() {
        // A chain whose ends hang on nothing, numbered at random.
        let count = 40_u32;
        let number = |i: u32| i * 17 % count;
        let mut equations = Equations::new(count as usize, 1);
        for i in 0..count - 1 {
            let (a, b) = (number(i), number(i + 1));
            equations.add(a, a, 2.0);
            equations.add(b, b, 2.0);
            equations.add(a, b, -2.0);
        }
        equations.push(number(0), 0, -3.0);
        equations.push(number(count - 1), 0, 3.0);
        // Every link of the 39 gets longer by 3 / 2.
        assert!((equations.work()[0][0] - 39.0 * 1.5 * 3.0).abs() < 1e-9);
    }
}
