//! From which faces of the file a face of joined bodies comes.
//!
//! The kernel names one for each face, from its records. Where two bodies lie
//! flush there are two, and a support or a load may be on either. So points on
//! each face are held against the exact faces of all bodies that were joined.
//! The kernel cuts faces where the border of another crosses them, so a face is
//! on another with all of its points or with none. Anything else is refused, and
//! so is a face whose points do not confirm what the kernel said.

use super::bodies::Body;
use openfea_mesher::part::{Part, Surface, Triangulation};
use openfea_mesher::remus::RemusSolid;
use openfea_mesher::{Point3, Vec3};
use remus_operations::classify::{classify_points, PointClassification};
use remus_topology::solid::SolidId;
use remus_topology::Topology;
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

/// Triangles of a face are this close to it, for the size of its body.
const CHORD: f64 = 1e-3;
/// They turn by no more than this from one to the next.
const TURN: f64 = 0.1;
/// Points looked at on each face, at least. Those close to its border do not count.
const POINTS: usize = 64;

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

/// The faces of the file that each face of `whole` is on, from the bodies that it
/// was made of.
pub fn origins(
    topology: &Topology,
    whole: &Body,
    parts: &[(&Body, &Look<'_>)],
) -> Result<Vec<Vec<u32>>, String> {
    let look = Look::new(topology, whole.solid)?;
    let mut found = Vec::with_capacity(whole.faces.len());
    for (face, said) in whole.faces.iter().enumerate() {
        let places = look.places(face)?;
        let mut on: BTreeSet<u32> = BTreeSet::new();
        for (part, own) in parts {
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
                match (is(Seen::On { same: true }), is(Seen::Off)) {
                    (true, true) => {
                        return Err(format!("only a part of a face comes from face {number}"))
                    }
                    (true, false) => {
                        on.insert(number);
                    }
                    // A face that is small for the triangles of the other.
                    (false, false) if !is_said => {
                        return Err(format!(
                            "whether a face comes from face {number} is not clear"
                        ))
                    }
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
