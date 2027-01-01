//! Sizes asked for on single faces.
//!
//! On such a face the elements are as large as its rule says, and from there
//! the size grows with the distance until it is the general one. The distance is
//! that to the face itself and not to some points on it, so the size is the same
//! all over the face however large it is.
//!
//! A face is held as the triangles of the first triangulation and the pieces of
//! its edges. Both are halved where they are further from the exact face or edge
//! than a small part of the size, and what is left of that distance counts as
//! none. The size at a place is the lowest over all of them, found in a box tree
//! as in `size`: this is the lower envelope of cones that Persson uses ("Mesh
//! size functions for implicit geometries and PDE-based gradient limiting",
//! Engineering with Computers 22, 2006), with triangles in the place of points.

use std::cmp::Ordering;
use std::collections::BinaryHeap;

use openfea_tetra::math::{HashMap, HashSet, Point3};

use crate::carrier::{EdgeCarrier, FaceCarrier, distance};
use crate::part::Foot;
use crate::prepare::{Prepared, triangle_area};
use crate::stretch::Map;
use crate::surface::SurfaceMesh;
use crate::{MeshError, MeshOptions};

/// How much the size may change per unit of distance from a face with a size of
/// its own, if [`MeshOptions::growth`] is not less.
pub const GROWTH: f64 = 0.5;
/// A piece further from the exact face than this part of the size is halved.
const OFF: f64 = 0.1;
/// Most pieces that come in by that. They are far larger than the elements
/// wherever a mesh with this size could be finished.
const MOST: usize = 4_000;
/// Pieces in a leaf of the tree.
const LEAF: usize = 4;

/// A size for the elements on one face.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FaceSize {
    /// The number of the face in the part.
    pub face: u32,
    /// Edge length on it, in model units. It may be below
    /// [`MeshOptions::min_size`].
    pub size: f64,
}

/// What became of a [`FaceSize`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SizedFace {
    /// The number of the face.
    pub face: u32,
    /// The size asked for.
    pub requested_size: f64,
    /// Whether it was applied.
    pub outcome: Outcome,
}

/// Whether a size on a face was applied.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Outcome {
    /// It was, and the finished mesh is measured on the face.
    Applied {
        /// The size asked for, times [`crate::Coarsening::factor`] if all
        /// elements had to be larger.
        used_size: f64,
        /// Mean edge length on the face. It is below the used size where
        /// curvature, a wall or a short edge needs less.
        mean_edge: f64,
        /// The longest edge on the face. It is far above the used size where the
        /// elements are longer along a straight piece ([`crate::Stretching`]).
        longest_edge: f64,
    },
    /// It was not, and the mesh is as it would be without.
    Unused(Unused),
}

/// Why a size on a face was not applied.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unused {
    /// It is not below [`MeshOptions::max_size`].
    NotFiner,
    /// The part has no face with this number.
    NoSuchFace,
    /// Another one for the same face is finer, or the same and comes first.
    FinerRule,
}

/// Refuse sizes that are none.
///
/// # Errors
/// For one that is not finite and positive.
pub fn validate(wanted: &[FaceSize]) -> Result<(), MeshError> {
    match wanted
        .iter()
        .find(|w| !(w.size.is_finite() && w.size > 0.0))
    {
        Some(wrong) => Err(MeshError::InvalidOption {
            name: "face_sizes",
            value: wrong.size,
            reason: "each must be finite and positive",
        }),
        None => Ok(()),
    }
}

/// Why each of the sizes is not used, or none if it is.
fn unused(wanted: &[FaceSize], faces: usize, general: f64) -> Vec<Option<Unused>> {
    let mut finest: HashMap<u32, usize> = HashMap::default();
    for (i, rule) in wanted.iter().enumerate() {
        let best = finest.entry(rule.face).or_insert(i);
        if rule.size < wanted[*best].size {
            *best = i;
        }
    }
    let why = |(i, rule): (usize, &FaceSize)| {
        if rule.face as usize >= faces {
            Some(Unused::NoSuchFace)
        } else if rule.size >= general {
            Some(Unused::NotFiner)
        } else if finest[&rule.face] != i {
            Some(Unused::FinerRule)
        } else {
            None
        }
    };
    wanted.iter().enumerate().map(why).collect()
}

/// The sizes in force on a part.
#[derive(Debug)]
pub struct Rules {
    /// One for each face at most, all below [`Self::general`].
    used: Vec<FaceSize>,
    /// Area of each of these faces.
    areas: Vec<f64>,
    /// The largest size as asked for. The sizes on the faces get larger with it.
    general: f64,
    growth: f64,
    pieces: Vec<Piece>,
}

impl Rules {
    /// What to do on the faces, if anything.
    pub fn new(
        prepared: &Prepared<'_>,
        options: &MeshOptions,
        wanted: &[FaceSize],
    ) -> Option<Self> {
        let why = unused(wanted, prepared.faces.len(), options.max_size);
        let used: Vec<FaceSize> = wanted
            .iter()
            .zip(why)
            .filter(|(_, why)| why.is_none())
            .map(|(rule, _)| *rule)
            .collect();
        (!used.is_empty()).then(|| Self {
            pieces: used.iter().flat_map(|r| pieces(prepared, *r)).collect(),
            areas: used.iter().map(|r| area(prepared, r.face)).collect(),
            used,
            general: options.max_size,
            growth: options.growth.min(GROWTH),
        })
    }

    /// How much larger all sizes are than asked for, from the largest one.
    pub fn factor(&self, max_size: f64) -> f64 {
        max_size / self.general
    }

    /// The smallest size on a face as asked for.
    pub fn least(&self) -> f64 {
        self.used
            .iter()
            .map(|r| r.size)
            .fold(f64::INFINITY, f64::min)
    }

    /// Fewest triangles on these faces with sizes `factor` times as large, where
    /// none is above the `largest` area for its size.
    pub fn triangles(&self, factor: f64, largest: impl Fn(f64) -> f64) -> f64 {
        let on = |(rule, area): (&FaceSize, &f64)| area / largest(rule.size * factor);
        self.used.iter().zip(&self.areas).map(on).sum()
    }

    /// The sizes, each `factor` times as large.
    pub fn field(&self, factor: f64) -> Local {
        let larger = |piece: &Piece| Piece {
            size: piece.size * factor,
            ..*piece
        };
        Local::new(self.growth, self.pieces.iter().map(larger).collect())
    }

    /// How far from each of the faces its size is felt, if the general one is
    /// `max_size`.
    pub fn reaches(&self, max_size: f64, factor: f64) -> Vec<(u32, f64)> {
        let reach = |rule: &FaceSize| (max_size - rule.size * factor) / self.growth;
        let all = self.used.iter().map(|rule| (rule.face, reach(rule)));
        all.filter(|(_, reach)| *reach > 0.0).collect()
    }
}

/// What became of each of the sizes in a finished mesh whose sizes are `factor`
/// times those asked for.
pub fn outcomes(
    mesh: &SurfaceMesh<'_>,
    wanted: &[FaceSize],
    general: f64,
    factor: f64,
) -> Vec<SizedFace> {
    let on = Triangles {
        faces: mesh.carriers.len(),
        positions: &mesh.positions,
        triangles: &mesh.triangles,
        tags: &mesh.tags,
    };
    outcomes_on(&on, wanted, general, factor)
}

/// A surface mesh as far as the sizes on its faces are concerned.
pub struct Triangles<'m> {
    /// How many faces there are.
    pub faces: usize,
    pub positions: &'m [Point3],
    pub triangles: &'m [[u32; 3]],
    pub tags: &'m [u32],
}

/// [`outcomes`] on these triangles.
pub fn outcomes_on(
    mesh: &Triangles<'_>,
    wanted: &[FaceSize],
    general: f64,
    factor: f64,
) -> Vec<SizedFace> {
    let why = unused(wanted, mesh.faces, general);
    let outcome = |(rule, why): (&FaceSize, Option<Unused>)| SizedFace {
        face: rule.face,
        requested_size: rule.size,
        outcome: why.map_or_else(
            || {
                let (mean_edge, longest_edge) = edges(mesh, rule.face);
                Outcome::Applied {
                    used_size: rule.size * factor,
                    mean_edge,
                    longest_edge,
                }
            },
            Outcome::Unused,
        ),
    };
    wanted.iter().zip(why).map(outcome).collect()
}

/// Mean and largest edge length on a face.
fn edges(mesh: &Triangles<'_>, face: u32) -> (f64, f64) {
    let own = mesh.triangles.iter().zip(mesh.tags);
    let mut seen: HashSet<(u32, u32)> = HashSet::default();
    let (mut sum, mut longest) = (0.0, 0.0_f64);
    for (t, _) in own.filter(|(_, tag)| **tag == face) {
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            if seen.insert((a.min(b), a.max(b))) {
                let [p, q] = [a, b].map(|v| mesh.positions[v as usize]);
                sum += distance(p, q);
                longest = longest.max(distance(p, q));
            }
        }
    }
    (sum / seen.len().max(1) as f64, longest)
}

/// A triangle on a face, or a piece of one of its edges with the same corner
/// twice.
#[derive(Debug, Clone, Copy)]
struct Piece {
    at: [Point3; 3],
    size: f64,
    /// How far the exact face or edge is from it.
    off: f64,
}

impl Piece {
    /// The size at a place, seen from here.
    fn size_at(&self, p: Point3, growth: f64) -> f64 {
        growth * (away(p, self.at) - self.off).max(0.0) + self.size
    }
}

/// The exact thing that a piece follows, and where on it the piece is.
enum Exact<'p, 'a> {
    Face(&'p FaceCarrier<'a>, Option<(f64, f64)>),
    Edge(&'p EdgeCarrier<'a>, [f64; 2]),
}

/// A piece that may have to be halved.
struct Open<'p, 'a> {
    piece: Piece,
    on: Exact<'p, 'a>,
    /// Breaks ties, so that the order depends on the input alone.
    number: usize,
}

impl<'p, 'a> Open<'p, 'a> {
    fn new(at: [Point3; 3], size: f64, on: Exact<'p, 'a>, number: usize) -> Self {
        let mut open = Self {
            piece: Piece { at, size, off: 0.0 },
            on,
            number,
        };
        open.piece.off = open.off();
        open
    }

    /// How far the middle of the piece and those of its sides are from what is
    /// exact.
    fn off(&self) -> f64 {
        let [a, b, c] = self.piece.at;
        match &self.on {
            Exact::Face(face, _) if face.is_planar() => 0.0,
            Exact::Face(face, near) => {
                let middle = a + ((b - a) + (c - a)) * (1.0 / 3.0);
                let sides = [(a, b), (b, c), (c, a)].map(|(p, q)| p + (q - p) * 0.5);
                let foot =
                    |p: &Point3| face.project(*p, *near).map(|foot| distance(foot.point, *p));
                let all = [middle, sides[0], sides[1], sides[2]];
                all.iter().filter_map(foot).fold(0.0, f64::max)
            }
            Exact::Edge(edge, [s, e]) => {
                distance(edge.at(f64::midpoint(*s, *e)), a + (b - a) * 0.5)
            }
        }
    }

    /// Both halves, the triangle divided across its longest side.
    fn halves(self, number: usize) -> [Self; 2] {
        let Piece { at, size, .. } = self.piece;
        match self.on {
            Exact::Face(face, near) => {
                let long = |k: &usize| distance(at[*k], at[(k + 1) % 3]);
                let k = (0..3)
                    .max_by(|i, j| long(i).total_cmp(&long(j)))
                    .unwrap_or(0);
                let [a, b, c] = [0, 1, 2].map(|i| at[(k + i) % 3]);
                let half = a + (b - a) * 0.5;
                let foot = face.project(half, near);
                let near = foot.map(|foot| foot.uv).or(near);
                let half = foot.map_or(half, |foot| foot.point);
                [[a, half, c], [half, b, c]].map(|at| (at, Exact::Face(face, near)))
            }
            Exact::Edge(edge, [s, e]) => {
                let (half, middle) = (f64::midpoint(s, e), edge.at(f64::midpoint(s, e)));
                [
                    ([at[0], middle, middle], Exact::Edge(edge, [s, half])),
                    ([middle, at[1], at[1]], Exact::Edge(edge, [half, e])),
                ]
            }
        }
        .map(|(at, on)| Self::new(at, size, on, number))
    }
}

impl Ord for Open<'_, '_> {
    fn cmp(&self, other: &Self) -> Ordering {
        let off = self.piece.off.total_cmp(&other.piece.off);
        off.then(other.number.cmp(&self.number))
    }
}

impl PartialOrd for Open<'_, '_> {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for Open<'_, '_> {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other).is_eq()
    }
}

impl Eq for Open<'_, '_> {}

/// Area of a face on the first triangulation.
fn area(prepared: &Prepared<'_>, face: u32) -> f64 {
    let start = &prepared.start;
    let own = start.triangles.iter().zip(&start.faces);
    let own = own.filter(|(_, tag)| **tag == face);
    own.map(|(t, _)| triangle_area(start, t)).sum()
}

/// A face and its edges, close enough to the exact ones.
fn pieces(prepared: &Prepared<'_>, rule: FaceSize) -> Vec<Piece> {
    let face = &prepared.faces[rule.face as usize];
    let start = &prepared.start;
    let mut open = BinaryHeap::new();
    let own = start.triangles.iter().zip(&start.faces);
    for (t, _) in own.filter(|(_, face)| **face == rule.face) {
        let at = t.map(|v| start.positions[v as usize]);
        let near = if face.is_planar() {
            None
        } else {
            face.project(at[0], None).map(|foot: Foot| foot.uv)
        };
        let number = open.len();
        open.push(Open::new(at, rule.size, Exact::Face(face, near), number));
    }
    for &edge in prepared.part.face_edges(rule.face) {
        for piece in prepared.pieces(edge) {
            let mut s = 0.0;
            for ends in piece.samples().windows(2) {
                let [a, b] = [ends[0], ends[1]];
                let e = s + distance(a, b);
                let number = open.len();
                let on = Exact::Edge(piece, [s, e]);
                open.push(Open::new([a, b, b], rule.size, on, number));
                s = e;
            }
        }
    }
    let most = open.len() + MOST;
    let mut number = open.len();
    while open.len() < most
        && let Some(worst) = open.pop()
    {
        if worst.piece.off <= OFF * rule.size {
            open.push(worst);
            break;
        }
        open.extend(worst.halves(number));
        number += 1;
    }
    open.into_vec().into_iter().map(|open| open.piece).collect()
}

/// The sizes on the faces as a field over space.
#[derive(Debug, Clone)]
pub struct Local {
    growth: f64,
    pieces: Vec<Piece>,
    nodes: Vec<Node>,
}

/// A box around a contiguous range of pieces, in a balanced binary tree.
#[derive(Debug, Clone, Copy)]
struct Node {
    min: [f64; 3],
    max: [f64; 3],
    /// Smallest `size - growth * off` in the range.
    floor: f64,
    first: u32,
    count: u32,
    /// Index of the right child; the left child follows its parent. Zero for a
    /// leaf.
    right: u32,
}

impl Local {
    /// Those of several parts together, with `larger` times the sizes of each.
    pub fn joined<'r>(all: impl Iterator<Item = (&'r Rules, f64)>) -> Option<Self> {
        let (mut growth, mut pieces) = (GROWTH, Vec::new());
        for (rules, larger) in all {
            growth = growth.min(rules.growth);
            pieces.extend(rules.field(larger).pieces);
        }
        (!pieces.is_empty()).then(|| Self::new(growth, pieces))
    }

    fn new(growth: f64, pieces: Vec<Piece>) -> Self {
        let count = pieces.len();
        let mut out = Self {
            growth,
            pieces,
            nodes: Vec::new(),
        };
        if count > 0 {
            out.build(0, count);
        }
        out
    }

    /// The same on the part that `map` makes a shorter one of.
    pub fn along(&self, map: &Map) -> Self {
        let moved = |piece: &Piece| Piece {
            at: piece.at.map(|p| map.shorten(p)),
            ..*piece
        };
        Self::new(self.growth, self.pieces.iter().map(moved).collect())
    }

    fn build(&mut self, first: usize, count: usize) -> usize {
        let slice = &mut self.pieces[first..first + count];
        let (mut min, mut max) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        let mut floor = f64::INFINITY;
        for piece in slice.iter() {
            for k in 0..3 {
                for p in piece.at {
                    min[k] = min[k].min(p.0[k]);
                    max[k] = max[k].max(p.0[k]);
                }
            }
            floor = floor.min(piece.size - self.growth * piece.off);
        }
        let index = self.nodes.len();
        self.nodes.push(Node {
            min,
            max,
            floor,
            first: first as u32,
            count: count as u32,
            right: 0,
        });
        if count > LEAF {
            let axis = (0..3)
                .max_by(|&a, &b| (max[a] - min[a]).total_cmp(&(max[b] - min[b])))
                .unwrap_or(0);
            let half = count / 2;
            // The order within a half changes nothing about any size.
            let middle = |piece: &Piece| piece.at.iter().map(|p| p.0[axis]).sum::<f64>();
            slice.select_nth_unstable_by(half, |a, b| middle(a).total_cmp(&middle(b)));
            self.build(first, half);
            let right = self.build(first + half, count - half);
            self.nodes[index].right = right as u32;
        }
        index
    }

    /// The size at `p`, or `most` if that is less.
    pub fn at(&self, p: Point3, most: f64) -> f64 {
        let mut best = most;
        if self.nodes.is_empty() {
            return best;
        }
        let mut stack = [0_u32; 64];
        let mut top = 1;
        while top > 0 {
            top -= 1;
            let node = &self.nodes[stack[top] as usize];
            if self.bound(node, p) >= best {
                continue;
            }
            if node.right == 0 {
                let range = node.first as usize..(node.first + node.count) as usize;
                for piece in &self.pieces[range] {
                    best = best.min(piece.size_at(p, self.growth));
                }
            } else {
                let (left, right) = (stack[top] + 1, node.right);
                let [l, r] = [left, right].map(|i| self.bound(&self.nodes[i as usize], p));
                // Nearer child on top of the stack.
                let (far, near) = if l <= r { (right, left) } else { (left, right) };
                stack[top] = far;
                stack[top + 1] = near;
                top += 2;
            }
        }
        best
    }

    /// A size that no piece in `node` can go below at `p`.
    fn bound(&self, node: &Node, p: Point3) -> f64 {
        let gap = |k: usize| (node.min[k] - p.0[k]).max(p.0[k] - node.max[k]).max(0.0);
        let square: f64 = (0..3).map(|k| gap(k) * gap(k)).sum();
        self.growth * square.sqrt() + node.floor
    }
}

/// Distance of a place from a triangle, which may be a line or a point.
///
/// The nearest place is the foot on the plane if that is within the triangle,
/// and on one of its sides otherwise (C. Ericson, "Real-Time Collision
/// Detection", 2005, section 5.1.5).
pub(crate) fn away(p: Point3, [a, b, c]: [Point3; 3]) -> f64 {
    let (u, v, w) = (b - a, c - a, p - a);
    let n = u.cross(v);
    let square = n.dot(n);
    if square > 0.0 {
        let (s, t) = (w.cross(v).dot(n), u.cross(w).dot(n));
        if s >= 0.0 && t >= 0.0 && s + t <= square {
            return w.dot(n).abs() / square.sqrt();
        }
    }
    let side = |(q, r): (Point3, Point3)| {
        let along = r - q;
        let square = along.dot(along);
        let f = if square > 0.0 {
            ((p - q).dot(along) / square).clamp(0.0, 1.0)
        } else {
            0.0
        };
        distance(p, q + along * f)
    };
    [(a, b), (b, c), (c, a)]
        .map(side)
        .into_iter()
        .fold(f64::INFINITY, f64::min)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::panic)]

    use super::*;
    use crate::remus::shapes;

    fn frac(x: f64) -> f64 {
        x - x.floor()
    }

    /// A place in a box around the origin; no two are alike.
    fn place(i: u32, half: [f64; 3]) -> Point3 {
        let f = f64::from(i) + 1.0;
        let along = |k: usize| {
            let step = [0.754_877_666, 0.569_840_291, 0.324_717_957][k];
            frac(f * step).mul_add(2.0, -1.0) * half[k]
        };
        Point3([0, 1, 2].map(along))
    }

    #[test]
    fn the_distance_from_a_triangle_is_that_of_its_nearest_place() {
        let triangle = [
            Point3::new(0.0, 0.0, 0.0),
            Point3::new(4.0, 0.0, 1.0),
            Point3::new(1.0, 3.0, 0.0),
        ];
        let [a, b, c] = triangle;
        for at in [triangle, [a, b, b], [a, b, a], [c, c, c]] {
            for i in 0..200 {
                let p = place(i, [6.0; 3]);
                let mut nearest = f64::INFINITY;
                for j in 0..=60 {
                    for k in 0..=60 - j {
                        let [u, v] = [j, k].map(|n| f64::from(n) / 60.0);
                        let q = at[0] + (at[1] - at[0]) * u + (at[2] - at[0]) * v;
                        nearest = nearest.min(distance(p, q));
                    }
                }
                let found = away(p, at);
                assert!(
                    found <= nearest + 1e-12 && found > nearest - 0.06,
                    "{at:?} {p:?}"
                );
            }
        }
    }

    /// The triangles of the kernel are too far off a round face for a size this
    /// small.
    #[test]
    fn a_face_has_its_size_all_over_and_half_the_distance_more_beside_it() {
        let shape = shapes::torus(8.0, 2.0);
        let part = shape.part();
        let options = MeshOptions::new(5.0);
        let rule = FaceSize { face: 0, size: 0.1 };
        let prepared = Prepared::new(&part).unwrap().with_sizes(&options, &[rule]);
        let field = prepared.local(&options).unwrap();
        assert!(field.pieces.len() > prepared.start.triangles.len());
        for i in 0..3_000 {
            let p = place(i, [11.0, 11.0, 3.0]);
            let round = p.0[0].hypot(p.0[1]);
            let off = ((round - 8.0).hypot(p.0[2]) - 2.0).abs();
            let should = 0.5_f64.mul_add(off, 0.1);
            let size = field.at(p, f64::INFINITY);
            assert!((size - should).abs() <= 0.012, "{p:?}: {size} {should}");
            let foot = prepared.faces[0].project(p, None).unwrap().point;
            let size = field.at(foot, f64::INFINITY);
            assert!((0.1..=0.1 * 1.05).contains(&size), "{foot:?}: {size}");
            // The tree leaves nothing out.
            let all = field.pieces.iter().map(|piece| piece.size_at(p, 0.5));
            let least = all.fold(4.0, f64::min);
            assert!((field.at(p, 4.0) - least).abs() < 1e-15);
        }
        // Twice as large everywhere.
        let twice = prepared.local(&options.coarser(2.0)).unwrap();
        let size = twice.at(Point3::new(10.0, 0.0, 0.0), f64::INFINITY);
        assert!((0.2..=0.21).contains(&size), "{size}");
    }

    #[test]
    fn the_size_grows_no_faster_than_the_options_let_it() {
        let shape = shapes::block([10.0, 10.0, 10.0]);
        let part = shape.part();
        let mut options = MeshOptions::new(5.0);
        options.growth = 0.2;
        let rules: Vec<FaceSize> = (0..6).map(|face| FaceSize { face, size: 1.0 }).collect();
        let prepared = Prepared::new(&part).unwrap().with_sizes(&options, &rules);
        let field = prepared.local(&options).unwrap();
        // The middle is 5 from every face.
        let size = field.at(Point3::new(5.0, 5.0, 5.0), f64::INFINITY);
        assert!((size - 2.0).abs() < 1e-12, "{size}");
    }

    #[test]
    fn sizes_that_change_nothing_have_a_reason() {
        let rule = |face: u32, size: f64| FaceSize { face, size };
        let wanted = [
            rule(0, 2.0),
            rule(0, 1.0),
            rule(1, 5.0),
            rule(6, 1.0),
            rule(2, 1.0),
            rule(2, 1.0),
        ];
        let why = [
            Some(Unused::FinerRule),
            None,
            Some(Unused::NotFiner),
            Some(Unused::NoSuchFace),
            None,
            Some(Unused::FinerRule),
        ];
        assert_eq!(unused(&wanted, 6, 5.0), why);
        for size in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            match validate(&[rule(0, 1.0), rule(1, size)]) {
                Err(MeshError::InvalidOption { name, .. }) => assert_eq!(name, "face_sizes"),
                other => panic!("{size}: {other:?}"),
            }
        }
    }
}
