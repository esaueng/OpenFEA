//! From options to a finished mesh: larger elements when the mesh would have
//! too many nodes, smaller ones where curved elements would fold.

use std::sync::Arc;

use openfea_tetra::TetraError;
use openfea_tetra::math::{HashMap, Point3};

use crate::carrier::distance;
use crate::demand::FINEST;
use crate::error::{LastTry, SurfaceDefect, VolumeDefect};
use crate::part::Part;
use crate::prepare::Prepared;
use crate::quadratic::{LARGEST_DENT, QuadraticMesh, Straightened};
use crate::size::SizeDemand;
use crate::stretch::{LARGEST, Map, Stretching};
use crate::surface::{mesh_surface_with, same_volume};
use crate::volume::{SolidMesh, fill_surface, most_tets};
use crate::{MeshError, MeshOptions};

/// How the sizes were changed to stay within [`MeshOptions::max_nodes`].
///
/// The factor is above one, but for a part with long straight pieces whose
/// walls cross at the size asked for: there it is a half or a quarter, because
/// [`crate::stretch`] leaves enough nodes for elements as small as they need.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Coarsening {
    /// `max_size` as asked for.
    pub requested_size: f64,
    /// `max_size` as used.
    pub used_size: f64,
    /// Every size was multiplied by this, on curved faces, walls and strips
    /// too. Below one it was only the largest and the smallest size.
    pub factor: f64,
    /// Nodes the requested sizes need with ten-node elements, if that mesh
    /// was finished; `None` if it was given up because it was far too large.
    pub needed_nodes: Option<usize>,
    /// The limit.
    pub max_nodes: usize,
}

/// Most meshes finished to find one within the node limit.
const TRIES: usize = 8;
/// Larger elements seldom help a mesh that loses the shape of the part, as
/// those of long thin tubes do. After such meshes with this many nodes
/// together the tries end: two with a limit of 166,666, all of [`TRIES`] with
/// one below 37,500.
const LOST: usize = 300_000;
/// Most tries given up early because the mesh became far too large. They cost
/// little, and each makes the elements 1.7 times larger, so sizes a million
/// times too small still lead to a mesh. The tries end before that when the
/// elements can not get any larger.
const UNFINISHED: usize = 64;
/// Part of the node limit to aim for when making the elements larger.
const AIM: f64 = 0.92;
/// A mesh with fewer nodes than this part of the limit was made too coarse.
const WASTE: f64 = 0.6;
/// Power of the element size by which the number of nodes falls: 2 for thin
/// sheets, 3 for solid blocks.
const FALL: f64 = 2.3;

/// How much larger the elements get after a size at which no mesh was usable.
const STEP: f64 = 1.25;

/// How often the size asked for is halved for walls that cross.
const HALVINGS: usize = 2;

/// Longer elements along straight pieces are used if they leave at most this
/// part of the nodes.
const WORTH: f64 = 0.8;
/// Part of the limit that a mesh with a little longer elements should reach.
/// The rest is for smaller ones where curved elements would fold.
const ROOMY: f64 = 0.6;
/// After this many meshes with longer elements that are not usable, none are
/// tried any more.
const MISFITS: usize = 3;

/// Rounds of smaller elements around edges that had to stay straight.
const REFINEMENTS: usize = 3;
/// Edges further off the surface than this part of their length get smaller
/// elements even where the options do not want any that small. An arc is this
/// far from its chord if it turns by 45 degrees.
const WANTED_DENT: f64 = 0.1;
/// Rounds as long as the mesh would be refused otherwise.
const CURES: usize = 6;

/// Mesh `part` with tetrahedra.
///
/// # Errors
/// Refuses instead of returning a mesh that fails a check: see [`MeshError`].
pub fn mesh_solid<'a>(
    part: &'a dyn Part,
    options: &MeshOptions,
) -> Result<SolidMesh<'a>, MeshError> {
    options.validate()?;
    fitted(&Prepared::new(part)?, options, &mut Search::new())
}

/// What is known about the sizes that were tried.
struct Search {
    /// The next one, as a factor for the sizes asked for.
    factor: f64,
    /// The largest factor known to need too many nodes, or to lead to no
    /// usable mesh.
    above: f64,
    needed: Option<usize>,
    finished: usize,
    unfinished: usize,
    /// How many of the finished ones lost the shape of the part.
    lost: usize,
    /// Why the last mesh was not usable, if that was not its size, and its
    /// factor.
    failure: Option<(MeshError, f64)>,
    /// How much longer than wide elements may get along straight pieces.
    stretch: f64,
    /// Meshes with longer elements that were not usable.
    misfits: usize,
    /// How often the size asked for was halved.
    halvings: usize,
}

impl Search {
    const fn new() -> Self {
        Self {
            factor: 1.0,
            above: 1.0,
            needed: None,
            finished: 0,
            unfinished: 0,
            lost: 0,
            failure: None,
            stretch: 1.0,
            misfits: 0,
            halvings: 0,
        }
    }

    const fn may_go_on(&self, limit: usize) -> bool {
        self.finished < TRIES
            && self.unfinished < UNFINISHED
            && self.lost.saturating_mul(limit) < LOST
    }

    /// Go on without longer elements, or with larger ones, after this fault of
    /// a mesh with `factor`. Whether there are any tries left is asked before
    /// the next one.
    ///
    /// # Errors
    /// The fault, if it has nothing to do with the node limit: one at the size
    /// asked for, or one of the part.
    fn go_on(&mut self, factor: f64, fault: MeshError) -> Result<(), MeshError> {
        let stretch = self.stretch;
        if stretch > 1.0 {
            // What longer elements lose says nothing about the others.
            self.misfits += 1;
            self.stretch = if self.misfits >= MISFITS || is_about_the_part(&fault) {
                self.misfits = MISFITS;
                1.0
            } else {
                LARGEST
            };
        } else if factor <= 1.0 || is_about_the_part(&fault) {
            return Err(fault);
        } else {
            self.lost += usize::from(is_about_the_shape(&fault));
        }
        self.failure = Some((fault, factor));
        // The largest stretch leaves room for smaller elements where these
        // ones fold.
        if self.stretch <= stretch {
            self.above = factor;
            self.factor = factor * STEP;
        }
        Ok(())
    }

    /// Whether smaller elements are the next thing to try, after walls that
    /// cross or are lost with the size asked for. Larger ones do not cure
    /// that, and in long straight pieces there are nodes left for them.
    fn refines(
        &mut self,
        prepared: &Prepared<'_>,
        options: &MeshOptions,
        factor: f64,
        fault: &MeshError,
    ) -> bool {
        let may_try = options.max_nodes.is_some() && factor <= 1.0 && self.halvings < HALVINGS;
        let refines = may_try
            && is_about_the_shape(fault)
            && prepared.map(LARGEST, factor * options.max_size).is_some();
        if refines {
            self.finished += 1;
            self.halvings += 1;
            self.factor = 0.5 * factor;
        }
        refines
    }

    /// Whether longer elements along straight pieces are the next thing to
    /// try, after a mesh with too many nodes. That comes before larger ones
    /// everywhere, because it leaves the walls and curves as they are.
    fn lengthens(&mut self, prepared: &Prepared<'_>, options: &MeshOptions, excess: f64) -> bool {
        let may_try = self.factor <= 1.0 && self.misfits == 0 && self.stretch < LARGEST;
        let next = may_try
            .then(|| stretch_for(prepared, options, self.stretch, excess))
            .flatten();
        self.stretch = next.unwrap_or(self.stretch);
        next.is_some()
    }

    /// Why there is no mesh.
    fn refusal(&mut self, limit: usize) -> MeshError {
        MeshError::TooManyNodes {
            limit,
            last: self.failure.take().map(|(fault, factor)| LastTry {
                factor,
                fault: Box::new(fault),
            }),
        }
    }
}

/// The mesh, with larger elements where that is needed to stay within the
/// node limit.
fn fitted<'a>(
    prepared: &Prepared<'a>,
    options: &MeshOptions,
    search: &mut Search,
) -> Result<SolidMesh<'a>, MeshError> {
    let Some(limit) = options.max_nodes else {
        return attempt(prepared, options, &[], 1.0);
    };
    // The mesh of the smallest factor known to fit.
    let mut best: Option<SolidMesh<'a>> = None;
    while search.may_go_on(limit) {
        let factor = search.factor;
        let enlarged = options.coarser(factor);
        let (nodes, mesh) = match attempt(prepared, &enlarged, &[], search.stretch) {
            Ok(mesh) => (Some(mesh.ten_node_count()), Some(mesh)),
            Err(e) if is_too_large(&e) => (None, None),
            Err(_) if best.is_some() => break,
            Err(e) if search.refines(prepared, options, factor, &e) => {
                search.failure = Some((e, factor));
                continue;
            }
            Err(e) => {
                search.finished += 1;
                search.go_on(factor, e)?;
                continue;
            }
        };
        if nodes.is_some() {
            search.finished += 1;
        } else {
            search.unfinished += 1;
        }
        if !is_changed(factor) && search.stretch <= 1.0 {
            search.needed = nodes;
        }
        if let (Some(count), Some(mut mesh)) = (nodes, mesh)
            && count <= limit
        {
            if is_changed(factor) {
                mesh.coarsened = Some(Coarsening {
                    requested_size: options.max_size,
                    used_size: options.max_size * factor,
                    factor,
                    needed_nodes: search.needed,
                    max_nodes: limit,
                });
            }
            if let Some(stretched) = &mut mesh.stretched {
                // It was counted for the size asked for.
                stretched.needed_nodes = search.needed.filter(|_| factor >= 1.0);
            }
            best = Some(mesh);
            // Close below a size that failed there may be others that do.
            if factor <= 1.0
                || count as f64 >= WASTE * limit as f64
                || factor < 1.1 * search.above
                || search.failure.is_some()
            {
                break;
            }
        } else {
            let excess = nodes.map_or(f64::INFINITY, |n| n as f64 / limit as f64);
            if best.is_none() && search.lengthens(prepared, options, excess) {
                continue;
            }
            search.above = factor;
            if best.is_none() {
                if prepared.is_coarsest(&enlarged) {
                    break;
                }
                // An unfinished mesh needs at least the limit; how much more
                // is not known.
                let excess = nodes.map_or(3.0, |n| n as f64 / limit as f64);
                // Around a tight bend the nodes can hardly get fewer over a
                // wide range of sizes. After two finished meshes with too many
                // the steps grow.
                let power = nodes.map_or(1, |_| search.finished.max(2) - 1);
                search.factor *= (excess / AIM).powf(power as f64 / FALL).max(1.05);
                continue;
            }
        }
        let fits = best.as_ref().and_then(|m| m.coarsened);
        search.factor = (search.above * fits.map_or(search.above, |c| c.factor)).sqrt();
    }
    best.ok_or_else(|| search.refusal(limit))
}

/// Whether other sizes than those asked for are used.
const fn is_changed(factor: f64) -> bool {
    (factor - 1.0).abs() > 0.0
}

/// Whether the attempt ended because the mesh became too large.
const fn is_too_large(e: &MeshError) -> bool {
    matches!(
        e,
        MeshError::TooManyTriangles { .. } | MeshError::Fill(TetraError::WorkLimit { .. })
    )
}

/// Whether no element size would have led to a mesh.
const fn is_about_the_part(e: &MeshError) -> bool {
    matches!(
        e,
        MeshError::SeparateLumps { .. }
            | MeshError::UnsureVolume { .. }
            | MeshError::OpenBoundary { .. }
            | MeshError::NonManifold { .. }
            | MeshError::UnmatchedEdge { .. }
            | MeshError::InsideOut { .. }
            | MeshError::Kernel(_)
    )
}

/// Whether a mesh lost the shape of the part.
const fn is_about_the_shape(e: &MeshError) -> bool {
    matches!(
        e,
        MeshError::BadSurface(SurfaceDefect::SelfIntersection { .. })
            | MeshError::BadVolume(
                VolumeDefect::Inexact { .. }
                    | VolumeDefect::TooStraight { .. }
                    | VolumeDefect::Crossing { .. }
            )
    )
}

/// The least stretch, above `from`, that takes a mesh with `excess` times the
/// nodes allowed to the limit, or the largest one if none does. `None` if it
/// changes little.
fn stretch_for(
    prepared: &Prepared<'_>,
    options: &MeshOptions,
    from: f64,
    excess: f64,
) -> Option<f64> {
    let kept = |stretch| prepared.kept(stretch, options.max_size);
    let now = kept(from);
    if kept(LARGEST) > WORTH * now {
        return None;
    }
    let (mut low, mut high) = (from, LARGEST);
    // The nodes are taken to be spread evenly over the faces.
    if excess.is_finite() && kept(LARGEST) * excess < ROOMY * now {
        for _ in 0..8 {
            let half = f64::midpoint(low, high);
            if kept(half) * excess > ROOMY * now {
                low = half;
            } else {
                high = half;
            }
        }
    }
    Some(high)
}

/// One mesh with fixed options. The elements are up to `stretch` times as long
/// along straight pieces of the part, and `extra` is on the shorter part then.
fn attempt<'a>(
    prepared: &Prepared<'a>,
    options: &MeshOptions,
    extra: &[SizeDemand],
    stretch: f64,
) -> Result<SolidMesh<'a>, MeshError> {
    let mut options = prepared.within_part(options);
    if let Some(nodes) = options.max_nodes {
        // Every closed surface of n triangles has about n / 2 corners and
        // 3 n / 2 edges, so ten-node elements need 2 n nodes on it alone.
        options.max_triangles = options.max_triangles.min(nodes / 2 + 100);
    }
    let most = most_tets(&options);
    let map = (stretch > 1.0)
        .then(|| prepared.map(stretch, options.max_size))
        .flatten();
    let Some(map) = map.map(Arc::new) else {
        let surface = mesh_surface_with(prepared, &options, extra, most, None)?;
        return fill_surface(surface, &options);
    };
    let surface = mesh_surface_with(prepared, &options, extra, most, Some(&map))?;
    let mut mesh = fill_surface(surface, &options)?;
    mesh.stretched = Some(Stretching {
        factor: map.factor(),
        runs: map.runs.clone(),
        needed_nodes: None,
        max_nodes: options.max_nodes.unwrap_or(usize::MAX),
    });
    Ok(mesh)
}

/// Mesh `part` with ten-node tetrahedra.
///
/// Boundary edges that have to stay straight, because an element would fold
/// otherwise, get smaller elements around them, as long as that helps and the
/// mesh stays within [`MeshOptions::max_nodes`]. Those that remain are listed
/// in [`QuadraticMesh::straightened`], unless they are so far off the surface
/// that the mesh is refused.
///
/// # Errors
/// Refuses instead of returning a mesh that fails a check: see [`MeshError`].
pub fn mesh_quadratic<'a>(
    part: &'a dyn Part,
    options: &MeshOptions,
) -> Result<(SolidMesh<'a>, QuadraticMesh), MeshError> {
    options.validate()?;
    let prepared = Prepared::new(part)?;
    let mut search = Search::new();
    loop {
        let mesh = fitted(&prepared, options, &mut search)?;
        let factor = mesh.coarsened.map_or(1.0, |c| c.factor);
        match curved(&prepared, options, mesh) {
            Err(e) if search.refines(&prepared, options, factor, &e) => {
                search.failure = Some((e, factor));
            }
            Err(e) => search.go_on(factor, e)?,
            result => return result,
        }
    }
}

/// `mesh` with ten-node elements, and smaller ones where those would fold.
fn curved<'a>(
    prepared: &Prepared<'a>,
    options: &MeshOptions,
    mut mesh: SolidMesh<'a>,
) -> Result<(SolidMesh<'a>, QuadraticMesh), MeshError> {
    let limit = options.max_nodes.unwrap_or(usize::MAX);
    mesh.unfold(limit);
    let exact = mesh.surface.report.exact_volume;
    let mut ten = mesh.curve()?;
    let mut faults = Faults::of(&ten, exact);
    let used = options.coarser(mesh.coarsened.map_or(1.0, |c| c.factor));
    let stretch = mesh.stretched.as_ref().map_or(1.0, |s| s.factor);
    let map = mesh.surface.size.map().cloned();
    let mut extra = Vec::new();
    faults.demands(&ten, &used, map.as_deref(), &mut extra);
    for round in 0..CURES {
        if (ten.straightened.is_empty() && faults.crossings.is_empty())
            || (round >= REFINEMENTS && !faults.refused)
        {
            break;
        }
        let Ok(mut finer) = attempt(prepared, &used, &extra, stretch) else {
            break;
        };
        if finer.ten_node_count() > limit {
            break;
        }
        finer.unfold(limit);
        let Ok(next) = finer.curve() else { break };
        let left = Faults::of(&next, exact);
        left.demands(&next, &used, map.as_deref(), &mut extra);
        // Between two faces that touch at an angle of zero smaller elements
        // only multiply the straight edges.
        let better = if left.refused != faults.refused {
            faults.refused
        } else if faults.amount > 0.0 {
            left.amount < faults.amount
        } else {
            left.amount <= 0.0
                && next.straightened.len() < ten.straightened.len()
                && missed(&next) <= missed(&ten)
        };
        if better {
            finer.coarsened = mesh.coarsened;
            finer.stretched = mesh.stretched.take();
            (mesh, ten, faults) = (finer, next, left);
        } else if !faults.refused {
            break;
        }
    }
    Ok((mesh, ten.exact(exact)?))
}

/// What smaller elements should cure, and may have the mesh refused.
struct Faults {
    crossings: Vec<[u32; 2]>,
    /// The number of them, and by how much edges are too far off the surface.
    amount: f64,
    /// Whether the mesh is of no use with them.
    refused: bool,
}

impl Faults {
    fn of(mesh: &QuadraticMesh, exact: f64) -> Self {
        let crossings = mesh.crossings();
        let dents = || mesh.straightened.iter().map(Straightened::dent);
        let excess: f64 = dents().map(|d| (d - WANTED_DENT).max(0.0)).sum();
        Self {
            amount: excess + crossings.len() as f64,
            refused: !crossings.is_empty()
                || dents().any(|d| d > LARGEST_DENT)
                || !same_volume(mesh.report.volume, exact),
            crossings,
        }
    }

    /// Smaller elements around the straightened edges and the crossings.
    /// They may be as small as it takes where the shape of the part is lost.
    /// With `map` they are on the shorter part, like the elements to refine.
    fn demands(
        &self,
        mesh: &QuadraticMesh,
        options: &MeshOptions,
        map: Option<&Map>,
        out: &mut Vec<SizeDemand>,
    ) {
        let shorter = map.map(|map| {
            let all = mesh.positions.iter().map(|&p| map.shorten(p)).collect();
            (map, all)
        });
        let straightened = shorter.as_ref().map_or_else(
            || mesh.straightened.clone(),
            |(map, all): &(_, Vec<Point3>)| shortened(mesh, map, all),
        );
        let positions = shorter.as_ref().map_or(&mesh.positions, |(_, all)| all);
        out.extend(straightened.iter().map(|s| demand(s, options)));
        for t in self.crossings.iter().flatten() {
            let [a, b, c, ..] = mesh.triangles[*t as usize];
            let [a, b, c] = [a, b, c].map(|v| positions[v as usize]);
            let longest = distance(a, b).max(distance(b, c)).max(distance(c, a));
            out.push(SizeDemand {
                at: a + ((b - a) + (c - a)) * (1.0 / 3.0),
                size: 0.5 * longest,
                reach: 0.5 * longest,
            });
        }
    }
}

/// The straightened edges as those of the shorter part, whose nodes are at
/// `positions`.
fn shortened(mesh: &QuadraticMesh, map: &Map, positions: &[Point3]) -> Vec<Straightened> {
    let mut lengths: HashMap<u32, f64> = HashMap::default();
    for [a, b, c, ab, bc, ca] in &mesh.triangles {
        for (p, q, middle) in [(a, b, ab), (b, c, bc), (c, a, ca)] {
            let [p, q] = [p, q].map(|&v| positions[v as usize]);
            lengths.insert(*middle, distance(p, q));
        }
    }
    let straightened = mesh.straightened.iter();
    straightened
        .map(|s| Straightened {
            at: map.shorten(s.at),
            length: lengths.get(&s.node).map_or(s.length, |l| l.min(s.length)),
            ..*s
        })
        .collect()
}

/// Area between the straight edges and the surface.
fn missed(mesh: &QuadraticMesh) -> f64 {
    mesh.straightened.iter().map(|s| s.by * s.length).sum()
}

fn demand(s: &Straightened, options: &MeshOptions) -> SizeDemand {
    // An edge of half the length is half as far off the surface for its size.
    let part = (0.7 * WANTED_DENT / s.dent()).clamp(0.25, 0.7);
    let mut size = part * s.length;
    if s.dent() <= WANTED_DENT {
        size = size.max(FINEST * options.min_size);
    }
    SizeDemand {
        at: s.at,
        size,
        reach: 0.5 * s.length,
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    /// How many finished meshes with this fault there are in a search.
    fn tries(limit: usize, fault: impl Fn() -> MeshError) -> usize {
        let mut search = Search::new();
        // At the size asked for the fault is the answer.
        assert!(search.go_on(1.0, fault()).is_err());
        assert!(search.may_go_on(limit) && search.failure.is_none());
        search.factor = 2.0;
        while search.may_go_on(limit) {
            search.finished += 1;
            let factor = search.factor;
            search.go_on(factor, fault()).unwrap();
            assert!(search.factor > factor);
        }
        search.finished
    }

    #[test]
    fn meshes_that_lose_the_shape_end_the_search_sooner_the_larger_they_are() {
        let first = [0, 1];
        let crossing =
            || MeshError::BadSurface(SurfaceDefect::SelfIntersection { count: 1, first });
        let solid = [
            VolumeDefect::Inexact {
                filled: 1.0,
                exact: 2.0,
            },
            VolumeDefect::TooStraight {
                at: openfea_tetra::math::Point3([0.0; 3]),
                by: 1.0,
                length: 2.0,
            },
            VolumeDefect::Crossing { count: 1, first },
        ];
        // A node off its face is chance, and another size cures it.
        let off = || {
            MeshError::BadSurface(SurfaceDefect::OffSurface {
                node: 0,
                face: 0,
                distance: 1.0,
            })
        };
        assert_eq!(
            [2_000, 30_000].map(|limit| tries(limit, crossing)),
            [TRIES; 2]
        );
        assert_eq!(
            [100_000, 166_666].map(|limit| tries(limit, crossing)),
            [3, 2]
        );
        assert_eq!(
            solid.map(|fault| tries(166_666, || MeshError::BadVolume(fault))),
            [2; 3]
        );
        assert_eq!(tries(usize::MAX, crossing), 1);
        assert_eq!(tries(166_666, off), TRIES);
    }
}
