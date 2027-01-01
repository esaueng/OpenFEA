//! The exact geometry of a part as the mesh uses it: closest points and
//! outward normals on faces, and arc length along edges.

use std::sync::Arc;

use openfea_tetra::math::{Point3, Vec3};

use crate::MeshError;
use crate::nearest::Patch;
use crate::part::{Curve, Foot, Part, Surface};

/// One exact face with its outward side.
#[derive(Debug, Clone)]
pub struct FaceCarrier<'a> {
    surface: Arc<dyn Surface + 'a>,
}

impl<'a> FaceCarrier<'a> {
    /// Read a face.
    ///
    /// # Errors
    /// The kernel can not give the surface.
    pub fn new(part: &'a dyn Part, face: u32) -> Result<Self, MeshError> {
        Ok(Self {
            surface: part.surface(face)?,
        })
    }

    /// Its surface.
    pub(crate) fn surface(&self) -> Arc<dyn Surface + 'a> {
        Arc::clone(&self.surface)
    }

    /// Whether the surface is a plane, where every mesh edge is exact.
    #[must_use]
    pub fn is_planar(&self) -> bool {
        self.surface.is_planar()
    }

    /// Whether the surface may be a fit to another one.
    #[must_use]
    pub fn is_fitted(&self) -> bool {
        self.surface.is_fitted()
    }

    /// Closest point to `point`. `near` holds the parameters of a nearby
    /// point, which saves splines a search of the whole surface.
    #[must_use]
    pub fn project(&self, point: Point3, near: Option<(f64, f64)>) -> Option<Foot> {
        if !point.0.iter().all(|c| c.is_finite()) {
            return None;
        }
        let foot = self.surface.project(point, near)?;
        if !foot.point.0.iter().all(|c| c.is_finite()) {
            return None;
        }
        Some(Foot {
            normal: foot.normal.filter(|n| n.0.iter().all(|c| c.is_finite())),
            ..foot
        })
    }

    /// A place a part `f` of the way along a fitted surface between two
    /// places on it.
    #[must_use]
    pub fn along(&self, from: Place, to: Place, f: f64) -> Option<Place> {
        let foot = self.surface.between(from.uv, to.uv, f)?;
        let finite = |v: [f64; 3]| v.iter().all(|c| c.is_finite());
        finite(foot.point.0).then(|| Place {
            at: foot.point,
            uv: foot.uv,
            normal: foot.normal.filter(|n| finite(n.0)),
        })
    }

    /// The pieces of a fitted surface.
    #[must_use]
    pub fn patch(&self) -> Option<&dyn Patch> {
        self.surface.patch()
    }

    /// Largest absolute normal curvature at surface parameters `uv`.
    #[must_use]
    pub fn max_curvature(&self, uv: (f64, f64)) -> f64 {
        let k = self.surface.curvature(uv);
        if k.is_finite() { k.abs() } else { 0.0 }
    }
}

impl FaceCarrier<'_> {
    /// The exact point between two nodes of the face, given with their
    /// parameters and normals: the foot of the point halfway between them.
    ///
    /// One face can run along both sides of a narrow slot, and then the other
    /// side may be closer. The foot is therefore looked for from the nodes.
    #[must_use]
    pub fn between(&self, ends: [Place; 2]) -> Place {
        let half = ends[0].at + (ends[1].at - ends[0].at) * 0.5;
        let flat = Place {
            at: half,
            uv: ends[0].uv,
            normal: ends[0].normal,
        };
        if self.is_planar() {
            return flat;
        }
        ends.iter()
            .filter_map(|e| self.project(half, Some(e.uv)))
            .reduce(|a, b| {
                if distance(b.point, half) < distance(a.point, half) {
                    b
                } else {
                    a
                }
            })
            .or_else(|| self.project(half, None))
            .map_or(flat, |foot| Place {
                at: foot.point,
                uv: foot.uv,
                normal: foot.normal,
            })
    }
}

/// A node on a face.
#[derive(Debug, Clone, Copy)]
pub struct Place {
    /// Where it is.
    pub at: Point3,
    /// Surface parameters.
    pub uv: (f64, f64),
    /// Outward normal, where the surface has one.
    pub normal: Option<Vec3>,
}

/// One exact edge curve, or a piece of it between two sharp corners, with an
/// arc-length table.
#[derive(Debug, Clone)]
pub struct EdgeCarrier<'a> {
    curve: Arc<dyn Curve + 'a>,
    params: Vec<f64>,
    points: Vec<Point3>,
    lengths: Vec<f64>,
}

/// How much longer one half of a piece of an edge may be than the other.
const UNEVEN: f64 = 1.5;
/// How much longer the two halves may be than the piece; a turn of 10 degrees.
const BENT: f64 = 1.001;
/// How often a piece may be halved. A curve that is still uneven then jumps.
const HALVINGS: usize = 40;
/// Most pieces of one edge.
const MOST_PIECES: usize = 20_000;
/// Two corners closer together than this part of the edge are one.
const SAME_CORNER: f64 = 1e-4;

impl<'a> EdgeCarrier<'a> {
    /// Read an edge and sample it, from one end to the other.
    ///
    /// # Errors
    /// The kernel can not give the curve, or it is not one: it jumps, or has
    /// places that are not numbers.
    pub fn new(part: &'a dyn Part, edge: u32) -> Result<Self, MeshError> {
        let curve = part.curve(edge)?;
        let range = curve.range();
        Self::over(curve, range, edge)
    }

    /// Read an edge as pieces that turn sharply only where one ends and the
    /// next starts. Nearly always that is a single one.
    ///
    /// # Errors
    /// As [`Self::new`].
    pub fn pieces(part: &'a dyn Part, edge: u32) -> Result<Vec<Self>, MeshError> {
        let whole = Self::new(part, edge)?;
        let (t0, t1) = whole.curve.range();
        let apart = SAME_CORNER * whole.length();
        let mut cuts = vec![(t0, 0.0)];
        for t in corners(whole.curve.as_ref()) {
            let s = whole.length_at(t);
            let last = cuts[cuts.len() - 1].1;
            if s - last > apart && whole.length() - s > apart {
                cuts.push((t, s));
            }
        }
        if cuts.len() == 1 {
            return Ok(vec![whole]);
        }
        cuts.push((t1, whole.length()));
        cuts.windows(2)
            .map(|w| Self::over(Arc::clone(&whole.curve), (w[0].0, w[1].0), edge))
            .collect()
    }

    /// The curve that it follows.
    pub(crate) fn curve(&self) -> Arc<dyn Curve + 'a> {
        Arc::clone(&self.curve)
    }

    /// A piece of it between two arc lengths.
    ///
    /// # Errors
    /// As [`Self::new`].
    pub(crate) fn piece(&self, s: [f64; 2], edge: u32) -> Result<Self, MeshError> {
        let [from, to] = s.map(|s| self.param_at(s));
        Self::over(self.curve(), (from, to), edge)
    }

    fn over(
        curve: Arc<dyn Curve + 'a>,
        (t0, t1): (f64, f64),
        edge: u32,
    ) -> Result<Self, MeshError> {
        let n = curve.pieces().max(1);
        let place = |i: usize| (t1 - t0) * i as f64 / n as f64 + t0;
        let marks: Vec<Point3> = (0..=n).map(|i| curve.at(place(i))).collect();
        let rough: f64 = marks.windows(2).map(|w| distance(w[0], w[1])).sum();
        if !rough.is_finite() {
            return Err(MeshError::UnusableEdge { edge });
        }
        let mut params = vec![t0];
        let mut points = vec![marks[0]];
        let mut lengths = vec![0.0];
        let mut total = 0.0;
        for i in 1..=n {
            // A piece that the curve runs through unevenly, or that spans a
            // bend, is halved. Where it stands still there is nothing to
            // measure.
            let mut open = vec![(place(i), marks[i], 0)];
            while let (Some(&(t, p, depth)), Some(&s), Some(&q)) =
                (open.last(), params.last(), points.last())
            {
                let half = f64::midpoint(s, t);
                let middle = curve.at(half);
                let (before, after) = (distance(q, middle), distance(middle, p));
                let even = before.max(after) <= UNEVEN * before.min(after)
                    && before + after <= BENT * distance(q, p);
                if !even && n > 1 && before + after > 1e-6 * rough {
                    if depth == HALVINGS || params.len() > MOST_PIECES {
                        return Err(MeshError::UnusableEdge { edge });
                    }
                    if let Some(end) = open.last_mut() {
                        end.2 = depth + 1;
                    }
                    open.push((half, middle, depth + 1));
                    continue;
                }
                total += distance(q, p);
                params.push(t);
                points.push(p);
                lengths.push(total);
                open.pop();
            }
        }
        Ok(Self {
            curve,
            params,
            points,
            lengths,
        })
    }
}

impl EdgeCarrier<'_> {
    /// Total length of the edge or piece.
    #[must_use]
    pub fn length(&self) -> f64 {
        self.lengths.last().copied().unwrap_or(0.0)
    }

    /// Exact point at arc length `s`, found through the sample table.
    #[must_use]
    pub fn at(&self, s: f64) -> Point3 {
        self.curve.at(self.param_at(s))
    }

    /// Exact point between two arc lengths that is equally far from the
    /// points there. Where the curve bends more towards one end, that is not
    /// half the way along it.
    #[must_use]
    pub fn halfway(&self, s: [f64; 2]) -> Point3 {
        let ends = s.map(|s| self.at(s));
        let ahead = |p: Point3| distance(p, ends[0]) - distance(p, ends[1]);
        let (mut lo, mut hi) = (s[0].min(s[1]), s[0].max(s[1]));
        let sign = if s[0] <= s[1] { 1.0 } else { -1.0 };
        let middle = self.at(f64::midpoint(lo, hi));
        if ahead(middle).abs() <= 1e-9 * distance(ends[0], ends[1]) {
            return middle;
        }
        for _ in 0..40 {
            let half = f64::midpoint(lo, hi);
            if ahead(self.at(half)) * sign < 0.0 {
                lo = half;
            } else {
                hi = half;
            }
        }
        self.at(f64::midpoint(lo, hi))
    }

    /// The two ends.
    #[must_use]
    pub fn ends(&self) -> [Point3; 2] {
        [self.points[0], self.points[self.points.len() - 1]]
    }

    /// Points along the edge that follow it within a turn of about ten
    /// degrees.
    #[must_use]
    pub fn samples(&self) -> &[Point3] {
        &self.points
    }

    /// The parameters of the curve at both ends.
    pub(crate) fn range(&self) -> [f64; 2] {
        [self.params[0], self.params[self.params.len() - 1]]
    }

    /// Arc length at a curve parameter.
    pub(crate) fn length_at(&self, t: f64) -> f64 {
        let up = self.params[self.params.len() - 1] >= self.params[0];
        let before = |x: f64| if up { x < t } else { x > t };
        let i = self
            .params
            .partition_point(|&x| before(x))
            .clamp(1, self.params.len() - 1);
        let (a, b) = (self.params[i - 1], self.params[i]);
        // Steps have some length: the parameter runs through them.
        let f = ((t - a) / (b - a)).clamp(0.0, 1.0);
        (self.lengths[i] - self.lengths[i - 1]) * f + self.lengths[i - 1]
    }

    /// Curve parameter at arc length `s`.
    pub(crate) fn param_at(&self, s: f64) -> f64 {
        let i = self
            .lengths
            .partition_point(|&l| l < s)
            .clamp(1, self.lengths.len() - 1);
        let (l0, l1) = (self.lengths[i - 1], self.lengths[i]);
        let f = if l1 > l0 {
            ((s - l0) / (l1 - l0)).clamp(0.0, 1.0)
        } else {
            0.0
        };
        (self.params[i] - self.params[i - 1]) * f + self.params[i - 1]
    }

    /// Arc length of the closest point to `p`, and its distance.
    #[must_use]
    pub fn locate(&self, p: Point3) -> (f64, f64) {
        let mut best = (f64::INFINITY, 1_usize, 0.0_f64);
        for i in 1..self.points.len() {
            let (a, b) = (self.points[i - 1], self.points[i]);
            let ab = b - a;
            let len2 = ab.dot(ab);
            let f = if len2 > 0.0 {
                ((p - a).dot(ab) / len2).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let d = distance(a + ab * f, p);
            if d < best.0 {
                best = (d, i, f);
            }
        }
        let (_, i, f) = best;
        let guess = (self.lengths[i] - self.lengths[i - 1]) * f + self.lengths[i - 1];
        // Golden-section search over the neighbouring samples: the distance
        // to a smooth curve has one minimum there.
        let mut lo = self.lengths[i.saturating_sub(2)];
        let mut hi = self.lengths[(i + 1).min(self.lengths.len() - 1)];
        let ratio = 0.618_033_988_749_894_9_f64;
        let mut m1 = (hi - lo) * -ratio + hi;
        let mut m2 = (hi - lo) * ratio + lo;
        let (mut d1, mut d2) = (distance(self.at(m1), p), distance(self.at(m2), p));
        for _ in 0..48 {
            if d1 <= d2 {
                hi = m2;
                m2 = m1;
                d2 = d1;
                m1 = (hi - lo) * -ratio + hi;
                d1 = distance(self.at(m1), p);
            } else {
                lo = m1;
                m1 = m2;
                d1 = d2;
                m2 = (hi - lo) * ratio + lo;
                d2 = distance(self.at(m2), p);
            }
        }
        [guess, f64::midpoint(lo, hi), 0.0, self.length()]
            .into_iter()
            .map(|s| (s, distance(self.at(s), p)))
            .fold((0.0, f64::INFINITY), |a, b| if b.1 < a.1 { b } else { a })
    }

    /// Curvature samples as `(arc length, point, curvature)`, taken from the
    /// turning of consecutive table chords.
    #[must_use]
    pub fn curvatures(&self) -> Vec<(f64, Point3, f64)> {
        let mut out = Vec::new();
        for i in 1..self.points.len().saturating_sub(1) {
            let a = self.points[i] - self.points[i - 1];
            let b = self.points[i + 1] - self.points[i];
            let (la, lb) = (a.length(), b.length());
            if la > 0.0 && lb > 0.0 {
                let turn = a.cross(b).length().atan2(a.dot(b));
                out.push((self.lengths[i], self.points[i], 2.0 * turn / (la + lb)));
            }
        }
        out
    }

    /// Total turning of the tangent, in radians.
    #[must_use]
    pub fn turning(&self) -> f64 {
        (1..self.points.len().saturating_sub(1))
            .map(|i| {
                let a = self.points[i] - self.points[i - 1];
                let b = self.points[i + 1] - self.points[i];
                a.cross(b).length().atan2(a.dot(b))
            })
            .sum()
    }

    /// Whether the curve ends where it starts.
    #[must_use]
    pub fn is_closed(&self) -> bool {
        let [start, end] = self.ends();
        distance(start, end) <= 1e-9 * (1.0 + self.length()) && self.length() > 0.0
    }
}

/// Sharpest turn of an exact face or edge that is taken for the leftover of a
/// fit and not for a corner, in radians.
pub const LARGEST_KINK: f64 = 0.1;

/// Parameters inside a curve where its direction jumps, from start to end.
fn corners(curve: &dyn Curve) -> Vec<f64> {
    let (t0, t1) = curve.range();
    let (lo, hi) = (t0.min(t1), t0.max(t1));
    let mut marks = vec![lo];
    for &k in curve.knots() {
        if k > marks[marks.len() - 1] && k < hi {
            marks.push(k);
        }
    }
    marks.push(hi);
    let mut out: Vec<f64> = marks
        .windows(3)
        .filter(|w| turns_at(curve, [w[0], w[1], w[2]]))
        .map(|w| w[1])
        .collect();
    if t1 < t0 {
        out.reverse();
    }
    out
}

/// Whether the curve has a corner at the middle one of three knots, seen from
/// very close by on both sides.
fn turns_at(curve: &dyn Curve, [before, knot, after]: [f64; 3]) -> bool {
    let at = curve.at(knot);
    let far = at.0.iter().fold(1e-3, |m: f64, c| m.max(c.abs()));
    // Where the curve all but stands still it takes a longer look.
    for near in [1e-5, 1e-3] {
        let into = at - curve.at((before - knot) * near + knot);
        let out = curve.at((after - knot) * near + knot) - at;
        if into.length().min(out.length()) > 1e-12 * far {
            return into.cross(out).length().atan2(into.dot(out)) > LARGEST_KINK;
        }
    }
    false
}

/// Distance between two points.
#[must_use]
pub fn distance(a: Point3, b: Point3) -> f64 {
    (a - b).length()
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::panic)]
    use super::*;
    use crate::remus::shapes;

    #[test]
    fn feet_are_on_the_surface_and_normals_point_out() {
        for shape in [
            shapes::cylinder(3.0, 10.0),
            shapes::cone(4.0, 1.0, 6.0),
            shapes::sphere(5.0, 16),
            shapes::torus(8.0, 2.0),
        ] {
            let part = shape.part();
            for face in 0..part.face_count() as u32 {
                let carrier = FaceCarrier::new(&part, face).unwrap();
                // Points just inside and outside a known surface point must
                // both come back to it, along the outward normal.
                let start = carrier.project(Point3::new(1.3, 2.1, 0.7), None).unwrap();
                let n = start.normal.unwrap();
                assert!((n.length() - 1.0).abs() < 1e-12);
                for off in [-0.2, 0.2] {
                    let back = carrier.project(start.point + n * off, None).unwrap();
                    assert!(distance(back.point, start.point) < 1e-9);
                    assert!(back.normal.unwrap().dot(n) > 1.0 - 1e-12);
                }
            }
        }
        // Outward: the side of the cylinder points away from its axis.
        let shape = shapes::cylinder(3.0, 10.0);
        let part = shape.part();
        for face in 0..part.face_count() as u32 {
            let carrier = FaceCarrier::new(&part, face).unwrap();
            let at = Point3::new(2.0, 0.0, 5.0);
            let foot = carrier.project(at, None).unwrap();
            let inside = Point3::new(0.0, 0.0, 5.0);
            assert!(foot.normal.unwrap().dot(foot.point - inside) > 0.0);
        }
    }

    #[test]
    fn edges_measure_arc_length() {
        let shape = shapes::cylinder(3.0, 10.0);
        let part = shape.part();
        let mut circles = 0;
        for edge in 0..part.edge_count() as u32 {
            let carrier = EdgeCarrier::new(&part, edge).unwrap();
            if !carrier.is_closed() {
                continue;
            }
            circles += 1;
            let full = 6.0 * std::f64::consts::PI;
            assert!((carrier.length() - full).abs() < 1e-3 * full);
            assert!((carrier.turning() - std::f64::consts::TAU).abs() < 0.1);
            for (_, _, k) in carrier.curvatures() {
                assert!((k - 1.0 / 3.0).abs() < 1e-3, "{k}");
            }
            let p = carrier.at(carrier.length() * 0.3);
            let (s, d) = carrier.locate(p);
            assert!(d < 1e-9 && (s - carrier.length() * 0.3).abs() < 1e-6);
        }
        assert_eq!(circles, 2);
    }
}
