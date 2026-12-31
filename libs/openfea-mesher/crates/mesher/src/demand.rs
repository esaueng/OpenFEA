//! Where small elements are needed: curved faces and edges, thin walls,
//! narrow strips of a face, and short edges of the solid.

use std::sync::Arc;

use openfea_tetra::math::{Point3, Vec3};

use crate::MeshOptions;
use crate::carrier::{EdgeCarrier, distance};
use crate::local::Local;
use crate::size::{SizeDemand, SizeField};
use crate::stretch::{Longer, Places};
use crate::tree::{BoxTree, box_around};
use crate::work::{Kind, Work};

/// Sharpest turn a mesh may make across one element, in radians, whatever
/// the smallest size is. Beyond it a triangle no longer follows the surface.
pub const MAX_TURN: f64 = 0.8;

/// The smallest size anything may ask for, as a part of `min_size`. Short
/// edges, tight bends and cone tips may go below `min_size`, but not without
/// end.
pub const FINEST: f64 = 0.1;

/// A node on a thin curved wall has another one across it no further along the
/// wall than about the element size. If the square of that is much more than the
/// thickness times the radius, the side between them leaves the surface more
/// flatly than the curved side beside it, and the element folds. This is the
/// largest multiple at which nearly none does.
const FOLD: f64 = 1.2;

/// Up to here larger elements at a section still follow [`MAX_TURN`] and
/// [`FOLD`]. At one more they may turn twice as far, a right angle, and fold
/// where that multiple is a quarter larger.
const EASY: f64 = 1.5;

/// The sizes asked for, as they are at every place.
#[derive(Debug, Clone)]
pub struct Wishes {
    /// Those of the caller, but for the largest size, which may be larger by
    /// [`Self::across`].
    pub options: MeshOptions,
    /// How much larger the elements may be at the sections.
    across: f64,
    /// How far a side round a curve may be from it at a section. If this is
    /// given, those sides are not larger there than elsewhere.
    bulge: Option<f64>,
    /// [`Longer::places`].
    pub(crate) places: Places,
    sections: Vec<Slack>,
    /// The sizes on single faces. They are not larger at the sections.
    local: Option<Arc<Local>>,
}

/// A section near which larger elements are allowed.
#[derive(Debug, Clone, Copy)]
pub struct Slack {
    /// A place on it.
    pub at: Point3,
    /// The direction square to it.
    pub way: Vec3,
    /// How far from it the sizes are those of the caller again.
    pub reach: f64,
}

impl Wishes {
    /// The same sizes everywhere.
    #[must_use]
    pub const fn new(options: MeshOptions) -> Self {
        Self {
            options,
            across: 1.0,
            bulge: None,
            places: Places::Own,
            sections: Vec::new(),
            local: None,
        }
    }

    /// Up to [`Longer::across`] times those sizes near some sections, but round a
    /// curve only if there is no largest [`Longer::bulge`], and no elements on
    /// thin curved walls that would fold.
    #[must_use]
    pub(crate) const fn near(options: MeshOptions, longer: &Longer, sections: Vec<Slack>) -> Self {
        Self {
            options,
            across: longer.across,
            bulge: longer.bulge,
            places: longer.places,
            sections,
            local: None,
        }
    }

    /// The same with sizes on single faces.
    #[must_use]
    pub(crate) fn with(self, local: Option<Arc<Local>>) -> Self {
        Self { local, ..self }
    }

    /// The field of the sizes for these demands.
    #[must_use]
    pub(crate) fn field(&self, demands: Vec<SizeDemand>) -> SizeField {
        SizeField::new(self.max_size(), self.options.growth, demands).with(self.local.clone())
    }

    /// The largest size anywhere.
    #[must_use]
    pub fn max_size(&self) -> f64 {
        self.options.max_size * self.across
    }

    /// Whether all these places are on the same section.
    #[must_use]
    pub(crate) fn is_on_section(&self, places: [Point3; 2]) -> bool {
        self.sections.iter().any(|s| {
            let away = |p: Point3| s.way.dot(p - s.at).abs();
            places.into_iter().all(|p| away(p) <= 1e-6 * s.reach)
        })
    }

    /// One at a section, and zero where it is not felt.
    fn nearest(&self, p: Point3) -> f64 {
        let near = |s: &Slack| 1.0 - s.way.dot(p - s.at).abs() / s.reach;
        self.sections.iter().map(near).fold(0.0, f64::max)
    }

    /// How much larger the elements may be at a place.
    fn wider(&self, p: Point3) -> f64 {
        (self.across - 1.0) * self.nearest(p) + 1.0
    }

    /// The sizes at a place.
    fn at(&self, p: Point3) -> MeshOptions {
        self.options.coarser(self.wider(p))
    }

    /// Sharpest turn across one element at a place, in radians.
    pub(crate) fn turn(&self, p: Point3) -> f64 {
        MAX_TURN * (1.0 + self.ease(p))
    }

    /// How far round elements at a place may be from what keeps them good.
    fn ease(&self, p: Point3) -> f64 {
        if self.bulge.is_some() {
            0.0
        } else {
            ease(self.wider(p))
        }
    }

    /// The size for a curvature at a place.
    fn round(&self, k: f64, p: Point3) -> f64 {
        let Some(bulge) = self.bulge.filter(|_| k > 0.0) else {
            return curvature_size(k, &self.at(p), self.turn(p));
        };
        let size = curvature_size(k, &self.options, MAX_TURN);
        let nearest = self.nearest(p);
        if nearest > 0.0 {
            let close = (8.0 * bulge / (k * nearest)).sqrt();
            size.min(close.max(FINEST * self.options.min_size))
        } else {
            size
        }
    }
}

/// How far the elements at a section may be from what keeps them good, from
/// zero to one, if they may be `across` times as large as elsewhere.
pub(crate) const fn ease(across: f64) -> f64 {
    (across - EASY).clamp(0.0, 1.0)
}

/// Demands from the curvature of the solid's edges.
#[must_use]
#[allow(clippy::while_float)] // Both sides grow to a known end.
pub fn edge_demands(carrier: &EdgeCarrier<'_>, wishes: &Wishes) -> Vec<SizeDemand> {
    let options = &wishes.options;
    let samples = carrier.curvatures();
    let length = carrier.length();
    let mut out = Vec::new();
    if samples.is_empty() || length <= 0.0 {
        return out;
    }
    // Average the turning over a window, so that the small kinks of a fitted
    // curve do not read as tight bends.
    let half = 0.5 * options.min_size.max(length / 64.0);
    // Turning at a sample, and the length it stands for.
    let cell = |i: usize| {
        let before = if i > 0 { samples[i - 1].0 } else { 0.0 };
        let after = samples.get(i + 1).map_or(length, |s| s.0);
        let part = 0.5 * (after - before);
        (samples[i].2 * part, part)
    };
    let (mut lo, mut hi) = (0_usize, 0_usize);
    let (mut turned, mut covered) = (0.0_f64, 0.0_f64);
    let mut last = f64::NEG_INFINITY;
    for (i, &(s, at, _)) in samples.iter().enumerate() {
        while hi < samples.len() && samples[hi].0 <= s + half {
            let (turn, part) = cell(hi);
            turned += turn;
            covered += part;
            hi += 1;
        }
        while samples[lo].0 < s - half {
            let (turn, part) = cell(lo);
            turned -= turn;
            covered -= part;
            lo += 1;
        }
        if turned <= 0.0 || covered <= 0.0 {
            continue;
        }
        let k = turned / covered;
        let options = &wishes.at(at);
        let size = wishes.round(k, at);
        if size < options.max_size && (s - last >= 0.5 * size || i + 1 == samples.len()) {
            last = s;
            out.push(SizeDemand {
                at,
                size,
                reach: 0.5 * size,
            });
        }
    }
    out
}

/// Edge length for a normal curvature, at most `turn` around it.
fn curvature_size(k: f64, options: &MeshOptions, turn: f64) -> f64 {
    (std::f64::consts::TAU / (options.elements_per_circle * k))
        .max(options.min_size)
        .min(turn / k)
        .max(FINEST * options.min_size)
}

/// Demands from the curvature of the faces, read at every node.
pub fn face_demands(work: &Work<'_>, wishes: &Wishes, out: &mut Vec<SizeDemand>) {
    for v in 0..work.pos.len() {
        if work.kind[v] == Kind::Dead {
            continue;
        }
        let mut worst = 0.0_f64;
        for side in &work.sides[v] {
            let face = &work.faces[side.tag as usize];
            if face.is_planar() {
                continue;
            }
            let mut k = face.max_curvature(side.uv);
            if face.is_fitted() {
                // A fitted surface can ripple far below the element size.
                // The normals of neighbouring nodes show the bend that counts.
                k = k.min(1.5 * bend(work, v as u32, side.tag));
            }
            worst = worst.max(k);
        }
        let options = &wishes.at(work.pos[v]);
        // Where some places allow larger elements the others say what is
        // allowed there.
        if worst > 0.0 || options.max_size < wishes.max_size() {
            let size = wishes.round(worst, work.pos[v]);
            out.push(SizeDemand {
                at: work.pos[v],
                size,
                reach: 0.5 * size,
            });
        }
    }
}

/// Largest turn of the normal per unit length to a neighbour on face `tag`.
fn bend(work: &Work<'_>, v: u32, tag: u32) -> f64 {
    let normal = |x: u32| {
        work.sides[x as usize]
            .iter()
            .find(|s| s.tag == tag)
            .and_then(|s| s.normal)
    };
    let Some(n) = normal(v) else {
        return f64::INFINITY;
    };
    let mut worst = 0.0_f64;
    for &t in work.ring(v) {
        if work.tags[t as usize] != tag {
            continue;
        }
        for x in work.tris[t as usize] {
            if x == v {
                continue;
            }
            if let Some(m) = normal(x) {
                let turn = n.cross(m).length().atan2(n.dot(m));
                let gap = distance(work.pos[v as usize], work.pos[x as usize]);
                if gap > 0.0 {
                    worst = worst.max(turn / gap);
                }
            }
        }
    }
    worst
}

/// Demands from the distance between opposite sheets of the boundary.
pub fn wall_demands(work: &Work<'_>, wishes: &Wishes, out: &mut Vec<SizeDemand>) {
    if wishes.options.thickness_factor <= 0.0 {
        return;
    }
    let live: Vec<usize> = (0..work.tris.len()).filter(|&t| work.is_live(t)).collect();
    let corners = |t: usize| work.tris[t].map(|v| work.pos[v as usize]);
    // A tree per face: a flat one is no wall for itself, and its triangles
    // can be needles by the thousand around one corner.
    let mut members = vec![Vec::new(); work.faces.len()];
    for &t in &live {
        members[work.tags[t] as usize].push(t);
    }
    let around = |t: &usize| box_around(corners(*t));
    let trees: Vec<BoxTree> = members
        .iter()
        .map(|own| BoxTree::new(own.iter().map(around).collect()))
        .collect();
    let faces = BoxTree::new(trees.iter().map(BoxTree::bounds).collect());
    for &t in &live {
        let [a, b, c] = corners(t);
        let Some(normal) = (b - a).cross(c - a).normalize() else {
            continue;
        };
        let at = a + ((b - a) + (c - a)) * (1.0 / 3.0);
        let options = &wishes.at(at);
        let into = -normal;
        // A wall further away asks for no smaller size here than the ones
        // measured before do.
        let radius = distance(at, a).max(distance(at, b)).max(distance(at, c));
        let largest = work.field.at(at) + work.field.growth() * radius;
        let reach = options.max_size.min(largest) / options.thickness_factor;
        // Only the part of the ray that could matter.
        let mut nearest = f64::INFINITY;
        let mut test = |h: usize| {
            let [p, q, r] = corners(h);
            let other = (q - p).cross(r - p);
            if h == t || other.dot(into) <= 0.0 || shares_edge(work, t, h) {
                return;
            }
            let Some(other) = other.normalize() else {
                return;
            };
            // The far sheet faces the other way, within 25 degrees; sheets
            // that meet at an edge are a wedge, not a wall, unless nearly
            // parallel.
            let facing = other.dot(into);
            let limit = if adjacent_faces(work, work.tags[t], work.tags[h]) {
                0.985
            } else {
                0.9
            };
            if facing < limit {
                return;
            }
            if let Some(d) = ray_hit(at, into, p, q, r)
                && d > 0.0
            {
                nearest = nearest.min(d);
            }
        };
        let (own, end) = (work.tags[t], at + into * reach);
        let flat = work.faces[own as usize].is_planar();
        faces.visit_line(at, end, |f| {
            if f != own || !flat {
                let members = &members[f as usize];
                trees[f as usize].visit_line(at, end, |i| test(members[i as usize]));
            }
        });
        if nearest < reach {
            let mut size = (nearest * options.thickness_factor).max(options.min_size);
            if !wishes.sections.is_empty() {
                let bend = curvature(work, t).max(f64::MIN_POSITIVE);
                let fold = FOLD * (1.0 + 0.25 * wishes.ease(at));
                let folds = (fold * nearest / bend).sqrt();
                size = size.min(folds.max(FINEST * options.min_size));
            }
            out.push(SizeDemand {
                at,
                size,
                // The whole triangle. Between two of them the size would
                // grow beyond this one otherwise.
                reach: size.min(radius),
            });
        }
    }
}

/// Largest curvature of its face at the corners of a triangle.
fn curvature(work: &Work<'_>, t: usize) -> f64 {
    let tag = work.tags[t];
    let sides = work.tris[t].iter().flat_map(|&v| &work.sides[v as usize]);
    sides
        .filter(|s| s.tag == tag)
        .map(|s| work.faces[tag as usize].max_curvature(s.uv))
        .fold(0.0, f64::max)
}

fn shares_edge(work: &Work<'_>, t: usize, h: usize) -> bool {
    work.tris[t]
        .iter()
        .filter(|v| work.tris[h].contains(v))
        .count()
        >= 2
}

fn adjacent_faces(work: &Work<'_>, f: u32, g: u32) -> bool {
    f != g && work.meet(f, g)
}

/// Distance along `dir` from `from` to a triangle, if it is hit.
fn ray_hit(from: Point3, dir: Vec3, a: Point3, b: Point3, c: Point3) -> Option<f64> {
    // Moller and Trumbore, "Fast, minimum storage ray-triangle intersection",
    // Journal of Graphics Tools 2(1), 1997.
    let (e1, e2) = (b - a, c - a);
    let p = dir.cross(e2);
    let det = e1.dot(p);
    if det == 0.0 {
        return None;
    }
    let t = from - a;
    let u = t.dot(p) / det;
    let q = t.cross(e1);
    let v = dir.dot(q) / det;
    let slack = 1e-9;
    if u < -slack || v < -slack || u + v > 1.0 + slack {
        return None;
    }
    Some(e2.dot(q) / det)
}

/// Demands from narrow strips: mesh edges that cross a face from one of its
/// edges to another one that does not meet the first.
///
/// Without them a strip between two long edges keeps triangles as long as the
/// size allows and as thin as the strip, on ledges, rims and the walls of
/// slots, where walls and curvature ask for nothing. They leave alone a crack
/// so narrow that elements of a tenth of `min_size` would still be stretched
/// further than `strip_factor`: no size the caller could want helps there.
pub fn strip_demands(work: &Work<'_>, wishes: &Wishes, out: &mut Vec<SizeDemand>) {
    if wishes.options.strip_factor <= 0.0 {
        return;
    }
    for (a, b) in work.edges() {
        if work.chain_of(a, b).is_some() || !work.spans_strip(a, b) {
            continue;
        }
        let (p, q) = (work.pos[a as usize], work.pos[b as usize]);
        let width = distance(p, q);
        let options = &wishes.at(p + (q - p) * 0.5);
        let wanted = width * options.strip_factor;
        let size = wanted.max(options.min_size);
        if wanted >= FINEST * options.min_size && size < options.max_size {
            out.push(SizeDemand {
                at: p + (q - p) * 0.5,
                size,
                reach: 0.5 * size.max(width),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use std::f64::consts::PI;

    use super::*;
    use crate::prepare::Prepared;
    use crate::remus::shapes;
    use crate::seed::seed_solid;
    use crate::size::SizeField;

    #[test]
    fn a_circle_asks_for_its_elements() {
        let shape = shapes::cylinder(3.0, 40.0);
        let part = shape.part();
        let mut options = MeshOptions::new(8.0);
        options.min_size = 0.5;
        let seed = seed_solid(&Prepared::new(&part).unwrap(), 8.0).unwrap();
        let wanted = 2.0 * PI * 3.0 / 12.0;
        for run in &seed.chains {
            let demands = edge_demands(&run.carrier, &Wishes::new(options));
            assert!(demands.len() > 10);
            for d in demands {
                assert!((d.size / wanted - 1.0).abs() < 0.01, "{}", d.size);
            }
        }
        let field = SizeField::new(8.0, 0.3, Vec::new());
        let work = Work::new(seed, field).unwrap();
        let mut out = Vec::new();
        face_demands(&work, &Wishes::new(options), &mut out);
        assert!(out.iter().all(|d| (d.size / wanted - 1.0).abs() < 1e-9));
        // Every node is on the round face.
        assert_eq!(out.len(), work.pos.len());
    }

    #[test]
    fn walls_ask_for_a_multiple_of_their_thickness() {
        for (height, found) in [(1.0, true), (3.0, true), (3.5, false)] {
            let shape = shapes::block([60.0, 50.0, height]);
            let part = shape.part();
            let seed = seed_solid(&Prepared::new(&part).unwrap(), 10.0).unwrap();
            let field = SizeField::new(10.0, 0.3, Vec::new());
            let work = Work::new(seed, field).unwrap();
            let mut out = Vec::new();
            wall_demands(&work, &Wishes::new(MeshOptions::new(10.0)), &mut out);
            assert_eq!(!out.is_empty(), found, "{height}");
            assert!(out.iter().all(|d| (d.size - 3.0 * height).abs() < 1e-9));
        }
    }

    /// The smallest demand of a box `width` thick, meshed coarsely.
    fn least_strip_demand(width: f64) -> f64 {
        let shape = shapes::block([60.0, width, 50.0]);
        let part = shape.part();
        let seed = seed_solid(&Prepared::new(&part).unwrap(), 10.0).unwrap();
        let mut work = Work::new(seed, SizeField::new(10.0, 0.3, Vec::new())).unwrap();
        // Nodes along the strips, so that edges run straight across.
        for _ in 0..3 {
            for (a, b) in work.edges() {
                if work.chain_of(a, b).is_some() && work.metric(a, b) > 1.0 {
                    work.split(a, b).unwrap();
                }
            }
            for (a, b) in work.edges() {
                work.flip(a, b);
            }
        }
        let mut out = Vec::new();
        strip_demands(&work, &Wishes::new(MeshOptions::new(10.0)), &mut out);
        out.iter().map(|d| d.size).fold(f64::INFINITY, f64::min)
    }

    #[test]
    fn strips_ask_for_a_multiple_of_their_width_and_cracks_for_nothing() {
        let least = least_strip_demand(1.5);
        assert!((4.5..7.0).contains(&least), "{least}");
        // `min_size` is 2, so a tenth of it is three times 0.067.
        let floor = least_strip_demand(0.1);
        assert!((floor - 2.0).abs() < 1e-12, "{floor}");
        assert!(least_strip_demand(0.001).is_infinite());
    }

    #[test]
    fn rays_hit_what_is_in_front() {
        let tri = [
            Point3::new(0.0, 0.0, 5.0),
            Point3::new(4.0, 0.0, 5.0),
            Point3::new(0.0, 4.0, 5.0),
        ];
        let up = Vec3::new(0.0, 0.0, 1.0);
        let hit =
            |x: f64, y: f64, d: Vec3| ray_hit(Point3::new(x, y, 2.0), d, tri[0], tri[1], tri[2]);
        assert_eq!(hit(1.0, 1.0, up), Some(3.0));
        assert_eq!(hit(1.0, 1.0, -up), Some(-3.0));
        assert_eq!(hit(3.0, 3.0, up), None);
        assert_eq!(hit(1.0, 1.0, Vec3::new(1.0, 0.0, 0.0)), None);
    }
}
