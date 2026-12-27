//! Elements that are longer along a straight pipe or bar than across it.
//!
//! Round a pipe the elements have to be small, and with equal sides a long
//! one needs far more of them than its solution does: along it stresses change
//! slowly. So the straight pieces of the part (`straight`) are drawn
//! together, the shorter part is meshed like any other, and the mesh is pulled
//! back to the full length. The elements then have the wanted size across and
//! up to [`LARGEST`] times that along.
//!
//! This is a mesh for a metric that is stretched one way, as in Borouchaki,
//! George, Hecht, Laug and Saltel, "Delaunay mesh generation governed by
//! metric specifications" (Finite Elements in Analysis and Design 25, 1997),
//! for the case where one map of space makes that metric the usual one. The
//! exact tests, the sizes and the measures of shape stay those for elements
//! with equal sides, and a part that is not stretched never comes here.
//!
//! The map is linear between planes square to the piece, and moves everything
//! beyond a piece as a whole. The starting triangulation is cut at these
//! planes. Within a piece every section is the same, so a drawn together face
//! is a piece of the same surface, and the closest point on it lies in the same
//! section. Everything is checked at the full length: the surface mesh, the
//! tetrahedra and the elements with ten nodes.

use std::sync::Arc;

use openfea_tetra::math::{HashMap, Point3, Vec3};

use crate::MeshError;
use crate::carrier::{EdgeCarrier, FaceCarrier, distance};
use crate::part::{Curve, Foot, KernelError, Part, Surface, Triangulation};
use crate::prepare::Prepared;
use crate::seed::Chain;

/// Largest length of an element along a straight piece, as a multiple of its
/// size across.
///
/// This is a choice and not a derived limit. Up to here pipes in bending,
/// tension, torsion and under pressure move as with equal sides within a fifth
/// of a percent, and their stresses are about as accurate. With six the worst
/// shapes come close to what the app refuses. `docs/architecture/mesher.md` has
/// the figures.
pub const LARGEST: f64 = 4.0;

/// Triangles of the kernel from which on it is asked for fewer.
const MANY: usize = 100_000;
/// Turn between two of those, in radians: thirteen around a circle.
const WIDE_TURN: f64 = 0.5;

/// How elements were made longer along the straight pieces of the part to stay
/// within [`crate::MeshOptions::max_nodes`].
#[derive(Debug, Clone, PartialEq)]
pub struct Stretching {
    /// Largest length along a piece for the same size across, at most
    /// [`LARGEST`].
    pub factor: f64,
    /// The straight pieces, without their ends, where nothing is stretched.
    pub runs: Vec<Run>,
    /// Nodes the size asked for needs without this, if such a mesh was finished
    /// and the elements are not smaller than asked for.
    pub needed_nodes: Option<usize>,
    /// The limit.
    pub max_nodes: usize,
}

/// A piece of the part with longer elements.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Run {
    /// Where the elements start to get longer, in the middle of the piece's
    /// section.
    pub ends: [Point3; 2],
    /// How much longer they are halfway between.
    pub factor: f64,
}

/// A place along a direction, before and after, and the stretch from there on.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Mark {
    pub long: f64,
    pub short: f64,
    pub factor: f64,
}

/// Pieces along one direction drawn together.
#[derive(Debug, Clone)]
pub(crate) struct Step {
    pub way: Vec3,
    /// In ascending order.
    pub marks: Vec<Mark>,
}

impl Step {
    pub(crate) fn shorten(&self, p: Point3) -> Point3 {
        let at = self.way.dot(Vec3(p.0));
        let i = self.marks.partition_point(|m| m.long <= at);
        let to = i.checked_sub(1).map_or(at, |i| {
            let m = self.marks[i];
            (at - m.long) / m.factor + m.short
        });
        p + self.way * (to - at)
    }

    fn lengthen(&self, p: Point3) -> Point3 {
        let at = self.way.dot(Vec3(p.0));
        let i = self.marks.partition_point(|m| m.short <= at);
        let to = i.checked_sub(1).map_or(at, |i| {
            let m = self.marks[i];
            (at - m.short) * m.factor + m.long
        });
        p + self.way * (to - at)
    }

    /// The largest stretch between two places.
    fn largest(&self, a: Point3, b: Point3) -> f64 {
        let [a, b] = [a, b].map(|p| self.way.dot(Vec3(p.0)));
        let first = self.marks.partition_point(|m| m.long <= a.min(b));
        let last = self.marks.partition_point(|m| m.long < a.max(b));
        self.marks[first.saturating_sub(1)..last]
            .iter()
            .map(|m| m.factor)
            .fold(1.0, f64::max)
    }
}

/// The map from the part to the shorter one that is meshed.
#[derive(Debug, Clone, Default)]
pub(crate) struct Map {
    /// One after another.
    pub steps: Vec<Step>,
    pub runs: Vec<Run>,
}

impl Map {
    /// From the part to the shorter one.
    pub(crate) fn shorten(&self, p: Point3) -> Point3 {
        self.steps.iter().fold(p, |p, step| step.shorten(p))
    }

    /// Back from there.
    pub(crate) fn lengthen(&self, p: Point3) -> Point3 {
        self.steps.iter().rev().fold(p, |p, step| step.lengthen(p))
    }

    /// The largest stretch there is.
    pub(crate) fn factor(&self) -> f64 {
        self.runs.iter().map(|r| r.factor).fold(1.0, f64::max)
    }

    /// Whether the shorter part has a straight line for the one from `p` to
    /// `q`.
    fn keeps_line(&self, p: Point3, q: Point3) -> bool {
        let (mut p, mut q) = (p, q);
        self.steps.iter().all(|step| {
            let along = q - p;
            let is_across = along.cross(step.way).length() > 1e-10 * along.length();
            let is_kept = !is_across || step.largest(p, q) <= 1.0;
            (p, q) = (step.shorten(p), step.shorten(q));
            is_kept
        })
    }
}

/// The shorter part.
pub(crate) struct Shorter<'p> {
    part: &'p dyn Part,
    map: Arc<Map>,
    vertices: Vec<Point3>,
}

impl<'p> Shorter<'p> {
    pub(crate) fn new(part: &'p dyn Part, map: &Arc<Map>) -> Self {
        Self {
            part,
            map: Arc::clone(map),
            vertices: part.vertices().iter().map(|&p| map.shorten(p)).collect(),
        }
    }
}

impl Part for Shorter<'_> {
    fn face_count(&self) -> usize {
        self.part.face_count()
    }

    fn surface(&self, face: u32) -> Result<Arc<dyn Surface + '_>, KernelError> {
        Ok(Arc::new(ShorterSurface {
            surface: self.part.surface(face)?,
            map: Arc::clone(&self.map),
        }))
    }

    fn face_edges(&self, face: u32) -> &[u32] {
        self.part.face_edges(face)
    }

    fn curve(&self, edge: u32) -> Result<Arc<dyn Curve + '_>, KernelError> {
        let curve = self.part.curve(edge)?;
        let ends = curve.ends();
        let range = curve.range();
        let line = (curve.pieces() == 1 && self.map.keeps_line(ends[0], ends[1]))
            .then(|| [range.0, range.1].map(|t| self.map.shorten(curve.at(t))));
        Ok(Arc::new(ShorterCurve {
            curve,
            map: Arc::clone(&self.map),
            line,
        }))
    }

    fn vertices(&self) -> &[Point3] {
        &self.vertices
    }

    fn triangulate(&self, chord: f64, turn: f64) -> Result<Triangulation, KernelError> {
        let mut out = self.part.triangulate(chord, turn)?;
        // A round face with a hole can come as needles by the hundred
        // thousand, each of which would be cut many times.
        if out.triangles.len() > MANY && turn < WIDE_TURN {
            let fewer = self.part.triangulate(chord, WIDE_TURN)?;
            if fewer.triangles.len() < out.triangles.len() {
                out = fewer;
            }
        }
        self.map.shorten_all(&mut out);
        Ok(out)
    }
}

impl Map {
    /// Cut a triangulation where the stretch changes and shorten it.
    pub(crate) fn shorten_all(&self, out: &mut Triangulation) {
        for step in &self.steps {
            for mark in &step.marks {
                cut(out, step.way, mark.long);
            }
            for p in &mut out.positions {
                *p = step.shorten(*p);
            }
        }
    }
}

/// Divide the triangles that reach through a plane, so that none does.
fn cut(all: &mut Triangulation, way: Vec3, at: f64) {
    let off: Vec<f64> = all
        .positions
        .iter()
        .map(|p| {
            let off = way.dot(Vec3(p.0)) - at;
            // A corner this close is on the plane.
            if off.abs() <= 1e-9 * (1.0 + at.abs()) {
                0.0
            } else {
                off
            }
        })
        .collect();
    let mut made: HashMap<(u32, u32), u32> = HashMap::default();
    for i in 0..all.triangles.len() {
        let t = all.triangles[i];
        let side = t.map(|v| off[v as usize]);
        let reaches = side.iter().any(|&x| x < 0.0) && side.iter().any(|&x| x > 0.0);
        if !reaches {
            continue;
        }
        // The corner alone on its side, or between one on each side.
        let k = (0..3)
            .find(|&k| {
                let [a, b, c] = [side[k], side[(k + 1) % 3], side[(k + 2) % 3]];
                (a < 0.0 && b >= 0.0 && c >= 0.0) || (a > 0.0 && b <= 0.0 && c <= 0.0)
            })
            .unwrap_or(0);
        let [a, b, c] = [t[k], t[(k + 1) % 3], t[(k + 2) % 3]];
        let positions = &mut all.positions;
        let mut on = |x: u32| {
            let f = off[a as usize] / (off[a as usize] - off[x as usize]);
            if off[x as usize] == 0.0 {
                return x;
            }
            *made.entry((a.min(x), a.max(x))).or_insert_with(|| {
                let (p, q) = (positions[a as usize], positions[x as usize]);
                positions.push(p + (q - p) * f);
                positions.len() as u32 - 1
            })
        };
        let (p, q) = (on(b), on(c));
        let mut pieces = vec![[a, p, q]];
        match (p == b, q == c) {
            (true, _) => pieces.push([b, c, q]),
            (_, true) => pieces.push([p, b, c]),
            _ => {
                let at = |v: u32| all.positions[v as usize];
                if distance(at(p), at(c)) <= distance(at(b), at(q)) {
                    pieces.extend([[p, b, c], [p, c, q]]);
                } else {
                    pieces.extend([[p, b, q], [b, c, q]]);
                }
            }
        }
        all.triangles[i] = pieces[0];
        for &piece in &pieces[1..] {
            all.triangles.push(piece);
            all.faces.push(all.faces[i]);
        }
    }
}

/// A face of the shorter part.
#[derive(Debug)]
struct ShorterSurface<'a> {
    surface: Arc<dyn Surface + 'a>,
    map: Arc<Map>,
}

impl ShorterSurface<'_> {
    fn shorter(&self, foot: Foot) -> Foot {
        // Square to the direction in a straight piece, and only moved beyond
        // it: the normal stays as it is.
        Foot {
            point: self.map.shorten(foot.point),
            ..foot
        }
    }
}

impl Surface for ShorterSurface<'_> {
    fn is_planar(&self) -> bool {
        self.surface.is_planar()
    }

    fn is_fitted(&self) -> bool {
        self.surface.is_fitted()
    }

    fn project(&self, point: Point3, near: Option<(f64, f64)>) -> Option<Foot> {
        let foot = self.surface.project(self.map.lengthen(point), near)?;
        Some(self.shorter(foot))
    }

    fn between(&self, from: (f64, f64), to: (f64, f64), f: f64) -> Option<Foot> {
        let foot = self.surface.between(from, to, f)?;
        Some(self.shorter(foot))
    }

    /// The pieces were looked at before, on the part itself.
    fn patch(&self) -> Option<&dyn crate::nearest::Patch> {
        None
    }

    fn curvature(&self, at: (f64, f64)) -> f64 {
        self.surface.curvature(at)
    }
}

/// How often a line that does not stay one is divided to measure it.
const PIECES: usize = 128;

/// An edge of the shorter part.
#[derive(Debug)]
struct ShorterCurve<'a> {
    curve: Arc<dyn Curve + 'a>,
    map: Arc<Map>,
    /// The places at both ends of the range, if it is a line. It is run
    /// through evenly then.
    line: Option<[Point3; 2]>,
}

impl Curve for ShorterCurve<'_> {
    fn range(&self) -> (f64, f64) {
        self.curve.range()
    }

    fn at(&self, t: f64) -> Point3 {
        self.line.map_or_else(
            || self.map.shorten(self.curve.at(t)),
            |[p, q]| {
                let (from, to) = self.range();
                p + (q - p) * ((t - from) / (to - from))
            },
        )
    }

    fn ends(&self) -> [Point3; 2] {
        self.curve.ends().map(|p| self.map.shorten(p))
    }

    fn knots(&self) -> &[f64] {
        self.curve.knots()
    }

    fn pieces(&self) -> usize {
        if self.line.is_some() {
            1
        } else {
            self.curve.pieces().max(PIECES)
        }
    }
}

/// The faces of a part as those of the shorter one.
pub(crate) fn shorter_faces<'a>(faces: &[FaceCarrier<'a>], map: &Arc<Map>) -> Vec<FaceCarrier<'a>> {
    faces
        .iter()
        .map(|face| {
            face.over(|surface| {
                Arc::new(ShorterSurface {
                    surface,
                    map: Arc::clone(map),
                })
            })
        })
        .collect()
}

/// The runs of nodes along the edges of the shorter part as such along those
/// of the part itself, where the nodes are at `positions`.
pub(crate) fn longer_chains<'a>(
    prepared: &Prepared<'a>,
    map: &Map,
    chains: Vec<Chain<'_>>,
    positions: &[Point3],
) -> Result<Vec<Chain<'a>>, MeshError> {
    chains
        .into_iter()
        .map(|chain| {
            let half = map.lengthen(chain.carrier.at(0.5 * chain.carrier.length()));
            let ends = chain.carrier.ends().map(|p| map.lengthen(p));
            // An edge with corners has several pieces.
            let away = |piece: &EdgeCarrier<'_>| {
                let own = piece.ends();
                distance(own[0], ends[0]) + distance(own[1], ends[1]) + piece.locate(half).1
            };
            let unmatched = |distance| MeshError::UnmatchedEdge {
                faces: chain.faces,
                distance,
            };
            let carrier = prepared
                .pieces(chain.edge)
                .iter()
                .min_by(|a, b| away(a).total_cmp(&away(b)))
                .ok_or_else(|| unmatched(f64::INFINITY))?
                .clone();
            let mut s = chain.s;
            let (short, long) = (chain.carrier.length(), carrier.length());
            if (long - short).abs() > 1e-9 * long {
                let last = s.len() - 1;
                for (s, &v) in s[1..last].iter_mut().zip(&chain.nodes[1..last]) {
                    *s = carrier.locate(positions[v as usize]).0;
                }
            }
            s[0] = 0.0;
            if let Some(end) = s.last_mut() {
                *end = long;
            }
            if s.windows(2).any(|w| w[0] >= w[1]) {
                return Err(unmatched(long - short));
            }
            Ok(Chain {
                edge: chain.edge,
                carrier,
                faces: chain.faces,
                nodes: chain.nodes,
                s,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::remus::shapes;
    use crate::surface::shell_volumes;

    /// Drawn together by two between 10 and 30, and then by four between 5
    /// and 45 along a direction at an angle to the first.
    fn map() -> Map {
        let step = |way: Vec3, from: f64, to: f64, factor: f64| {
            let short = from + (to - from) / factor;
            Step {
                way: way.normalize().unwrap(),
                marks: [(from, from, factor), (to, short, 1.0)]
                    .map(|(long, short, factor)| Mark {
                        long,
                        short,
                        factor,
                    })
                    .to_vec(),
            }
        };
        Map {
            steps: vec![
                step(Vec3::new(0.0, 0.0, 1.0), 10.0, 30.0, 2.0),
                step(Vec3::new(3.0, 0.0, 4.0), 5.0, 45.0, 4.0),
            ],
            runs: Vec::new(),
        }
    }

    #[test]
    fn a_place_comes_back_from_the_shorter_part() {
        let map = map();
        for i in 0..200 {
            let f = f64::from(i);
            let p = Point3([f.sin() * 40.0, f.cos() * 40.0, f * 0.4 - 10.0]);
            assert!(distance(map.lengthen(map.shorten(p)), p) < 1e-12);
        }
        // Nothing moves before the first mark, and all by the same behind the
        // last one.
        let p = Point3([-20.0, 1.0, 2.0]);
        assert_eq!(map.shorten(p), p);
        let [p, q] = [100.0, 130.0].map(|z| map.shorten(Point3([z, 5.0, z])));
        assert!((distance(p, q) - 30.0 * 2.0_f64.sqrt()).abs() < 1e-9);
        assert!(p.0[2] < 100.0 - 10.0);
    }

    #[test]
    fn lines_across_a_change_do_not_stay_lines() {
        let map = map();
        let line = |a: [f64; 3], b: [f64; 3]| map.keeps_line(Point3(a), Point3(b));
        assert!(line([0.0, 0.0, 0.0], [0.0, 9.0, 0.0]));
        assert!(!line([0.0, 0.0, 0.0], [1.0, 0.0, 40.0]));
        assert!(!line([0.0, 0.0, 12.0], [9.0, 0.0, 14.0]));
        assert!(line([200.0, 0.0, 200.0], [210.0, 0.0, 240.0]));
    }

    #[test]
    fn a_cut_triangulation_is_the_same_solid() {
        let shape = shapes::torus(8.0, 2.0);
        let mut all = shape.part().triangulate(0.5, 0.5).unwrap();
        let count = all.triangles.len();
        let volume =
            |t: &Triangulation| -> f64 { shell_volumes(&t.positions, &t.triangles).iter().sum() };
        let before = volume(&all);
        let way = Vec3::new(1.0, 2.0, 2.0) * (1.0 / 3.0);
        for at in [-3.0, 0.0, 0.1, 4.0] {
            cut(&mut all, way, at);
            assert!(all.triangles.iter().all(|t| {
                let off = t.map(|v| way.dot(Vec3(all.positions[v as usize].0)) - at);
                off.iter().all(|x| *x < 1e-6) || off.iter().all(|x| *x > -1e-6)
            }));
        }
        assert!(all.triangles.len() > count);
        assert_eq!(all.triangles.len(), all.faces.len());
        assert!((volume(&all) / before - 1.0).abs() < 1e-12);
        // Every side is still there once each way.
        let mut sides: HashMap<(u32, u32), i32> = HashMap::default();
        for [a, b, c] in &all.triangles {
            for (p, q) in [(a, b), (b, c), (c, a)] {
                *sides.entry((*p.min(q), *p.max(q))).or_insert(0) += if p < q { 1 } else { -1 };
            }
        }
        assert!(sides.values().all(|n| *n == 0));
    }
}
