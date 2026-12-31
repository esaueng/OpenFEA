//! Several parts in one call, which share the nodes that are allowed.
//!
//! First every part is meshed at the sizes asked for. If the nodes are enough,
//! each has the mesh that it has alone. If not, each gets a share of them in
//! proportion to what it needs, and is then made to fit as a single part is:
//! longer elements along straight pieces first, then larger ones. The part that
//! needs the fewest is first, and what it leaves goes to the others, as the
//! largest can save the most.

use crate::attempt::{Search, coarsest, is_too_large, quadratic, sized};
use crate::carrier::distance;
use crate::local::{self, FaceSize};
use crate::part::Part;
use crate::prepare::{Prepared, triangle_area};
use crate::quadratic::QuadraticMesh;
use crate::volume::SolidMesh;
use crate::{MeshError, MeshOptions, Point3};

/// A part that has no mesh may take up to half of what the others would have.
const GIVEN: f64 = 0.5;
/// If that is not more than this times its share, there is no use in it.
const MORE: f64 = 1.2;

/// No mesh of a part has fewer nodes than this times that with the largest elements
/// there can be. Of 53 bodies of the qualification list, 47 had none below 0.9
/// times, and the lowest that was found has 0.65 times.
const FEWEST: f64 = 0.65;

/// What a part is given at least, times its nodes with the largest elements. With
/// no more than those the search may not find it.
const LEAST: f64 = 1.1;

/// Lengths of copies of a part differ by less than this part of its size.
const ALIKE: f64 = 1e-6;
/// Areas and volumes by less than this part of them. The first triangulation is not
/// the same for a round part that is turned.
const ABOUT: f64 = 1e-3;
/// Straight pieces along an edge to measure it, at least.
const STEPS: usize = 32;

/// A mesh with four nodes for each element, and the same with ten.
pub type Meshes<'a> = (SolidMesh<'a>, QuadraticMesh);

/// [`mesh_quadratic_with`](crate::mesh_quadratic_with) for several parts, each
/// with its own sizes on faces.
///
/// [`MeshOptions::max_nodes`] is for all together. The parts know nothing of each
/// other: where they touch or overlap, so do their meshes.
///
/// # Errors
/// As for one part, with its place in `parts`. Without a mesh for one there is
/// none for any.
pub fn mesh_several_with<'a>(
    parts: &[(&'a dyn Part, &[FaceSize])],
    options: &MeshOptions,
) -> Result<Vec<Meshes<'a>>, (usize, MeshError)> {
    options.validate().map_err(|error| (0, error))?;
    let ready = parts.iter().enumerate().map(|(k, (part, faces))| {
        local::validate(faces).map_err(|error| (k, error))?;
        let (prepared, used) = sized(*part, options, faces).map_err(|error| (k, error))?;
        Ok(Ready {
            prepared,
            used,
            faces,
        })
    });
    let ready = ready.collect::<Result<Vec<_>, _>>()?;
    match options.max_nodes {
        Some(limit) if parts.len() > 1 => shared(&ready, options, limit),
        limit => {
            let all = ready.iter().enumerate();
            all.map(|(k, part)| {
                part.mesh(options, limit, &mut Search::new())
                    .map_err(|error| (k, error))
            })
            .collect()
        }
    }
}

/// A part with the options it is meshed with.
struct Ready<'a, 'f> {
    prepared: Prepared<'a>,
    used: MeshOptions,
    faces: &'f [FaceSize],
}

impl<'a> Ready<'a, '_> {
    fn mesh(
        &self,
        asked: &MeshOptions,
        max_nodes: Option<usize>,
        search: &mut Search,
    ) -> Result<Meshes<'a>, MeshError> {
        let within = |options: &MeshOptions| MeshOptions {
            max_nodes,
            ..*options
        };
        let used = within(&self.used);
        let (mut mesh, ten) = quadratic(&self.prepared, &used, search)?;
        mesh.measure(self.faces, &within(asked), &used);
        Ok((mesh, ten))
    }

    /// Nodes with elements of the size asked for everywhere, roughly.
    fn guess(&self) -> f64 {
        // Two for each triangle, and 1.4 for each tetrahedron further inside.
        let size = self.used.max_size;
        let on = 2.0 * self.prepared.area() / (0.43 * size * size);
        let inside = self.prepared.start_volume() / (0.12 * size.powi(3));
        1.4_f64.mul_add(inside, on).min(1e12)
    }
}

/// What decides how many nodes a part needs, wherever it is.
struct Shape<'p> {
    corners: &'p [Point3],
    /// The edges of each face, and its area.
    faces: Vec<(&'p [u32], f64)>,
    /// The length of each edge.
    edges: Vec<f64>,
    volume: f64,
    sizes: &'p [FaceSize],
}

impl<'p> Shape<'p> {
    /// None if the kernel does not give an edge.
    fn of(ready: &'p Ready<'_, '_>) -> Option<Self> {
        let Prepared { part, start, .. } = &ready.prepared;
        let mut areas = vec![0.0; part.face_count()];
        for (t, face) in start.triangles.iter().zip(&start.faces) {
            areas[*face as usize] += triangle_area(start, t);
        }
        let own = (0..).zip(areas);
        let faces: Vec<_> = own.map(|(k, area)| (part.face_edges(k), area)).collect();
        let last = faces.iter().flat_map(|face| face.0).max();
        let length = |edge| {
            let curve = part.curve(edge).ok()?;
            let ((from, to), steps) = (curve.range(), curve.pieces().max(STEPS));
            let at = |i: usize| curve.at((to - from).mul_add(i as f64 / steps as f64, from));
            Some((0..steps).map(|i| distance(at(i), at(i + 1))).sum())
        };
        let edges = (0..last.map_or(0, |last| last + 1)).map(length);
        Some(Self {
            corners: part.vertices(),
            edges: edges.collect::<Option<_>>()?,
            faces,
            volume: ready.prepared.start_volume(),
            sizes: ready.faces,
        })
    }

    /// Whether this is the other part in another place, with the same sizes. It has
    /// the same edges around the same faces, as long and as large, and its corners are
    /// as far from four of them that are not in one plane, if there are any.
    fn is_copy(&self, other: &Self) -> bool {
        let about = |a: f64, b: f64| (a - b).abs() <= ABOUT * a.abs();
        let is_same = self.sizes == other.sizes
            && self.corners.len() == other.corners.len()
            && self.edges.len() == other.edges.len()
            && self.faces.len() == other.faces.len()
            && about(self.volume, other.volume);
        let mut faces = self.faces.iter().zip(&other.faces);
        if !is_same || !faces.all(|(a, b)| a.0 == b.0 && about(a.1, b.1)) {
            return false;
        }
        let longest = self.edges.iter().copied().fold(0.0, f64::max);
        let mut edges = self.edges.iter().zip(&other.edges);
        if !edges.all(|(a, b)| (a - b).abs() <= ALIKE * longest) {
            return false;
        }
        let Some(&first) = self.corners.first() else {
            return true;
        };
        let furthest = |far: &dyn Fn(Point3) -> f64| {
            let all = self.corners.iter().map(|p| far(*p)).enumerate();
            all.max_by(|a, b| a.1.total_cmp(&b.1)).map_or(0, |(i, _)| i)
        };
        let second = furthest(&|p| distance(p, first));
        let along = self.corners[second] - first;
        let third = furthest(&|p| along.cross(p - first).length());
        let normal = along.cross(self.corners[third] - first);
        let fourth = furthest(&|p| normal.dot(p - first).abs());
        let near = ALIKE * longest.max(along.length());
        [0, second, third, fourth].into_iter().all(|from| {
            let far = |of: &[Point3], i: usize| distance(of[i], of[from]);
            (0..self.corners.len())
                .all(|i| (far(self.corners, i) - far(other.corners, i)).abs() <= near)
        })
    }
}

fn shared<'a>(
    parts: &[Ready<'a, '_>],
    options: &MeshOptions,
    limit: usize,
) -> Result<Vec<Meshes<'a>>, (usize, MeshError)> {
    let mut made: Vec<Option<Meshes<'a>>> = parts.iter().map(|_| None).collect();
    let mut needs = vec![0.0; parts.len()];
    let (mut left, mut guessed) = (limit, 0.0);
    for (k, part) in parts.iter().enumerate() {
        let mut search = Search::once();
        match part.mesh(options, Some(left), &mut search) {
            Ok(mesh) => {
                let nodes = mesh.1.positions.len();
                needs[k] = nodes as f64;
                guessed += part.guess();
                left = left.saturating_sub(nodes);
                made[k] = Some(mesh);
            }
            Err(error)
                if is_too_large(&error) || matches!(error, MeshError::TooManyNodes { .. }) =>
            {
                needs[k] = search.needed().unwrap_or(left + 1) as f64;
                break;
            }
            Err(error) => return Err((k, error)),
        }
    }
    if made.iter().all(Option::is_some) {
        return Ok(made.into_iter().flatten().collect());
    }
    let mut least: Vec<f64> = can_fit(parts, limit)?
        .into_iter()
        .map(|nodes| LEAST * nodes as f64)
        .collect();
    let mut kept: f64 = least.iter().sum();
    if kept > limit as f64 {
        let by = limit as f64 / kept;
        least.iter_mut().for_each(|nodes| *nodes *= by);
        kept = limit as f64;
    }
    // What the others need is only guessed, by how good the guesses were.
    let known: f64 = made
        .iter()
        .flatten()
        .map(|mesh| mesh.1.positions.len() as f64)
        .sum();
    let by = if guessed > 0.0 { known / guessed } else { 1.0 };
    for ((part, need), made) in parts.iter().zip(&mut needs).zip(&made) {
        if made.is_none() {
            *need = need.max(by * part.guess()).max(1.0);
        }
    }
    let mut order: Vec<usize> = (0..parts.len()).collect();
    order.sort_by(|a, b| needs[*a].total_cmp(&needs[*b]));
    let (mut left, mut open) = (limit, needs.iter().sum::<f64>());
    // The work of one search is enough for all.
    let mut spent = 0;
    for k in order {
        // By area and volume a part with many small faces would get too little, so
        // what each of the others needs at least is kept for it.
        kept -= least[k];
        let free = (left as f64 - kept).max(0.0);
        let share = left as f64 * (needs[k] / open).min(1.0);
        let share = share.max(least[k]).min(free) as usize;
        open -= needs[k];
        let fits = |mesh: &Meshes<'_>| mesh.1.positions.len() <= share;
        if !made[k].as_ref().is_some_and(fits) {
            let before = parts[k].prepared.work();
            let within = |nodes| parts[k].mesh(options, Some(nodes), &mut Search::with_less(spent));
            let more = share + (GIVEN * (left - share) as f64) as usize;
            let more = more.min(free as usize);
            let mesh = match within(share) {
                Err(MeshError::TooManyNodes { .. }) if more as f64 > MORE * share as f64 => {
                    within(more)
                }
                mesh => mesh,
            };
            spent += parts[k].prepared.work() - before;
            made[k] = Some(mesh.map_err(|error| (k, of_all(error, limit)))?);
        }
        let nodes = made[k].as_ref().map_or(0, |mesh| mesh.1.positions.len());
        left = left.saturating_sub(nodes);
    }
    Ok(made.into_iter().flatten().collect())
}

/// Whether the parts have a mesh within the limit at any size, as far as that shows
/// at once, and the nodes of each with the largest elements, or none where that is
/// no mesh. Each search that comes to nothing takes much longer. Copies of a part,
/// like the bolts of a flange, are looked at once ([`Shape`]).
fn can_fit(parts: &[Ready<'_, '_>], limit: usize) -> Result<Vec<usize>, (usize, MeshError)> {
    let (mut all, mut most) = (0.0, (0, 0));
    let mut least = Vec::with_capacity(parts.len());
    let mut seen: Vec<(Shape<'_>, Option<usize>)> = Vec::new();
    for (k, part) in parts.iter().enumerate() {
        let shape = Shape::of(part);
        let like = |other: &Shape<'_>| shape.as_ref().is_some_and(|shape| shape.is_copy(other));
        let copy = seen.iter().find(|(other, _)| like(other));
        let within = MeshOptions {
            max_nodes: Some(limit),
            ..part.used
        };
        let nodes = match copy {
            Some(copy) => copy.1,
            None => match coarsest(&part.prepared, &within) {
                Ok(nodes) => Some(nodes),
                Err(error) if is_too_large(&error) => {
                    return Err((k, MeshError::TooManyNodes { limit, last: None }));
                }
                // Another size may be usable.
                Err(_) => None,
            },
        };
        if copy.is_none() {
            seen.extend(shape.map(|shape| (shape, nodes)));
        }
        let nodes = nodes.unwrap_or(0);
        least.push(nodes);
        all += FEWEST * nodes as f64;
        most = most.max((nodes, k));
        if all > limit as f64 {
            return Err((most.1, MeshError::TooManyNodes { limit, last: None }));
        }
    }
    Ok(least)
}

/// The same with the limit that the caller knows.
fn of_all(error: MeshError, limit: usize) -> MeshError {
    match error {
        MeshError::TooManyNodes { last, .. } => MeshError::TooManyNodes { limit, last },
        error => error,
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::remus::RemusSolid;
    use remus_math::mat::Mat4;
    use remus_operations::primitives::{make_box, make_cylinder};
    use remus_operations::transform::transform_solid;
    use remus_topology::Topology;
    use remus_topology::solid::SolidId;

    /// It has to be the same in every length and with every size on a face, but not
    /// in the same place.
    #[test]
    fn a_copy_is_the_same_part_with_the_same_sizes() {
        let mut topo = Topology::new();
        let to = Mat4::translation(300.0, -70.0, 9.0) * Mat4::rotation_z(0.7);
        let to = to * Mat4::rotation_y(1.1);
        let block = make_box(&mut topo, 30.0, 20.0, 10.0).unwrap();
        let copy = make_box(&mut topo, 30.0, 20.0, 10.0).unwrap();
        let other = make_box(&mut topo, 30.0, 20.0, 10.001).unwrap();
        let rod = make_cylinder(&mut topo, 5.0, 40.0).unwrap();
        let second = make_cylinder(&mut topo, 5.0, 40.0).unwrap();
        for solid in [copy, second] {
            transform_solid(&mut topo, solid, &to).unwrap();
        }
        let options = MeshOptions::new(5.0);
        let is_copy = |a: (SolidId, &[FaceSize]), b: (SolidId, &[FaceSize])| {
            let [one, two] = [a, b].map(|(solid, _)| RemusSolid::new(&topo, solid).unwrap());
            let ready = |part, faces| {
                let (prepared, used) = sized(part, &options, faces).unwrap();
                Ready {
                    prepared,
                    used,
                    faces,
                }
            };
            let (one, two) = (ready(&one, a.1), ready(&two, b.1));
            Shape::of(&one).unwrap().is_copy(&Shape::of(&two).unwrap())
        };
        assert!(is_copy((block, &[]), (copy, &[])));
        assert!(is_copy((rod, &[]), (second, &[])));
        assert!(!is_copy((block, &[]), (other, &[])));
        assert!(!is_copy((block, &[]), (rod, &[])));
        let on = |face, size| [FaceSize { face, size }];
        assert!(is_copy((block, &on(1, 2.0)), (copy, &on(1, 2.0))));
        assert!(!is_copy((block, &on(1, 2.0)), (copy, &on(1, 1.0))));
        assert!(!is_copy((block, &on(1, 2.0)), (copy, &on(2, 2.0))));
        assert!(!is_copy((block, &on(1, 2.0)), (copy, &[])));
    }
}
