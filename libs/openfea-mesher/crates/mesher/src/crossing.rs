//! Tests for triangles that cross or overlap.
//!
//! For flat triangles every decision is the sign of an exact orientation determinant
//! (Shewchuk, "Adaptive precision floating-point arithmetic and fast robust
//! geometric predicates", 1997), so the answer is right for the coordinates
//! as stored. Touching counts as crossing, except at shared nodes and edges.
//!
//! A curved triangle lies within the hull of its Bernstein control points. Two
//! of them are apart where a plane separates the hulls; otherwise they are
//! quartered until one does, or until the pieces are flat.

use openfea_tetra::math::{Point3, Vec3, orient2d, orient3d};

use crate::carrier::distance;
use crate::tree::{BoxTree, box_around};

fn sign(x: f64) -> i32 {
    i32::from(x > 0.0) - i32::from(x < 0.0)
}

/// All pairs of triangles that cross, in index order, at most `limit`.
#[must_use]
pub fn crossing_pairs(positions: &[Point3], triangles: &[[u32; 3]], limit: usize) -> Vec<[u32; 2]> {
    let boxes: Vec<_> = triangles
        .iter()
        .map(|t| box_around(t.map(|v| positions[v as usize])))
        .collect();
    let tree = BoxTree::new(boxes.clone());
    let mut out = Vec::new();
    let mut hits: Vec<u32> = Vec::new();
    for (i, bounds) in boxes.into_iter().enumerate() {
        hits.clear();
        tree.visit(bounds, |j| {
            if j as usize > i && cross(positions, triangles[i], triangles[j as usize]) {
                hits.push(j);
            }
        });
        // Unique keys, so the order is fully determined.
        hits.sort_unstable();
        for &j in &hits {
            out.push([i as u32, j]);
            if out.len() >= limit {
                return out;
            }
        }
    }
    out
}

/// Whether two triangles of one mesh share more than their common nodes.
#[must_use]
pub fn cross(positions: &[Point3], s: [u32; 3], t: [u32; 3]) -> bool {
    let shared = s.iter().filter(|v| t.contains(v)).count();
    let at = |v: u32| positions[v as usize];
    match shared {
        0 => flat_cross(s.map(at), t.map(at)),
        1 => {
            let (p, q) = (s.map(at), t.map(at));
            let opposite = |own: [u32; 3], other: [u32; 3]| {
                let k = (0..3).find(|&k| other.contains(&own[k])).unwrap_or(0);
                (at(own[(k + 1) % 3]), at(own[(k + 2) % 3]))
            };
            let (a, b) = opposite(s, t);
            let (c, d) = opposite(t, s);
            segment_meets(a, b, q) || segment_meets(c, d, p)
        }
        2 => {
            // Two triangles on one edge only overlap when folded flat onto
            // each other.
            let own = |t: [u32; 3], o: [u32; 3]| t.into_iter().find(|v| !o.contains(v));
            let (Some(x), Some(y)) = (own(s, t), own(t, s)) else {
                return true;
            };
            let edge: Vec<u32> = s.into_iter().filter(|v| t.contains(v)).collect();
            let (a, b, x, y) = (at(edge[0]), at(edge[1]), at(x), at(y));
            if orient3d(a, b, x, y) != 0.0 {
                return false;
            }
            let flat = flatten([a, b, x]);
            sign(orient2d(flat(a), flat(b), flat(x))) == sign(orient2d(flat(a), flat(b), flat(y)))
        }
        _ => true,
    }
}

/// Whether all corners of `p` lie strictly on one side of the plane of `q`.
fn separated(p: [Point3; 3], q: [Point3; 3]) -> bool {
    let side = p.map(|x| sign(orient3d(q[0], q[1], q[2], x)));
    side[0] != 0 && side[0] == side[1] && side[1] == side[2]
}

/// Whether the closed segment `ab` meets the closed triangle `t`.
fn segment_meets(a: Point3, b: Point3, t: [Point3; 3]) -> bool {
    let sa = sign(orient3d(t[0], t[1], t[2], a));
    let sb = sign(orient3d(t[0], t[1], t[2], b));
    if sa == 0 && sb == 0 {
        return flat_segment_meets(a, b, t);
    }
    if sa == sb {
        return false;
    }
    let turn = [0, 1, 2].map(|k| sign(orient3d(a, b, t[k], t[(k + 1) % 3])));
    turn.iter().all(|&s| s >= 0) || turn.iter().all(|&s| s <= 0)
}

/// The same for a segment in the plane of the triangle.
fn flat_segment_meets(a: Point3, b: Point3, t: [Point3; 3]) -> bool {
    let flat = flatten(t);
    let (a, b) = (flat(a), flat(b));
    let t = t.map(flat);
    let inside = |p: [f64; 2]| {
        let s = [0, 1, 2].map(|k| sign(orient2d(t[k], t[(k + 1) % 3], p)));
        s.iter().all(|&s| s >= 0) || s.iter().all(|&s| s <= 0)
    };
    if inside(a) || inside(b) {
        return true;
    }
    (0..3).any(|k| {
        let (c, d) = (t[k], t[(k + 1) % 3]);
        let s1 = sign(orient2d(a, b, c));
        let s2 = sign(orient2d(a, b, d));
        let s3 = sign(orient2d(c, d, a));
        let s4 = sign(orient2d(c, d, b));
        s1 * s2 <= 0 && s3 * s4 <= 0 && (s1, s2, s3, s4) != (0, 0, 0, 0)
    })
}

/// Drop the axis the triangle faces most, which keeps it from collapsing.
fn flatten(t: [Point3; 3]) -> impl Fn(Point3) -> [f64; 2] {
    let n = (t[1] - t[0]).cross(t[2] - t[0]);
    let axis = (0..3)
        .max_by(|&a, &b| n.0[a].abs().total_cmp(&n.0[b].abs()))
        .unwrap_or(2);
    move |p| [p.0[(axis + 1) % 3], p.0[(axis + 2) % 3]]
}

/// How often a curved triangle is quartered before it counts as flat.
const QUARTERINGS: usize = 6;
/// The same next to a corner that two triangles share. What is closer to it is
/// not tested.
const QUARTERINGS_MEETING: usize = 3;
/// A piece this much out of flat, as a part of the longest side of its
/// triangle, counts as flat.
const FLAT: f64 = 1e-4;

/// A piece of a curved triangle: its corners and the Bernstein control points
/// of its sides 01, 12 and 20. The piece lies within their hull.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Piece {
    pub(crate) points: [Point3; 6],
    /// Where the corners are in the whole triangle.
    corners: [[f64; 3]; 3],
    /// How often the triangle was quartered to get it.
    level: usize,
}

impl Piece {
    #[inline(never)]
    pub fn whole(positions: &[Point3], t: [u32; 6]) -> Self {
        let p = t.map(|v| positions[v as usize]);
        let control = |a: usize, b: usize, m: usize| {
            let half = p[a] + (p[b] - p[a]) * 0.5;
            p[m] + (p[m] - half)
        };
        Self {
            points: [
                p[0],
                p[1],
                p[2],
                control(0, 1, 3),
                control(1, 2, 4),
                control(2, 0, 5),
            ],
            corners: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            level: 0,
        }
    }

    pub fn flat(&self) -> [Point3; 3] {
        [self.points[0], self.points[1], self.points[2]]
    }

    /// Distance of the control points from where a flat piece has them.
    #[inline(never)]
    pub fn bulge(&self) -> f64 {
        (0..3)
            .map(|k| {
                let (a, b) = (self.points[k], self.points[(k + 1) % 3]);
                distance(self.points[3 + k], a + (b - a) * 0.5)
            })
            .fold(0.0, f64::max)
    }

    /// The four quarters, by de Casteljau's scheme.
    #[inline(never)]
    pub fn quarters(&self) -> [Self; 4] {
        let half = |a: Point3, b: Point3| a + (b - a) * 0.5;
        let [a, b, c, ab, bc, ca] = self.points;
        let [x, y, z] = self.corners;
        let mean = |p: [f64; 3], q: [f64; 3]| [0, 1, 2].map(|k| f64::midpoint(p[k], q[k]));
        let (xy, yz, zx) = (mean(x, y), mean(y, z), mean(z, x));
        let (a1, b1) = (half(a, ab), half(ab, b));
        let (b2, c2) = (half(b, bc), half(bc, c));
        let (c3, a3) = (half(c, ca), half(ca, a));
        let (m_ab, m_bc, m_ca) = (half(a1, b1), half(b2, c2), half(c3, a3));
        // Between the middles of two sides: all three controls and the corner
        // where the sides meet, in equal parts.
        let inner = |x: Point3, y: Point3, z: Point3| half(half(x, y), half(z, bc));
        let (in_a, in_b, in_c) = (inner(a, ab, ca), inner(b, ab, ca), inner(c, ab, ca));
        let level = self.level + 1;
        [
            ([a, m_ab, m_ca, a1, in_a, a3], [x, xy, zx]),
            ([m_ab, b, m_bc, b1, b2, in_b], [xy, y, yz]),
            ([m_ca, m_bc, c, in_c, c2, c3], [zx, yz, z]),
            ([m_ab, m_bc, m_ca, in_b, in_c, in_a], [xy, yz, zx]),
        ]
        .map(|(points, corners)| Self {
            points,
            corners,
            level,
        })
    }

    /// The longest side without its bend.
    pub fn longest(&self) -> f64 {
        let p = self.flat();
        (0..3)
            .map(|k| distance(p[k], p[(k + 1) % 3]))
            .fold(0.0, f64::max)
    }

    /// Twice the area of its corners, as a vector to the outside.
    pub fn normal(&self) -> Vec3 {
        let [a, b, c] = self.flat();
        (b - a).cross(c - a)
    }

    /// How far it bends out of the plane with this normal.
    pub fn rise(&self, normal: Vec3) -> f64 {
        let off = |p: &Point3| ((*p - self.points[0]).dot(normal) / normal.length()).abs();
        self.points[3..].iter().map(off).fold(0.0, f64::max)
    }

    /// The place with these barycentric coordinates.
    pub fn at(&self, [x, y, z]: [f64; 3]) -> Point3 {
        let [a, rest @ ..] = self.points;
        let weights = [y * y, z * z, 2.0 * x * y, 2.0 * y * z, 2.0 * z * x];
        rest.iter()
            .zip(weights)
            .fold(a, |p, (q, w)| p + (*q - a) * w)
    }

    /// How far a place is in front of it, if it is beside its inside.
    pub fn height_of(&self, p: Point3) -> Option<f64> {
        let [a, b, c, ab, bc, ca] = self.points;
        let (mut y, mut z) = (1.0 / 3.0, 1.0 / 3.0);
        let mut last = None;
        for _ in 0..6 {
            let x = 1.0 - y - z;
            let along = (ab - a) * x + (b - ab) * y + (bc - ca) * z;
            let up = (ca - a) * x + (bc - ab) * y + (c - ca) * z;
            let (along, up) = (along * 2.0, up * 2.0);
            let off = p - self.at([x, y, z]);
            let (d, e, f) = (along.dot(along), along.dot(up), up.dot(up));
            let (g, h) = (off.dot(along), off.dot(up));
            let all = d.mul_add(f, -(e * e));
            y += (g * f - h * e) / all;
            z += (h * d - g * e) / all;
            let normal = along.cross(up);
            last = Some(off.dot(normal) / normal.length());
        }
        let least = y.min(z).min(1.0 - y - z);
        last.filter(|height| least >= -1e-9 && height.is_finite())
    }

    /// How far another piece is in front of this one at least, and how far behind it.
    /// Less than zero means nothing.
    ///
    /// It is measured from a parabola over the plane of the corners that goes through
    /// the middles of the sides. That is a polynomial of degree four on each of the two,
    /// which stays between its least and its largest Bernstein coefficient. So two that
    /// run beside each other are told apart though no plane is between them.
    #[inline(never)]
    pub fn clearance(&self, other: &Self) -> [f64; 2] {
        let [a, b, c, ..] = self.points;
        let (e, f) = (b - a, c - a);
        let n = e.cross(f);
        let square = n.dot(n);
        if square.is_nan() || square <= 0.0 {
            return [f64::NEG_INFINITY; 2];
        }
        let (to_b, to_c) = (f.cross(n), n.cross(e));
        // Barycentric coordinates in the plane, and the height over it.
        let place = |p: Point3| {
            let p = p - a;
            let (y, z) = (p.dot(to_b) / square, p.dot(to_c) / square);
            ([1.0 - y - z, y, z], p.dot(n) / square.sqrt())
        };
        let own = self.points.map(place);
        let range = |at: &[([f64; 3], f64); 6]| {
            let polar = |i: usize, j: usize| {
                let ((p, high), (q, up)) = (at[i], at[j]);
                let bend = (0..3).map(|k| {
                    let l = (k + 1) % 3;
                    own[3 + k].1 * p[k].mul_add(q[l], p[l] * q[k])
                });
                0.5 * (high + up) - bend.sum::<f64>()
            };
            let third = |p: f64, q: f64| q.mul_add(2.0, p) / 3.0;
            let all = (0..3).flat_map(|k| {
                let (l, m) = ((k + 1) % 3, (k + 2) % 3);
                [
                    polar(k, k),
                    polar(k, 3 + k),
                    polar(l, 3 + k),
                    third(polar(k, l), polar(3 + k, 3 + k)),
                    third(polar(k, 3 + l), polar(3 + k, 3 + m)),
                ]
            });
            all.fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), d| {
                (lo.min(d), hi.max(d))
            })
        };
        let at = other.points.map(place);
        let ((a, b), (c, d)) = (range(&own), range(&at));
        // What rounding can make of it.
        let far = at.iter().flat_map(|(p, _)| p).map(|x| x.abs());
        let far = far.fold(1.0, f64::max);
        let high = own.iter().chain(&at).map(|(_, h)| h.abs());
        let slack = 1e-12 * far * far * high.fold(0.0, f64::max);
        [c - b - slack, a - d - slack]
    }

    /// Whether the piece has a point where all corners outside `shared`
    /// weigh nothing: on a node or an edge of the triangle.
    fn touches(&self, shared: [bool; 3]) -> bool {
        self.corners
            .iter()
            .any(|c| (0..3).all(|k| shared[k] || c[k] <= 0.0))
    }
}

/// Whether a plane has all of `p` on one side and all of `q` on the other,
/// among those along the sides of both. Never wrong when it says so.
#[inline(never)]
pub(crate) fn separate(p: &Piece, q: &Piece) -> bool {
    let sides = |t: [Point3; 3]| [t[1] - t[0], t[2] - t[1], t[0] - t[2]];
    let (e, f) = (sides(p.flat()), sides(q.flat()));
    let (n, m) = (e[0].cross(e[1]), f[0].cross(f[1]));
    let origin = p.points[0];
    let split = |axis: Vec3| {
        let range = |x: &Piece| {
            x.points
                .iter()
                .map(|c| (*c - origin).dot(axis))
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), d| {
                    (lo.min(d), hi.max(d))
                })
        };
        let ((a, b), (c, d)) = (range(p), range(q));
        let slack = 1e-12 * (b.abs() + a.abs() + c.abs() + d.abs());
        b + slack < c || d + slack < a
    };
    let unit = [0, 1, 2].map(|k| {
        let mut v = [0.0; 3];
        v[k] = 1.0;
        Vec3(v)
    });
    unit.into_iter().any(split)
        || split(n)
        || split(m)
        || e.iter().any(|x| f.iter().any(|y| split(x.cross(*y))))
        || e.iter().any(|x| split(n.cross(*x)))
        || f.iter().any(|x| split(m.cross(*x)))
}

/// Whether two curved triangles cross. `shared` marks the corners they have
/// in common; close to those they meet as they should, and are not tested.
fn bent_cross(p: &Piece, q: &Piece, shared: [[bool; 3]; 2], flat: f64) -> bool {
    if separate(p, q) {
        return false;
    }
    let meet = p.touches(shared[0]) && q.touches(shared[1]);
    let done = |x: &Piece| {
        if meet {
            x.level >= QUARTERINGS_MEETING
        } else {
            x.level == QUARTERINGS || x.bulge() <= flat
        }
    };
    match (done(p), done(q)) {
        (true, true) => !meet && flat_cross(p.flat(), q.flat()),
        (true, false) => q.quarters().iter().any(|x| bent_cross(p, x, shared, flat)),
        (false, false) if q.level < p.level => {
            q.quarters().iter().any(|x| bent_cross(p, x, shared, flat))
        }
        _ => p.quarters().iter().any(|x| bent_cross(x, q, shared, flat)),
    }
}

#[inline(never)]
pub(crate) fn flat_cross(p: [Point3; 3], q: [Point3; 3]) -> bool {
    if separated(p, q) || separated(q, p) {
        return false;
    }
    (0..3).any(|k| segment_meets(p[k], p[(k + 1) % 3], q))
        || (0..3).any(|k| segment_meets(q[k], q[(k + 1) % 3], p))
}

/// All pairs of curved triangles that cross, in index order, at most `limit`.
/// The nodes are three corners and the middles of the sides 01, 12 and 20.
///
/// Pairs without a common corner are tested if one of them is curved; flat
/// ones are left to [`crossing_pairs`]. Pairs with common corners are tested
/// if `near` marks one of them, except right at those corners. That takes far
/// more work, as no plane is between them.
#[must_use]
pub fn curved_crossing_pairs(
    positions: &[Point3],
    triangles: &[[u32; 6]],
    near: &[bool],
    limit: usize,
) -> Vec<[u32; 2]> {
    let pieces: Vec<Piece> = triangles
        .iter()
        .map(|t| Piece::whole(positions, *t))
        .collect();
    let flat: Vec<f64> = pieces.iter().map(|p| FLAT * p.longest()).collect();
    let curved: Vec<bool> = pieces
        .iter()
        .zip(&flat)
        .map(|(p, flat)| p.bulge() > 1e-3 * flat)
        .collect();
    let boxes: Vec<_> = pieces.iter().map(|p| box_around(p.points)).collect();
    let tree = BoxTree::new(boxes.clone());
    let corners = |i: usize| [triangles[i][0], triangles[i][1], triangles[i][2]];
    let mut out = Vec::new();
    let mut hits: Vec<u32> = Vec::new();
    for (i, bounds) in boxes.into_iter().enumerate() {
        hits.clear();
        tree.visit(bounds, |h| {
            let j = h as usize;
            if j <= i || !(curved[i] || curved[j]) {
                return;
            }
            let (s, t) = (corners(i), corners(j));
            let shared = [s.map(|v| t.contains(&v)), t.map(|v| s.contains(&v))];
            if shared[0].contains(&true) && !near[i] && !near[j] {
                return;
            }
            if bent_cross(&pieces[i], &pieces[j], shared, flat[i].min(flat[j])) {
                hits.push(h);
            }
        });
        hits.sort_unstable();
        for &j in &hits {
            out.push([i as u32, j]);
            if out.len() >= limit {
                return out;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    /// Two triangles one above the other, `gap` apart, the lower one bent up
    /// by `lift` at the middles of its sides.
    fn bent(gap: f64, lift: f64) -> (Vec<Point3>, Vec<[u32; 6]>) {
        let corners = [[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]];
        let middles = [[0.5, 0.0], [0.5, 0.5], [0.0, 0.5]];
        let mut positions = Vec::new();
        for (z, lift) in [(0.0, lift), (gap, 0.0)] {
            positions.extend(corners.map(|[x, y]| Point3::new(x, y, z)));
            positions.extend(middles.map(|[x, y]| Point3::new(x, y, z + lift)));
        }
        (positions, vec![[0, 1, 2, 3, 4, 5], [6, 7, 8, 9, 10, 11]])
    }

    #[test]
    fn curved_triangles_cross_where_they_bulge() {
        // The middle of the lower triangle is up by 4/3 of the lift.
        for (lift, crosses) in [(0.0, false), (0.149, false), (0.151, true), (0.4, true)] {
            let (positions, triangles) = bent(0.2, lift);
            let flat = triangles
                .iter()
                .map(|t| [t[0], t[1], t[2]])
                .collect::<Vec<_>>();
            assert!(crossing_pairs(&positions, &flat, 9).is_empty());
            let found = curved_crossing_pairs(&positions, &triangles, &[false; 2], 9);
            assert_eq!(!found.is_empty(), crosses, "{lift}");
        }
    }

    /// Two that run beside each other on two cylinders with one axis: no plane is
    /// between them, but a parabola is.
    #[test]
    fn a_parabola_is_between_triangles_on_two_cylinders() {
        let on = |radius: f64, turn: f64| {
            let at = |angle: f64, z: f64| {
                let (sin, cos) = (angle + turn).sin_cos();
                Point3::new(radius * cos, radius * sin, z)
            };
            let places = [at(0.0, 0.0), at(0.7, 0.0), at(0.0, 3.0)];
            let middles = [at(0.35, 0.0), at(0.35, 1.5), at(0.0, 1.5)];
            let all = [places, middles].concat();
            Piece::whole(&all, [0, 1, 2, 3, 4, 5])
        };
        let hole = on(5.0, 0.0);
        for turn in [-0.3, 0.0, 0.2] {
            for gap in [0.002, 0.01, 0.1, 1.0] {
                let pin = on(5.0 - gap, turn);
                assert!(gap > 0.5 || !separate(&hole, &pin), "{turn} {gap}");
                let [front, behind] = hole.clearance(&pin);
                // The side nodes are on the cylinder, what is between them is off it.
                assert!(front < 0.0 && behind < 1.05 * gap, "{front} {behind}");
                // Beside the first one the parabola leaves the cylinder.
                let lost = if turn == 0.0 { 0.0 } else { 0.05 };
                assert!(behind > 0.8 * gap - lost, "{turn} {gap}: {behind}");
                let [front, behind] = pin.clearance(&hole);
                assert!(behind < 0.0 && front < 1.05 * gap, "{front} {behind}");
            }
            // The same place, and across each other.
            for (radius, tilt) in [(5.0, 0.0), (4.99, 0.3), (5.01, -0.3)] {
                let mut other = on(radius, turn);
                for p in &mut other.points {
                    p.0[0] += tilt * (p.0[2] - 1.0);
                }
                for [front, behind] in [hole.clearance(&other), other.clearance(&hole)] {
                    assert!(front <= 0.0 && behind <= 0.0, "{turn} {radius}");
                }
            }
        }
        // A triangle without an area tells nothing.
        let mut flat = hole;
        flat.points = [flat.points[0]; 6];
        let told = flat.clearance(&hole);
        assert!(told.iter().all(|d| *d < 0.0 && d.is_infinite()));
    }

    #[test]
    fn curved_triangles_with_a_common_corner_are_tested_beside_it() {
        // The upper triangle starts at a corner of the lower one and rises
        // less than that bulges.
        let (mut positions, mut triangles) = bent(0.2, 0.2);
        triangles[1][0] = 0;
        positions[9] = Point3::new(0.5, 0.0, 0.1);
        positions[11] = Point3::new(0.0, 0.5, 0.1);
        let find = |positions: &[Point3], near| {
            curved_crossing_pairs(positions, &triangles, &[near, false], 9).len()
        };
        assert_eq!((find(&positions, true), find(&positions, false)), (1, 0));
        // Bent down they only meet at the corner.
        for p in &mut positions[3..6] {
            p.0[2] = -0.2;
        }
        assert_eq!(find(&positions, true), 0);
    }

    use super::*;

    fn pair(points: &[[f64; 3]], s: [u32; 3], t: [u32; 3]) -> bool {
        let p: Vec<Point3> = points
            .iter()
            .map(|c| Point3::new(c[0], c[1], c[2]))
            .collect();
        let forward = cross(&p, s, t);
        assert_eq!(forward, cross(&p, t, s), "the test must be symmetric");
        forward
    }

    const BASE: [[f64; 3]; 3] = [[0.0, 0.0, 0.0], [4.0, 0.0, 0.0], [0.0, 4.0, 0.0]];

    fn with(rest: &[[f64; 3]]) -> Vec<[f64; 3]> {
        BASE.iter().chain(rest).copied().collect()
    }

    #[test]
    fn disjoint_nodes() {
        let t = [3, 4, 5];
        let pierce = with(&[[1.0, 1.0, -1.0], [1.0, 1.0, 1.0], [2.0, 9.0, 1.0]]);
        assert!(pair(&pierce, [0, 1, 2], t));
        let above = with(&[[1.0, 1.0, 0.1], [1.0, 1.0, 1.0], [2.0, 9.0, 1.0]]);
        assert!(!pair(&above, [0, 1, 2], t));
        // Straddles the plane but passes beside the triangle.
        let beside = with(&[[3.0, 3.0, -1.0], [3.0, 3.0, 1.0], [9.0, 9.0, 1.0]]);
        assert!(!pair(&beside, [0, 1, 2], t));
        // Touches from above at one point.
        let touch = with(&[[1.0, 1.0, 0.0], [1.0, 1.0, 1.0], [2.0, 9.0, 1.0]]);
        assert!(pair(&touch, [0, 1, 2], t));
        // In the same plane: inside, and next to it.
        let inside = with(&[[0.5, 0.5, 0.0], [1.0, 0.5, 0.0], [0.5, 1.0, 0.0]]);
        assert!(pair(&inside, [0, 1, 2], t));
        let next = with(&[[5.0, 0.5, 0.0], [6.0, 0.5, 0.0], [5.0, 1.0, 0.0]]);
        assert!(!pair(&next, [0, 1, 2], t));
    }

    #[test]
    fn shared_nodes() {
        // One shared node, other triangle folded through this one.
        let through = with(&[[2.0, 1.0, 1.0], [2.0, 1.0, -1.0]]);
        assert!(pair(&through, [0, 1, 2], [0, 3, 4]));
        let away = with(&[[-2.0, 1.0, 1.0], [-2.0, 1.0, -1.0]]);
        assert!(!pair(&away, [0, 1, 2], [0, 3, 4]));
        // One shared node, same plane, overlapping and not.
        let over = with(&[[1.0, 0.5, 0.0], [0.5, 1.0, 0.0]]);
        assert!(pair(&over, [0, 1, 2], [0, 3, 4]));
        let fan = with(&[[-1.0, 0.5, 0.0], [-0.5, -1.0, 0.0]]);
        assert!(!pair(&fan, [0, 1, 2], [0, 3, 4]));
        // One shared edge: folded flat, opened flat, and bent.
        assert!(pair(&with(&[[1.0, 1.0, 0.0]]), [0, 1, 2], [1, 0, 3]));
        assert!(!pair(&with(&[[1.0, -1.0, 0.0]]), [0, 1, 2], [1, 0, 3]));
        assert!(!pair(&with(&[[1.0, 1.0, 0.1]]), [0, 1, 2], [1, 0, 3]));
    }

    #[test]
    fn finds_the_pair_in_a_mesh() {
        let p: Vec<Point3> = with(&[
            [1.0, 1.0, -1.0],
            [1.0, 1.0, 1.0],
            [2.0, 9.0, 1.0],
            [50.0, 0.0, 0.0],
            [51.0, 0.0, 0.0],
            [50.0, 1.0, 0.0],
        ])
        .iter()
        .map(|c| Point3::new(c[0], c[1], c[2]))
        .collect();
        let t = [[6, 7, 8], [0, 1, 2], [3, 4, 5]];
        assert_eq!(crossing_pairs(&p, &t, 10), vec![[1, 2]]);
        let more = [t[0], t[1], t[2], t[2], t[2]];
        let found = crossing_pairs(&p, &more, 10);
        assert_eq!(found.len(), 6);
        assert_eq!(crossing_pairs(&p, &more, 4), found[..4]);
    }
}
