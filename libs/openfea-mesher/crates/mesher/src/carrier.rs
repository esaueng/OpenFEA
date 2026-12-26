//! The exact geometry of a part as the mesh uses it: closest points and
//! outward normals on faces, and arc length along edges.

use std::sync::Arc;

use openfea_tetra::math::Point3;

use crate::MeshError;
use crate::part::{Curve, Foot, Part, Surface};

/// One exact face with its outward side.
#[derive(Debug, Clone)]
pub struct FaceCarrier<'a> {
    surface: Arc<dyn Surface + 'a>,
    turned: bool,
}

impl<'a> FaceCarrier<'a> {
    /// Read a face.
    ///
    /// # Errors
    /// The kernel can not give the surface.
    pub fn new(part: &'a dyn Part, face: u32) -> Result<Self, MeshError> {
        Ok(Self {
            surface: part.surface(face)?,
            turned: false,
        })
    }

    /// Swap the outward side. The starting triangulation decides which side
    /// is out: a surface's own normal can point either way, for example on
    /// the lower nappe of a cone.
    pub fn turn_over(&mut self) {
        self.turned = !self.turned;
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
        let foot = self.surface.project(point, near)?;
        if !foot.point.0.iter().all(|c| c.is_finite()) {
            return None;
        }
        Some(Foot {
            normal: foot
                .normal
                .filter(|n| n.0.iter().all(|c| c.is_finite()))
                .map(|n| if self.turned { -n } else { n }),
            ..foot
        })
    }

    /// Largest absolute normal curvature at surface parameters `uv`.
    #[must_use]
    pub fn max_curvature(&self, uv: (f64, f64)) -> f64 {
        let k = self.surface.curvature(uv);
        if k.is_finite() { k.abs() } else { 0.0 }
    }
}

/// One exact edge curve with an arc-length table.
#[derive(Debug, Clone)]
pub struct EdgeCarrier<'a> {
    curve: Arc<dyn Curve + 'a>,
    params: Vec<f64>,
    points: Vec<Point3>,
    lengths: Vec<f64>,
}

impl<'a> EdgeCarrier<'a> {
    /// Read an edge and sample it.
    ///
    /// # Errors
    /// The kernel can not give the curve.
    pub fn new(part: &'a dyn Part, edge: u32) -> Result<Self, MeshError> {
        let curve = part.curve(edge)?;
        let (t0, t1) = curve.range();
        let n = curve.pieces().max(1);
        let mut params = Vec::with_capacity(n + 1);
        let mut points = Vec::with_capacity(n + 1);
        let mut lengths = Vec::with_capacity(n + 1);
        let mut total = 0.0;
        for i in 0..=n {
            let t = (t1 - t0) * i as f64 / n as f64 + t0;
            let p = curve.at(t);
            if let Some(&last) = points.last() {
                total += distance(last, p);
            }
            params.push(t);
            points.push(p);
            lengths.push(total);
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
    /// Total length of the edge.
    #[must_use]
    pub fn length(&self) -> f64 {
        self.lengths.last().copied().unwrap_or(0.0)
    }

    /// Exact point at arc length `s`, found through the sample table.
    #[must_use]
    pub fn at(&self, s: f64) -> Point3 {
        self.curve.at(self.param_at(s))
    }

    /// Curve parameter at arc length `s`.
    fn param_at(&self, s: f64) -> f64 {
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
        let mut best = (f64::INFINITY, 0_usize, 0.0_f64);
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
        let [start, end] = self.curve.ends();
        distance(start, end) <= 1e-9 * (1.0 + self.length()) && self.length() > 0.0
    }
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
            let mut carrier = FaceCarrier::new(&part, face).unwrap();
            let at = Point3::new(2.0, 0.0, 5.0);
            let foot = carrier.project(at, None).unwrap();
            let inside = Point3::new(0.0, 0.0, 5.0);
            assert!(foot.normal.unwrap().dot(foot.point - inside) > 0.0);
            carrier.turn_over();
            let turned = carrier.project(at, None).unwrap();
            assert_eq!(turned.normal, foot.normal.map(|n| -n));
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
