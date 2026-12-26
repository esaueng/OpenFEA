//! From options to a finished mesh: larger elements when the mesh would have
//! too many nodes, smaller ones where curved elements would fold.

use openfea_tetra::TetraError;

use crate::demand::FINEST;
use crate::part::Part;
use crate::quadratic::{QuadraticMesh, Straightened};
use crate::size::SizeDemand;
use crate::surface::mesh_surface_with;
use crate::volume::{SolidMesh, fill_surface};
use crate::{MeshError, MeshOptions};

/// How the sizes were enlarged to stay within [`MeshOptions::max_nodes`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Coarsening {
    /// `max_size` as asked for.
    pub requested_size: f64,
    /// `max_size` as used.
    pub used_size: f64,
    /// Every size was multiplied by this, on curved faces, walls and strips
    /// too.
    pub factor: f64,
    /// Nodes the requested sizes need with ten-node elements, if that mesh
    /// was finished; `None` if it was given up because it was far too large.
    pub needed_nodes: Option<usize>,
    /// The limit.
    pub max_nodes: usize,
}

/// Most meshes finished to find one within the node limit.
const TRIES: usize = 8;
/// Most tries given up early because the mesh became far too large. They cost
/// little, and each makes the elements 1.7 times larger, so sizes a million
/// times too small still lead to a mesh.
const UNFINISHED: usize = 64;
/// Part of the node limit to aim for when making the elements larger.
const AIM: f64 = 0.92;
/// A mesh with fewer nodes than this part of the limit was made too coarse.
const WASTE: f64 = 0.6;
/// Power of the element size by which the number of nodes falls: 2 for thin
/// sheets, 3 for solid blocks.
const FALL: f64 = 2.3;

/// Rounds of smaller elements around edges that had to stay straight.
const REFINEMENTS: usize = 3;

/// Mesh `part` with tetrahedra.
///
/// # Errors
/// Refuses instead of returning a mesh that fails a check: see [`MeshError`].
pub fn mesh_solid<'a>(
    part: &'a dyn Part,
    options: &MeshOptions,
) -> Result<SolidMesh<'a>, MeshError> {
    options.validate()?;
    let Some(limit) = options.max_nodes else {
        return attempt(part, options, &[]);
    };
    // The largest factor known to need too many nodes, and the mesh of the
    // smallest one known to fit.
    let mut factor = 1.0_f64;
    let mut above = 1.0_f64;
    let mut best: Option<SolidMesh<'a>> = None;
    let mut needed = None;
    let (mut finished, mut unfinished) = (0, 0);
    while finished < TRIES && unfinished < UNFINISHED {
        let (nodes, mesh) = match attempt(part, &options.coarser(factor), &[]) {
            Ok(mesh) => (Some(mesh.ten_node_count()), Some(mesh)),
            Err(e) if is_too_large(&e, options) => (None, None),
            // With elements this large the solid cannot be meshed any more.
            // What stood in the way before is the number of nodes.
            Err(_) if factor > 1.0 => break,
            Err(e) => return Err(e),
        };
        if nodes.is_some() {
            finished += 1;
        } else {
            unfinished += 1;
        }
        if factor <= 1.0 {
            needed = nodes;
        }
        if let (Some(count), Some(mut mesh)) = (nodes, mesh)
            && count <= limit
        {
            if factor > 1.0 {
                mesh.coarsened = Some(Coarsening {
                    requested_size: options.max_size,
                    used_size: options.max_size * factor,
                    factor,
                    needed_nodes: needed,
                    max_nodes: limit,
                });
            }
            best = Some(mesh);
            if factor <= 1.0 || count as f64 >= WASTE * limit as f64 || factor < 1.1 * above {
                break;
            }
        } else {
            above = factor;
            if best.is_none() {
                // An unfinished mesh needs at least the limit; how much more
                // is not known.
                let excess = nodes.map_or(3.0, |n| n as f64 / limit as f64);
                factor *= (excess / AIM).powf(1.0 / FALL).max(1.05);
                continue;
            }
        }
        let fits = best.as_ref().and_then(|m| m.coarsened);
        factor = (above * fits.map_or(above, |c| c.factor)).sqrt();
    }
    best.ok_or(MeshError::TooManyNodes { limit })
}

/// Whether the attempt ended because the mesh became too large.
const fn is_too_large(e: &MeshError, options: &MeshOptions) -> bool {
    match e {
        MeshError::TooManyTriangles { limit } => *limit < options.max_triangles,
        MeshError::Fill(TetraError::WorkLimit { .. }) => true,
        _ => false,
    }
}

/// One mesh with fixed options.
fn attempt<'a>(
    part: &'a dyn Part,
    options: &MeshOptions,
    extra: &[SizeDemand],
) -> Result<SolidMesh<'a>, MeshError> {
    let mut options = *options;
    if let Some(nodes) = options.max_nodes {
        // Every closed surface of n triangles has about n / 2 corners and
        // 3 n / 2 edges, so ten-node elements need 2 n nodes on it alone.
        options.max_triangles = options.max_triangles.min(nodes / 2 + 100);
    }
    fill_surface(mesh_surface_with(part, &options, extra)?, &options)
}

/// Mesh `part` with ten-node tetrahedra.
///
/// Boundary edges that have to stay straight, because an element would fold
/// otherwise, get smaller elements around them, as long as that helps and the
/// mesh stays within [`MeshOptions::max_nodes`]. Those that remain are listed
/// in [`QuadraticMesh::straightened`].
///
/// # Errors
/// Refuses instead of returning a mesh that fails a check: see [`MeshError`].
pub fn mesh_quadratic<'a>(
    part: &'a dyn Part,
    options: &MeshOptions,
) -> Result<(SolidMesh<'a>, QuadraticMesh), MeshError> {
    let limit = options.max_nodes.unwrap_or(usize::MAX);
    let mut mesh = mesh_solid(part, options)?;
    mesh.unfold(limit);
    let mut ten = mesh.curve()?;
    let used = options.coarser(mesh.coarsened.map_or(1.0, |c| c.factor));
    let mut extra = Vec::new();
    for _ in 0..REFINEMENTS {
        if ten.straightened.is_empty() {
            break;
        }
        extra.extend(ten.straightened.iter().map(|s| demand(s, &used)));
        let Ok(mut finer) = attempt(part, &used, &extra) else {
            break;
        };
        if finer.ten_node_count() > limit {
            break;
        }
        finer.unfold(limit);
        let Ok(next) = finer.curve() else { break };
        // Between two faces that touch at an angle of zero smaller elements
        // only multiply the straight edges.
        if next.straightened.len() >= ten.straightened.len() || missed(&next) > missed(&ten) {
            break;
        }
        finer.coarsened = mesh.coarsened;
        (mesh, ten) = (finer, next);
    }
    let exact = mesh.surface.report.exact_volume;
    Ok((mesh, ten.exact(exact)?))
}

/// Area between the straight edges and the surface.
fn missed(mesh: &QuadraticMesh) -> f64 {
    mesh.straightened.iter().map(|s| s.by * s.length).sum()
}

fn demand(s: &Straightened, options: &MeshOptions) -> SizeDemand {
    let size = (0.7 * s.length).max(FINEST * options.min_size);
    SizeDemand {
        at: s.at,
        size,
        reach: 0.5 * s.length,
    }
}
