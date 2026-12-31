//! Several parts in one call, which share the nodes that are allowed.
//!
//! First every part is meshed at the sizes asked for. If the nodes are enough,
//! each has the mesh that it has alone. If not, each gets a share of them in
//! proportion to what it needs, and is then made to fit as a single part is:
//! longer elements along straight pieces first, then larger ones. The part that
//! needs the fewest is first, and what it leaves goes to the others, as the
//! largest can save the most.

use crate::attempt::{Search, coarsest, is_too_large, quadratic, sized};
use crate::local::{self, FaceSize};
use crate::part::Part;
use crate::prepare::Prepared;
use crate::quadratic::QuadraticMesh;
use crate::volume::SolidMesh;
use crate::{MeshError, MeshOptions};

/// A part that has no mesh may take up to half of what the others would have.
const GIVEN: f64 = 0.5;
/// If that is not more than this times its share, there is no use in it.
const MORE: f64 = 1.2;

/// No mesh of a part has fewer nodes than this times that with the largest elements
/// there can be. Of 53 bodies of the qualification list, 47 had none below 0.9
/// times, and the lowest that was found has 0.65 times.
const FEWEST: f64 = 0.65;

/// Parts whose area and volume differ by less than this part of them count as copies.
const ALIKE: f64 = 1e-6;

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
    can_fit(parts, limit)?;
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
        let share = (left as f64 * (needs[k] / open).min(1.0)) as usize;
        open -= needs[k];
        let fits = |mesh: &Meshes<'_>| mesh.1.positions.len() <= share;
        if !made[k].as_ref().is_some_and(fits) {
            let before = parts[k].prepared.work();
            let within = |nodes| parts[k].mesh(options, Some(nodes), &mut Search::with_less(spent));
            let more = share + (GIVEN * (left - share) as f64) as usize;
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
/// at once. Each search that comes to nothing takes much longer. Copies of a part,
/// like the bolts of a flange, are looked at once.
fn can_fit(parts: &[Ready<'_, '_>], limit: usize) -> Result<(), (usize, MeshError)> {
    let (mut all, mut most) = (0.0, (0, 0));
    let mut seen: Vec<([f64; 2], usize, Option<usize>)> = Vec::new();
    for (k, part) in parts.iter().enumerate() {
        let shape = [part.prepared.area(), part.prepared.start_volume()];
        let like = |other: &[f64; 2]| {
            let near = |(a, b): (&f64, &f64)| (a - b).abs() <= ALIKE * a.abs();
            shape.iter().zip(other).all(near)
        };
        let faces = part.faces.len();
        let copy = seen.iter().find(|(s, f, _)| like(s) && *f == faces);
        let within = MeshOptions {
            max_nodes: Some(limit),
            ..part.used
        };
        let nodes = match copy {
            Some(copy) => copy.2,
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
            seen.push((shape, faces, nodes));
        }
        let nodes = nodes.unwrap_or(0);
        all += FEWEST * nodes as f64;
        most = most.max((nodes, k));
        if all > limit as f64 {
            return Err((most.1, MeshError::TooManyNodes { limit, last: None }));
        }
    }
    Ok(())
}

/// The same with the limit that the caller knows.
fn of_all(error: MeshError, limit: usize) -> MeshError {
    match error {
        MeshError::TooManyNodes { last, .. } => MeshError::TooManyNodes { limit, last },
        error => error,
    }
}
