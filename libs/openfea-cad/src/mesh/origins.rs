//! From which faces of the file a face of joined bodies comes.
//!
//! The kernel names one for each face, from its records. Where two bodies lie
//! flush there are two, and a support or a load may be on either. So points on
//! each face are held against the exact faces of all bodies that were joined.
//! The kernel cuts faces where the border of another crosses them, so a face is
//! on another with all of its points or with none. Anything else is refused, and
//! so is a face whose points do not confirm what the kernel said.
//!
//! Points do not show a border that runs between them. So the exact borders of
//! both faces are followed too. A face in one piece is on another with all of it
//! if no border of the other runs inside it and its own never leaves the other.

use super::bodies::Body;
use openfea_mesher::part::{Curve, Part, Surface, Triangulation};
use openfea_mesher::remus::RemusSolid;
use openfea_mesher::{Point3, Vec3};
use remus_operations::classify::{classify_points, PointClassification};
use remus_topology::solid::SolidId;
use remus_topology::Topology;
use std::borrow::Cow;
use std::collections::hash_map::Entry;
use std::collections::{BTreeSet, HashMap};
use std::f64::consts::TAU;
use std::sync::Arc;

/// Triangles of a face are this close to it, for the size of its body.
const CHORD: f64 = 1e-3;
/// They turn by no more than this from one to the next.
const TURN: f64 = 0.1;
/// Points looked at on each face, at least. Those close to its border do not count.
const POINTS: usize = 64;
/// Steps along each edge of a face whose border is followed, at least.
const STEPS: usize = 64;

/// A solid with what is needed to tell whether a point is on one of its faces.
pub struct Look<'t> {
    solid: SolidId,
    faces: Vec<Face>,
    part: RemusSolid<'t>,
    /// Points closer to a face than this are on it.
    near: f64,
}

struct Face {
    triangles: Vec<[Point3; 3]>,
    /// The sides of the triangles that are on the border of the face.
    border: Vec<[Point3; 2]>,
    around: [Point3; 2],
    /// The triangles are no further off than this, along the border too.
    off: f64,
}

/// A point on a face, and the direction out of the body there.
struct Place {
    at: Point3,
    out: Vec3,
}

/// Where a point on the surface of a face is.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Within {
    Inside,
    Border,
    Outside,
    Unclear,
}

/// The exact curves around a face.
struct Border<'l> {
    curves: Vec<Bent<'l>>,
    /// Points along all of them.
    points: Vec<Point3>,
}

/// A curve, points along it that are close enough to it, and a box around it.
struct Bent<'l> {
    curve: Arc<dyn Curve + 'l>,
    line: Vec<Point3>,
    around: [Point3; 2],
}

/// Where a point is, seen from a face.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Seen {
    /// On it, with the body on the same side or on the other one.
    On {
        same: bool,
    },
    Off,
    /// Too close to the border of the face to tell.
    Unclear,
}

impl<'t> Look<'t> {
    pub fn new(topology: &'t Topology, solid: SolidId) -> Result<Self, String> {
        let part = RemusSolid::new(topology, solid).map_err(|error| error.to_string())?;
        let rough = part
            .triangulate(1e9, TURN)
            .map_err(|error| error.to_string())?;
        let size = size_of(box_of(rough.positions.iter()));
        let chord = CHORD * size;
        let fine = part
            .triangulate(chord, TURN)
            .map_err(|error| error.to_string())?;
        let near = 1e-6 + 1e-9 * size;
        let faces = faces_of(&fine, part.face_count(), chord, near);
        Ok(Self {
            solid,
            faces,
            part,
            near,
        })
    }

    fn surface(&self, face: usize) -> Result<Arc<dyn Surface + '_>, String> {
        self.part
            .surface(face as u32)
            .map_err(|error| error.to_string())
    }

    /// Points all over a face, but none that is close to its border.
    fn places(&self, face: usize) -> Result<Vec<Place>, String> {
        let surface = self.surface(face)?;
        let own = &self.faces[face];
        // Each triangle in as many equal ones as give enough points together.
        let parts = (POINTS as f64 / own.triangles.len() as f64).sqrt().ceil() as usize;
        let thirds = |i: usize, third: f64| (i as f64 + third / 3.0) / parts as f64;
        let weights: Vec<[f64; 2]> = (0..parts)
            .flat_map(|i| (0..parts - i).map(move |j| (i, j)))
            .flat_map(|(i, j)| {
                let next = (i + j + 1 < parts).then(|| [thirds(i, 2.0), thirds(j, 2.0)]);
                [Some([thirds(i, 1.0), thirds(j, 1.0)]), next]
            })
            .flatten()
            .collect();
        let step = own.triangles.len().div_ceil(POINTS).max(1);
        let all = own.triangles.iter().step_by(step).flat_map(|t| {
            let [a, b, c] = *t;
            weights
                .iter()
                .map(move |[u, v]| a + (b - a) * *u + (c - a) * *v)
        });
        let feet = all.filter_map(|p| surface.project(p, None));
        let places = feet.filter_map(|foot| {
            let at = foot.point;
            Some(Place {
                at,
                out: foot.normal?,
            })
        });
        Ok(places
            .filter(|place| own.to_border(place.at) > 4.0 * own.off)
            .collect())
    }

    /// The curves around a face. The seam of a round face has triangles on both sides
    /// and is none of them. It does not help to look for edges that other faces have
    /// too: the kernel may give each face a copy of its own.
    fn border(&self, face: usize) -> Result<Border<'_>, String> {
        let own = &self.faces[face];
        let is_flat = self.surface(face)?.is_planar();
        let mut border = Border {
            curves: Vec::new(),
            points: Vec::new(),
        };
        for &edge in self.part.face_edges(face as u32) {
            let curve = self.part.curve(edge).map_err(|error| error.to_string())?;
            let points = along(&*curve);
            if !is_flat && own.to_border(points[points.len() / 2]) > 2.0 * own.off {
                continue;
            }
            let [low, high] = box_of(points.iter());
            // Between two of the points it may leave their box, by far less than this.
            let more = 0.1 * size_of([low, high]) + self.near;
            let more = Vec3([more; 3]);
            let line = if curve.pieces() == 1 {
                curve.ends().to_vec()
            } else {
                points.clone()
            };
            border.curves.push(Bent {
                curve,
                line,
                around: [low - more, high + more],
            });
            border.points.extend(points);
        }
        Ok(border)
    }

    /// Where a point on another face is on this one, by the exact curves around it.
    /// Both have a surface in common.
    fn within(&self, face: usize, surface: &dyn Surface, border: &Border<'_>, p: Point3) -> Within {
        let own = &self.faces[face];
        let reach = 3.0 * (own.off + self.near);
        let foot = || {
            let foot = surface.project(p, None)?;
            Some((foot.point, foot.normal?))
        };
        if surface.is_planar() {
            return foot().map_or(Within::Unclear, |(at, out)| {
                self.within_flat(border, at, out, 2.0 * reach)
            });
        }
        if own.to_triangles(p) > reach {
            return Within::Outside;
        }
        if own.to_border(p) > reach {
            return Within::Inside;
        }
        let Some((p, out)) = foot() else {
            return Within::Unclear;
        };
        // Beside a curve the triangles can not tell.
        let far = |q: Point3| (q - p).length();
        let close = border.curves.iter().filter(|b| b.is_near(p, 2.0 * reach));
        let nearest = close
            .map(|bent| nearest_on(&*bent.curve, p).1)
            .min_by(|a, b| far(*a).total_cmp(&far(*b)));
        // Only the seam of a round face is near.
        let Some(nearest) = nearest else {
            return Within::Inside;
        };
        let Some(way) = (p - nearest).normalize() else {
            return Within::Border;
        };
        if far(nearest) <= self.near {
            return Within::Border;
        }
        // The face is to the left of its sides. Where one ends and the next begins it
        // is between the two, from the next one to the left.
        let closest = own.to_border(nearest) + self.near;
        let sides = own.border.iter();
        let mut sides = sides.filter(|side| from_side(nearest, side) <= closest);
        let (comes, goes) = match (sides.next(), sides.next(), sides.next()) {
            (Some(one), None, _) => (one, one),
            (Some(a), Some(b), None) if (a[1] - nearest).length() < (a[0] - nearest).length() => {
                (a, b)
            }
            (Some(a), Some(b), None) => (b, a),
            _ => return Within::Unclear,
        };
        let goes = goes[1] - goes[0];
        let to_left = |way: Vec3| {
            let turn = f64::atan2(goes.cross(way).dot(out), goes.dot(way));
            if turn < 0.0 {
                turn + TAU
            } else {
                turn
            }
        };
        let (all, turn) = (to_left(comes[0] - comes[1]), to_left(way));
        if turn > TURN && turn < all - TURN {
            Within::Inside
        } else if turn > all + TURN && turn < TAU - TURN {
            Within::Outside
        } else {
            Within::Unclear
        }
    }

    /// The same on a flat face, by how often a ray crosses the border. The triangles
    /// are not needed: far from the origin the kernel may cover a notch with some of
    /// them and take it away again with others that are turned over.
    fn within_flat(&self, border: &Border<'_>, p: Point3, out: Vec3, reach: f64) -> Within {
        let mut lines = Vec::with_capacity(border.curves.len());
        for bent in &border.curves {
            let mut line = Cow::Borrowed(&bent.line);
            if bent.is_near(p, reach) {
                let (after, nearest) = nearest_on(&*bent.curve, p);
                if (nearest - p).length() <= self.near {
                    return Within::Border;
                }
                // Between a curve and the line along it the ray would be wrong.
                if line.len() > 2 {
                    line.to_mut().insert(after + 1, nearest);
                }
            }
            lines.push(line);
        }
        // In directions that no edge is likely to have, so that no ray meets a corner.
        // If one does, the other tells something else.
        let is_inside = [Vec3([0.36, 0.48, 0.8]), Vec3([-0.71, 0.13, 0.69])].map(|way| {
            let across = out.cross(way + Vec3([0.017, -0.023, 0.011]));
            let along = across.cross(out);
            let sides = lines.iter().flat_map(|line| line.windows(2));
            let crossed = sides.filter(|side| {
                let [a, b] = [side[0] - p, side[1] - p].map(|q| [q.dot(along), q.dot(across)]);
                (a[1] > 0.0) != (b[1] > 0.0)
                    && (b[0] - a[0]).mul_add(-a[1] / (b[1] - a[1]), a[0]) > 0.0
            });
            crossed.count() % 2 == 1
        });
        match is_inside {
            [true, true] => Within::Inside,
            [false, false] => Within::Outside,
            _ => Within::Unclear,
        }
    }

    /// Where a place on another body is, seen from a face.
    fn sees(&self, face: usize, surface: &dyn Surface, place: &Place) -> Seen {
        let own = &self.faces[face];
        let reach = own.off + self.near;
        let [low, high] = own.around;
        if (0..3).any(|k| place.at.0[k] < low.0[k] - reach || place.at.0[k] > high.0[k] + reach) {
            return Seen::Off;
        }
        let apart = own.to_triangles(place.at);
        if apart > 3.0 * reach {
            return Seen::Off;
        }
        let Some(foot) = surface.project(place.at, None) else {
            return Seen::Unclear;
        };
        if (foot.point - place.at).length() > self.near {
            return Seen::Off;
        }
        if own.to_border(place.at) <= 3.0 * reach {
            return Seen::Unclear;
        }
        match foot.normal.map(|out| out.dot(place.out)) {
            Some(turn) if turn.abs() > 0.99 => Seen::On { same: turn > 0.0 },
            _ => Seen::Unclear,
        }
    }
}

impl Bent<'_> {
    fn is_near(&self, p: Point3, reach: f64) -> bool {
        let [low, high] = self.around;
        (0..3).all(|k| p.0[k] >= low.0[k] - reach && p.0[k] <= high.0[k] + reach)
    }
}

impl Face {
    fn to_border(&self, p: Point3) -> f64 {
        let sides = self.border.iter().map(|side| from_side(p, side));
        sides.fold(f64::INFINITY, f64::min)
    }

    fn to_triangles(&self, p: Point3) -> f64 {
        let all = self.triangles.iter().map(|t| from_triangle(p, t));
        all.fold(f64::INFINITY, f64::min)
    }
}

/// A face of a body, with all there is to know about it.
struct Known<'l> {
    look: &'l Look<'l>,
    face: usize,
    surface: Arc<dyn Surface + 'l>,
    border: Border<'l>,
}

impl<'l> Known<'l> {
    fn new(look: &'l Look<'_>, face: usize) -> Result<Self, String> {
        Ok(Self {
            look,
            face,
            surface: look.surface(face)?,
            border: look.border(face)?,
        })
    }

    /// Whether this face is on another with all of it, once some of it is. Or none
    /// if that is not clear.
    fn is_all_on(&self, other: &Self) -> Option<bool> {
        let none = |known: &Self, points: &[Point3], what: Within| {
            let within = |p: &Point3| {
                known
                    .look
                    .within(known.face, &*known.surface, &known.border, *p)
            };
            let seen: Vec<Within> = points.iter().map(within).collect();
            if seen.contains(&what) {
                Some(false)
            } else {
                (!seen.contains(&Within::Unclear)).then_some(true)
            }
        };
        let leaves = none(other, &self.border.points, Within::Outside);
        let crossed = none(self, &other.border.points, Within::Inside);
        match (leaves, crossed) {
            (Some(false), _) | (_, Some(false)) => Some(false),
            (Some(true), Some(true)) => Some(true),
            _ => None,
        }
    }
}

/// The faces of the file that each face of `whole` is on, from the bodies that it
/// was made of.
pub fn origins(
    topology: &Topology,
    whole: &Body,
    parts: &[(&Body, &Look<'_>)],
) -> Result<Vec<Vec<u32>>, String> {
    let look = Look::new(topology, whole.solid)?;
    let mut known: HashMap<(usize, usize), Known<'_>> = HashMap::new();
    let mut found = Vec::with_capacity(whole.faces.len());
    for (face, said) in whole.faces.iter().enumerate() {
        let places = look.places(face)?;
        let here = Known::new(&look, face)?;
        let mut on: BTreeSet<u32> = BTreeSet::new();
        for (k, (part, own)) in parts.iter().enumerate() {
            for (other, number) in part.faces.iter().enumerate() {
                let number = number[0];
                let surface = own.surface(other)?;
                let seen: Vec<Seen> = places
                    .iter()
                    .map(|place| own.sees(other, &*surface, place))
                    .collect();
                let is = |what: Seen| seen.contains(&what);
                let is_said = said.contains(&number);
                if is(Seen::On { same: false }) {
                    return Err(format!("face {number} is on a border and turned inwards"));
                }
                let partly = format!("only a part of a face comes from face {number}");
                let unclear = format!("whether a face comes from face {number} is not clear");
                match (is(Seen::On { same: true }), is(Seen::Off)) {
                    (true, false) => {
                        let there = match known.entry((k, other)) {
                            Entry::Occupied(known) => known.into_mut(),
                            Entry::Vacant(new) => new.insert(Known::new(own, other)?),
                        };
                        match here.is_all_on(there) {
                            Some(true) => on.insert(number),
                            Some(false) => return Err(partly),
                            None => return Err(unclear),
                        };
                    }
                    (true, true) => return Err(partly),
                    // A face that is small for the triangles of the other.
                    (false, false) if !is_said => return Err(unclear),
                    (false, false) => {
                        on.insert(number);
                    }
                    // Both halves of a ball have one number.
                    (false, true) => {}
                }
            }
        }
        if let Some(number) = said.iter().find(|number| !on.contains(number)) {
            return Err(format!(
                "no point of a face is on face {number}, from which it comes"
            ));
        }
        found.push(on.into_iter().collect());
    }
    nothing_lost(topology, &look, &found, parts)?;
    Ok(found)
}

/// Every point of a face of the file is on a face that names it, or inside or
/// against another body.
fn nothing_lost(
    topology: &Topology,
    whole: &Look<'_>,
    found: &[Vec<u32>],
    parts: &[(&Body, &Look<'_>)],
) -> Result<(), String> {
    let surfaces = (0..found.len())
        .map(|face| whole.surface(face))
        .collect::<Result<Vec<_>, _>>()?;
    for (own, (part, look)) in parts.iter().enumerate() {
        let mut hidden: HashMap<u32, Vec<Place>> = HashMap::new();
        for (face, number) in part.faces.iter().enumerate() {
            let number = number[0];
            for place in look.places(face)? {
                let mut is_seen = false;
                for (other, surface) in surfaces.iter().enumerate() {
                    match whole.sees(other, &**surface, &place) {
                        Seen::On { same: true } if found[other].contains(&number) => is_seen = true,
                        Seen::On { .. } => {
                            return Err(format!("face {number} is on a face that does not name it"))
                        }
                        Seen::Unclear => is_seen = true,
                        Seen::Off => {}
                    }
                }
                if !is_seen {
                    hidden.entry(number).or_default().push(place);
                }
            }
        }
        for (number, places) in hidden {
            let points: Vec<_> = places
                .iter()
                .map(|place| {
                    let [x, y, z] = place.at.0;
                    remus_math::vec::Point3::new(x, y, z)
                })
                .collect();
            let mut covered = vec![false; points.len()];
            for (_, (_, other)) in parts.iter().enumerate().filter(|(k, _)| *k != own) {
                let near = other.near;
                let where_ = classify_points(topology, other.solid, &points, near, near)
                    .map_err(|error| error.to_string())?;
                for (covered, at) in covered.iter_mut().zip(where_) {
                    *covered |= at != PointClassification::Outside;
                }
            }
            if covered.contains(&false) {
                return Err(format!("a part of face {number} got lost"));
            }
        }
    }
    Ok(())
}

/// Points along a curve, with both ends.
fn along(curve: &dyn Curve) -> Vec<Point3> {
    let (from, to) = curve.range();
    let steps = STEPS.max(curve.pieces());
    let at = |i: usize| curve.at((to - from).mul_add(i as f64 / steps as f64, from));
    let mut points: Vec<Point3> = (0..=steps).map(at).collect();
    [points[0], points[steps]] = curve.ends();
    points
}

/// The point of a curve that is closest to `p`: the best of those along it, and
/// then by thirds between its two neighbours. With the place in [`along`] of the
/// one before it.
fn nearest_on(curve: &dyn Curve, p: Point3) -> (usize, Point3) {
    let (from, to) = curve.range();
    let steps = STEPS.max(curve.pieces());
    let step = (to - from) / steps as f64;
    let far = |q: Point3| (q - p).length();
    let at = |i: usize| step.mul_add(i as f64, from);
    let best = (0..=steps).min_by(|&i, &j| far(curve.at(at(i))).total_cmp(&far(curve.at(at(j)))));
    let best = best.unwrap_or(0);
    // Where a closed curve starts it also ends, and `p` may be beside either.
    let is_end = best == 0 || best == steps;
    let other = is_end.then_some(steps - best);
    let refined = [Some(best), other].into_iter().flatten().map(|best| {
        let (mut low, mut high) = (at(best.saturating_sub(1)), at((best + 1).min(steps)));
        for _ in 0..80 {
            let third = (high - low) / 3.0;
            if far(curve.at(low + third)) <= far(curve.at(high - third)) {
                high -= third;
            } else {
                low += third;
            }
        }
        let t = 0.5 * (low + high);
        let before = ((t - from) / step).clamp(0.0, (steps - 1) as f64);
        (before as usize, curve.at(t))
    });
    let [start, end] = curve.ends();
    let all = [(0, start), (steps - 1, end)].into_iter().chain(refined);
    let nearest = all.min_by(|a, b| far(a.1).total_cmp(&far(b.1)));
    nearest.unwrap_or((0, p))
}

fn faces_of(all: &Triangulation, count: usize, chord: f64, near: f64) -> Vec<Face> {
    let mut own: Vec<Vec<[u32; 3]>> = vec![Vec::new(); count];
    for (t, face) in all.triangles.iter().zip(&all.faces) {
        own[*face as usize].push(*t);
    }
    let at = |v: u32| all.positions[v as usize];
    let face = |own: Vec<[u32; 3]>| {
        let mut sides: HashMap<(u32, u32), (usize, [u32; 2])> = HashMap::new();
        for t in &own {
            for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
                sides.entry((a.min(b), a.max(b))).or_insert((0, [a, b])).0 += 1;
            }
        }
        let border = sides.values().filter(|side| side.0 == 1);
        let border = border.map(|side| side.1.map(at)).collect();
        let around = box_of(own.iter().flatten().map(|&v| &all.positions[v as usize]));
        Face {
            triangles: own.iter().map(|t| t.map(at)).collect(),
            border,
            // An arc that turns by an angle is off its chord by an eighth of that
            // times its length.
            off: chord.min(TURN / 8.0 * size_of(around)) + near,
            around,
        }
    };
    own.into_iter().map(face).collect()
}

fn box_of<'p>(points: impl Iterator<Item = &'p Point3>) -> [Point3; 2] {
    let start = [Point3([f64::INFINITY; 3]), Point3([f64::NEG_INFINITY; 3])];
    points.fold(start, |[low, high], p| {
        [
            Point3([0, 1, 2].map(|k| low.0[k].min(p.0[k]))),
            Point3([0, 1, 2].map(|k| high.0[k].max(p.0[k]))),
        ]
    })
}

fn size_of([low, high]: [Point3; 2]) -> f64 {
    let size = (high - low).length();
    if size.is_finite() {
        size
    } else {
        0.0
    }
}

fn from_side(p: Point3, [a, b]: &[Point3; 2]) -> f64 {
    let (way, to) = (*b - *a, p - *a);
    let part = to.dot(way) / way.dot(way).max(f64::MIN_POSITIVE);
    (to - way * part.clamp(0.0, 1.0)).length()
}

fn from_triangle(p: Point3, t: &[Point3; 3]) -> f64 {
    let normal = (t[1] - t[0]).cross(t[2] - t[0]);
    let inside = (0..3).all(|i| {
        let (a, b) = (t[i], t[(i + 1) % 3]);
        (b - a).cross(p - a).dot(normal) >= 0.0
    });
    if inside && normal.length() > 0.0 {
        return ((p - t[0]).dot(normal) / normal.length()).abs();
    }
    let sides = [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]];
    sides
        .iter()
        .map(|side| from_side(p, side))
        .fold(f64::INFINITY, f64::min)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::bodies::bodies_of;
    use crate::mesh::joining::join;
    use remus_math::mat::Mat4;
    use remus_operations::primitives::make_box;
    use remus_operations::transform::transform_solid;

    /// What the kernel says is not taken on trust.
    #[test]
    fn a_wrong_record_of_the_kernel_is_refused() {
        let mut topology = Topology::new();
        let solids = [0.0, 50.0].map(|x| {
            let solid = make_box(&mut topology, 60.0, 20.0, 20.0).unwrap();
            transform_solid(&mut topology, solid, &Mat4::translation(x, 0.0, 0.0)).unwrap();
            solid
        });
        let far = make_box(&mut topology, 60.0, 20.0, 30.0).unwrap();
        let all = bodies_of(&mut topology, &solids, false).unwrap();
        let whole = join(&mut topology, all.clone()).unwrap().remove(0);
        let looks: Vec<_> = all
            .iter()
            .map(|body| Look::new(&topology, body.solid).unwrap())
            .collect();
        let parts: Vec<(&Body, &Look<'_>)> = all.iter().zip(&looks).collect();
        assert_eq!(origins(&topology, &whole, &parts).unwrap(), whole.faces);
        // One face said to come from where another does.
        let mut wrong = whole.clone();
        wrong.faces.swap(0, 1);
        assert!(origins(&topology, &wrong, &parts).is_err());
        // Two of the faces are missing in what was found.
        let look = Look::new(&topology, whole.solid).unwrap();
        assert!(nothing_lost(&topology, &look, &whole.faces, &parts).is_ok());
        let without: Vec<_> = whole
            .faces
            .iter()
            .map(|set| {
                if set.len() == 2 {
                    vec![set[0]]
                } else {
                    set.clone()
                }
            })
            .collect();
        assert!(nothing_lost(&topology, &look, &without, &parts).is_err());
        // A body that the result was not made of.
        let look = Look::new(&topology, far).unwrap();
        assert!(nothing_lost(&topology, &look, &whole.faces[..6], &parts).is_err());
    }
}
