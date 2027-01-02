//! Where parts touch: the exact edges of all of them, cut so that the borders of
//! every common wall are edges of both.
//!
//! Two faces make a wall where they are on the same surface and turn their backs
//! to each other. The wall is a cell in the arrangement of the edges of both faces
//! on that surface: every edge is cut where a corner or an edge of another part
//! meets it, pieces of two edges that lie on each other become one, and what then
//! runs inside a face of the other part cuts that face too. Only points on curves
//! are needed for that, and the closest point of a surface, so it is the same for
//! planes, cylinders and splines, and no face is ever divided exactly.
//!
//! The crossings of two curves are found by halving: the distance from one to the
//! other changes by no more than the length along it, so a piece whose middle is
//! further away than half its length has none (Piyavskii, "An algorithm for finding
//! the absolute extremum of a function", 1972).

use openfea_tetra::math::{HashMap, Point3};

use crate::carrier::{EdgeCarrier, FaceCarrier, distance};
use crate::error::WallDefect;
use crate::local::away;
use crate::nearest::Patch;
use crate::part::{Foot, Triangulation};
use crate::prepare::{Prepared, TURN, extent_of};
use crate::tree::{Box3, BoxTree, box_around};
use crate::{MeshError, Vec3};

/// Two parts touch where they are no further apart than this part of the largest
/// side of the smaller one. A starting triangulation has to have a node within 5e-6
/// of that at every corner (`seed`), so it can not be more.
pub const TOUCHING: f64 = 4e-6;
/// They are apart from this part of it on. In between it is not known what is
/// meant, and they are refused.
pub const APART: f64 = 4e-5;
/// What places lose far from the origin, as a part of their coordinates: some units
/// in the last place.
const ROUNDING: f64 = 8.0 * f64::EPSILON;
/// The same on splines, where the search for the closest point ends at that.
const ROUNDING_ON_SPLINES: f64 = 2e-12;
/// Most that it may be, as a part of the distance at which two parts touch.
const KNOWN: f64 = 0.25;
/// Most places of one edge that are held against another one. More are only needed
/// where two run beside each other for long, almost as close as if they touched.
const MOST: usize = 20_000;
/// The arc length is measured with straight pieces, which are this much shorter at
/// most.
const SHORT: f64 = 1.01;
/// How close to the end of a spline a place is at it, as a part of its parameters.
const AT_END: f64 = 1e-6;
/// Places that tell whether two splines are one surface.
const ENOUGH: usize = 3;
/// Normals with a cosine above this are of one surface.
const PARALLEL: f64 = 0.999;
/// Places on a piece of an edge that are compared.
const PLACES: [f64; 7] = [0.5, 0.25, 0.75, 0.1, 0.9, 0.03, 0.97];
/// The finest triangulation to tell whether an edge is inside a face, as a part of
/// the largest side of the part.
const FINEST: f64 = 1e-6;

/// A piece of an edge, of one part or of several that touch there.
#[derive(Debug)]
pub struct Piece<'a> {
    /// The curve of the first of them.
    pub carrier: EdgeCarrier<'a>,
    /// Numbers of its ends in [`Layout::corners`].
    pub ends: [u32; 2],
    /// The parts that have it as an edge, or inside one of their faces.
    pub parts: Vec<usize>,
}

/// What a part looks like with the edges of the others on it.
#[derive(Debug, Default)]
pub struct Cuts {
    /// The pieces of each of its own edges.
    pub edges: HashMap<u32, Vec<u32>>,
    /// The pieces of other parts that run inside each of its faces.
    pub inside: Vec<Vec<u32>>,
    /// Whether each face has the back of another one on its surface.
    pub touches: Vec<bool>,
}

/// Two faces on one surface, with the parts on different sides of it.
#[derive(Debug, Clone, Copy)]
pub struct Backs {
    pub parts: [usize; 2],
    pub faces: [u32; 2],
}

/// The edges of all parts, cut where they meet.
#[derive(Debug)]
pub struct Layout<'a> {
    pub corners: Vec<Point3>,
    pub pieces: Vec<Piece<'a>>,
    pub cuts: Vec<Cuts>,
    pub backs: Vec<Backs>,
    /// A box around each part.
    pub boxes: Vec<Box3>,
    /// The number of the group that each part is in. Only parts of one group are
    /// compared with each other.
    pub groups: Vec<u32>,
}

/// What is wrong, and between which parts.
pub type Fault = (Vec<usize>, MeshError);

/// How exact the places of a part are.
fn rounding(part: &Prepared<'_>) -> f64 {
    let is_spline = part.faces.iter().any(|face| face.patch().is_some());
    if is_spline {
        ROUNDING_ON_SPLINES * part.far()
    } else {
        ROUNDING * part.far()
    }
}

/// The reason where a part with these corners can not even be triangulated because it is
/// so far from the origin: [`WallDefect::Far`].
#[must_use]
#[inline(never)]
pub fn too_far(corners: &[Point3]) -> Option<MeshError> {
    let far = corners.iter().flat_map(|p| p.0);
    let rounding = far.fold(0.0, |far, c| c.abs().max(far)) * ROUNDING;
    let is_far = rounding > KNOWN * TOUCHING * extent_of(corners);
    is_far.then(|| WallDefect::Far { rounding }.into())
}

/// How far two parts may be apart where they touch. Rounding makes that less and
/// never more, so that a gap does not close because the parts are somewhere else.
#[inline(never)]
pub fn touching(a: &Prepared<'_>, b: &Prepared<'_>) -> f64 {
    let rounding = rounding(a).max(rounding(b));
    let most = TOUCHING * a.extent().min(b.extent());
    (most - rounding).max((1.0 - KNOWN) * most)
}

/// How far they have to be where they do not.
#[inline(never)]
pub fn apart(a: &Prepared<'_>, b: &Prepared<'_>) -> f64 {
    APART.mul_add(a.extent().min(b.extent()), rounding(a).max(rounding(b)))
}

/// The box with this much more on every side.
pub fn grown(b: Box3, by: f64) -> Box3 {
    let by = Vec3::new(by, by, by);
    Box3 {
        min: b.min - by,
        max: b.max + by,
    }
}

fn around(points: impl IntoIterator<Item = Point3>) -> Box3 {
    points
        .into_iter()
        .fold(box_around([]), |all, p| all.union(box_around([p])))
}

/// An edge of one part with the places where it is cut.
struct Edge<'a> {
    part: usize,
    number: u32,
    whole: EdgeCarrier<'a>,
    /// Arc lengths and corners, in ascending order.
    cuts: Vec<(f64, u32)>,
    pieces: Vec<EdgeCarrier<'a>>,
    bounds: Box3,
}

struct Arrangement<'p, 'a> {
    parts: &'p [Prepared<'a>],
    groups: &'p [u32],
    corners: Vec<Point3>,
    /// The parts with a corner or an edge there, and where they have it.
    at_corner: Vec<Vec<(usize, Point3)>>,
    edges: Vec<Edge<'a>>,
}

impl<'a> Layout<'a> {
    /// Cut the edges of all parts.
    ///
    /// # Errors
    /// Where parts overlap with a common face, and where edges are so close that it
    /// is not known whether they meet.
    pub fn new(parts: &[Prepared<'a>], groups: &[u32]) -> Result<Self, Fault> {
        let boxes: Vec<Box3> = parts
            .iter()
            .map(|part| around(part.start.positions.iter().copied()))
            .collect();
        for b in 1..parts.len() {
            for a in 0..b {
                let rounding = rounding(&parts[a]).max(rounding(&parts[b]));
                let extent = parts[a].extent().min(parts[b].extent());
                if groups[a] == groups[b]
                    && rounding > KNOWN * TOUCHING * extent
                    && grown(boxes[a], extent).intersects(boxes[b])
                {
                    return Err((vec![a, b], WallDefect::Far { rounding }.into()));
                }
            }
        }
        let mut all = Arrangement {
            parts,
            groups,
            corners: Vec::new(),
            at_corner: Vec::new(),
            edges: Vec::new(),
        };
        all.take_edges()?;
        all.cut()?;
        let (pieces, mut cuts) = all.joined();
        let Arrangement { corners, .. } = all;
        for (part, cuts) in parts.iter().zip(&mut cuts) {
            cuts.inside = vec![Vec::new(); part.faces.len()];
            cuts.touches = vec![false; part.faces.len()];
        }
        let mut out = Self {
            corners,
            pieces,
            cuts,
            backs: Vec::new(),
            boxes: Vec::new(),
            groups: groups.to_vec(),
        };
        let faces: Vec<Vec<Box3>> = parts.iter().map(face_boxes).collect();
        for b in 1..parts.len() {
            for a in (0..b).filter(|a| groups[*a] == groups[b]) {
                let near = touching(&parts[a], &parts[b]);
                // The triangles are a little off the faces.
                let slack = near + 0.02 * parts[a].extent().max(parts[b].extent());
                if !grown(boxes[a], slack).intersects(boxes[b]) {
                    continue;
                }
                for f in 0..faces[a].len() {
                    for g in 0..faces[b].len() {
                        if grown(faces[a][f], slack).intersects(faces[b][g]) {
                            let pair = Backs {
                                parts: [a, b],
                                faces: [f as u32, g as u32],
                            };
                            out.compare(parts, pair, near)
                                .map_err(|error| (vec![a, b], error))?;
                        }
                    }
                }
            }
        }
        for cuts in &mut out.cuts {
            for inside in &mut cuts.inside {
                inside.sort_unstable();
                inside.dedup();
            }
        }
        out.boxes = boxes;
        Ok(out)
    }

    /// Look whether two faces are on one surface, and which edges of one are inside
    /// the other then.
    fn compare(&mut self, parts: &[Prepared<'a>], pair: Backs, near: f64) -> Result<(), MeshError> {
        let Backs {
            parts: [a, b],
            faces: [f, g],
        } = pair;
        let Some(are_backs) = on_one_surface([&parts[a], &parts[b]], [f, g], near) else {
            return Ok(());
        };
        let own = |part: usize, face: u32| -> Vec<u32> {
            let edges = parts[part].part.face_edges(face).iter();
            let edges = edges.filter(|edge| parts[part].edges.contains_key(edge));
            edges
                .filter_map(|edge| self.cuts[part].edges.get(edge))
                .flatten()
                .copied()
                .collect()
        };
        let borders = [own(a, f), own(b, g)];
        let mut found = [Vec::new(), Vec::new()];
        for k in 0..2 {
            let mut region = Region::new(&parts[pair.parts[k]], pair.faces[k]);
            let border: Vec<&EdgeCarrier<'a>> = borders[k]
                .iter()
                .map(|&piece| &self.pieces[piece as usize].carrier)
                .collect();
            for &piece in &borders[1 - k] {
                if !borders[k].contains(&piece)
                    && region.holds(&self.pieces[piece as usize].carrier, &border, near)?
                {
                    found[k].push(piece);
                }
            }
        }
        if are_backs {
            for k in 0..2 {
                let cuts = &mut self.cuts[pair.parts[k]];
                cuts.touches[pair.faces[k] as usize] = true;
                for &piece in &found[k] {
                    let parts = &mut self.pieces[piece as usize].parts;
                    if !parts.contains(&pair.parts[k]) {
                        parts.push(pair.parts[k]);
                    }
                }
                cuts.inside[pair.faces[k] as usize].append(&mut found[k]);
            }
            self.backs.push(pair);
            return Ok(());
        }
        // With both parts on the same side of it they overlap if the faces do.
        let at = found.iter().flatten().next();
        if let Some(&piece) = at {
            let carrier = &self.pieces[piece as usize].carrier;
            return Err(WallDefect::Overlap {
                at: carrier.at(0.5 * carrier.length()),
            }
            .into());
        }
        // With the same borders they are the same region, or what is on both sides of
        // these, as two halves of a ball.
        let [one, two] = borders.map(|mut border| {
            border.sort_unstable();
            border.dedup();
            border
        });
        if one == two {
            let border: Vec<&EdgeCarrier<'a>> = one
                .iter()
                .map(|&piece| &self.pieces[piece as usize].carrier)
                .collect();
            let middles = Region::new(&parts[a], f).middles();
            let inside = Region::new(&parts[b], g).furthest_inside(middles, &border, near)?;
            if let Some(at) = inside {
                return Err(WallDefect::Overlap { at }.into());
            }
        }
        Ok(())
    }
}

impl<'a> Arrangement<'_, 'a> {
    /// All edges between two faces, with their ends as corners. Ends of different
    /// parts that touch are one.
    fn take_edges(&mut self) -> Result<(), Fault> {
        for (part, prepared) in self.parts.iter().enumerate() {
            let fault = |error: MeshError| (vec![part], error);
            let mut numbers: Vec<u32> = prepared.edges.keys().copied().collect();
            numbers.sort_unstable();
            for number in numbers {
                let whole = EdgeCarrier::new(prepared.part, number).map_err(fault)?;
                let ends = whole.curve().ends().map(|p| self.corner(part, p));
                let bounds = around(whole.samples().iter().copied());
                // The samples turn by about ten degrees from one to the next.
                let bounds = grown(bounds, 0.05 * whole.length() + self.nearest(part));
                self.edges.push(Edge {
                    part,
                    number,
                    cuts: vec![(0.0, ends[0]), (whole.length(), ends[1])],
                    pieces: vec![whole.clone()],
                    whole,
                    bounds,
                });
            }
        }
        Ok(())
    }

    /// The most that any other part may be away to touch this one.
    fn nearest(&self, part: usize) -> f64 {
        touching(&self.parts[part], &self.parts[part])
    }

    fn touching(&self, a: usize, b: usize) -> f64 {
        touching(&self.parts[a], &self.parts[b])
    }

    fn are_together(&self, a: usize, b: usize) -> bool {
        self.groups[a] == self.groups[b]
    }

    /// The number of a corner of this part.
    fn corner(&mut self, part: usize, p: Point3) -> u32 {
        // Two corners of one part stay two, however close they are.
        let same = 1e-4f64.mul_add(self.nearest(part), rounding(&self.parts[part]));
        let mut best: Option<(f64, usize)> = None;
        for (k, at) in self.corners.iter().enumerate() {
            let parts = &self.at_corner[k];
            if parts.iter().any(|own| !self.are_together(own.0, part)) {
                continue;
            }
            let (d, most) = if let Some((_, own)) = parts.iter().find(|own| own.0 == part) {
                (distance(*own, p), same)
            } else {
                let most = parts.iter().map(|own| self.touching(part, own.0));
                (distance(*at, p), most.fold(f64::INFINITY, f64::min))
            };
            if d <= most && best.is_none_or(|(least, _)| d < least) {
                best = Some((d, k));
            }
        }
        if let Some((_, k)) = best {
            if !self.is_at(k as u32, part) {
                self.at_corner[k].push((part, p));
            }
            return k as u32;
        }
        self.corners.push(p);
        self.at_corner.push(vec![(part, p)]);
        self.corners.len() as u32 - 1
    }

    fn is_at(&self, corner: u32, part: usize) -> bool {
        self.at_corner[corner as usize]
            .iter()
            .any(|own| own.0 == part)
    }

    /// Cut all edges where they meet corners or edges of other parts.
    fn cut(&mut self) -> Result<(), Fault> {
        let tree = BoxTree::new(self.edges.iter().map(|edge| edge.bounds).collect());
        for corner in 0..self.corners.len() {
            let part = self.at_corner[corner][0].0;
            self.cut_at(&tree, corner as u32, part)?;
        }
        for first in 0..self.edges.len() {
            let mut near = Vec::new();
            tree.visit(self.edges[first].bounds, |other| {
                let other = other as usize;
                let parts = [first, other].map(|edge| self.edges[edge].part);
                if other > first && parts[0] != parts[1] && self.are_together(parts[0], parts[1]) {
                    near.push(other);
                }
            });
            near.sort_unstable();
            for other in near {
                while let Some(p) = self.crossing(first, other)? {
                    self.corners.push(p);
                    self.at_corner.push(Vec::new());
                    let before = self.edges[first].cuts.len() + self.edges[other].cuts.len();
                    let part = self.edges[first].part;
                    self.cut_at(&tree, self.corners.len() as u32 - 1, part)?;
                    if self.edges[first].cuts.len() + self.edges[other].cuts.len() < before + 2 {
                        return Err(self.unclear([first, other], p));
                    }
                }
            }
        }
        Ok(())
    }

    fn unclear(&self, edges: [usize; 2], at: Point3) -> Fault {
        let parts = edges.map(|edge| self.edges[edge].part);
        (parts.to_vec(), WallDefect::Unclear { at }.into())
    }

    /// Cut the edges that run through a corner of another part. `with` is a part of
    /// the group that it belongs to.
    fn cut_at(&mut self, tree: &BoxTree, corner: u32, with: usize) -> Result<(), Fault> {
        let p = self.corners[corner as usize];
        let mut near = Vec::new();
        tree.visit(box_around([p]), |edge| near.push(edge as usize));
        near.sort_unstable();
        for edge in near {
            let part = self.edges[edge].part;
            if !self.are_together(part, with) {
                continue;
            }
            let parts = &self.at_corner[corner as usize];
            // A new one is where two edges cross and has no part yet.
            let most = parts.iter().map(|own| self.touching(part, own.0));
            let most = most.reduce(f64::min).unwrap_or_else(|| self.nearest(part));
            if self.is_at(corner, part) {
                continue;
            }
            let (s, d) = self.edges[edge].whole.locate(p);
            let far = |cut: &(f64, u32)| distance(self.corners[cut.1 as usize], p) > most;
            if d > most || !self.edges[edge].cuts.iter().all(far) {
                continue;
            }
            let run = &mut self.edges[edge];
            let k = run.cuts.partition_point(|cut| cut.0 < s);
            if k == 0 || k == run.cuts.len() {
                continue;
            }
            run.cuts.insert(k, (s, corner));
            let number = run.number;
            let halves = [(k - 1, k), (k, k + 1)]
                .map(|(i, j)| run.whole.piece([run.cuts[i].0, run.cuts[j].0], number));
            let [one, two] = halves;
            let fault = |error: MeshError| (vec![part], error);
            run.pieces[k - 1] = one.map_err(fault)?;
            run.pieces.insert(k, two.map_err(fault)?);
            self.at_corner[corner as usize].push((part, p));
        }
        Ok(())
    }

    /// A place where two edges cross or touch that is no corner of both yet.
    fn crossing(&self, first: usize, second: usize) -> Result<Option<Point3>, Fault> {
        let (one, two) = (&self.edges[first], &self.edges[second]);
        let near = self.touching(one.part, two.part);
        for (i, a) in one.pieces.iter().enumerate() {
            let bounds = grown(
                around(a.samples().iter().copied()),
                0.05 * a.length() + near,
            );
            for (j, b) in two.pieces.iter().enumerate() {
                let other = around(b.samples().iter().copied());
                if !bounds.intersects(grown(other, 0.05 * b.length())) {
                    continue;
                }
                let ends = [one.cuts[i].1, one.cuts[i + 1].1];
                let others = [two.cuts[j].1, two.cuts[j + 1].1];
                if same_ends(ends, others) && lie_on_each_other(a, b, near) {
                    continue;
                }
                // Two that run beside each other, too far apart to be one. They do
                // not cross, and `apart` tells how far that is.
                let beside = 1.5 * near * APART / TOUCHING;
                if runs_beside(a, b, beside) || runs_beside(b, a, beside) {
                    continue;
                }
                let shared = ends.map(|end| others.contains(&end));
                match meeting(a, b, near, shared) {
                    Ok(None) => {}
                    Ok(Some(p)) => return Ok(Some(p)),
                    Err(at) => return Err(self.unclear([first, second], at)),
                }
            }
        }
        Ok(None)
    }

    /// The pieces of all edges, those that lie on each other as one, and which of
    /// them each edge has.
    fn joined(&mut self) -> (Vec<Piece<'a>>, Vec<Cuts>) {
        let mut pieces: Vec<Piece<'a>> = Vec::new();
        let mut cuts: Vec<Cuts> = self.parts.iter().map(|_| Cuts::default()).collect();
        let mut between: HashMap<[u32; 2], Vec<u32>> = HashMap::default();
        for edge in std::mem::take(&mut self.edges) {
            let mut own = Vec::with_capacity(edge.pieces.len());
            for (carrier, ends) in edge.pieces.into_iter().zip(edge.cuts.windows(2)) {
                let ends = [ends[0].1, ends[1].1];
                let key = [ends[0].min(ends[1]), ends[0].max(ends[1])];
                let others = between.entry(key).or_default();
                let same = others.iter().copied().find(|&other| {
                    let other = &pieces[other as usize];
                    let near = other.parts.iter().map(|&p| self.touching(p, edge.part));
                    !other.parts.contains(&edge.part)
                        && lie_on_each_other(
                            &carrier,
                            &other.carrier,
                            near.fold(f64::INFINITY, f64::min),
                        )
                });
                let number = same.unwrap_or_else(|| {
                    others.push(pieces.len() as u32);
                    pieces.push(Piece {
                        carrier,
                        ends,
                        parts: Vec::new(),
                    });
                    pieces.len() as u32 - 1
                });
                pieces[number as usize].parts.push(edge.part);
                own.push(number);
            }
            cuts[edge.part].edges.insert(edge.number, own);
        }
        (pieces, cuts)
    }
}

fn same_ends(a: [u32; 2], b: [u32; 2]) -> bool {
    a == b || a == [b[1], b[0]]
}

/// Whether all of `a` is as near to `b` as that.
fn runs_beside(a: &EdgeCarrier<'_>, b: &EdgeCarrier<'_>, near: f64) -> bool {
    let mut places = PLACES.iter().map(|f| a.at(f * a.length()));
    places.all(|p| b.locate(p).1 <= near)
}

/// Whether two pieces with the same ends are the same.
fn lie_on_each_other(a: &EdgeCarrier<'_>, b: &EdgeCarrier<'_>, near: f64) -> bool {
    runs_beside(a, b, 1.5 * near) && runs_beside(b, a, 1.5 * near)
}

/// A place inside `a` that is on `b`. Those at ends of `a` that `b` shares do not
/// count.
///
/// # Errors
/// The two run beside each other for so long that it takes too long to tell.
fn meeting(
    a: &EdgeCarrier<'_>,
    b: &EdgeCarrier<'_>,
    near: f64,
    shared: [bool; 2],
) -> Result<Option<Point3>, Point3> {
    let length = a.length();
    let off = |s: f64| b.locate(a.at(s)).1;
    let least = 4.0 * near;
    let mut open = vec![[0.0, length]];
    // Runs of small pieces that are close, in ascending order.
    let mut close: Vec<[f64; 2]> = Vec::new();
    let mut looked = 0;
    while let Some([s, e]) = open.pop() {
        let (half, m) = (0.5 * (e - s), f64::midpoint(s, e));
        looked += 1;
        if looked > MOST {
            return Err(a.at(m));
        }
        if off(m) > SHORT.mul_add(half, near) {
            continue;
        }
        if half > least {
            open.push([m, e]);
            open.push([s, m]);
            continue;
        }
        match close.last_mut() {
            Some(last) if last[1] >= s => last[1] = e,
            _ => close.push([s, e]),
        }
    }
    for [s, e] in close {
        if (s <= 0.0 && shared[0]) || (e >= length && shared[1]) {
            continue;
        }
        let (mut lo, mut hi) = (s, e);
        for _ in 0..60 {
            let [one, two] = [lo + (hi - lo) / 3.0, hi - (hi - lo) / 3.0];
            if off(one) <= off(two) {
                hi = two;
            } else {
                lo = one;
            }
        }
        let s = f64::midpoint(lo, hi);
        if off(s) <= near {
            return Ok(Some(a.at(s)));
        }
    }
    Ok(None)
}

fn face_boxes(part: &Prepared<'_>) -> Vec<Box3> {
    let mut out = vec![box_around([]); part.faces.len()];
    for (t, face) in part.start.triangles.iter().zip(&part.start.faces) {
        let own = box_around(t.map(|v| part.start.positions[v as usize]));
        out[*face as usize] = out[*face as usize].union(own);
    }
    out
}

/// Whether two faces are on one surface as far as the smaller of them reaches, and
/// then whether they turn their backs to each other.
fn on_one_surface(parts: [&Prepared<'_>; 2], faces: [u32; 2], near: f64) -> Option<bool> {
    let carriers = [0, 1].map(|k| &parts[k].faces[faces[k] as usize]);
    let places = |k: usize| {
        let start = &parts[k].start;
        let own = start.triangles.iter().zip(&start.faces);
        let own = own.filter(move |(_, face)| **face == faces[k]);
        own.flat_map(move |(t, _)| {
            let [a, b, c] = t.map(|v| start.positions[v as usize]);
            [a, b, c, a + ((b - a) + (c - a)) * (1.0 / 3.0)]
        })
        .filter_map(move |p| carriers[k].project(p, None))
    };
    let is_on = |k: usize| {
        places(k).all(|foot| {
            let other = carriers[1 - k].project(foot.point, None);
            other.is_some_and(|other| distance(other.point, foot.point) <= near)
        })
    };
    let k = if is_on(0) {
        0
    } else if is_on(1) {
        1
    } else {
        return on_two_splines(carriers, [places(0).collect(), places(1).collect()], near);
    };
    let turns = places(k).filter_map(|foot| {
        let other = carriers[1 - k].project(foot.point, None)?;
        Some(foot.normal?.dot(other.normal?))
    });
    // They are parallel, but not at the tip of a cone.
    turns
        .max_by(|a, b| a.abs().total_cmp(&b.abs()))
        .map(|turn| turn < 0.0)
}

/// The same for two splines that go on beyond each other, as two halves of a hole and
/// of its pin do with seams in other places. A spline ends where its face does, so a
/// place beyond that end tells nothing. All others have to be on the other one.
fn on_two_splines(
    carriers: [&FaceCarrier<'_>; 2],
    places: [Vec<Foot>; 2],
    near: f64,
) -> Option<bool> {
    let mut turns: Vec<f64> = Vec::new();
    for (k, places) in places.iter().enumerate() {
        let other = carriers[1 - k];
        let patch = other.patch()?;
        for place in places {
            let foot = other.project(place.point, None)?;
            if ends_at(patch, foot.uv) {
                continue;
            }
            if distance(foot.point, place.point) > near {
                return None;
            }
            turns.push(place.normal?.dot(foot.normal?));
        }
    }
    if turns.len() < ENOUGH {
        return None;
    }
    let most = turns
        .into_iter()
        .max_by(|a, b| a.abs().total_cmp(&b.abs()))?;
    (most.abs() > PARALLEL).then_some(most < 0.0)
}

/// Whether a spline ends at these parameters. It does not where it closes.
fn ends_at(patch: &dyn Patch, (u, v): (f64, f64)) -> bool {
    let [(u0, u1), (v0, v1)] = patch.domain();
    let is_at = |x: f64, from: f64, to: f64| (x - from).min(to - x) <= AT_END * (to - from);
    let closes = |a: Point3, b: Point3, across: f64| distance(a, b) <= AT_END * across;
    let across = distance(patch.at(u0, v0), patch.at(0.5 * (u0 + u1), 0.5 * (v0 + v1)));
    (is_at(u, u0, u1) && !closes(patch.at(u0, v), patch.at(u1, v), across))
        || (is_at(v, v0, v1) && !closes(patch.at(u, v0), patch.at(u, v1), across))
}

/// A face, to tell what is inside its borders.
struct Region<'p, 'a> {
    part: &'p Prepared<'a>,
    face: u32,
    /// With its distance from the face.
    finer: Option<(f64, Triangulation)>,
}

impl<'p, 'a> Region<'p, 'a> {
    const fn new(part: &'p Prepared<'a>, face: u32) -> Self {
        Self {
            part,
            face,
            finer: None,
        }
    }

    fn carrier(&self) -> &FaceCarrier<'a> {
        &self.part.faces[self.face as usize]
    }

    /// The middles of the triangles of the face, on the exact surface.
    fn middles(&self) -> Vec<Point3> {
        let start = &self.part.start;
        let own = start.triangles.iter().zip(&start.faces);
        let own = own.filter(|(_, face)| **face == self.face);
        own.filter_map(|(t, _)| {
            let [a, b, c] = t.map(|v| start.positions[v as usize]);
            let middle = a + ((b - a) + (c - a)) * (1.0 / 3.0);
            Some(self.carrier().project(middle, None)?.point)
        })
        .collect()
    }

    /// Whether a piece of an edge that is on the surface and crosses no border is
    /// inside.
    fn holds(
        &mut self,
        piece: &EdgeCarrier<'_>,
        border: &[&EdgeCarrier<'_>],
        near: f64,
    ) -> Result<bool, MeshError> {
        let places = PLACES.map(|f| piece.at(f * piece.length()));
        let inside = self.furthest_inside(places, border, near)?;
        Ok(inside.is_some())
    }

    /// Of some places with no border between them the one furthest from the borders,
    /// if all are on the surface and it is inside.
    fn furthest_inside(
        &mut self,
        places: impl IntoIterator<Item = Point3>,
        border: &[&EdgeCarrier<'_>],
        near: f64,
    ) -> Result<Option<Point3>, MeshError> {
        let mut best: Option<(f64, Point3)> = None;
        for p in places {
            let foot = self.carrier().project(p, None);
            // On a spline that ends before this it is no border either.
            if foot.is_none_or(|foot| distance(foot.point, p) > 2.0 * near) {
                return Ok(None);
            }
            let off = border.iter().map(|edge| edge.locate(p).1);
            let off = off.fold(f64::INFINITY, f64::min);
            if best.is_none_or(|(most, _)| off > most) {
                best = Some((off, p));
            }
        }
        let Some((off, p)) = best else {
            return Ok(None);
        };
        if off <= near {
            return Err(WallDefect::Unclear { at: p }.into());
        }
        let extent = self.part.extent();
        let straight = |edge: &&EdgeCarrier<'_>| {
            let [from, to] = edge.ends();
            edge.length() <= distance(from, to) * (1.0 + 1e-9)
        };
        let is_exact = self.carrier().is_planar() && border.iter().all(straight);
        let chord = (0.2 * off).min(extent);
        if !is_exact && chord < self.part.start_chord() {
            if chord < FINEST * extent {
                return Err(WallDefect::Unclear { at: p }.into());
            }
            if self.finer.as_ref().is_none_or(|finer| finer.0 > chord) {
                let chord = 0.5 * chord;
                self.finer = Some((chord, self.part.part.triangulate(chord, TURN)?));
            }
        }
        let used = self
            .finer
            .as_ref()
            .map_or(&self.part.start, |finer| &finer.1);
        let own = used.triangles.iter().zip(&used.faces);
        let own = own.filter(|(_, face)| **face == self.face);
        let least = own
            .map(|(t, _)| away(p, t.map(|v| used.positions[v as usize])))
            .fold(f64::INFINITY, f64::min);
        Ok((least < 0.5 * off).then_some(p))
    }
}

/// The parts that are together, each with the number of the first of them.
pub fn together(count: usize, pairs: impl IntoIterator<Item = [usize; 2]>) -> Vec<usize> {
    let mut first: Vec<usize> = (0..count).collect();
    for [a, b] in pairs {
        let (a, b) = (first[a], first[b]);
        for own in &mut first {
            if *own == a.max(b) {
                *own = a.min(b);
            }
        }
    }
    first
}
