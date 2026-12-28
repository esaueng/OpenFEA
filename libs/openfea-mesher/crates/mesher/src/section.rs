//! Triangles in a flat section of the part, for the elements that are drawn
//! out along a straight piece ([`crate::sweep`]).
//!
//! The boundary is given with its nodes, which stay as they are. The section is
//! filled from it one triangle at a time, each with the third corner that sees
//! the side under the widest angle: the constrained Delaunay triangulation
//! (Chew, "Constrained Delaunay triangulations", Algorithmica 4, 1989). Where
//! the triangles are larger than wanted they get nodes inside, and those are
//! moved to the middle of their neighbours.

use std::collections::BTreeMap;

use openfea_tetra::math::{HashMap, HashSet, orient2d};

/// A place in the plane of the section.
pub type Flat = [f64; 2];

/// A side longer than this many times the wanted size asks for a node inside.
const LONG: f64 = 1.45;
/// Two sides of the boundary that meet at a larger angle than one with this
/// cosine, 110 degrees, may be one smooth curve. Curved elements make a straight
/// angle of it, so no triangle can have both of them.
const ROUND: f64 = -0.342;
/// Most rounds of new nodes. Each divides the long triangles into three.
const ROUNDS: usize = 24;
/// Rounds of moving the nodes inside after each of them.
const MOVES: usize = 3;

/// Two edges with a larger cosine of the angle between them are on two sides of
/// one wall.
const PARALLEL: f64 = 0.97;
/// A wall that bends or buckles by itself is at least this many times as wide as it
/// is thick.
const SLENDER: f64 = 20.0;

/// A straight wall of a section.
pub struct Wall {
    /// The direction along it.
    pub way: Flat,
    /// Its width, between the corners.
    pub width: f64,
    /// Whether it has no hollow beside it.
    pub is_free: bool,
    pub triangles: Vec<[u32; 3]>,
}

/// A straight edge of a section, with the section to its left.
struct Edge {
    first: u32,
    start: Flat,
    way: Flat,
    length: f64,
}

impl Edge {
    fn dot(&self, way: Flat) -> f64 {
        self.way[0].mul_add(way[0], self.way[1] * way[1])
    }

    fn at(&self, s: f64) -> Flat {
        [0, 1].map(|k| s.mul_add(self.way[k], self.start[k]))
    }

    /// How far a place is along the edge, and to its left.
    fn from(&self, p: Flat) -> Flat {
        let [x, y] = [p[0] - self.start[0], p[1] - self.start[1]];
        [self.dot([x, y]), self.way[0].mul_add(y, -(self.way[1] * x))]
    }
}

/// The most of these triangles that hang together by their sides.
fn joined(mut left: Vec<[u32; 3]>) -> Vec<[u32; 3]> {
    let mut best = Vec::new();
    while let Some(first) = left.pop() {
        let mut part = vec![first];
        let mut next = 0;
        while next < part.len() {
            let t: [u32; 3] = part[next];
            let (near, far) = left
                .into_iter()
                .partition(|o| o.iter().filter(|v| t.contains(v)).count() == 2);
            part.extend::<Vec<_>>(near);
            left = far;
            next += 1;
        }
        if part.len() > best.len() {
            best = part;
        }
    }
    best
}

/// The filled section.
#[derive(Debug, Clone, PartialEq)]
pub struct Section {
    /// The places given, then those inside.
    pub places: Vec<Flat>,
    /// Counter-clockwise.
    pub triangles: Vec<[u32; 3]>,
}

fn away(a: Flat, b: Flat) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

/// Whether two open segments cross, or an end of one is inside the other.
fn cross([a, b]: [Flat; 2], [p, q]: [Flat; 2]) -> bool {
    let sides = [
        orient2d(a, b, p),
        orient2d(a, b, q),
        orient2d(p, q, a),
        orient2d(p, q, b),
    ];
    if sides[0] == 0.0 && sides[1] == 0.0 {
        // All on one line: they must not overlap.
        let along = |x: Flat| (x[0] - a[0]) * (b[0] - a[0]) + (x[1] - a[1]) * (b[1] - a[1]);
        let end = along(b);
        return [p, q].iter().any(|&x| along(x) > 0.0 && along(x) < end)
            || (along(p).min(along(q)) <= 0.0 && along(p).max(along(q)) >= end);
    }
    let opposite = |x: f64, y: f64| (x > 0.0 && y < 0.0) || (x < 0.0 && y > 0.0);
    let touches = |x: f64, y: f64| x == 0.0 || y == 0.0 || opposite(x, y);
    let shared = [a, b].contains(&p) || [a, b].contains(&q);
    !shared && touches(sides[0], sides[1]) && touches(sides[2], sides[3])
}

/// Fill the area to the left of the directed `sides`, with nodes inside where
/// they are at least `apart` times the wanted size from those around them.
/// `None` if the sides do not enclose an area, or cross.
pub fn fill(
    places: &[Flat],
    sides: &[[u32; 2]],
    size: impl Fn(Flat) -> f64,
    apart: f64,
) -> Option<Section> {
    let mut section = Section {
        places: places.to_vec(),
        triangles: cover(places, sides)?,
    };
    let given = places.len();
    let boundary: HashSet<[u32; 2]> = sides.iter().copied().collect();
    for _ in 0..ROUNDS {
        if section.divide(&size, apart) == 0 && !section.open(&boundary) {
            break;
        }
        for _ in 0..MOVES {
            section.swap();
            section.centre(given);
        }
        section.swap();
    }
    Some(section)
}

/// Triangles between the given places alone.
fn cover(places: &[Flat], sides: &[[u32; 2]]) -> Option<Vec<[u32; 3]>> {
    let at = |v: u32| places[v as usize];
    // The boundary of what is not covered yet, with that to its left.
    let mut open: Vec<[u32; 2]> = sides.to_vec();
    let mut out = Vec::with_capacity(sides.len());
    // A closed section of n nodes with h holes has n + 2 h - 2 triangles.
    let most = 3 * sides.len();
    while let Some([a, b]) = open.pop() {
        if out.len() > most {
            return None;
        }
        let (p, q) = (at(a), at(b));
        let mut thirds: Vec<(f64, u32)> = open
            .iter()
            .flatten()
            .filter(|&&c| c != a && c != b && orient2d(p, q, at(c)) > 0.0)
            .map(|&c| {
                let r = at(c);
                let (u, v) = ([p[0] - r[0], p[1] - r[1]], [q[0] - r[0], q[1] - r[1]]);
                let cosine = u[0].mul_add(v[0], u[1] * v[1]);
                let sine = u[0].mul_add(v[1], -(u[1] * v[0]));
                (cosine / sine.max(f64::MIN_POSITIVE), c)
            })
            .collect();
        thirds.sort_unstable_by(|x, y| x.0.total_cmp(&y.0).then(x.1.cmp(&y.1)));
        thirds.dedup();
        let sees = |c: u32| {
            [[a, c], [c, b]].iter().all(|side| {
                let new = side.map(at);
                open.iter().all(|old| {
                    let same = side.iter().all(|v| old.contains(v));
                    same || !cross(new, old.map(at))
                })
            })
        };
        let &(_, c) = thirds.iter().find(|(_, c)| sees(*c))?;
        out.push([a, b, c]);
        for side in [[a, c], [c, b]] {
            // Covered from the other side already, or open from now on.
            let known = open.iter().position(|s| *s == [side[1], side[0]]);
            if let Some(i) = known {
                open.swap_remove(i);
            } else {
                open.push(side);
            }
        }
    }
    Some(out)
}

impl Section {
    /// The triangles of each part of the section that hangs together: there are
    /// several where a plane goes through more than one leg of the part.
    pub fn parts(&self) -> Vec<Vec<[u32; 3]>> {
        // The number of the first place known to be in the same part.
        let mut first: Vec<u32> = (0..self.places.len() as u32).collect();
        let mut changed = true;
        while changed {
            changed = false;
            for t in &self.triangles {
                let least = t.iter().map(|&v| first[v as usize]).min().unwrap_or(0);
                for &v in t {
                    changed |= first[v as usize] != least;
                    first[v as usize] = least;
                }
            }
        }
        let mut parts: BTreeMap<u32, Vec<[u32; 3]>> = BTreeMap::new();
        for t in &self.triangles {
            parts.entry(first[t[0] as usize]).or_default().push(*t);
        }
        parts.into_values().collect()
    }

    /// The straight thin walls of the section: the triangles between a straight
    /// edge and one across from it that is as long or longer. `sides` are those of
    /// the boundary, with the section to their left.
    pub fn walls(&self, sides: &[[u32; 2]]) -> Vec<Wall> {
        let edges = self.edges(sides);
        let around: HashSet<u32> = self.hollows(sides).into_iter().flatten().collect();
        let mut out = Vec::new();
        for (i, edge) in edges.iter().enumerate() {
            // The nearest across is on the other side of the same wall.
            let faces = |(j, other)| {
                let other: &Edge = other;
                let longer = (other.length, j) > (edge.length, i);
                let [s, depth] = other.from(edge.at(0.5 * edge.length));
                let parallel = edge.dot(other.way) < -PARALLEL;
                let is_across = longer && parallel && depth > 0.0;
                (is_across && (0.0..=other.length).contains(&s)).then_some((depth, other.first))
            };
            let depth = edges.iter().enumerate().filter_map(faces);
            let Some((depth, across)) = depth.min_by(|a, b| a.0.total_cmp(&b.0)) else {
                continue;
            };
            if edge.length < SLENDER * depth {
                continue;
            }
            let inside = self.triangles.iter().filter(|t| {
                let [a, b, c] = t.map(|v| self.at(v));
                let middle = [0, 1].map(|k| (a[k] + b[k] + c[k]) / 3.0);
                let [s, d] = edge.from(middle);
                (0.0..=edge.length).contains(&s) && d < depth
            });
            let triangles = joined(inside.copied().collect());
            if !triangles.is_empty() {
                let (way, width) = (edge.way, edge.length);
                out.push(Wall {
                    way,
                    width,
                    is_free: [edge.first, across].iter().all(|v| !around.contains(v)),
                    triangles,
                });
            }
        }
        out
    }

    /// The corners around each hollow. `sides` are as for the walls.
    pub fn hollows(&self, sides: &[[u32; 2]]) -> Vec<Vec<u32>> {
        let mut next: BTreeMap<u32, u32> = sides.iter().map(|s| (s[0], s[1])).collect();
        let mut out = Vec::new();
        while let Some((start, mut to)) = next.pop_first() {
            let mut around = vec![start];
            while to != start {
                around.push(to);
                let Some(after) = next.remove(&to) else {
                    break;
                };
                to = after;
            }
            // Twice the area, which is less than nothing around a hollow.
            let ends = around.iter().zip(around.iter().cycle().skip(1));
            let area = ends.map(|(a, b)| {
                let [p, q] = [self.at(*a), self.at(*b)];
                p[0].mul_add(q[1], -(p[1] * q[0]))
            });
            if area.sum::<f64>() < 0.0 {
                out.push(around);
            }
        }
        out
    }

    /// The straight edges of the boundary.
    fn edges(&self, sides: &[[u32; 2]]) -> Vec<Edge> {
        let next: HashMap<u32, u32> = sides.iter().map(|s| (s[0], s[1])).collect();
        let side = |a: u32| {
            let [p, q] = [self.at(a), self.at(next[&a])];
            let length = away(p, q);
            [(q[0] - p[0]) / length, (q[1] - p[1]) / length]
        };
        let turns = |a: u32, b: u32| {
            let [p, q] = [side(a), side(b)];
            p[0].mul_add(q[0], p[1] * q[1]) < 1.0 - 1e-9
        };
        let corners = sides.iter().filter(|s| turns(s[0], s[1]));
        corners
            .map(|corner| {
                let mut end = next[&corner[1]];
                while !turns(corner[1], end) {
                    end = next[&end];
                }
                let [from, to] = [corner[1], end].map(|v| self.at(v));
                Edge {
                    first: corner[1],
                    start: from,
                    way: side(corner[1]),
                    length: away(from, to),
                }
            })
            .collect()
    }

    fn at(&self, v: u32) -> Flat {
        self.places[v as usize]
    }

    /// Shape of a triangle: positive if it is the right way round, and one if
    /// all its sides are equal.
    fn shape(&self, t: [u32; 3]) -> f64 {
        let [a, b, c] = t.map(|v| self.at(v));
        let sum = away(a, b).powi(2) + away(b, c).powi(2) + away(c, a).powi(2);
        2.0 * 3.0_f64.sqrt() * orient2d(a, b, c) / sum
    }

    /// New nodes in the middle of triangles with long sides. Returns how many.
    fn divide(&mut self, size: &impl Fn(Flat) -> f64, apart: f64) -> usize {
        let mut made = 0;
        for t in 0..self.triangles.len() {
            let [a, b, c] = self.triangles[t];
            let [p, q, r] = [a, b, c].map(|v| self.at(v));
            let middle = [(p[0] + q[0] + r[0]) / 3.0, (p[1] + q[1] + r[1]) / 3.0];
            let wanted = size(middle);
            let longest = away(p, q).max(away(q, r)).max(away(r, p));
            let nearest = away(p, middle).min(away(q, middle)).min(away(r, middle));
            if longest < LONG * wanted || nearest < apart * wanted {
                continue;
            }
            self.split(t, middle);
            made += 1;
        }
        made
    }

    fn split(&mut self, t: usize, middle: Flat) {
        let [a, b, c] = self.triangles[t];
        let m = self.places.len() as u32;
        self.places.push(middle);
        self.triangles[t] = [a, b, m];
        self.triangles.extend([[b, c, m], [c, a, m]]);
    }

    /// A new node in the flattest triangle that has two sides of a round
    /// boundary. Whether there was one.
    fn open(&mut self, boundary: &HashSet<[u32; 2]>) -> bool {
        let corner = |t: &[u32; 3]| {
            let cosines = (0..3).filter_map(|k| {
                let [a, b, c] = [t[k], t[(k + 1) % 3], t[(k + 2) % 3]];
                if !boundary.contains(&[a, b]) || !boundary.contains(&[b, c]) {
                    return None;
                }
                let [p, q, r] = [a, b, c].map(|v| self.at(v));
                let dot = (p[0] - q[0]).mul_add(r[0] - q[0], (p[1] - q[1]) * (r[1] - q[1]));
                Some(dot / (away(p, q) * away(r, q)))
            });
            cosines.fold(1.0, f64::min)
        };
        let all = self.triangles.iter().map(corner).enumerate();
        let Some((t, _)) = all
            .filter(|(_, cosine)| *cosine < ROUND)
            .min_by(|x, y| x.1.total_cmp(&y.1))
        else {
            return false;
        };
        let [p, q, r] = self.triangles[t].map(|v| self.at(v));
        let middle = [(p[0] + q[0] + r[0]) / 3.0, (p[1] + q[1] + r[1]) / 3.0];
        self.split(t, middle);
        true
    }

    /// Swap diagonals as long as that makes the worse of two triangles better.
    fn swap(&mut self) {
        for _ in 0..20 {
            let mut across: HashMap<(u32, u32), u32> = HashMap::default();
            for (t, tri) in self.triangles.iter().enumerate() {
                for k in 0..3 {
                    across.insert((tri[k], tri[(k + 1) % 3]), t as u32);
                }
            }
            let mut touched = vec![false; self.triangles.len()];
            let mut swapped = false;
            for t in 0..self.triangles.len() {
                for k in 0..3 {
                    let tri = self.triangles[t];
                    let (a, b, c) = (tri[k], tri[(k + 1) % 3], tri[(k + 2) % 3]);
                    let Some(&other) = across.get(&(b, a)) else {
                        continue;
                    };
                    let o = other as usize;
                    if touched[t] || touched[o] {
                        break;
                    }
                    let Some(&d) = self.triangles[o].iter().find(|&&v| v != a && v != b) else {
                        continue;
                    };
                    let new = [[c, a, d], [d, b, c]];
                    let worst = |pair: [[u32; 3]; 2]| {
                        let [x, y] = pair.map(|t| self.shape(t));
                        x.min(y)
                    };
                    if worst(new) > worst([tri, self.triangles[o]]) + 1e-9 {
                        [self.triangles[t], self.triangles[o]] = new;
                        (touched[t], touched[o]) = (true, true);
                        swapped = true;
                        break;
                    }
                }
            }
            if !swapped {
                break;
            }
        }
    }

    /// Move the nodes from number `given` on to the middle of their neighbours.
    fn centre(&mut self, given: usize) {
        let mut around = vec![Vec::new(); self.places.len()];
        for (t, tri) in self.triangles.iter().enumerate() {
            for &v in tri {
                around[v as usize].push(t);
            }
        }
        for v in given..self.places.len() {
            let worst = |section: &Self| {
                around[v]
                    .iter()
                    .map(|&t| section.shape(section.triangles[t]))
                    .fold(f64::INFINITY, f64::min)
            };
            let before = (self.places[v], worst(self));
            let (mut sum, mut count) = ([0.0; 2], 0.0);
            for &t in &around[v] {
                for u in self.triangles[t].into_iter().filter(|&u| u as usize != v) {
                    let p = self.at(u);
                    sum = [sum[0] + p[0], sum[1] + p[1]];
                    count += 1.0;
                }
            }
            self.places[v] = [sum[0] / count, sum[1] / count];
            if worst(self) < before.1 {
                self.places[v] = before.0;
            }
        }
    }
}

/// The curved sides of a triangle, if they fold it at a corner. `middles` has the
/// middle of each that is curved.
pub fn folded(
    places: &[Flat],
    t: &[u32; 3],
    middles: &HashMap<[u32; 2], Flat>,
) -> impl Iterator<Item = [u32; 2]> + use<> {
    /// Least part of the area with straight sides that may be left there.
    const LEFT: f64 = 0.05;
    let side = |i: usize, j: usize| [t[i].min(t[j]), t[i].max(t[j])];
    let at = |i: usize| places[t[i] as usize];
    // The way a side goes as it leaves the corner, as long as its chord.
    let leave = |i: usize, j: usize| {
        let [p, q] = [at(i), at(j)];
        let middle = middles.get(&side(i, j));
        [0, 1].map(|c| match middle {
            Some(m) => 4.0 * m[c] - 3.0 * p[c] - q[c],
            None => q[c] - p[c],
        })
    };
    let cross = |a: Flat, b: Flat| a[0] * b[1] - a[1] * b[0];
    let chord = |i: usize, j: usize| [0, 1].map(|c| at(j)[c] - at(i)[c]);
    let area = cross(chord(0, 1), chord(0, 2));
    let folds = (0..3).any(|i| {
        let [j, k] = [(i + 1) % 3, (i + 2) % 3];
        cross(leave(i, j), leave(i, k)) < LEFT * area
    });
    let sides = [side(0, 1), side(1, 2), side(2, 0)];
    sides.into_iter().filter(move |_| folds)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use std::f64::consts::TAU;

    use super::*;

    fn ring(r: f64, n: u32, places: &mut Vec<Flat>, inwards: bool) -> Vec<[u32; 2]> {
        let first = places.len() as u32;
        places.extend((0..n).map(|i| {
            let (y, x) = (TAU * f64::from(i) / f64::from(n)).sin_cos();
            [r * x, r * y]
        }));
        let sides = (0..n).map(|i| [first + i, first + (i + 1) % n]);
        sides
            .map(|[a, b]| if inwards { [b, a] } else { [a, b] })
            .collect()
    }

    fn area(section: &Section) -> f64 {
        let of = |t: &[u32; 3]| {
            let [a, b, c] = t.map(|v| section.places[v as usize]);
            let twice = orient2d(a, b, c);
            assert!(twice > 0.0);
            0.5 * twice
        };
        section.triangles.iter().map(of).sum()
    }

    fn polygon(r: f64, n: u32) -> f64 {
        0.5 * r * r * f64::from(n) * (TAU / f64::from(n)).sin()
    }

    /// Every side is used once each way, but for those of the boundary.
    fn is_closed(section: &Section, sides: &[[u32; 2]]) -> bool {
        let mut all: Vec<[u32; 2]> = section
            .triangles
            .iter()
            .flat_map(|t| [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]])
            .collect();
        let count = all.len();
        all.sort_unstable();
        all.dedup();
        let mut single: Vec<[u32; 2]> = all
            .iter()
            .filter(|s| all.binary_search(&[s[1], s[0]]).is_err())
            .copied()
            .collect();
        let mut given = sides.to_vec();
        given.sort_unstable();
        single.sort_unstable();
        all.len() == count && single == given
    }

    #[test]
    fn a_thin_ring_has_no_nodes_inside() {
        for (outer, inner) in [(24, 24), (23, 17), (12, 40)] {
            let mut places = Vec::new();
            let mut sides = ring(11.0, outer, &mut places, false);
            sides.extend(ring(10.0, inner, &mut places, true));
            let made = fill(&places, &sides, |_| 3.0, 0.55).unwrap();
            assert_eq!(made.places, places);
            assert_eq!(made.triangles.len() as u32, outer + inner);
            let wanted = polygon(11.0, outer) - polygon(10.0, inner);
            assert!((area(&made) - wanted).abs() < 1e-9);
            assert!(is_closed(&made, &sides));
        }
    }

    #[test]
    fn no_triangle_has_two_sides_of_a_round_bar() {
        for n in 6..=40 {
            let mut places = Vec::new();
            let sides = ring(10.0, n, &mut places, false);
            let made = fill(&places, &sides, |_| 100.0, 1.0).unwrap();
            assert!(is_closed(&made, &sides));
            assert!((area(&made) - polygon(10.0, n)).abs() < 1e-9);
            let outer = |&[a, b]: &[u32; 2]| sides.contains(&[a, b]);
            for t in &made.triangles {
                let all = [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]];
                assert!(all.iter().filter(|side| outer(side)).count() < 2, "{n}");
            }
            let inside = made.places.len() - places.len();
            assert!(inside > 0 && inside <= n as usize / 3, "{n} {inside}");
        }
    }

    #[test]
    fn a_wide_section_gets_nodes_of_the_wanted_size() {
        let mut places = Vec::new();
        let mut sides = ring(20.0, 60, &mut places, false);
        sides.extend(ring(4.0, 12, &mut places, true));
        let made = fill(&places, &sides, |_| 2.1, 0.55).unwrap();
        assert!(is_closed(&made, &sides));
        assert!((area(&made) - polygon(20.0, 60) + polygon(4.0, 12)).abs() < 1e-9);
        // An equal-sided triangle with sides of 2.1 has an area of 1.9.
        let mean = area(&made) / made.triangles.len() as f64;
        assert!((1.2..2.6).contains(&mean), "{mean}");
        let worst = made
            .triangles
            .iter()
            .map(|&t| made.shape(t))
            .fold(f64::INFINITY, f64::min);
        assert!(worst > 0.45, "{worst}");
    }

    #[test]
    fn sides_that_cross_are_refused() {
        // The inner polygon has corners outside the outer one.
        let mut places = Vec::new();
        let mut sides = ring(11.0, 6, &mut places, false);
        sides.extend(ring(10.0, 40, &mut places, true));
        assert!(fill(&places, &sides, |_| 3.0, 0.55).is_none());
        assert!(fill(&places, &sides[..5], |_| 3.0, 0.55).is_none());
    }

    #[test]
    fn corners_on_one_line_are_no_trouble() {
        // An angle with three nodes on each leg.
        let places: Vec<Flat> = [
            [0.0, 0.0],
            [5.0, 0.0],
            [10.0, 0.0],
            [10.0, 2.0],
            [6.0, 2.0],
            [2.0, 2.0],
            [2.0, 6.0],
            [2.0, 10.0],
            [0.0, 10.0],
            [0.0, 5.0],
        ]
        .to_vec();
        let n = places.len() as u32;
        let sides: Vec<[u32; 2]> = (0..n).map(|i| [i, (i + 1) % n]).collect();
        let made = fill(&places, &sides, |_| 9.0, 0.55).unwrap();
        assert!((area(&made) - 36.0).abs() < 1e-12);
        assert!(is_closed(&made, &sides));
    }

    /// At a wall of 2 mm with radii of 2.5 and 0.5 the arc inside leaves the
    /// triangle below it, and the one outside does not.
    #[test]
    fn arcs_that_fold_a_triangle_are_found() {
        let places = [[0.0, -2.0], [0.5, -2.5], [2.5, -2.5], [0.0, 0.0]];
        let half = 0.5_f64.sqrt();
        let inside = [0.5 * half, 0.5 * half - 2.5];
        let outside = [2.5 * half, 2.5 * half - 2.5];
        let middles: HashMap<[u32; 2], Flat> =
            [([0, 1], inside), ([2, 3], outside)].into_iter().collect();
        assert_eq!(folded(&places, &[1, 2, 0], &middles).count(), 3);
        assert_eq!(folded(&places, &[0, 2, 3], &middles).count(), 0);
    }
}
