//! Sharp edges inside one face.
//!
//! A spline can have a kink where two of its pieces meet, or where its two
//! ends close a loop. Such an edge is no edge between two faces, so nothing
//! would hold a node on it and the mesh would cut it off. The files that have
//! one are refused.
//!
//! Along every line between two pieces the normals just beside it are
//! compared, wherever the face lies on both sides. That is known from the
//! parameters of a triangulation of the face and from the exact edges around
//! it, so it does not depend on the size of the elements.
//!
//! A surface can also have a kink within a piece, where it stands still. That
//! is looked for in the way the normal turns between neighbouring triangles.
//! Halving the way between them again and again halves the turn as well on a
//! smooth face, however tight its bend, but not at a kink. The way goes along
//! the surface: straight across, the two walls of a slot would look like the
//! sides of a blade.

use openfea_tetra::math::{HashMap, Point3, Vec3};

use crate::MeshError;
use crate::carrier::{EdgeCarrier, FaceCarrier, LARGEST_KINK, Place, distance};
use crate::nearest::{Patch, is_closed};
use crate::part::{Part, Triangulation};

/// How often the way between two triangles is halved.
const HALVINGS: usize = 20;
/// How close to the line between two pieces the normals are read, as a part
/// of the pieces.
const BESIDE: f64 = 1e-6;
/// How far a face has to reach on both sides of a line, as a part of the
/// largest side of the part. An edge of the part may be this far from the
/// line and still be meant to run along it.
const REACH: f64 = 1e-4;

fn angle(a: Vec3, b: Vec3) -> f64 {
    a.cross(b).length().atan2(a.dot(b))
}

fn turn(a: &Place, b: &Place) -> f64 {
    match (a.normal, b.normal) {
        (Some(a), Some(b)) => angle(a, b),
        _ => 0.0,
    }
}

/// Refuse a part with a sharp edge inside a face. `extent` is the largest
/// side of the part.
///
/// # Errors
/// [`MeshError::SharpInside`] with the face and a place on the edge.
pub(crate) fn refuse_creases(
    part: &dyn Part,
    faces: &[FaceCarrier<'_>],
    edges: &HashMap<u32, Vec<EdgeCarrier<'_>>>,
    start: &Triangulation,
    extent: f64,
) -> Result<(), MeshError> {
    for (tag, face) in faces.iter().enumerate() {
        let tag = tag as u32;
        let Some(patch) = face.patch() else {
            continue;
        };
        let rims = part.face_edges(tag).iter();
        let region = Region {
            face,
            patch,
            tag,
            start,
            rims: rims.filter_map(|e| edges.get(e)).flatten().collect(),
            reach: REACH * extent,
        };
        if let Some((at, turned)) = region.kink() {
            return Err(sharp(tag, at, turned));
        }
    }
    turns_of_the_normal(faces, start)
}

fn sharp(face: u32, at: Point3, angle: f64) -> MeshError {
    MeshError::SharpInside {
        face,
        at,
        angle: angle.to_degrees(),
    }
}

/// A line on a patch where one parameter does not change.
#[derive(Clone, Copy)]
struct Line {
    /// Which parameter that is.
    axis: usize,
    /// Its value, on both sides of the line. The two differ at the seam of a
    /// closed surface.
    at: [f64; 2],
    is_seam: bool,
    /// Lengths of the pieces on both sides, in the parameter.
    width: [f64; 2],
}

impl Line {
    /// Parameters a step off the line on one side.
    fn beside(&self, side: usize, step: f64, along: f64) -> (f64, f64) {
        let across = if side == 0 {
            self.at[0] - step
        } else {
            self.at[1] + step
        };
        if self.axis == 0 {
            (across, along)
        } else {
            (along, across)
        }
    }

    /// Turn of the surface across the line.
    fn turn(&self, patch: &dyn Patch, along: f64) -> f64 {
        let [a, b] = [0, 1].map(|side| {
            let (u, v) = self.beside(side, BESIDE * self.width[side], along);
            let (_, su, sv) = patch.partials(u, v);
            su.cross(sv).normalize()
        });
        match (a, b) {
            (Some(a), Some(b)) => angle(a, b),
            _ => 0.0,
        }
    }
}

/// One face over its patch.
struct Region<'r, 'a> {
    face: &'r FaceCarrier<'a>,
    patch: &'r dyn Patch,
    tag: u32,
    start: &'r Triangulation,
    rims: Vec<&'r EdgeCarrier<'a>>,
    reach: f64,
}

impl Region<'_, '_> {
    /// A place where the face turns sharply, and by how much.
    fn kink(&self) -> Option<(Point3, f64)> {
        let sharp: Vec<Line> = self
            .lines()
            .into_iter()
            .filter(|(line, full)| self.may_turn(line, *full))
            .map(|(line, _)| line)
            .collect();
        if sharp.is_empty() {
            return None;
        }
        let triangles = self.triangles();
        sharp.iter().find_map(|line| {
            self.inside(line, &triangles)
                .or_else(|| self.across_rims(line))
        })
    }

    /// The lines between two pieces, and whether the knots there let the
    /// surface turn wherever it wants.
    fn lines(&self) -> Vec<(Line, bool)> {
        let (knots, domain) = (self.patch.knots(), self.patch.domain());
        let (degrees, closed) = (self.patch.degrees(), is_closed(self.patch));
        let mut out = Vec::new();
        for axis in 0..2 {
            let ends = ends_of(knots[axis], domain[axis]);
            for w in ends.windows(3) {
                let count = knots[axis].iter().filter(|k| k.to_bits() == w[1].to_bits());
                let line = Line {
                    axis,
                    at: [w[1]; 2],
                    is_seam: false,
                    width: [w[1] - w[0], w[2] - w[1]],
                };
                out.push((line, count.count() >= degrees[axis]));
            }
            if closed[axis] {
                let n = ends.len();
                let line = Line {
                    axis,
                    at: [ends[n - 1], ends[0]],
                    is_seam: true,
                    width: [ends[n - 1] - ends[n - 2], ends[1] - ends[0]],
                };
                out.push((line, true));
            }
        }
        out
    }

    /// Whether the surface turns anywhere along the line. With fewer knots it
    /// can do so only where it stands still, all along a piece.
    fn may_turn(&self, line: &Line, full: bool) -> bool {
        let other = 1 - line.axis;
        let ends = ends_of(self.patch.knots()[other], self.patch.domain()[other]);
        let per = if full { 8 } else { 2 };
        ends.windows(2).any(|w| {
            (0..per).any(|k| {
                let f = (f64::from(k) + 0.5) / f64::from(per);
                line.turn(self.patch, (w[1] - w[0]) * f + w[0]) > LARGEST_KINK
            })
        })
    }

    /// Whether two places are the same, as far as edges are ever exact.
    fn is_at(&self, uv: [f64; 2], p: Point3) -> bool {
        distance(self.patch.at(uv[0], uv[1]), p) <= self.reach
    }

    /// The triangles of the face in the plane of the parameters. Beyond a
    /// seam they go on outside the range.
    fn triangles(&self) -> Vec<[[f64; 2]; 3]> {
        let domain = self.patch.domain();
        let period = self.periods();
        let corners = self.start.triangles.iter().zip(&self.start.faces);
        corners
            .filter(|(_, face)| **face == self.tag)
            .filter_map(|(t, _)| {
                let at = t.map(|v| self.start.positions[v as usize]);
                let mut uv = [[0.0; 2]; 3];
                for k in 0..3 {
                    let foot = self.face.project(at[k], None)?;
                    uv[k] = [foot.uv.0, foot.uv.1];
                }
                for axis in 0..2 {
                    // At a pole the parameter around it can be anything.
                    let old = uv;
                    for k in 0..3 {
                        let mean = f64::midpoint(old[(k + 1) % 3][axis], old[(k + 2) % 3][axis]);
                        let mut moved = old[k];
                        moved[axis] = mean;
                        if self.is_at(moved, at[k]) {
                            uv[k][axis] = mean;
                        }
                    }
                    let top = uv.iter().map(|p| p[axis]).fold(domain[axis].0, f64::max);
                    for p in &mut uv {
                        if period[axis] > 0.0 && top - p[axis] > 0.5 * period[axis] {
                            p[axis] += period[axis];
                        }
                    }
                }
                Some(uv)
            })
            .collect()
    }

    fn periods(&self) -> [f64; 2] {
        let (domain, closed) = (self.patch.domain(), is_closed(self.patch));
        [0, 1].map(|k| {
            if closed[k] {
                domain[k].1 - domain[k].0
            } else {
                0.0
            }
        })
    }

    /// How far to go off the line at a place to be clearly beside it.
    fn step(&self, line: &Line, side: usize, along: f64) -> f64 {
        let (u, v) = line.beside(side, BESIDE * line.width[side], along);
        let (_, su, sv) = self.patch.partials(u, v);
        let speed = if line.axis == 0 { su } else { sv }.length();
        let widest = 0.25 * line.width[side];
        if speed * widest > self.reach {
            self.reach / speed
        } else {
            widest
        }
    }

    /// A kink on the line with triangles of the face on both sides of it.
    fn inside(&self, line: &Line, triangles: &[[[f64; 2]; 3]]) -> Option<(Point3, f64)> {
        let (a, b) = (line.axis, 1 - line.axis);
        let period = self.periods();
        let range = self.patch.domain()[b];
        let near = 0.25 * line.width[0].max(line.width[1]);
        let is_near = |x: f64, t: &[[f64; 2]; 3]| {
            t.iter().any(|p| p[a] >= x - near) && t.iter().any(|p| p[a] <= x + near)
        };
        let covered = |(u, v): (f64, f64)| {
            let mut places = vec![[u, v]];
            for axis in 0..2 {
                for k in 0..places.len() {
                    if period[axis] > 0.0 {
                        let mut p = places[k];
                        p[axis] += period[axis];
                        places.push(p);
                    }
                }
            }
            triangles
                .iter()
                .any(|t| places.iter().any(|p| holds(t, *p)))
        };
        for t in triangles {
            if !line.at.iter().any(|&x| is_near(x, t)) {
                continue;
            }
            let lo = t.iter().map(|p| p[b]).fold(f64::INFINITY, f64::min);
            let hi = t.iter().map(|p| p[b]).fold(f64::NEG_INFINITY, f64::max);
            for k in 0..5 {
                let mut along = (hi - lo) * (f64::from(k) + 0.5) / 5.0 + lo;
                if along > range.1 {
                    along -= period[b];
                }
                let along = along.clamp(range.0, range.1);
                let turned = line.turn(self.patch, along);
                if turned > LARGEST_KINK
                    && [0, 1].into_iter().all(|side| {
                        let step = self.step(line, side, along);
                        covered(line.beside(side, step, along))
                    })
                {
                    let (u, v) = line.beside(0, 0.0, along);
                    return Some((self.patch.at(u, v), turned));
                }
            }
        }
        None
    }

    /// A kink where an edge of the face runs from one side of the line to the
    /// other. Between two nodes on a round edge the triangles leave out a
    /// little of the face.
    fn across_rims(&self, line: &Line) -> Option<(Point3, f64)> {
        let (a, b) = (line.axis, 1 - line.axis);
        let period = self.periods();
        if line.is_seam {
            return None;
        }
        for rim in &self.rims {
            let mut last: Option<([f64; 2], f64)> = None;
            for &p in rim.samples() {
                let near = last.map(|(uv, _)| (uv[0], uv[1]));
                let foot = self.face.project(p, near)?;
                let uv = [foot.uv.0, foot.uv.1];
                // How far beside the line, and on which side.
                let side = |x: f64| {
                    let mut on = uv;
                    on[a] = x;
                    let away = distance(self.patch.at(on[0], on[1]), foot.point);
                    if uv[a] < x { -away } else { away }
                };
                let off = side(line.at[0]);
                if off.abs() <= self.reach {
                    continue;
                }
                if let Some((before, off_before)) = last
                    && off * off_before < 0.0
                    && (period[a] <= 0.0 || (uv[a] - before[a]).abs() <= 0.5 * period[a])
                {
                    let f = off_before.abs() / (off_before.abs() + off.abs());
                    let along = (uv[b] - before[b]) * f + before[b];
                    let turned = line.turn(self.patch, along);
                    if turned > LARGEST_KINK {
                        let (u, v) = line.beside(0, 0.0, along);
                        return Some((self.patch.at(u, v), turned));
                    }
                }
                last = Some((uv, off));
            }
        }
        None
    }
}

/// The range of a parameter and the different knots within it.
fn ends_of(knots: &[f64], (lo, hi): (f64, f64)) -> Vec<f64> {
    let mut out = vec![lo];
    for &k in knots {
        if k > out[out.len() - 1] && k < hi {
            out.push(k);
        }
    }
    out.push(hi);
    out
}

/// Whether a triangle has a point inside it or on its border.
fn holds(t: &[[f64; 2]; 3], p: [f64; 2]) -> bool {
    let turn = |k: usize| {
        let (a, b) = (t[k], t[(k + 1) % 3]);
        (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
    };
    let s = [turn(0), turn(1), turn(2)];
    let area = (s[0] + s[1] + s[2]).abs();
    let slack = 1e-9 * area;
    area > 0.0 && (s.iter().all(|x| *x >= -slack) || s.iter().all(|x| *x <= slack))
}

/// Refuse a fitted face whose normal jumps between two triangles.
fn turns_of_the_normal(faces: &[FaceCarrier<'_>], start: &Triangulation) -> Result<(), MeshError> {
    let mut centres: Vec<Option<Place>> = Vec::with_capacity(start.triangles.len());
    let mut sides: HashMap<(u32, u32), usize> = HashMap::default();
    for (i, (t, &tag)) in start.triangles.iter().zip(&start.faces).enumerate() {
        let face = &faces[tag as usize];
        if !face.is_fitted() {
            centres.push(None);
            continue;
        }
        let [a, b, c] = t.map(|v| start.positions[v as usize]);
        let sum: Vec3 = (b - a) + (c - a);
        let centre = face.project(a + sum * (1.0 / 3.0), None).map(|foot| Place {
            at: foot.point,
            uv: foot.uv,
            normal: foot.normal,
        });
        centres.push(centre);
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            let Some(other) = sides.insert((a.min(b), a.max(b)), i) else {
                continue;
            };
            if start.faces[other] != tag {
                continue;
            }
            let (Some(mut p), Some(mut q)) = (centres[i], centres[other]) else {
                continue;
            };
            let mut halvings = 0;
            let mut angle = turn(&p, &q);
            while angle > LARGEST_KINK && halvings < HALVINGS {
                let Some(half) = face.along(p, q, 0.5) else {
                    break;
                };
                let (before, after) = (turn(&p, &half), turn(&half, &q));
                if before > after {
                    (q, angle) = (half, before);
                } else {
                    (p, angle) = (half, after);
                }
                halvings += 1;
            }
            if angle > LARGEST_KINK {
                return Err(sharp(tag, p.at, angle));
            }
        }
    }
    Ok(())
}
