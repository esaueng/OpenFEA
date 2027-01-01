//! A part whose faces are cut along the edges of the parts that touch it.
//!
//! The pieces of a face are on its exact surface and have exact edges, those of the
//! part and those of the others, so the rest of the mesher sees an ordinary part.
//! Only the triangulation to start from has to be made: that of the kernel, in which
//! each new edge is drawn from triangle to triangle. Where it crosses a side of one
//! that gets a node on the exact curve, or the node next to there moves onto it.
//! That leaves narrow triangles, as the kernel does, and remeshing removes them.
//!
//! The pieces are told apart by their borders: which edges they have, and on which
//! side. The same region of two faces that turn their backs to each other has the
//! same edges on the other side.

use std::sync::Arc;

use openfea_tetra::math::{HashMap, Point3, Vec3};
use smallvec::SmallVec;

use crate::carrier::{EdgeCarrier, FaceCarrier, distance};
use crate::local::away;
use crate::part::{Curve, KernelError, Part, Surface, Triangulation};
use crate::prepare::{Prepared, TURN};
use crate::seed::{NearestNode, place_vertices};
use crate::shorter::MovedCurve;
use crate::surface::root;
use crate::touch::Layout;

/// An edge that is crossed closer to one of its ends than this part of it does not
/// get a node. The one at the end moves.
const BESIDE: f64 = 0.15;
/// A step along the curve that ends within this part of a side of a triangle ends
/// on it.
const ON_SIDE: f64 = 0.15;
/// Most parts that a curve is divided into.
const MOST_STEPS: usize = 4096;

/// An edge on the border of a piece of a face, and whether it runs along it with
/// the face on its left, seen from outside.
pub type Side = (u32, bool);

/// A piece of a face.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct Patch {
    /// The face of the part.
    pub face: u32,
    /// In ascending order. Empty for a face that no other part touches.
    pub border: Vec<Side>,
}

impl Patch {
    /// The border of the same region on a face with its back to this one.
    pub fn seen_from_behind(&self) -> Vec<Side> {
        let mut out: Vec<Side> = self.border.iter().map(|&(e, left)| (e, !left)).collect();
        out.sort_unstable();
        out
    }
}

pub struct CutPart<'p, 'a> {
    whole: &'p Prepared<'a>,
    layout: &'p Layout<'a>,
    /// Which of the parts of the layout it is.
    number: usize,
    /// The edges between two faces, with these.
    between: Vec<(u32, [u32; 2])>,
    /// Corners on them, where the part has them and where they are for all parts.
    corners: Vec<(u32, [u32; 2], Point3)>,
    vertices: Vec<Point3>,
    pub patches: Vec<Patch>,
    edges: Vec<Vec<u32>>,
    /// The first triangulation.
    pub start: Triangulation,
}

fn failed(reason: impl Into<String>) -> KernelError {
    KernelError {
        task: "cutting a face where another body touches it",
        reason: reason.into(),
    }
}

impl<'p, 'a> CutPart<'p, 'a> {
    /// Cut the faces of a part.
    ///
    /// # Errors
    /// An edge can not be drawn on a face.
    pub fn new(
        whole: &'p Prepared<'a>,
        layout: &'p Layout<'a>,
        number: usize,
    ) -> Result<Self, KernelError> {
        let mut first: HashMap<u32, u32> = HashMap::default();
        let mut between = Vec::new();
        for face in 0..whole.faces.len() as u32 {
            for &edge in whole.part.face_edges(face) {
                let other = *first.entry(edge).or_insert(face);
                if other != face && !between.iter().any(|(own, _)| *own == edge) {
                    between.push((edge, [other, face]));
                }
            }
        }
        let cuts = &layout.cuts[number];
        let mut corners: Vec<(u32, [u32; 2], Point3)> = Vec::new();
        for &(edge, faces) in &between {
            let pieces = cuts.edges.get(&edge).map_or(&[][..], Vec::as_slice);
            let ends = whole.pieces(edge);
            let ends: Vec<Point3> = ends.iter().flat_map(EdgeCarrier::ends).collect();
            for corner in pieces.iter().flat_map(|&p| layout.pieces[p as usize].ends) {
                if corners.iter().any(|known| known.0 == corner) {
                    continue;
                }
                // The end of an edge is where the part has it, a cut where it is for
                // all.
                let at = layout.corners[corner as usize];
                let own = ends.iter().copied().reduce(|a, b| {
                    if distance(b, at) < distance(a, at) {
                        b
                    } else {
                        a
                    }
                });
                let near = 2.0 * crate::touch::touching(whole, whole);
                let own = own.filter(|own| distance(*own, at) <= near);
                corners.push((corner, faces, own.unwrap_or(at)));
            }
        }
        let vertices = corners.iter().map(|c| layout.corners[c.0 as usize]);
        let inside = cuts.inside.iter().flatten();
        let inside = inside.flat_map(|&p| layout.pieces[p as usize].ends);
        let vertices = vertices.chain(inside.map(|corner| layout.corners[corner as usize]));
        let mut out = Self {
            whole,
            layout,
            number,
            between,
            vertices: vertices.collect(),
            corners,
            patches: Vec::new(),
            edges: Vec::new(),
            start: Triangulation {
                positions: Vec::new(),
                triangles: Vec::new(),
                faces: Vec::new(),
            },
        };
        let (mut start, found) = out.cut(whole.start_chord(), TURN)?;
        out.patches.clone_from(&found);
        out.patches.sort_unstable();
        out.start = {
            out.number(&mut start, &found)?;
            start
        };
        let own = |patch: &Patch| -> Vec<u32> {
            let mut edges: Vec<u32> = if patch.border.is_empty() {
                let edges = whole.part.face_edges(patch.face).iter();
                let pieces = edges.filter_map(|edge| cuts.edges.get(edge));
                pieces.flatten().copied().collect()
            } else {
                patch.border.iter().map(|side| side.0).collect()
            };
            edges.sort_unstable();
            edges.dedup();
            edges
        };
        out.edges = out.patches.iter().map(own).collect();
        Ok(out)
    }

    pub const fn whole(&self) -> &'p Prepared<'a> {
        self.whole
    }

    /// Give the triangles of pieces in the order found the numbers they have.
    fn number(&self, start: &mut Triangulation, found: &[Patch]) -> Result<(), KernelError> {
        let same = found.len() == self.patches.len();
        let places: Option<Vec<u32>> = found
            .iter()
            .map(|patch| self.patches.binary_search(patch).ok().map(|k| k as u32))
            .collect();
        let places = places.filter(|_| same);
        let places = places.ok_or_else(|| failed("the pieces are not the same at every size"))?;
        for face in &mut start.faces {
            *face = places[*face as usize];
        }
        // Face after face.
        let mut order: Vec<usize> = (0..start.faces.len()).collect();
        order.sort_by_key(|&t| start.faces[t]);
        start.triangles = order.iter().map(|&t| start.triangles[t]).collect();
        start.faces = order.iter().map(|&t| start.faces[t]).collect();
        Ok(())
    }

    /// The triangulation of the kernel cut into pieces, each triangle with the place
    /// of its piece in the list.
    fn cut(&self, chord: f64, turn: f64) -> Result<(Triangulation, Vec<Patch>), KernelError> {
        let Triangulation {
            mut positions,
            triangles: all,
            faces,
        } = self.whole.part.triangulate(chord, turn)?;
        let mut triangles = Vec::with_capacity(all.len());
        let mut tags = Vec::with_capacity(all.len());
        for (t, face) in all.into_iter().zip(faces) {
            if t[0] != t[1] && t[1] != t[2] && t[0] != t[2] {
                triangles.push(t);
                tags.push(face);
            }
        }
        let ends: Vec<([u32; 2], Point3)> = self.corners.iter().map(|c| (c.1, c.2)).collect();
        let unusable = |error: crate::MeshError| failed(error.to_string());
        place_vertices(&ends, &mut positions, &mut triangles, &mut tags).map_err(unusable)?;
        let nearest = NearestNode::new(&positions);
        let mut nodes: HashMap<u32, u32> = HashMap::default();
        for &(corner, _, at) in &self.corners {
            let node = nearest.find(&positions, at);
            nodes.insert(corner, node.ok_or_else(|| failed("a corner has no node"))?);
        }
        for (corner, &node) in &nodes {
            positions[node as usize] = self.layout.corners[*corner as usize];
        }
        let mut sheet = Sheet::new(positions, triangles, tags, nodes)?;
        for (face, pieces) in (0..).zip(&self.layout.cuts[self.number].inside) {
            for &piece in pieces {
                let Some(run) = self.layout.pieces.get(piece as usize) else {
                    continue;
                };
                let ends = run.ends.map(|corner| {
                    let at = self.layout.corners[corner as usize];
                    sheet.corner(corner, at, face)
                });
                let [Some(from), Some(to)] = ends else {
                    return Err(failed("the end of an edge is on no triangle"));
                };
                let surface = &self.whole.faces[face as usize];
                let drawing = Drawing {
                    piece,
                    face,
                    surface,
                    curve: &run.carrier,
                };
                sheet.draw(&drawing, [from, to], chord, turn)?;
            }
        }
        self.label(&mut sheet)?;
        let touches = &self.layout.cuts[self.number].touches;
        let (patches, tags) = sheet.patches(touches);
        let start = Triangulation {
            positions: sheet.at,
            triangles: sheet.triangles,
            faces: tags,
        };
        Ok((start, patches))
    }

    /// Say of the sides of triangles between two faces which piece of an edge they
    /// are on.
    fn label(&self, sheet: &mut Sheet) -> Result<(), KernelError> {
        let mut links: HashMap<u32, SmallVec<[u32; 4]>> = HashMap::default();
        for (t, tri) in sheet.triangles.iter().enumerate() {
            for k in 0..3 {
                let (a, b) = (tri[k], tri[(k + 1) % 3]);
                if sheet.other(a, b).is_some_and(|o| o != sheet.tags[t]) {
                    links.entry(a).or_default().push(b);
                }
            }
        }
        let corner_at: HashMap<u32, u32> = sheet.nodes.iter().map(|(c, n)| (*n, *c)).collect();
        let cuts = &self.layout.cuts[self.number];
        let mut starts: Vec<(u32, u32)> = sheet.nodes.iter().map(|(c, n)| (*c, *n)).collect();
        starts.sort_unstable();
        for (corner, start) in starts {
            let firsts = links.get(&start).cloned().unwrap_or_default();
            for first in firsts {
                let mut run = vec![start, first];
                while let [.., before, at] = run[..]
                    && !corner_at.contains_key(&at)
                {
                    let next = links
                        .get(&at)
                        .and_then(|l| l.iter().find(|n| **n != before));
                    let Some(&next) = next else { break };
                    if run.len() > sheet.at.len() {
                        break;
                    }
                    run.push(next);
                }
                let last = run[run.len() - 1];
                let Some(&end) = corner_at.get(&last) else {
                    return Err(failed("an edge ends at no corner"));
                };
                let Some(faces) = sheet.beside(start, first) else {
                    continue;
                };
                let own = self.between.iter();
                let own = own.filter(|(_, pair)| *pair == faces || [pair[1], pair[0]] == faces);
                let pieces = own.filter_map(|(edge, _)| cuts.edges.get(edge)).flatten();
                let half = |i: usize| {
                    let [a, b] = [run[i], run[i + 1]].map(|v| sheet.at[v as usize]);
                    a + (b - a) * 0.5
                };
                let middle = half((run.len() - 2) / 2);
                let mut best: Option<(f64, u32)> = None;
                for &piece in pieces {
                    let known = &self.layout.pieces[piece as usize];
                    if known.ends != [corner, end] && known.ends != [end, corner] {
                        continue;
                    }
                    let off = known.carrier.locate(middle).1;
                    if best.is_none_or(|(least, _)| off < least) {
                        best = Some((off, piece));
                    }
                }
                let Some((_, piece)) = best else {
                    return Err(failed("an edge between two faces is not known"));
                };
                let known = &self.layout.pieces[piece as usize];
                let forward = if corner == end {
                    let place = |p| known.carrier.locate(p).0;
                    place(half(0)) < place(half(run.len() - 2))
                } else {
                    known.ends[0] == corner
                };
                for w in run.windows(2) {
                    sheet.sides.insert((w[0], w[1]), (piece, forward));
                    sheet.sides.insert((w[1], w[0]), (piece, !forward));
                }
            }
        }
        Ok(())
    }
}

impl Part for CutPart<'_, '_> {
    fn face_count(&self) -> usize {
        self.patches.len()
    }

    fn surface(&self, face: u32) -> Result<Arc<dyn Surface + '_>, KernelError> {
        self.whole.part.surface(self.patches[face as usize].face)
    }

    fn face_edges(&self, face: u32) -> &[u32] {
        &self.edges[face as usize]
    }

    fn curve(&self, edge: u32) -> Result<Arc<dyn Curve + '_>, KernelError> {
        let carrier = &self.layout.pieces[edge as usize].carrier;
        let [from, to] = carrier.range();
        Ok(Arc::new(MovedCurve {
            curve: carrier.curve(),
            range: (from, to),
            moved: Vec3::new(0.0, 0.0, 0.0),
        }))
    }

    fn vertices(&self) -> &[Point3] {
        &self.vertices
    }

    fn triangulate(&self, chord: f64, turn: f64) -> Result<Triangulation, KernelError> {
        let (mut start, found) = self.cut(chord, turn)?;
        self.number(&mut start, &found)?;
        Ok(start)
    }
}

/// An edge to draw on a face.
struct Drawing<'d, 'a> {
    piece: u32,
    face: u32,
    surface: &'d FaceCarrier<'a>,
    curve: &'d EdgeCarrier<'a>,
}

impl Drawing<'_, '_> {
    /// Where the curve goes over a side of a triangle, as an arc length and as a part
    /// of the side. It is before or soon after the second of the arc lengths.
    ///
    /// The place on the curve that is nearest to the side will not do for a new node
    /// there: it is beside the side by as much as the curve bends, and that turns over
    /// the next triangle if it is a long and thin one.
    fn over(
        &self,
        [a, b]: [Point3; 2],
        normal: Vec3,
        [done, near]: [f64; 2],
    ) -> Option<(f64, f64)> {
        let length = self.curve.length();
        let side = |s: f64| normal.dot((b - a).cross(self.curve.at(s) - a));
        let before = side(done);
        let is_over = |s: f64| side(s) * before <= 0.0;
        let (mut low, mut high) = (done, near);
        let mut step = 1e-3 * (near - done);
        while !is_over(high) {
            if high >= length {
                return None;
            }
            (low, high) = (high, (high + step).min(length));
            step *= 2.0;
        }
        for _ in 0..60 {
            let middle = f64::midpoint(low, high);
            if is_over(middle) {
                high = middle;
            } else {
                low = middle;
            }
        }
        let part = (self.curve.at(high) - a).dot(b - a) / (b - a).dot(b - a);
        (high > done && high < length && part > 1e-9 && part < 1.0 - 1e-9).then_some((high, part))
    }
}

/// Triangles that edges are drawn on.
struct Sheet {
    at: Vec<Point3>,
    triangles: Vec<[u32; 3]>,
    tags: Vec<u32>,
    /// The triangle with each side, in its direction.
    of: HashMap<(u32, u32), u32>,
    /// One triangle at each node.
    one: Vec<u32>,
    /// Nodes that stay where they are.
    held: Vec<bool>,
    /// The nodes at corners.
    nodes: HashMap<u32, u32>,
    /// Which edge a side of a triangle is on, and whether it runs along it.
    sides: HashMap<(u32, u32), Side>,
}

/// Where the line from a node leaves the triangles around it.
struct Exit {
    triangle: u32,
    /// The side it crosses.
    side: [u32; 2],
    /// As a part of that side.
    at: f64,
    /// As a part of the line.
    along: f64,
}

impl Sheet {
    fn new(
        at: Vec<Point3>,
        triangles: Vec<[u32; 3]>,
        tags: Vec<u32>,
        nodes: HashMap<u32, u32>,
    ) -> Result<Self, KernelError> {
        let mut out = Self {
            one: vec![u32::MAX; at.len()],
            held: vec![false; at.len()],
            at,
            of: HashMap::default(),
            nodes,
            sides: HashMap::default(),
            triangles: Vec::with_capacity(triangles.len()),
            tags: Vec::with_capacity(tags.len()),
        };
        for (t, tag) in triangles.into_iter().zip(tags) {
            out.add(t, tag);
        }
        if out.of.len() != 3 * out.triangles.len() {
            return Err(failed("its triangulation is not closed"));
        }
        for t in 0..out.triangles.len() {
            let tri = out.triangles[t];
            for k in 0..3 {
                let (a, b) = (tri[k], tri[(k + 1) % 3]);
                match out.other(a, b) {
                    None => return Err(failed("its triangulation is not closed")),
                    Some(tag) if tag != out.tags[t] => {
                        out.held[a as usize] = true;
                        out.held[b as usize] = true;
                    }
                    Some(_) => {}
                }
            }
        }
        for &node in out.nodes.values() {
            out.held[node as usize] = true;
        }
        Ok(out)
    }

    fn add(&mut self, t: [u32; 3], tag: u32) {
        self.triangles.push(t);
        self.tags.push(tag);
        self.list(self.triangles.len() as u32 - 1);
    }

    fn list(&mut self, t: u32) {
        let tri = self.triangles[t as usize];
        for k in 0..3 {
            self.of.insert((tri[k], tri[(k + 1) % 3]), t);
            self.one[tri[k] as usize] = t;
        }
    }

    fn replace(&mut self, t: u32, tri: [u32; 3]) {
        let old = self.triangles[t as usize];
        for k in 0..3 {
            let side = (old[k], old[(k + 1) % 3]);
            if self.of.get(&side) == Some(&t) {
                self.of.remove(&side);
            }
        }
        self.triangles[t as usize] = tri;
        self.list(t);
    }

    fn node(&mut self, p: Point3, is_held: bool) -> u32 {
        self.at.push(p);
        self.one.push(u32::MAX);
        self.held.push(is_held);
        self.at.len() as u32 - 1
    }

    /// The face on the other side of a side of a triangle.
    fn other(&self, a: u32, b: u32) -> Option<u32> {
        self.of.get(&(b, a)).map(|&t| self.tags[t as usize])
    }

    fn beside(&self, a: u32, b: u32) -> Option<[u32; 2]> {
        let tag = |a, b| self.of.get(&(a, b)).map(|&t| self.tags[t as usize]);
        Some([tag(a, b)?, tag(b, a)?])
    }

    /// The triangles around a node.
    fn ring(&self, v: u32) -> SmallVec<[u32; 12]> {
        let mut out = SmallVec::new();
        let first = self.one[v as usize];
        let mut t = first;
        while t != u32::MAX && out.len() < self.triangles.len() {
            out.push(t);
            let tri = self.triangles[t as usize];
            let k = tri.iter().position(|&x| x == v).unwrap_or(0);
            t = *self.of.get(&(v, tri[(k + 2) % 3])).unwrap_or(&u32::MAX);
            if t == first {
                break;
            }
        }
        out
    }

    /// Two triangles on each side of a new node on the side from `a` to `b`.
    fn split(&mut self, a: u32, b: u32, p: Point3, is_held: bool) -> Option<u32> {
        let pair = [*self.of.get(&(a, b))?, *self.of.get(&(b, a))?];
        let m = self.node(p, is_held);
        for t in pair {
            let old = self.triangles[t as usize];
            let half = |from: u32| old.map(|v| if v == from { m } else { v });
            self.replace(t, half(a));
            self.add(half(b), self.tags[t as usize]);
        }
        Some(m)
    }

    /// Three triangles around a new node in the place of one.
    fn insert(&mut self, t: u32, p: Point3) -> u32 {
        let [a, b, c] = self.triangles[t as usize];
        let m = self.node(p, true);
        let tag = self.tags[t as usize];
        self.replace(t, [a, b, m]);
        self.add([b, c, m], tag);
        self.add([c, a, m], tag);
        m
    }

    /// Move a free node if no triangle around it turns over or gets too narrow.
    fn moved(&mut self, v: u32, to: Point3) -> bool {
        if self.held[v as usize] {
            return false;
        }
        let is_good = self.ring(v).iter().all(|&t| {
            let tri = self.triangles[t as usize];
            let normal = |p: [Point3; 3]| (p[1] - p[0]).cross(p[2] - p[0]);
            let before = normal(tri.map(|x| self.at[x as usize]));
            let after = normal(tri.map(|x| if x == v { to } else { self.at[x as usize] }));
            after.dot(before) > 0.05 * before.dot(before)
        });
        if is_good {
            self.at[v as usize] = to;
            self.held[v as usize] = true;
        }
        is_good
    }

    /// The node at a corner, which may be inside a face and have none yet.
    fn corner(&mut self, corner: u32, at: Point3, face: u32) -> Option<u32> {
        if let Some(&node) = self.nodes.get(&corner) {
            return Some(node);
        }
        let mut best: Option<(f64, usize)> = None;
        for (t, tri) in self.triangles.iter().enumerate() {
            if self.tags[t] == face {
                let off = away(at, tri.map(|v| self.at[v as usize]));
                if best.is_none_or(|(least, _)| off < least) {
                    best = Some((off, t));
                }
            }
        }
        let t = best?.1;
        let tri = self.triangles[t];
        let p = tri.map(|v| self.at[v as usize]);
        let normal = (p[1] - p[0]).cross(p[2] - p[0]);
        // The share of each corner.
        let share = [0, 1, 2].map(|k| {
            let (a, b) = (p[(k + 1) % 3], p[(k + 2) % 3]);
            (b - a).cross(at - a).dot(normal) / normal.dot(normal)
        });
        let by = |a: &usize, b: &usize| share[*a].total_cmp(&share[*b]);
        let most = (0..3).max_by(by)?;
        let least = (0..3).min_by(by)?;
        let node = if share[most] > 1.0 - BESIDE && self.moved(tri[most], at) {
            tri[most]
        } else {
            let (a, b) = (tri[(least + 1) % 3], tri[(least + 2) % 3]);
            let is_inside = self.other(a, b) == Some(face);
            if share[least] < 0.5 * BESIDE && is_inside && !self.sides.contains_key(&(a, b)) {
                self.split(a, b, at, true)?
            } else {
                self.insert(t as u32, at)
            }
        };
        self.nodes.insert(corner, node);
        Some(node)
    }

    /// Where the line from node `c` to a place leaves the triangles of a face.
    fn exit(&self, c: u32, to: Point3, face: u32, normal: Vec3) -> Option<Exit> {
        let from = self.at[c as usize];
        let flat = |v: Vec3| v - normal * normal.dot(v);
        let way = flat(to - from);
        let turn = |a: Vec3, b: Vec3| normal.dot(a.cross(b));
        let mut best: Option<(f64, Exit)> = None;
        for t in self.ring(c) {
            if self.tags[t as usize] != face {
                continue;
            }
            let tri = self.triangles[t as usize];
            let k = tri.iter().position(|&x| x == c)?;
            let (p, q) = (tri[(k + 1) % 3], tri[(k + 2) % 3]);
            let (u, v) = (self.at[p as usize] - from, self.at[q as usize] - from);
            let (left, right) = (turn(u, way), turn(way, v));
            // Of two that both nearly have it the one that has it more.
            let scale = way.length() * u.length().max(v.length());
            let worth = left.min(right) / scale;
            if worth < -1e-9 || left + right <= 0.0 {
                continue;
            }
            let at = (left / (left + right)).clamp(0.0, 1.0);
            let place = flat(u + (v - u) * at);
            let along = place.dot(way) / way.dot(way);
            if along > 0.0 && best.as_ref().is_none_or(|(most, _)| worth > *most) {
                let side = [p, q];
                best = Some((
                    worth,
                    Exit {
                        triangle: t,
                        side,
                        at,
                        along,
                    },
                ));
            }
        }
        best.map(|(_, exit)| exit)
    }

    /// Draw a curve from one node to another.
    fn draw(
        &mut self,
        d: &Drawing<'_, '_>,
        [from, to]: [u32; 2],
        chord: f64,
        turn: f64,
    ) -> Result<(), KernelError> {
        let length = d.curve.length();
        let mut steps = (d.curve.turning() / turn).ceil().max(1.0) as usize;
        let off = |steps: usize| {
            let step = length / steps as f64;
            let sag = |i: usize| {
                let [a, m, b] = [0.0, 0.5, 1.0].map(|f| d.curve.at(step * (i as f64 + f)));
                distance(a + (b - a) * 0.5, m)
            };
            (0..steps).map(sag).fold(0.0, f64::max)
        };
        while steps < MOST_STEPS && off(steps) > chord {
            steps *= 2;
        }
        if from == to {
            steps = steps.max(4);
        }
        let goals: Vec<f64> = (1..=steps)
            .map(|i| length * i as f64 / steps as f64)
            .collect();
        let (mut at, mut done, mut goal) = (from, 0.0, 0);
        for _ in 0..8 * (self.triangles.len() + steps) {
            let is_last = goal + 1 == steps;
            if is_last && at != to && self.of.contains_key(&(at, to)) {
                self.join(d, at, to);
                return Ok(());
            }
            let target = if is_last {
                self.at[to as usize]
            } else {
                d.curve.at(goals[goal])
            };
            let here = self.at[at as usize];
            let normal = d.surface.project(here, None).and_then(|foot| foot.normal);
            let normal = normal.ok_or_else(|| failed("a face has no normal at an edge"))?;
            let Some(exit) = self.exit(at, target, d.face, normal) else {
                return Err(failed("an edge leaves the face"));
            };
            if !is_last && exit.along > 1.0 + ON_SIDE {
                let m = self.insert(exit.triangle, target);
                self.join(d, at, m);
                (at, done) = (m, goals[goal]);
                goal += 1;
                continue;
            }
            let [p, q] = exit.side;
            let [a, b] = [p, q].map(|v| self.at[v as usize]);
            let (near, _) = d.curve.locate(a + (b - a) * exit.at);
            if near <= done || near >= length {
                return Err(failed("an edge turns back"));
            }
            let (s, part) = d
                .over([a, b], normal, [done, near])
                .unwrap_or((near, exit.at));
            let place = d.curve.at(s);
            let near = [(p, part), (q, 1.0 - part)];
            let near = near.into_iter().find(|(_, off)| *off < BESIDE);
            let next = match near.filter(|(v, _)| self.moved(*v, place)) {
                Some((v, _)) => v,
                None if self.sides.contains_key(&(p, q))
                    || self.beside(p, q) != Some([d.face; 2]) =>
                {
                    return Err(failed("two edges cross where there is no corner"));
                }
                None => self
                    .split(p, q, place, true)
                    .ok_or_else(|| failed("its triangulation is not closed"))?,
            };
            self.join(d, at, next);
            (at, done) = (next, s);
            while goal + 1 < steps && goals[goal] <= (length / steps as f64).mul_add(ON_SIDE, s) {
                goal += 1;
            }
        }
        Err(failed("an edge does not end"))
    }

    /// The side from `a` to `b` is on the curve that is drawn.
    fn join(&mut self, d: &Drawing<'_, '_>, a: u32, b: u32) {
        self.sides.insert((a, b), (d.piece, true));
        self.sides.insert((b, a), (d.piece, false));
    }

    /// The pieces of the faces that others touch, and the faces that none does, with
    /// the number of it for each triangle.
    fn patches(&self, touches: &[bool]) -> (Vec<Patch>, Vec<u32>) {
        let mut parent: Vec<u32> = (0..self.triangles.len() as u32).collect();
        let mut first: HashMap<u32, u32> = HashMap::default();
        for (t, tri) in self.triangles.iter().enumerate() {
            let tag = self.tags[t];
            let with = |parent: &mut Vec<u32>, other: u32| {
                let (x, y) = (root(parent, t as u32), root(parent, other));
                parent[x.max(y) as usize] = x.min(y);
            };
            if !touches[tag as usize] {
                let other = *first.entry(tag).or_insert(t as u32);
                with(&mut parent, other);
                continue;
            }
            for k in 0..3 {
                let (a, b) = (tri[k], tri[(k + 1) % 3]);
                if let Some(&other) = self.of.get(&(b, a))
                    && self.tags[other as usize] == tag
                    && !self.sides.contains_key(&(a, b))
                {
                    with(&mut parent, other);
                }
            }
        }
        let mut places: HashMap<u32, u32> = HashMap::default();
        let mut patches: Vec<Patch> = Vec::new();
        let mut tags = Vec::with_capacity(self.triangles.len());
        for t in 0..self.triangles.len() as u32 {
            let own = root(&mut parent, t);
            let place = *places.entry(own).or_insert_with(|| {
                patches.push(Patch {
                    face: self.tags[t as usize],
                    border: Vec::new(),
                });
                patches.len() as u32 - 1
            });
            tags.push(place);
        }
        for (t, tri) in self.triangles.iter().enumerate() {
            let place = tags[t];
            if !touches[self.tags[t] as usize] {
                continue;
            }
            for k in 0..3 {
                let (a, b) = (tri[k], tri[(k + 1) % 3]);
                let other = self.of.get(&(b, a)).map(|&o| tags[o as usize]);
                if let (Some(&side), true) = (self.sides.get(&(a, b)), other != Some(place)) {
                    patches[place as usize].border.push(side);
                }
            }
        }
        for patch in &mut patches {
            patch.border.sort_unstable();
            patch.border.dedup();
        }
        (patches, tags)
    }
}
