//! Several parts with one mesh: where they touch they have the same nodes and the
//! same triangles.
//!
//! 1. The edges of all parts are cut where they meet (`touch`), and the faces along
//!    them (`cut`). Then the region where two parts touch is a face of each, with the
//!    same exact edges.
//! 2. Each part is meshed once to see how small its elements have to be. All of that
//!    holds for all parts in the next step, so the sizes are the same on both sides
//!    of a wall.
//! 3. The surfaces are made one after another. An edge that an earlier part has too
//!    gets its nodes, and a common wall all of its triangles.
//! 4. Each part is filled by itself, which leaves its surface as it is.
//! 5. The middle nodes get their places in the mesh of all parts together. So an
//!    edge on a common wall is curved or straight for both.
//! 6. The mesh is taken apart again, and every part has to pass the checks of a part
//!    alone. `apart` looks that there is nothing else where they are close, and
//!    `clash` that their elements do not overlap in a small gap. Where they would the
//!    faces there get smaller elements.
//! 7. Parts that touch only along a line or at a point somewhere are not joined
//!    there. A row of common nodes would be a hinge, which carries a force and no
//!    moment, and its stress has no limit. So they get nodes of their own at that
//!    place, and [`SharedMesh::lines`] says where it is.

use std::cell::Cell;
use std::sync::Arc;

use openfea_tetra::math::{HashMap, HashSet, Point3};

use crate::apart;
use crate::attempt::{Coarsening, Faults, is_about_the_part, is_too_large};
use crate::carrier::distance;
use crate::clash::{Clash, FacePair, Skin, clash};
use crate::cut::CutPart;
use crate::error::WallDefect;
use crate::local::{self, FaceSize, Local, OnFaces, SizedFace, outcomes_on};
use crate::part::Part;
use crate::prepare::Prepared;
use crate::quadratic::{
    QuadraticMesh, QuadraticReport, Straightened, curved_sicn, min_jacobian, volume,
};
use crate::seed::seed_solid;
use crate::size::{SizeDemand, SizeField};
use crate::surface::{SurfaceMesh, SurfaceReport, held_work, root, settled};
use crate::touch::{Fault, Layout, grown, together, too_far, touching};
use crate::tree::box_around;
use crate::volume::{SolidMesh, fill_surface, first_low, most_tets};
use crate::work::{Side, Sides};
use crate::{MeshError, MeshOptions};

/// Most sizes tried to stay within the node limit or to find a usable mesh.
const TRIES: usize = 12;
/// How much larger the elements get when a mesh was given up as far too large.
const LEAP: f64 = 1.7;
/// Part of the node limit to aim for.
const AIM: f64 = 0.9;
/// Power of the element size by which the number of nodes falls.
const FALL: f64 = 2.3;
/// Other sizes that are tried where a mesh is not usable, as parts of the one before
/// it. Whether an element folds is often up to chance.
const OTHERS: [f64; 3] = [0.9, 0.8, 0.7];
/// Rounds of smaller elements around edges that had to stay straight.
const ROUNDS: usize = 3;
/// How often the surfaces are made again because a part has more nodes on a common
/// edge than the first part with that edge.
const AGAIN: usize = 4;
/// How often faces get smaller elements because those of two parts overlap in the gap
/// between them.
const CLOSER: usize = 6;

/// The number of a node that has none yet.
const NEW: u32 = u32::MAX;

/// One mesh of several parts.
#[derive(Debug)]
pub struct SharedMesh {
    /// All nodes, those on common walls once.
    pub positions: Vec<Point3>,
    /// In the order of the parts.
    pub parts: Vec<SharedPart>,
    /// The regions where two parts touch.
    pub walls: Vec<Wall>,
    /// The parts that touch somewhere without a wall, in ascending order. They share no
    /// node there.
    pub lines: Vec<Line>,
    /// Set when the sizes were enlarged to stay within the node limit, which is for
    /// all parts together.
    pub coarsened: Option<Coarsening>,
}

/// The mesh of one of them.
#[derive(Debug)]
pub struct SharedPart {
    /// With nodes of its own. It passed the checks of a part alone.
    pub mesh: QuadraticMesh,
    /// The number of each node in [`SharedMesh::positions`].
    pub nodes: Vec<u32>,
    /// What became of each size asked for on a face, in the same order.
    pub sized_faces: Vec<SizedFace>,
}

/// Where two parts touch, on one face of each.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wall {
    /// The parts, in ascending order.
    pub parts: [usize; 2],
    /// The face of each.
    pub faces: [u32; 2],
    /// The boundary triangles of each there. Those in the same place have the same
    /// six nodes, turned the other way.
    pub triangles: [Vec<u32>; 2],
}

/// Two parts that touch along a line or at a point, where nothing joins them. They may
/// have a wall in common elsewhere, or be joined through other parts.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Line {
    /// The parts, in ascending order.
    pub parts: [usize; 2],
    /// Such a place. There can be more.
    pub at: Point3,
}

/// Mesh several parts, each with its own sizes on faces, with the same nodes where
/// they touch. [`MeshOptions::max_nodes`] is for all together.
///
/// # Errors
/// As for one part, with the places in `parts` of those that it is about. Parts that
/// overlap, or that are too close to be apart, are refused: see [`WallDefect`].
pub fn mesh_shared_with(
    parts: &[(&dyn Part, &[FaceSize])],
    options: &MeshOptions,
) -> Result<SharedMesh, Fault> {
    mesh_shared_within(parts, &vec![0; parts.len()], options)
}

/// The same where only parts with the same number in `groups` share nodes.
///
/// Nothing is asked of the place of the others: they may touch or overlap, and so may
/// their elements, as with [`mesh_several_with`](crate::mesh_several_with).
///
/// # Errors
/// As [`mesh_shared_with`], for parts of one group.
///
/// # Panics
/// Without a group for each part.
pub fn mesh_shared_within(
    parts: &[(&dyn Part, &[FaceSize])],
    groups: &[u32],
    options: &MeshOptions,
) -> Result<SharedMesh, Fault> {
    assert_eq!(parts.len(), groups.len(), "each part needs a group");
    options.validate().map_err(|error| (Vec::new(), error))?;
    let mut whole = Vec::with_capacity(parts.len());
    for (k, (part, faces)) in parts.iter().enumerate() {
        local::validate(faces).map_err(|error| (vec![k], error))?;
        let prepared = Prepared::new(*part);
        whole.push(prepared.map_err(|error| (vec![k], too_far(part.vertices()).unwrap_or(error)))?);
    }
    let layout = Layout::new(&whole, groups)?;
    let mut cuts = Vec::with_capacity(parts.len());
    for (k, whole) in whole.iter().enumerate() {
        let cut = CutPart::new(whole, &layout, k);
        cuts.push(cut.map_err(|error| (vec![k], error.into()))?);
    }
    let regions = regions(&layout, &cuts);
    let lines = without_wall(&layout, &cuts, &regions);
    let mut ready = Vec::with_capacity(parts.len());
    for (k, (cut, (_, faces))) in cuts.iter().zip(parts).enumerate() {
        let prepared = Prepared::of_cut(cut).map_err(|error| (vec![k], error))?;
        let used = if faces.is_empty() {
            *options
        } else {
            prepared.within_part(options)
        };
        let wanted = on_patches(cut, faces);
        ready.push(Ready {
            prepared: prepared.with_sizes(&used, &wanted),
            cut,
            used,
            faces,
        });
    }
    let all = Parts {
        layout: &layout,
        whole: &whole,
        ready,
        regions,
        lines,
        clash: Cell::new(None),
    };
    all.search(options)
}

/// The sizes on faces for the pieces of each.
fn on_patches(cut: &CutPart<'_, '_>, faces: &[FaceSize]) -> Vec<FaceSize> {
    let on = |size: &FaceSize| {
        let (face, size) = (size.face, size.size);
        let own = (0..).zip(&cut.patches).filter(move |(_, p)| p.face == face);
        own.map(move |(face, _)| FaceSize { face, size })
    };
    faces.iter().flat_map(on).collect()
}

/// A region where two parts touch: the parts in ascending order and the piece of a
/// face of each.
#[derive(Debug, Clone, Copy)]
struct Region {
    parts: [usize; 2],
    patches: [u32; 2],
}

fn regions(layout: &Layout<'_>, cuts: &[CutPart<'_, '_>]) -> Vec<Region> {
    let mut out = Vec::new();
    for pair in &layout.backs {
        let own = |k: usize| {
            let patches = (0..).zip(&cuts[pair.parts[k]].patches);
            patches.filter(move |(_, patch)| patch.face == pair.faces[k])
        };
        for (p, patch) in own(0) {
            let behind = patch.seen_from_behind();
            out.extend(own(1).filter(|(_, other)| other.border == behind).map(
                |(q, _): (u32, _)| Region {
                    parts: pair.parts,
                    patches: [p, q],
                },
            ));
        }
    }
    out
}

/// Two parts that touch somewhere without a wall.
#[derive(Debug, Clone)]
struct Touch {
    line: Line,
    /// The faces that do.
    faces: Vec<FacePair>,
}

/// The parts that have an edge or a corner in common, but no wall there and none with
/// other parts that leads from one to the other.
fn without_wall(layout: &Layout<'_>, cuts: &[CutPart<'_, '_>], regions: &[Region]) -> Vec<Touch> {
    // The edges of each region, with the corners at their ends.
    let mut at_piece: HashMap<u32, Vec<[usize; 2]>> = HashMap::default();
    let mut at_corner: HashMap<u32, Vec<[usize; 2]>> = HashMap::default();
    for region in regions {
        let patch = &cuts[region.parts[0]].patches[region.patches[0] as usize];
        for (piece, _) in &patch.border {
            at_piece.entry(*piece).or_default().push(region.parts);
            for corner in layout.pieces[*piece as usize].ends {
                at_corner.entry(corner).or_default().push(region.parts);
            }
        }
    }
    let mut with: Vec<HashSet<usize>> = vec![HashSet::default(); layout.corners.len()];
    let apart = |parts: &[usize], walls: Option<&Vec<[usize; 2]>>| {
        let first = together(cuts.len(), walls.into_iter().flatten().copied());
        let all = parts
            .iter()
            .flat_map(|a| parts.iter().map(move |b| [*a, *b]));
        let all = all.filter(|[a, b]| a < b && first[*a] != first[*b]);
        all.collect::<Vec<_>>()
    };
    // The faces of a part with one of these pieces on their border.
    let faces = |part: usize, is_there: &dyn Fn(u32) -> bool| {
        let own = cuts[part].patches.iter();
        let own = own.filter(|patch| patch.border.iter().any(|side| is_there(side.0)));
        own.map(|patch| (part, patch.face)).collect::<Vec<_>>()
    };
    let touch = |parts: [usize; 2], at: Point3, is_there: &dyn Fn(u32) -> bool| {
        let [own, other] = parts.map(|part| faces(part, is_there));
        let pairs = own.iter().flat_map(|a| other.iter().map(move |b| [*a, *b]));
        Touch {
            line: Line { parts, at },
            faces: pairs.collect(),
        }
    };
    let mut out = Vec::new();
    for (number, piece) in (0..).zip(&layout.pieces) {
        for corner in piece.ends {
            with[corner as usize].extend(&piece.parts);
        }
        for parts in apart(&piece.parts, at_piece.get(&number)) {
            let at = piece.carrier.at(0.5 * piece.carrier.length());
            out.push(touch(parts, at, &|piece| piece == number));
        }
    }
    for (corner, parts) in (0..).zip(with) {
        let parts: Vec<usize> = parts.into_iter().collect();
        for parts in apart(&parts, at_corner.get(&corner)) {
            let at = layout.corners[corner as usize];
            let ends = |piece: u32| layout.pieces[piece as usize].ends.contains(&corner);
            out.push(touch(parts, at, &ends));
        }
    }
    out
}

/// A part with its cut faces and its options.
struct Ready<'c, 'p, 'a, 'f> {
    prepared: Prepared<'c>,
    cut: &'c CutPart<'p, 'a>,
    used: MeshOptions,
    faces: &'f [FaceSize],
}

struct Parts<'c, 'p, 'a, 'f> {
    layout: &'p Layout<'a>,
    whole: &'p [Prepared<'a>],
    ready: Vec<Ready<'c, 'p, 'a, 'f>>,
    regions: Vec<Region>,
    /// Where they have a common edge or corner without a wall.
    lines: Vec<Touch>,
    /// The last place where elements of two parts overlapped.
    clash: Cell<Option<Fault>>,
}

/// The nodes that an edge has in the first part with it.
struct Run {
    /// Arc lengths.
    s: Vec<f64>,
    /// Numbers in the mesh of all parts.
    nodes: Vec<u32>,
    /// The middle node after each but the last.
    middles: Vec<Point3>,
}

/// The triangles of a region in the first part with it, by the numbers of all.
struct Known {
    triangles: Vec<[u32; 3]>,
    middles: HashMap<(u32, u32), Point3>,
}

/// An edge with the parameter where a piece of it without a corner starts.
type Start = (u32, u64);

/// What the parts so far have in common with those that come.
#[derive(Default)]
struct Common {
    positions: Vec<Point3>,
    corners: HashMap<u32, u32>,
    runs: HashMap<Start, Run>,
    /// By the place in the list of regions.
    regions: HashMap<usize, Known>,
}

/// The surfaces of all parts with the numbers of their nodes.
struct Surfaces<'c> {
    all: Vec<SurfaceMesh<'c>>,
    ids: Vec<Vec<u32>>,
    positions: Vec<Point3>,
    /// The sizes that all parts asked for.
    demands: Vec<SizeDemand>,
    /// Where faces touch without a common edge.
    lines: Vec<Touch>,
}

/// A mesh of all parts before the last checks.
struct Made {
    positions: Vec<Point3>,
    parts: Vec<(QuadraticMesh, Vec<u32>, f64)>,
    /// All places where parts touch without a wall.
    lines: Vec<Touch>,
}

/// Nodes that become several, because nothing joins the parts there.
#[derive(Default)]
struct Split {
    /// The new number of a node in a part.
    nodes: HashMap<(usize, u32), u32>,
    /// The node that each new one is a copy of.
    copies: Vec<u32>,
}

impl Made {
    /// Its boundary.
    fn skin(&self) -> Skin<'_> {
        let parts = || self.parts.iter().enumerate();
        let triangles = parts().flat_map(|(_, (mesh, nodes, _))| {
            let all = mesh.triangles.iter();
            all.map(|t| t.map(|v| nodes[v as usize]))
        });
        let owners = parts().flat_map(|(k, (mesh, ..))| mesh.tags.iter().map(move |t| (k, *t)));
        Skin {
            positions: &self.positions,
            triangles: triangles.collect(),
            owners: owners.collect(),
        }
    }

    /// The nodes that parts have in common without a wall between them that has the
    /// node too. The first of them keeps it.
    fn split(&self) -> Split {
        let mut out = Split::default();
        if self.lines.is_empty() {
            return out;
        }
        let mut owners: HashMap<u32, Vec<usize>> = HashMap::default();
        let mut seen: HashMap<[u32; 6], usize> = HashMap::default();
        let mut walls: HashMap<u32, Vec<[usize; 2]>> = HashMap::default();
        for (k, (mesh, nodes, _)) in self.parts.iter().enumerate() {
            for t in &mesh.triangles {
                let mut ids = t.map(|v| nodes[v as usize]);
                for id in ids {
                    let own = owners.entry(id).or_default();
                    if own.last() != Some(&k) {
                        own.push(k);
                    }
                }
                ids.sort_unstable();
                if let Some(other) = seen.insert(ids, k) {
                    for id in ids {
                        walls.entry(id).or_default().push([other, k]);
                    }
                }
            }
        }
        let mut common: Vec<_> = owners.into_iter().filter(|(_, p)| p.len() > 1).collect();
        common.sort_unstable();
        for (id, parts) in common {
            let walls = walls.get(&id).into_iter().flatten().copied();
            let first = together(self.parts.len(), walls);
            let mut given = vec![(first[parts[0]], id)];
            for part in parts {
                let known = given.iter().find(|known| known.0 == first[part]);
                let known = known.map(|known| known.1);
                let number = known.unwrap_or_else(|| {
                    out.copies.push(id);
                    let new = (self.positions.len() + out.copies.len() - 1) as u32;
                    given.push((first[part], new));
                    new
                });
                if number != id {
                    out.nodes.insert((part, id), number);
                }
            }
        }
        out
    }

    fn faults(&self) -> Vec<Faults> {
        let all = self.parts.iter();
        all.map(|(mesh, _, exact)| Faults::of(mesh, *exact))
            .collect()
    }
}

const fn key(a: u32, b: u32) -> (u32, u32) {
    if a < b { (a, b) } else { (b, a) }
}

impl<'c> Parts<'c, '_, '_, '_> {
    /// A mesh within the node limit, with larger elements if need be.
    fn search(&self, options: &MeshOptions) -> Result<SharedMesh, Fault> {
        let limit = options.max_nodes.unwrap_or(usize::MAX);
        let (mut factor, mut needed, mut others) = (1.0_f64, None, 0);
        let mut last: Option<(f64, Fault)> = None;
        // Sizes for small gaps, which hold for larger elements elsewhere too.
        let mut extra = Vec::new();
        for _ in 0..TRIES {
            let by = if others == 0 { 1.0 } else { OTHERS[others - 1] };
            let found = self.cured(by * factor, options.max_nodes, &mut extra);
            let split = found
                .as_ref()
                .map_or_else(|_| Split::default(), Made::split);
            match found {
                Ok(made) if made.positions.len() + split.copies.len() <= limit => {
                    let used = (by * factor).max(1.0);
                    match self.finished(made, &split, options, used, needed) {
                        Ok(mesh) => return Ok(mesh),
                        Err(fault) if is_about_the_part(&fault.1) => return Err(fault),
                        Err(fault) => last = Some((by * factor, fault)),
                    }
                }
                Ok(made) => {
                    let nodes = made.positions.len() + split.copies.len();
                    if factor <= 1.0 && others == 0 {
                        needed = Some(nodes);
                    }
                    let excess = nodes as f64 / (AIM * limit as f64);
                    factor *= excess.powf(1.0 / FALL).max(1.05);
                    others = 0;
                    continue;
                }
                Err((_, error)) if is_too_large(&error) && options.max_nodes.is_some() => {
                    if self
                        .ready
                        .iter()
                        .all(|r| r.prepared.is_coarsest(&r.used.coarser(factor)))
                    {
                        break;
                    }
                    factor *= LEAP;
                    others = 0;
                    continue;
                }
                Err(fault) if is_about_the_part(&fault.1) && !is_about_the_size(&fault.1) => {
                    return Err(fault);
                }
                Err(fault) => last = Some((by * factor, fault)),
            }
            if others == OTHERS.len() {
                break;
            }
            others += 1;
        }
        Err(match last {
            Some((_, fault)) => fault,
            None => match self.clash.take() {
                Some(clash) => clash,
                None => (Vec::new(), MeshError::TooManyNodes { limit, last: None }),
            },
        })
    }

    /// The options of a part with sizes so many times larger.
    fn options(&self, k: usize, factor: f64, max_nodes: Option<usize>) -> MeshOptions {
        let Ready { prepared, used, .. } = &self.ready[k];
        let mut options = prepared.within_part(&used.coarser(factor));
        options.max_nodes = max_nodes;
        if let Some(nodes) = max_nodes {
            // As for a part alone.
            options.max_triangles = options.max_triangles.min(nodes / 2 + 100);
        }
        options
    }

    /// A mesh with smaller elements where edges had to stay straight.
    /// `small` has the sizes for small gaps, and gets those that are found.
    fn cured(
        &self,
        factor: f64,
        max_nodes: Option<usize>,
        small: &mut Vec<SizeDemand>,
    ) -> Result<Made, Fault> {
        let mut best = self.attempt(factor, max_nodes, small)?;
        let mut extra = small.clone();
        let mut faults = best.faults();
        let limit = max_nodes.unwrap_or(usize::MAX);
        let amount = |made: &Made, faults: &[Faults]| {
            let straight: usize = made.parts.iter().map(|p| p.0.straightened.len()).sum();
            let refused = faults.iter().any(|f| f.refused);
            let sum: f64 = faults.iter().map(|f| f.amount).sum();
            (refused, sum, straight)
        };
        for _ in 0..ROUNDS {
            let now = amount(&best, &faults);
            if (now.2 == 0 && !now.0) || best.positions.len() > limit {
                break;
            }
            for (k, ((mesh, ..), fault)) in best.parts.iter().zip(&faults).enumerate() {
                fault.places(mesh, &self.options(k, factor, max_nodes), &mut extra);
            }
            let Ok(next) = self.attempt(factor, max_nodes, &mut extra) else {
                break;
            };
            let left = next.faults();
            if next.positions.len() > limit || amount(&next, &left) >= now {
                break;
            }
            (best, faults) = (next, left);
        }
        Ok(best)
    }

    /// A mesh in which no elements of two parts overlap. The sizes that it took are
    /// added to `extra`.
    fn attempt(
        &self,
        factor: f64,
        max_nodes: Option<usize>,
        extra: &mut Vec<SizeDemand>,
    ) -> Result<Made, Fault> {
        let mut round = 0;
        loop {
            let made = self.filled(factor, max_nodes, extra)?;
            if max_nodes.is_some_and(|limit| made.positions.len() > limit) {
                return Ok(made);
            }
            let lines = made.lines.iter().flat_map(|touch| &touch.faces);
            let lines = lines.copied().collect();
            let found = clash(self.whole, &self.layout.groups, &made.skin(), &lines, extra);
            let Some(found) = found else {
                return Ok(made);
            };
            let Clash { parts, at, gap } = found;
            let fault = || (parts.to_vec(), WallDefect::Coarse { at, gap }.into());
            if round == CLOSER {
                return Err(fault());
            }
            // For the case that there is no room for smaller elements.
            self.clash.set(Some(fault()));
            round += 1;
        }
    }

    fn filled(
        &self,
        factor: f64,
        max_nodes: Option<usize>,
        extra: &[SizeDemand],
    ) -> Result<Made, Fault> {
        let surfaces = self.surfaces(factor, max_nodes, extra)?;
        let mut solids = Vec::with_capacity(self.ready.len());
        for (k, surface) in surfaces.all.into_iter().enumerate() {
            let options = self.options(k, factor, max_nodes);
            solids.push(fill_surface(surface, &options).map_err(|error| (vec![k], error))?);
        }
        let largest = (0..self.ready.len()).map(|k| self.options(k, factor, None));
        let largest = largest.reduce(|a, b| if b.max_size > a.max_size { b } else { a });
        let Some(options) = largest else {
            return Ok(Made {
                positions: Vec::new(),
                parts: Vec::new(),
                lines: Vec::new(),
            });
        };
        let lines = self.lines.iter().cloned().chain(surfaces.lines).collect();
        let field = SizeField::new(options.max_size, options.growth, surfaces.demands)
            .with(self.local(factor).map(Arc::new));
        let joined = Joined::new(solids, surfaces.ids, surfaces.positions, field);
        let (positions, parts) = joined.curved(&self.ready, max_nodes.unwrap_or(usize::MAX))?;
        Ok(Made {
            positions,
            parts,
            lines,
        })
    }

    /// The sizes on the faces of all parts.
    fn local(&self, factor: f64) -> Option<Local> {
        let rules = |ready: &'_ Ready<'_, '_, '_, '_>| {
            let size = ready.used.coarser(factor).max_size;
            ready.prepared.rules().map(|rules| rules.factor(size))
        };
        let all = self.ready.iter();
        Local::joined(all.filter_map(|ready| Some((ready.prepared.rules()?, rules(ready)?))))
    }

    /// The surfaces of all parts, checked, with the same nodes where they touch.
    fn surfaces(
        &self,
        factor: f64,
        max_nodes: Option<usize>,
        extra: &[SizeDemand],
    ) -> Result<Surfaces<'c>, Fault> {
        let local = self.local(factor).map(Arc::new);
        // Every part gives back those that it was given.
        let bits = |d: &SizeDemand| {
            let [x, y, z] = d.at.0;
            [x, y, z, d.size, d.reach].map(f64::to_bits)
        };
        let mut seen: HashSet<[u64; 5]> = extra.iter().map(bits).collect();
        let mut demands = extra.to_vec();
        let count = self.ready.len();
        for k in 0..count {
            let fault = |error: MeshError| (vec![k], error);
            let options = self.options(k, factor, max_nodes);
            let ready = &self.ready[k];
            let asked = ready.used.coarser(factor);
            ready.prepared.within_reach(&options).map_err(fault)?;
            ready
                .prepared
                .rules_within_reach(&asked, options.max_triangles)
                .map_err(fault)?;
            if ready.prepared.known_volume().is_none() {
                let whole = &self.whole[k];
                let seed = seed_solid(whole, options.max_size).map_err(fault)?;
                let volume = whole.volume(&seed).map_err(fault)?;
                ready.prepared.take_volume(volume);
            }
            if count > 1 {
                let most = most_tets(&options);
                let free = &|_: &crate::seed::Chain<'_>| None;
                let extra = self.near(k, &options, extra);
                let work = held_work(&ready.prepared, &options, local.clone(), &extra, most, free)
                    .map_err(fault)?;
                let own = work.field.demands().iter().copied();
                demands.extend(own.filter(|d| seen.insert(bits(d))));
            }
        }
        let mut given = HashMap::default();
        for again in 0..=AGAIN {
            match self.in_turn(factor, max_nodes, &demands, &given, again == AGAIN)? {
                Ok(mut out) => {
                    out.demands = demands;
                    let lines = apart::check(
                        self.whole,
                        &self.layout.groups,
                        &out.all,
                        &out.ids,
                        &out.positions,
                    )?;
                    let face = |part: usize, patch: u32| {
                        let patches = &self.ready[part].cut.patches;
                        (part, patches[patch as usize].face)
                    };
                    let lines = lines.into_iter().map(|line| {
                        let ([a, b], [f, g]) = (line.parts, line.faces);
                        Touch {
                            line: Line {
                                parts: line.parts,
                                at: line.at,
                            },
                            faces: vec![[face(a, f), face(b, g)]],
                        }
                    });
                    out.lines = lines.collect();
                    return Ok(out);
                }
                Err(more) => given.extend(more),
            }
        }
        // The last round has no nodes left to give.
        let at = Point3::new(f64::NAN, f64::NAN, f64::NAN);
        Err((Vec::new(), WallDefect::Uneven { at }.into()))
    }

    /// The sizes that make a difference on a part. With many parts that is a small
    /// part of all.
    fn near(&self, k: usize, options: &MeshOptions, demands: &[SizeDemand]) -> Vec<SizeDemand> {
        // The first triangulation is a little smaller than the part.
        let own = grown(self.layout.boxes[k], 0.05 * self.whole[k].extent());
        let counts = |d: &&SizeDemand| {
            let free = (options.max_size - d.size) / options.growth;
            grown(own, free.max(0.0) + d.reach).intersects(box_around([d.at]))
        };
        demands.iter().filter(counts).copied().collect()
    }

    /// The surfaces of the parts one after another, with these nodes on some edges.
    /// Or the nodes of a part that can not do with as few on an edge as an earlier one
    /// has there: in a narrow strip beside the edge merging them would fold triangles.
    /// The earlier one can take them, because more nodes always fit in.
    fn in_turn(
        &self,
        factor: f64,
        max_nodes: Option<usize>,
        demands: &[SizeDemand],
        given: &HashMap<Start, Vec<f64>>,
        is_last: bool,
    ) -> Result<Result<Surfaces<'c>, HashMap<Start, Vec<f64>>>, Fault> {
        let local = self.local(factor).map(Arc::new);
        let count = self.ready.len();
        let mut common = Common::default();
        let mut missing: HashMap<Start, Vec<f64>> = HashMap::default();
        let mut out = Surfaces {
            all: Vec::with_capacity(count),
            ids: Vec::with_capacity(count),
            positions: Vec::new(),
            demands: Vec::new(),
            lines: Vec::new(),
        };
        for k in 0..count {
            let fault = |error: MeshError| (vec![k], error);
            let options = self.options(k, factor, max_nodes);
            let most = most_tets(&options);
            let prepared = &self.ready[k].prepared;
            let held = |chain: &crate::seed::Chain<'_>| {
                let start = (chain.edge, chain.carrier.range()[0].to_bits());
                let run = common.runs.get(&start).map(|run| &run.s);
                run.or_else(|| given.get(&start)).cloned()
            };
            let demands = self.near(k, &options, demands);
            let work = held_work(prepared, &options, local.clone(), &demands, most, &held)
                .map_err(fault)?;
            let exact = prepared.known_volume().unwrap_or(f64::NAN);
            let surface = settled(work, exact);
            if !is_last {
                let more = surface.curves.iter().filter_map(|curve| {
                    let start = (curve.edge, curve.carrier.range()[0].to_bits());
                    let run = common.runs.get(&start)?;
                    (curve.s.len() > run.s.len()).then(|| (start, curve.s.clone()))
                });
                let before = missing.len();
                missing.extend(more);
                if missing.len() > before {
                    // The others may have such edges too, and are made again as well.
                    continue;
                }
            }
            let (surface, ids) = self.take_over(k, surface, &mut common)?;
            out.all.push(surface.checked().map_err(fault)?);
            out.ids.push(ids);
        }
        if !missing.is_empty() {
            return Ok(Err(missing));
        }
        out.positions = common.positions;
        Ok(Ok(out))
    }

    /// Give the surface of a part the nodes and triangles that earlier ones have
    /// where they touch, and its nodes the numbers they have for all.
    fn take_over(
        &self,
        k: usize,
        mut surface: SurfaceMesh<'c>,
        common: &mut Common,
    ) -> Result<(SurfaceMesh<'c>, Vec<u32>), Fault> {
        let uneven = |piece: u32, at: Point3| {
            let mut parts = self.layout.pieces[piece as usize].parts.clone();
            parts.retain(|part| *part <= k);
            (parts, MeshError::from(WallDefect::Uneven { at }))
        };
        let mut ids = vec![NEW; surface.positions.len()];
        for curve in &mut surface.curves {
            let piece = &self.layout.pieces[curve.edge as usize];
            let range = curve.carrier.range();
            if let Some(run) = common.runs.get(&(curve.edge, range[0].to_bits())) {
                if run.nodes.len() != curve.nodes.len() {
                    return Err(uneven(
                        curve.edge,
                        curve.carrier.at(0.5 * curve.carrier.length()),
                    ));
                }
                for (v, id) in curve.nodes.iter().zip(&run.nodes) {
                    ids[*v as usize] = *id;
                }
                // They move to where the earlier part has them, if they are not there yet.
                curve.s.clone_from(&run.s);
            }
            let all = piece.carrier.range();
            let ends = [(0, curve.nodes.first()), (1, curve.nodes.last())];
            for (end, v) in ends {
                if let (true, Some(v)) = (range[end].to_bits() == all[end].to_bits(), v)
                    && let Some(id) = common.corners.get(&piece.ends[end])
                {
                    ids[*v as usize] = *id;
                }
            }
        }
        let own = |k: usize, region: &Region| (0..2).find(|&side| region.parts[side] == k);
        let mut later: Vec<(usize, u32)> = Vec::new();
        let mut taken: Vec<(usize, u32)> = Vec::new();
        for (number, region) in self.regions.iter().enumerate() {
            match own(k, region) {
                Some(0) => later.push((number, region.patches[0])),
                Some(_) => taken.push((number, region.patches[1])),
                None => {}
            }
        }
        // Nodes only inside a region that an earlier part has are left out.
        let gone: HashSet<u32> = taken.iter().map(|t| t.1).collect();
        let mut local: HashMap<u32, u32> = HashMap::default();
        for (v, &id) in (0..).zip(&ids) {
            if id != NEW {
                local.insert(id, v);
            }
        }
        let mut triangles: Vec<([u32; 3], u32)> = surface
            .triangles
            .iter()
            .copied()
            .zip(surface.tags.iter().copied())
            .filter(|(_, tag)| !gone.contains(tag))
            .collect();
        let mut middles: HashMap<(u32, u32), Point3> = HashMap::default();
        for &(number, patch) in &taken {
            let Some(known) = common.regions.get(&number) else {
                continue;
            };
            for t in &known.triangles {
                let own = t.map(|id| {
                    *local.entry(id).or_insert_with(|| {
                        let p = common.positions[id as usize];
                        surface.positions.push(p);
                        surface.sides.push(Sides::new());
                        ids.push(id);
                        surface.positions.len() as u32 - 1
                    })
                });
                triangles.push(([own[0], own[2], own[1]], patch));
            }
            middles.extend(known.middles.iter().map(|(edge, p)| (*edge, *p)));
        }
        triangles.sort_by_key(|t| t.1);
        for (v, &id) in ids.iter().enumerate() {
            if id != NEW {
                surface.positions[v] = common.positions[id as usize];
            }
        }
        // Number the nodes again without those that are gone.
        let mut place = vec![NEW; surface.positions.len()];
        let mut order: Vec<u32> = Vec::new();
        for (t, _) in &mut triangles {
            for v in t {
                let slot = &mut place[*v as usize];
                if *slot == NEW {
                    *slot = order.len() as u32;
                    order.push(*v);
                }
                *v = *slot;
            }
        }
        for curve in &mut surface.curves {
            for v in &mut curve.nodes {
                *v = place[*v as usize];
                if *v == NEW {
                    return Err(uneven(curve.edge, curve.carrier.at(0.0)));
                }
            }
        }
        let positions: Vec<Point3> = order
            .iter()
            .map(|v| surface.positions[*v as usize])
            .collect();
        surface.positions = positions;
        let old = order
            .iter()
            .map(|v| std::mem::take(&mut surface.sides[*v as usize]));
        surface.sides = old.collect();
        let mut ids: Vec<u32> = order.iter().map(|v| ids[*v as usize]).collect();
        (surface.triangles, surface.tags) = triangles.into_iter().unzip();
        // Where nodes are on the faces of this part.
        for (t, tag) in surface.triangles.iter().zip(&surface.tags) {
            for v in t {
                let p = surface.positions[*v as usize];
                let is_known = ids[*v as usize] != NEW;
                let sides = &mut surface.sides[*v as usize];
                let near = sides.iter().position(|side| side.tag == *tag);
                if !is_known && near.is_some() {
                    continue;
                }
                let carrier = &surface.carriers[*tag as usize];
                let Some(foot) = carrier.project(p, near.map(|i| sides[i].uv)) else {
                    return Err((vec![k], MeshError::Projection { face: *tag }));
                };
                let side = Side {
                    tag: *tag,
                    uv: foot.uv,
                    normal: foot.normal,
                };
                match near {
                    Some(i) => sides[i] = side,
                    None => sides.push(side),
                }
            }
        }
        for (id, p) in ids.iter_mut().zip(&surface.positions) {
            if *id == NEW {
                *id = common.positions.len() as u32;
                common.positions.push(*p);
            }
        }
        surface.middles = surface.middle_nodes();
        let named = |a: u32, b: u32| key(ids[a as usize], ids[b as usize]);
        for ((a, b), middle) in &mut surface.middles {
            if let Some(p) = middles.get(&named(*a, *b)) {
                *middle = *p;
            }
        }
        // Edges may be common without a wall there.
        for curve in &surface.curves {
            let start = (curve.edge, curve.carrier.range()[0].to_bits());
            let steps = || curve.nodes.windows(2).map(|w| key(w[0], w[1]));
            if let Some(run) = common.runs.get(&start) {
                for (step, p) in steps().zip(&run.middles) {
                    surface.middles.insert(step, *p);
                }
                continue;
            }
            let piece = &self.layout.pieces[curve.edge as usize];
            if piece.parts.len() > 1 {
                let run = Run {
                    s: curve.s.clone(),
                    nodes: curve.nodes.iter().map(|v| ids[*v as usize]).collect(),
                    middles: steps()
                        .filter_map(|e| surface.middles.get(&e).copied())
                        .collect(),
                };
                common.runs.insert(start, run);
            }
            let (range, all) = (curve.carrier.range(), piece.carrier.range());
            for (end, v) in [(0, curve.nodes.first()), (1, curve.nodes.last())] {
                if let (true, Some(v)) = (range[end].to_bits() == all[end].to_bits(), v) {
                    common
                        .corners
                        .entry(piece.ends[end])
                        .or_insert(ids[*v as usize]);
                }
            }
        }
        for (number, patch) in later {
            let own = surface.triangles.iter().zip(&surface.tags);
            let own = own.filter(|(_, tag)| **tag == patch);
            let mut known = Known {
                triangles: Vec::new(),
                middles: HashMap::default(),
            };
            for (t, _) in own {
                known.triangles.push(t.map(|v| ids[v as usize]));
                for k in 0..3 {
                    let side = key(t[k], t[(k + 1) % 3]);
                    if let Some(p) = surface.middles.get(&side) {
                        known.middles.insert(named(side.0, side.1), *p);
                    }
                }
            }
            common.regions.insert(number, known);
        }
        Ok((surface, ids))
    }

    /// The mesh with every part checked by itself, and the walls.
    fn finished(
        &self,
        mut made: Made,
        split: &Split,
        options: &MeshOptions,
        factor: f64,
        needed: Option<usize>,
    ) -> Result<SharedMesh, Fault> {
        let mut parts = Vec::with_capacity(made.parts.len());
        for (k, ((mesh, nodes, exact), ready)) in
            made.parts.into_iter().zip(&self.ready).enumerate()
        {
            let mesh = mesh.exact(exact).map_err(|error| (vec![k], error))?;
            let corners: Vec<[u32; 3]> =
                mesh.triangles.iter().map(|t| [t[0], t[1], t[2]]).collect();
            let on = OnFaces {
                faces: self.whole[k].faces.len(),
                positions: &mesh.positions,
                triangles: &corners,
                tags: &mesh.tags,
            };
            let sized_faces = outcomes_on(&on, ready.faces, ready.used.max_size, factor);
            parts.push(SharedPart {
                mesh,
                nodes,
                sized_faces,
            });
        }
        let walls = self.walls(&parts)?;
        self.refuse_double_nodes(&made.positions, &parts)?;
        let copies = split.copies.iter().map(|id| made.positions[*id as usize]);
        let copies: Vec<Point3> = copies.collect();
        made.positions.extend(copies);
        for (k, part) in parts.iter_mut().enumerate() {
            for id in &mut part.nodes {
                *id = split.nodes.get(&(k, *id)).copied().unwrap_or(*id);
            }
        }
        let mut lines: Vec<Line> = made.lines.into_iter().map(|touch| touch.line).collect();
        lines.sort_by_key(|line| line.parts);
        lines.dedup_by_key(|line| line.parts);
        Ok(SharedMesh {
            positions: made.positions,
            parts,
            walls,
            lines,
            coarsened: Coarsening::of(options, factor, needed),
        })
    }

    /// The triangles that two parts have in common. They are found by their nodes
    /// alone, and have to be the ones that were meant to be.
    fn walls(&self, parts: &[SharedPart]) -> Result<Vec<Wall>, Fault> {
        type Place = (usize, u32);
        let mut seen: HashMap<[u32; 6], Place> = HashMap::default();
        let mut walls: Vec<Wall> = Vec::new();
        for (k, part) in parts.iter().enumerate() {
            for (number, t) in (0..).zip(&part.mesh.triangles) {
                let [a, b, c, x, y, z] = t.map(|v| part.nodes[v as usize]);
                // Seen from behind.
                let low = |[a, b, c, x, y, z]: [u32; 6]| match a.min(b).min(c) {
                    m if m == a => [a, b, c, x, y, z],
                    m if m == b => [b, c, a, y, z, x],
                    _ => [c, a, b, z, x, y],
                };
                let Some(&(other, first)) = seen.get(&low([a, c, b, z, y, x])) else {
                    seen.insert(low([a, b, c, x, y, z]), (k, number));
                    continue;
                };
                let faces = [
                    parts[other].mesh.tags[first as usize],
                    part.mesh.tags[number as usize],
                ];
                let same = |wall: &Wall| wall.parts == [other, k] && wall.faces == faces;
                let wall = walls.iter().rposition(same).unwrap_or_else(|| {
                    walls.push(Wall {
                        parts: [other, k],
                        faces,
                        triangles: [Vec::new(), Vec::new()],
                    });
                    walls.len() - 1
                });
                walls[wall].triangles[0].push(first);
                walls[wall].triangles[1].push(number);
            }
        }
        let meant = |region: &Region| {
            let face = |side: usize| {
                let cut = self.ready[region.parts[side]].cut;
                cut.patches[region.patches[side] as usize].face
            };
            (region.parts, [face(0), face(1)])
        };
        let meant: HashSet<_> = self.regions.iter().map(meant).collect();
        let found: HashSet<_> = walls.iter().map(|wall| (wall.parts, wall.faces)).collect();
        if let Some((parts, _)) = meant.symmetric_difference(&found).next() {
            let at = Point3::new(f64::NAN, f64::NAN, f64::NAN);
            return Err((parts.to_vec(), WallDefect::Uneven { at }.into()));
        }
        walls.sort_by_key(|wall| (wall.parts, wall.faces));
        Ok(walls)
    }

    /// Refuse two nodes of parts of one group where one was meant to be.
    fn refuse_double_nodes(&self, positions: &[Point3], parts: &[SharedPart]) -> Result<(), Fault> {
        let groups = &self.layout.groups;
        let pairs = (1..self.whole.len()).flat_map(|b| (0..b).map(move |a| (a, b)));
        let pairs = pairs.filter(|(a, b)| groups[*a] == groups[*b]);
        let near = pairs.map(|(a, b)| touching(&self.whole[a], &self.whole[b]));
        let near = near.fold(0.0, f64::max);
        if near <= 0.0 {
            return Ok(());
        }
        let mut owner = vec![Vec::new(); positions.len()];
        for (k, part) in parts.iter().enumerate() {
            for (v, id) in (0..).zip(&part.nodes) {
                let _: u32 = v;
                owner[*id as usize].push(k);
            }
        }
        let cell = |p: Point3| p.0.map(|c| (c / (4.0 * near)).floor() as i64);
        let mut cells: HashMap<[i64; 3], Vec<u32>> = HashMap::default();
        for (id, p) in (0..).zip(positions) {
            cells.entry(cell(*p)).or_default().push(id);
        }
        for (id, p) in (0..).zip(positions) {
            let low = cell(Point3(p.0.map(|c| c - near)));
            let high = cell(Point3(p.0.map(|c| c + near)));
            for x in low[0]..=high[0] {
                for y in low[1]..=high[1] {
                    for z in low[2]..=high[2] {
                        for &other in cells.get(&[x, y, z]).into_iter().flatten() {
                            if other <= id || distance(*p, positions[other as usize]) > near {
                                continue;
                            }
                            let (a, b) = (&owner[id as usize], &owner[other as usize]);
                            for (a, b) in a.iter().flat_map(|a| b.iter().map(move |b| (*a, *b))) {
                                let most = touching(&self.whole[a], &self.whole[b]);
                                let is_one = a != b && groups[a] == groups[b];
                                if is_one && distance(*p, positions[other as usize]) <= most {
                                    let defect = WallDefect::Uneven { at: *p };
                                    return Err((vec![a.min(b), a.max(b)], defect.into()));
                                }
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

/// Whether another size can help although it is about the wall.
const fn is_about_the_size(error: &MeshError) -> bool {
    matches!(
        error,
        MeshError::Wall(WallDefect::Uneven { .. } | WallDefect::Coarse { .. })
    )
}

/// All nodes, and each part with the numbers of its nodes and its exact volume.
type Curved = (Vec<Point3>, Vec<(QuadraticMesh, Vec<u32>, f64)>);

/// The meshes of all parts as one.
struct Joined<'c> {
    mesh: SolidMesh<'c>,
    /// The boundary of each part: its triangles and the number of its first face.
    starts: Vec<(usize, u32)>,
    exact: Vec<f64>,
    /// How many nodes it has with ten for each element, less what the formula for a
    /// single part says.
    beside: isize,
}

impl<'c> Joined<'c> {
    fn new(
        solids: Vec<SolidMesh<'c>>,
        ids: Vec<Vec<u32>>,
        mut positions: Vec<Point3>,
        size: SizeField,
    ) -> Self {
        let outer = positions.len();
        let mut surface = SurfaceMesh {
            carriers: Vec::new(),
            positions: positions.clone(),
            sides: vec![Sides::new(); outer],
            triangles: Vec::new(),
            tags: Vec::new(),
            curves: Vec::new(),
            middles: HashMap::default(),
            size,
            report: SurfaceReport::default(),
        };
        let (mut tets, mut starts, mut exact) = (Vec::new(), Vec::new(), Vec::new());
        let (mut nodes, mut own_outer) = (0, 0);
        for (solid, ids) in solids.into_iter().zip(ids) {
            nodes += solid.ten_node_count();
            let own = solid.surface;
            own_outer += own.positions.len() + own.middles.len();
            let first = surface.carriers.len() as u32;
            starts.push((surface.triangles.len(), first));
            exact.push(own.report.exact_volume);
            let inside = positions.len();
            let number = |v: u32| {
                let v = v as usize;
                let id = ids.get(v).copied();
                id.unwrap_or_else(|| (inside + v - ids.len().min(v)) as u32)
            };
            tets.extend(solid.tets.iter().map(|t| t.map(number)));
            let triangles = own.triangles.iter();
            surface.triangles.extend(triangles.map(|t| t.map(number)));
            surface.tags.extend(own.tags.iter().map(|tag| tag + first));
            for (sides, id) in own.sides.iter().zip(&ids) {
                let sides = sides.iter().map(|side| Side {
                    tag: side.tag + first,
                    ..*side
                });
                surface.sides[*id as usize].extend(sides);
            }
            for (&(a, b), p) in &own.middles {
                surface.middles.insert(key(number(a), number(b)), *p);
            }
            surface.carriers.extend(own.carriers);
            positions.extend_from_slice(&solid.positions[ids.len()..]);
        }
        let count = nodes - (own_outer - outer - surface.middles.len());
        let mesh = SolidMesh {
            surface,
            positions,
            tets,
            fill: openfea_tetra::TetraReport::default(),
            coarsened: None,
            stretched: None,
            sized_faces: Vec::new(),
        };
        Self {
            beside: count.cast_signed() - mesh.ten_node_count().cast_signed(),
            mesh,
            starts,
            exact,
        }
    }

    /// With ten-node elements, and taken apart.
    fn curved(mut self, ready: &[Ready<'_, '_, '_, '_>], limit: usize) -> Result<Curved, Fault> {
        let fault = |error: MeshError| (Vec::new(), error);
        let (bends, _) = self.mesh.unfold(limit.saturating_add_signed(-self.beside));
        let ten = self.mesh.curve(&bends).map_err(fault)?;
        let owner = self.owners().ok_or_else(|| {
            fault(MeshError::BadVolume(crate::VolumeDefect::Boundary {
                count: 1,
            }))
        })?;
        let mut parts = Vec::with_capacity(self.starts.len());
        for (k, ready) in ready.iter().enumerate() {
            let (from, first) = self.starts[k];
            let to = self
                .starts
                .get(k + 1)
                .map_or(ten.triangles.len(), |next| next.0);
            let own = ten
                .tets
                .iter()
                .zip(&owner)
                .filter(|(_, owner)| **owner == k);
            let tets: Vec<[u32; 10]> = own.map(|(t, _)| *t).collect();
            let triangles = &ten.triangles[from..to];
            // The corners of the boundary, those inside, and then the middles.
            let corners = triangles.iter().flat_map(|t| &t[..3]);
            let corners = corners.chain(tets.iter().flat_map(|t| &t[..4]));
            let all = corners.chain(tets.iter().flat_map(|t| &t[4..]));
            let mut place: HashMap<u32, u32> = HashMap::default();
            let mut nodes: Vec<u32> = Vec::new();
            for &v in all {
                place.entry(v).or_insert_with(|| {
                    nodes.push(v);
                    nodes.len() as u32 - 1
                });
            }
            let positions: Vec<Point3> = nodes.iter().map(|v| ten.positions[*v as usize]).collect();
            let face = |tag: &u32| ready.cut.patches[(*tag - first) as usize].face;
            let tags: Vec<u32> = ten.tags[from..to].iter().map(face).collect();
            let mut beside: HashMap<u32, Vec<u32>> = HashMap::default();
            for (t, tag) in triangles.iter().zip(&tags) {
                for v in &t[3..] {
                    beside.entry(*v).or_default().push(*tag);
                }
            }
            let straightened: Vec<Straightened> = ten
                .straightened
                .iter()
                .filter_map(|edge| {
                    let faces = beside.get(&edge.node)?;
                    Some(Straightened {
                        node: *place.get(&edge.node)?,
                        faces: [*faces.first()?, *faces.last()?],
                        ..*edge
                    })
                })
                .collect();
            let tets: Vec<[u32; 10]> = tets.iter().map(|t| t.map(|v| place[&v])).collect();
            let shapes = || tets.iter().map(|t| t.map(|v| positions[v as usize]));
            let report = QuadraticReport {
                curved_edges: bent(&ten, triangles),
                straightened_edges: straightened.len(),
                straightened_by: straightened.iter().map(|s| s.by).fold(0.0, f64::max),
                min_jacobian: shapes().map(|p| min_jacobian(&p)).fold(1.0, f64::min),
                min_sicn: shapes().map(|p| curved_sicn(&p)).fold(1.0, f64::min),
                volume: shapes().map(|p| volume(&p)).sum(),
            };
            let mesh = QuadraticMesh {
                triangles: triangles.iter().map(|t| t.map(|v| place[&v])).collect(),
                positions,
                tets,
                tags,
                straightened,
                report,
            };
            let mesh = mesh.checked().map_err(|error| (vec![k], error))?;
            parts.push((mesh, nodes, self.exact[k]));
        }
        Ok((ten.positions, parts))
    }

    /// The part that each element is in. Elements with a common side are in one,
    /// unless it is on a wall, and there the way it is turned tells which one.
    fn owners(&self) -> Option<Vec<usize>> {
        let surface = &self.mesh.surface;
        let mut outside: HashMap<[u32; 3], usize> = HashMap::default();
        for (k, (from, _)) in self.starts.iter().enumerate() {
            let to = self
                .starts
                .get(k + 1)
                .map_or(surface.triangles.len(), |next| next.0);
            for t in &surface.triangles[*from..to] {
                outside.insert(first_low(*t), k);
            }
        }
        let tets = &self.mesh.tets;
        let mut parent: Vec<u32> = (0..tets.len() as u32).collect();
        let mut known: Vec<Option<usize>> = vec![None; tets.len()];
        let mut open: HashMap<[u32; 3], u32> = HashMap::default();
        for (i, &[a, b, c, d]) in (0_u32..).zip(tets) {
            for f in [[a, c, b], [a, b, d], [b, c, d], [a, d, c]] {
                let side = first_low(f);
                if let Some(&part) = outside.get(&side) {
                    known[i as usize] = Some(part);
                } else if let Some(other) = open.remove(&first_low([f[0], f[2], f[1]])) {
                    let (x, y) = (root(&mut parent, i), root(&mut parent, other));
                    parent[x.max(y) as usize] = x.min(y);
                } else {
                    open.insert(side, i);
                }
            }
        }
        if !open.is_empty() {
            return None;
        }
        let mut of_root: Vec<Option<usize>> = vec![None; tets.len()];
        for i in 0..tets.len() as u32 {
            if let Some(part) = known[i as usize] {
                let own = &mut of_root[root(&mut parent, i) as usize];
                if own.is_some_and(|own| own != part) {
                    return None;
                }
                *own = Some(part);
            }
        }
        (0..tets.len() as u32)
            .map(|i| of_root[root(&mut parent, i) as usize])
            .collect()
    }
}

/// How many sides of these triangles have a middle node off the straight line.
fn bent(mesh: &QuadraticMesh, triangles: &[[u32; 6]]) -> usize {
    let at = |v: u32| mesh.positions[v as usize];
    let sides = triangles
        .iter()
        .flat_map(|t| [0, 1, 2].map(|k| (t[k], t[(k + 1) % 3], t[3 + k])));
    let bent = sides.filter(|&(a, b, m)| {
        let (a, b) = (at(a), at(b));
        distance(a + (b - a) * 0.5, at(m)) > 1e-9 * distance(a, b)
    });
    bent.map(|side| side.2).collect::<HashSet<u32>>().len()
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::panic)]

    use super::*;
    use crate::remus::shapes::{self, Shape};
    use std::f64::consts::PI;

    fn mesh(shapes: &[Shape], options: &MeshOptions) -> Result<SharedMesh, Fault> {
        let parts: Vec<_> = shapes.iter().map(Shape::part).collect();
        let parts: Vec<(&dyn Part, &[FaceSize])> = parts
            .iter()
            .map(|part| (part as &dyn Part, &[][..]))
            .collect();
        mesh_shared_with(&parts, options)
    }

    /// What holds for every answer, looked at from outside: every triangle is on one
    /// part, or on two that see it from different sides, and the area of each wall.
    fn walls(made: &SharedMesh) -> Vec<([usize; 2], f64)> {
        let mut used = vec![false; made.positions.len()];
        for part in &made.parts {
            assert_eq!(part.nodes.len(), part.mesh.positions.len());
            for (id, p) in part.nodes.iter().zip(&part.mesh.positions) {
                used[*id as usize] = true;
                assert_eq!(made.positions[*id as usize], *p);
            }
        }
        assert!(used.iter().all(|used| *used));
        let mut out = Vec::new();
        for wall in &made.walls {
            let [a, b] = [0, 1].map(|k| (&made.parts[wall.parts[k]], &wall.triangles[k]));
            assert_eq!(a.1.len(), b.1.len());
            let mut area = 0.0;
            for (s, t) in a.1.iter().zip(b.1) {
                let own = |(part, _): (&SharedPart, _), t: u32| {
                    part.mesh.triangles[t as usize].map(|v| part.nodes[v as usize])
                };
                let (mut s, mut t) = (own(a, *s), own(b, *t));
                let [x, y, z] = [s[0], s[1], s[2]].map(|v| made.positions[v as usize]);
                area += 0.5 * (y - x).cross(z - x).length();
                s.sort_unstable();
                t.sort_unstable();
                assert_eq!(s, t);
            }
            match out.iter_mut().find(|(parts, _)| *parts == wall.parts) {
                Some((_, sum)) => *sum += area,
                None => out.push((wall.parts, area)),
            }
        }
        out
    }

    #[track_caller]
    fn about(found: f64, known: f64, part: f64) {
        assert!((found / known - 1.0).abs() < part, "{found} for {known}");
    }

    fn defect(found: Result<SharedMesh, Fault>) -> (Vec<usize>, WallDefect) {
        match found {
            Err((parts, MeshError::Wall(defect))) => (parts, defect),
            Err((parts, error)) => panic!("{parts:?}: {error}"),
            Ok(made) => panic!("a mesh with {} nodes", made.positions.len()),
        }
    }

    fn mesh_within(shapes: &[Shape], groups: &[u32]) -> Result<SharedMesh, Fault> {
        let parts: Vec<_> = shapes.iter().map(Shape::part).collect();
        let parts = parts.iter().map(|part| (part as &dyn Part, &[][..]));
        mesh_shared_within(&parts.collect::<Vec<_>>(), groups, &MeshOptions::new(6.0))
    }

    /// Three bars in a row, each end on the next.
    fn a_row() -> [Shape; 3] {
        [
            shapes::block([30.0, 20.0, 20.0]),
            shapes::block([30.0, 20.0, 20.0]).moved([30.0, 0.0, 0.0]),
            shapes::block([30.0, 20.0, 20.0]).moved([60.0, 0.0, 0.0]),
        ]
    }

    #[test]
    fn parts_of_other_groups_have_nodes_of_their_own() {
        for (groups, known) in [
            ([0, 0, 0], vec![[0, 1], [1, 2]]),
            ([0, 0, 1], vec![[0, 1]]),
            ([0, 1, 1], vec![[1, 2]]),
            ([0, 1, 0], vec![]),
        ] {
            let made = mesh_within(&a_row(), &groups).unwrap();
            let found = walls(&made);
            let parts: Vec<_> = found.iter().map(|wall| wall.0).collect();
            assert_eq!(parts, known, "{groups:?}");
            for (_, area) in found {
                about(area, 400.0, 1e-9);
            }
            let all: usize = made.parts.iter().map(|part| part.nodes.len()).sum();
            let common: HashSet<u32> = {
                let mut seen = HashSet::default();
                let nodes = made.parts.iter().flat_map(|part| &part.nodes);
                nodes.copied().filter(|node| !seen.insert(*node)).collect()
            };
            assert_eq!(made.positions.len() + common.len(), all);
            assert_eq!(common.is_empty(), known.is_empty(), "{groups:?}");
        }
    }

    /// What is refused within a group is no matter between two.
    #[test]
    fn parts_of_other_groups_may_be_anywhere() {
        // Over an end of both, across their edges, and a hair away from the second.
        for other in [
            shapes::block([20.0, 20.0, 20.0]).moved([20.0, 5.0, 5.0]),
            shapes::block([20.0, 20.0, 20.0]).moved([20.0, 5.0, 20.0]),
            shapes::block([20.0, 20.0, 20.0]).moved([60.0005, 0.0, 0.0]),
            shapes::block([20.0, 20.0, 20.0]).moved([60.0, 20.0, 0.0]),
            shapes::cylinder(8.0, 20.0).moved([45.0, 10.0, 20.0]),
        ] {
            let [one, two, _] = a_row();
            let shapes = [one, two, other];
            let found = walls(&mesh_within(&shapes, &[3, 3, 7]).unwrap());
            assert_eq!(found.len(), 1);
            assert_eq!(found[0].0, [0, 1]);
            about(found[0].1, 400.0, 1e-9);
        }
    }

    #[test]
    fn two_bars_share_their_ends() {
        let bars = [
            shapes::block([60.0, 20.0, 20.0]),
            shapes::block([40.0, 20.0, 20.0]).moved([60.0, 0.0, 0.0]),
        ];
        let made = mesh(&bars, &MeshOptions::new(6.0)).unwrap();
        let found = walls(&made);
        assert_eq!(found.len(), 1);
        about(found[0].1, 400.0, 1e-9);
        about(made.parts[0].mesh.report.volume, 24_000.0, 1e-9);
        about(made.parts[1].mesh.report.volume, 16_000.0, 1e-9);
    }

    #[test]
    fn a_strip_covers_part_of_a_plate() {
        let parts = [
            shapes::block([100.0, 40.0, 10.0]),
            shapes::block([10.0, 40.0, 10.0]).moved([45.0, 0.0, 10.0]),
        ];
        let made = mesh(&parts, &MeshOptions::new(8.0)).unwrap();
        let found = walls(&made);
        assert_eq!(found.len(), 1);
        about(found[0].1, 400.0, 1e-9);
        // A block in the middle of the plate, with no edge on those of the plate.
        let parts = [
            shapes::block([100.0, 40.0, 10.0]),
            shapes::block([13.0, 17.0, 10.0]).moved([41.0, 12.0, 10.0]),
        ];
        let made = mesh(&parts, &MeshOptions::new(8.0)).unwrap();
        about(walls(&made)[0].1, 221.0, 1e-9);
        // And a round one.
        let parts = [
            shapes::block([100.0, 40.0, 10.0]),
            shapes::cylinder(7.0, 20.0).moved([41.0, 22.0, 10.0]),
        ];
        let made = mesh(&parts, &MeshOptions::new(8.0)).unwrap();
        about(walls(&made)[0].1, 49.0 * PI, 0.06);
    }

    #[test]
    fn a_pin_shares_the_wall_of_its_hole() {
        let parts = [
            shapes::bored_plate(),
            shapes::cylinder(4.0, 10.0).moved([9.0, 8.0, -3.0]),
        ];
        let made = mesh(&parts, &MeshOptions::new(3.0)).unwrap();
        let found = walls(&made);
        assert_eq!(found.len(), 1);
        about(found[0].1, 2.0 * PI * 4.0 * 4.0, 0.06);
    }

    #[test]
    fn three_blocks_meet_in_one_edge() {
        let parts = [
            shapes::block([20.0, 20.0, 15.0]),
            shapes::block([20.0, 20.0, 15.0]).moved([20.0, 0.0, 0.0]),
            shapes::block([30.0, 20.0, 15.0]).moved([0.0, 20.0, 0.0]),
        ];
        let made = mesh(&parts, &MeshOptions::new(6.0)).unwrap();
        let mut found = walls(&made);
        found.sort_by_key(|wall| wall.0);
        let known = [([0, 1], 300.0), ([0, 2], 300.0), ([1, 2], 150.0)];
        assert_eq!(found.len(), 3);
        for (found, known) in found.iter().zip(known) {
            assert_eq!(found.0, known.0);
            about(found.1, known.1, 1e-9);
        }
    }

    #[test]
    fn parts_that_overlap_are_refused_with_a_reason() {
        let plate = || shapes::block([60.0, 40.0, 10.0]);
        let roller = || shapes::cylinder(6.0, 30.0).turned();
        let over = [plate(), plate().moved([50.0, 0.0, 0.0])];
        let inside = [
            plate(),
            shapes::block([10.0, 10.0, 4.0]).moved([20.0, 20.0, 3.0]),
        ];
        let sunk = [plate(), roller().moved([15.0, 20.0, 12.0])];
        // Inside the plate, with a face or an edge on its surface.
        let below = [plate(), roller().moved([15.0, 20.0, 4.0])];
        // The same one twice.
        let ball = || shapes::sphere(7.0, 16);
        let twice = [[plate(), plate()], [roller(), roller()], [ball(), ball()]];
        for parts in [over, inside, sunk, below].iter().chain(&twice) {
            for size in [3.0, 8.0] {
                let found = defect(mesh(parts, &MeshOptions::new(size)));
                assert!(matches!(found.1, WallDefect::Overlap { .. }), "{found:?}");
                assert_eq!(found.0, [0, 1]);
            }
        }
    }

    /// The same block twice, with elements so large that every node is a corner.
    #[test]
    fn the_same_block_twice_is_an_overlap_at_any_size() {
        let block = || shapes::block([10.0, 10.0, 10.0]);
        for size in [2.0, 6.0, 8.0, 10.0, 15.0] {
            let found = defect(mesh(&[block(), block()], &MeshOptions::new(size)));
            assert!(matches!(found.1, WallDefect::Overlap { .. }), "{found:?}");
            assert_eq!(found.0, [0, 1]);
        }
    }

    /// Both have a wall with the plate in the same place. The plate is no part of what is
    /// wrong, wherever it is in the file.
    #[test]
    fn the_same_block_twice_on_a_plate_is_an_overlap_in_any_order() {
        let plate = || shapes::block([40.0, 40.0, 10.0]).moved([0.0, 0.0, -10.0]);
        let block = || shapes::block([20.0, 20.0, 10.0]).moved([10.0, 10.0, 0.0]);
        for size in [3.0, 5.0, 8.0] {
            for (parts, twice) in [
                ([plate(), block(), block()], [1, 2]),
                ([block(), plate(), block()], [0, 2]),
                ([block(), block(), plate()], [0, 1]),
            ] {
                let found = defect(mesh(&parts, &MeshOptions::new(size)));
                let is_overlap = matches!(found.1, WallDefect::Overlap { .. });
                assert!(is_overlap, "{twice:?}, {size}: {found:?}");
                assert_eq!(found.0, twice, "{size}");
            }
        }
    }

    /// The two round faces are on one surface with the same border and the same side
    /// outwards, as those of the same ball twice. They are on different sides of it.
    #[test]
    fn two_halves_of_a_ball_are_no_overlap() {
        let whole = || shapes::sphere(10.0, 16);
        let halves = || [whole().above(0.0), whole().below(0.0)];
        for size in [3.0, 8.0] {
            let made = mesh(&halves(), &MeshOptions::new(size)).unwrap();
            let found = walls(&made);
            assert_eq!(found.len(), 1);
            about(found[0].1, 100.0 * PI, 0.06);
            let [one, _] = halves();
            let [again, _] = halves();
            let found = defect(mesh(&[one, again], &MeshOptions::new(size)));
            assert!(matches!(found.1, WallDefect::Overlap { .. }), "{found:?}");
        }
    }

    /// Blocks anywhere on a grid: what is told of each two is what their corners say.
    #[test]
    fn two_blocks_on_a_grid_are_told_apart() {
        let mut seed = 7_u64;
        let mut next = |most: u64| {
            seed = seed
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(11);
            i32::try_from((seed >> 33) % most).unwrap()
        };
        let mut seen = [0; 4];
        for _ in 0..400 {
            let mut one = || {
                let size = [0; 3].map(|_| 1 + next(3));
                (size, [0; 3].map(|_| next(4)))
            };
            let (first, second) = (one(), one());
            // How far they go into each other along each axis.
            let depth = [0, 1, 2].map(|k| {
                let ends = [first, second].map(|(size, at)| at[k] + size[k]);
                ends[0].min(ends[1]) - first.1[k].max(second.1[k])
            });
            let flat = depth.iter().filter(|d| **d == 0).count();
            let kind = if depth.iter().any(|d| *d < 0) {
                3
            } else {
                flat.min(2)
            };
            seen[kind] += 1;
            let parts = [first, second].map(|(size, at)| {
                shapes::block(size.map(|v| 6.0 * f64::from(v)))
                    .moved(at.map(|v| 6.0 * f64::from(v)))
            });
            let told = match mesh(&parts, &MeshOptions::new(9.0)) {
                Err((_, MeshError::Wall(WallDefect::Overlap { .. }))) => 0,
                Ok(made) if !walls(&made).is_empty() => 1,
                Ok(made) if !made.lines.is_empty() => 2,
                Ok(_) => 3,
                Err(found) => panic!("{first:?} {second:?}: {found:?}"),
            };
            assert_eq!(told, kind, "{first:?} {second:?}");
        }
        assert!(seen.iter().all(|n| *n > 20), "{seen:?}");
    }

    /// How often each place has a node, as a list of those with more than one.
    fn doubled(made: &SharedMesh) -> Vec<Point3> {
        let mut all: Vec<Point3> = made.positions.clone();
        all.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
        let pairs = all.windows(2).filter(|w| distance(w[0], w[1]) < 1e-9);
        pairs.map(|w| w[0]).collect()
    }

    /// The parts that have a node in common, directly or through others.
    fn joined(made: &SharedMesh) -> Vec<usize> {
        let sets: Vec<HashSet<u32>> = made
            .parts
            .iter()
            .map(|part| part.nodes.iter().copied().collect())
            .collect();
        let pairs = (1..sets.len()).flat_map(|b| (0..b).map(move |a| [a, b]));
        let pairs = pairs.filter(|[a, b]| !sets[*a].is_disjoint(&sets[*b]));
        together(sets.len(), pairs)
    }

    /// Where parts touch along a line or at a point each keeps its own nodes, and the
    /// place is named.
    #[test]
    fn a_line_or_a_point_joins_nothing() {
        type Case = (&'static str, [Shape; 2], [Option<f64>; 3]);
        let plate = || shapes::block([60.0, 40.0, 10.0]);
        let roller = || shapes::cylinder(6.0, 30.0).turned();
        let cases: [Case; 7] = [
            (
                "roller",
                [plate(), roller().moved([15.0, 20.0, 16.0])],
                [None, Some(20.0), Some(10.0)],
            ),
            (
                "roller beyond the plate",
                [plate(), roller().moved([45.0, 20.0, 16.0])],
                [None, Some(20.0), Some(10.0)],
            ),
            (
                "roller flush with the plate",
                [plate(), roller().moved([30.0, 20.0, 16.0])],
                [None, Some(20.0), Some(10.0)],
            ),
            (
                "ball",
                [plate(), shapes::sphere(7.0, 16).moved([31.0, 17.0, 17.0])],
                [Some(31.0), Some(17.0), Some(10.0)],
            ),
            (
                "two rollers, crossed",
                [
                    roller().moved([0.0, 0.0, 0.0]),
                    shapes::cylinder(6.0, 30.0).moved([13.0, 12.0, -15.0]),
                ],
                [Some(13.0), Some(6.0), Some(0.0)],
            ),
            (
                "edges",
                [plate(), plate().moved([60.0, 40.0, 0.0])],
                [Some(60.0), Some(40.0), None],
            ),
            (
                "corners",
                [plate(), plate().moved([60.0, 40.0, 10.0])],
                [Some(60.0), Some(40.0), Some(10.0)],
            ),
        ];
        let mut faults = Vec::new();
        for (name, parts, place) in cases {
            for size in [3.0, 8.0, 20.0] {
                let made = match mesh(&parts, &MeshOptions::new(size)) {
                    Ok(made) => made,
                    Err((_, error)) => {
                        faults.push(format!("{name}, {size}: {error}"));
                        continue;
                    }
                };
                assert!(walls(&made).is_empty(), "{name}, {size}");
                assert_eq!(joined(&made), [0, 1], "{name}, {size}");
                let [line] = made.lines[..] else {
                    panic!("{name}, {size}: {:?}", made.lines)
                };
                assert_eq!(line.parts, [0, 1]);
                let off = |k: usize| place[k].map_or(0.0, |known| (line.at.0[k] - known).abs());
                // Somewhere on a triangle there, whose middle is a little beside it.
                if !(0..3).all(|k| off(k) < 0.05) {
                    faults.push(format!("{name}, {size}: {:?}", line.at));
                }
            }
        }
        assert!(faults.is_empty(), "{}", faults.join("\n"));
    }

    /// Three blocks in an L. The first and the last have only an edge in common, and the
    /// one between them a wall with each. At that edge all three are joined. In the
    /// second row nothing is between them there.
    #[test]
    fn a_line_between_parts_that_are_joined_elsewhere_stays_open() {
        let block = |at: [f64; 3]| shapes::block([20.0, 20.0, 20.0]).moved(at);
        let options = MeshOptions::new(6.0);
        let corner = [
            block([0.0, 0.0, 0.0]),
            block([20.0, 0.0, 0.0]),
            block([20.0, 20.0, 0.0]),
        ];
        let made = mesh(&corner, &options).unwrap();
        assert!(made.lines.is_empty(), "{:?}", made.lines);
        assert!(doubled(&made).is_empty());
        // A bridge over two blocks that touch along an edge. At the top of that edge the
        // bridge joins them, and below they are apart.
        let bridge = [
            block([0.0, 0.0, 0.0]),
            block([20.0, 20.0, 0.0]),
            shapes::block([40.0, 40.0, 10.0]).moved([0.0, 0.0, 20.0]),
        ];
        let made = mesh(&bridge, &options).unwrap();
        assert_eq!(joined(&made), [0, 0, 0]);
        assert_eq!(walls(&made).len(), 2);
        let lines: Vec<_> = made.lines.iter().map(|line| line.parts).collect();
        assert_eq!(lines, [[0, 1]]);
        let twice = doubled(&made);
        assert!(!twice.is_empty());
        for p in twice {
            assert!((p.0[0] - 20.0).abs() < 1e-9 && (p.0[1] - 20.0).abs() < 1e-9);
            assert!(p.0[2] < 20.0 - 1e-9, "{p:?}");
        }
    }

    /// What goes into the other part by more than what counts as touching is no line.
    /// The roller is 30 mm long: up to 0.00012 mm it touches.
    #[test]
    fn a_roller_that_is_pressed_in_is_no_line() {
        for size in [3.0, 8.0, 20.0] {
            let pressed = |by: f64| {
                let roller = shapes::cylinder(6.0, 30.0).turned();
                let parts = [
                    shapes::block([60.0, 40.0, 10.0]),
                    roller.moved([15.0, 20.0, 16.0 - by]),
                ];
                mesh(&parts, &MeshOptions::new(size))
            };
            for by in [0.0, 1e-4, -1e-4] {
                let made = pressed(by).unwrap_or_else(|(_, e)| panic!("{by}, {size}: {e}"));
                assert_eq!(made.lines.len(), 1, "{by}, {size}");
            }
            for by in [1.21e-4, 1.8e-4, 1e-3, 0.02, 0.5] {
                let found = defect(pressed(by));
                let is_overlap = matches!(found.1, WallDefect::Overlap { .. });
                assert!(is_overlap, "{by}, {size}: {found:?}");
            }
            for by in [-2e-4, -1e-3] {
                let found = defect(pressed(by));
                let is_gap = matches!(found.1, WallDefect::Gap { .. });
                assert!(is_gap, "{by}, {size}: {found:?}");
            }
            let made = pressed(-2e-3).unwrap();
            assert!(made.lines.is_empty());
        }
    }

    /// The same for a ball of 16 mm, which touches up to 0.000064 mm.
    #[test]
    fn a_ball_that_is_pressed_in_is_no_point() {
        for size in [2.0, 4.0, 7.0, 15.0] {
            let pressed = |by: f64| {
                let parts = [
                    shapes::block([40.0, 40.0, 10.0]),
                    shapes::sphere(8.0, 16).moved([20.0, 20.0, 18.0 - by]),
                ];
                mesh(&parts, &MeshOptions::new(size))
            };
            for by in [0.0, 5e-5, -5e-5] {
                let made = pressed(by).unwrap_or_else(|(_, e)| panic!("{by}, {size}: {e}"));
                assert_eq!(made.lines.len(), 1, "{by}, {size}");
            }
            for by in [6.5e-5, 7e-5, 1e-4, 1e-3, 0.1] {
                let found = defect(pressed(by));
                let is_overlap = matches!(found.1, WallDefect::Overlap { .. });
                assert!(is_overlap, "{by}, {size}: {found:?}");
            }
        }
    }

    /// The smaller block is 40 mm long, so up to 0.00016 they touch and from 0.0016 on
    /// they are apart.
    #[test]
    fn a_gap_is_closed_refused_or_kept() {
        let apart = |gap: f64| {
            let parts = [
                shapes::block([60.0, 20.0, 20.0]),
                shapes::block([40.0, 20.0, 20.0]).moved([60.0 + gap, 0.0, 0.0]),
            ];
            mesh(&parts, &MeshOptions::new(7.0))
        };
        for gap in [0.0, 1e-7, -1e-7, 1.59e-4, -1.59e-4] {
            let made = apart(gap).unwrap_or_else(|(_, error)| panic!("{gap}: {error}"));
            assert_eq!(walls(&made).len(), 1, "{gap}");
        }
        for gap in [1.61e-4, 1e-3, 1.59e-3] {
            let found = defect(apart(gap));
            let WallDefect::Gap { distance, .. } = found.1 else {
                panic!("{gap}: {found:?}")
            };
            about(distance, gap, 1e-6);
        }
        for gap in [1.61e-3, 0.1, 5.0] {
            assert!(walls(&apart(gap).unwrap()).is_empty(), "{gap}");
        }
        let found = defect(apart(-5e-3));
        assert!(!matches!(found.1, WallDefect::Gap { .. }), "{found:?}");
    }

    /// The pin is 10 mm long: up to 0.00004 it touches, and from 0.0004 on it is apart.
    /// The gap is far smaller than what the triangles are off the round edges.
    #[test]
    fn a_pin_with_clearance_is_apart_from_its_hole() {
        let with = |clearance: f64, size: f64| {
            let parts = [
                shapes::bored_plate(),
                shapes::cylinder(4.0 - clearance, 10.0).moved([9.0, 8.0, -3.0]),
            ];
            mesh(&parts, &MeshOptions::new(size))
        };
        for size in [1.5, 3.0, 6.0] {
            let made = with(3e-5, size).unwrap();
            assert_eq!(walls(&made).len(), 1, "{size}");
            for clearance in [5e-4, 0.01, 0.1] {
                let made = with(clearance, size);
                let made = made.unwrap_or_else(|(_, error)| panic!("{clearance}, {size}: {error}"));
                assert!(walls(&made).is_empty(), "{clearance}, {size}");
            }
            for clearance in [5e-5, 2e-4] {
                let found = defect(with(clearance, size));
                let WallDefect::Gap { distance, .. } = found.1 else {
                    panic!("{clearance}, {size}: {found:?}")
                };
                about(distance, clearance, 0.5);
            }
            let found = defect(with(-2e-3, size));
            assert!(!matches!(found.1, WallDefect::Gap { .. }), "{found:?}");
        }
    }

    /// How deep a place is inside a curved element, as the least of its barycentric
    /// coordinates there, by Newton's method from the middle.
    fn depth(p: &[Point3; 10], at: Point3) -> f64 {
        let mut l = [0.25; 3];
        for _ in 0..7 {
            let [b, c, d] = l;
            let a = 1.0 - b - c - d;
            let weights = [
                a * (2.0 * a - 1.0),
                b * (2.0 * b - 1.0),
                c * (2.0 * c - 1.0),
                d * (2.0 * d - 1.0),
                4.0 * a * b,
                4.0 * b * c,
                4.0 * a * c,
                4.0 * a * d,
                4.0 * b * d,
                4.0 * c * d,
            ];
            let low = 1.0 - 4.0 * a;
            let slopes = [
                [
                    low,
                    4.0 * b - 1.0,
                    0.0,
                    0.0,
                    4.0 * (a - b),
                    4.0 * c,
                    -4.0 * c,
                    -4.0 * d,
                    4.0 * d,
                    0.0,
                ],
                [
                    low,
                    0.0,
                    4.0 * c - 1.0,
                    0.0,
                    -4.0 * b,
                    4.0 * b,
                    4.0 * (a - c),
                    -4.0 * d,
                    0.0,
                    4.0 * d,
                ],
                [
                    low,
                    0.0,
                    0.0,
                    4.0 * d - 1.0,
                    -4.0 * b,
                    0.0,
                    -4.0 * c,
                    4.0 * (a - d),
                    4.0 * b,
                    4.0 * c,
                ],
            ];
            let sum = |w: &[f64; 10]| {
                let all = w.iter().zip(p);
                all.fold(crate::Vec3::new(0.0, 0.0, 0.0), |v, (w, q)| {
                    v + (*q - at) * *w
                })
            };
            let off = sum(&weights) * -1.0;
            // The slopes of each add up to nothing, so that `at` falls out of them.
            let [x, y, z] = slopes.each_ref().map(sum);
            let all = x.dot(y.cross(z));
            l[0] += off.dot(y.cross(z)) / all;
            l[1] += x.dot(off.cross(z)) / all;
            l[2] += x.dot(y.cross(off)) / all;
        }
        let least = l
            .iter()
            .copied()
            .fold(1.0 - l.iter().sum::<f64>(), f64::min);
        if least.is_finite() { least } else { -1.0 }
    }

    /// A place on the boundary of one part that is inside an element of another one by
    /// more than `most`. It knows nothing of how the mesher looks for that.
    fn overlap(made: &SharedMesh, most: f64) -> Option<Point3> {
        use crate::tree::{BoxTree, box_around};
        for (k, other) in made.parts.iter().enumerate() {
            let p = &other.mesh.positions;
            let tets = other.mesh.tets.iter();
            let tets: Vec<[Point3; 10]> = tets.map(|t| t.map(|v| p[v as usize])).collect();
            let boxes = tets.iter().map(|t| box_around(*t));
            let tree = BoxTree::new(boxes.collect());
            for (_, part) in made.parts.iter().enumerate().filter(|(l, _)| *l != k) {
                for t in &part.mesh.triangles {
                    let [a, b, c, x, y, z] = t.map(|v| part.mesh.positions[v as usize]);
                    for (i, j) in (0..=8).flat_map(|i| (0..=8 - i).map(move |j| (i, j))) {
                        let (v, w) = (f64::from(i) / 8.0, f64::from(j) / 8.0);
                        let u = 1.0 - v - w;
                        let at = a
                            + (b - a) * (v * (2.0 * v - 1.0))
                            + (c - a) * (w * (2.0 * w - 1.0))
                            + (x - a) * (4.0 * u * v)
                            + (y - a) * (4.0 * v * w)
                            + (z - a) * (4.0 * w * u);
                        let mut is_inside = false;
                        tree.visit(box_around([at]), |t| {
                            let t = &tets[t as usize];
                            let size = distance(t[0], t[1]).max(distance(t[2], t[3]));
                            is_inside |= depth(t, at) * size > most.max(1e-9);
                        });
                        if is_inside {
                            return Some(at);
                        }
                    }
                }
            }
        }
        None
    }

    /// The elements of a pin and of its hole are further off their faces than a small
    /// gap is wide, unless they are made for it.
    #[test]
    fn elements_do_not_overlap_in_a_small_gap() {
        for (clearance, size, around) in [
            (0.002, 20.0, 12.0),
            (0.002, 6.0, 8.0),
            (0.002, 3.0, 12.0),
            (5e-4, 6.0, 12.0),
            (0.01, 6.0, 8.0),
            (0.1, 20.0, 6.0),
        ] {
            let parts = [
                shapes::bored_plate(),
                shapes::cylinder(4.0 - clearance, 10.0).moved([9.0, 8.0, -3.0]),
            ];
            let options = MeshOptions {
                elements_per_circle: around,
                ..MeshOptions::new(size)
            };
            let made = mesh(&parts, &options);
            let made = made.unwrap_or_else(|(_, e)| panic!("{clearance}, {size}: {e}"));
            assert!(walls(&made).is_empty());
            let found = overlap(&made, 0.0);
            assert!(found.is_none(), "{clearance}, {size}: {found:?}");
        }
    }

    /// With too few nodes for that the parts are refused, with the gap.
    #[test]
    fn a_small_gap_needs_enough_nodes() {
        let parts = [
            shapes::bored_plate(),
            shapes::cylinder(3.998, 10.0).moved([9.0, 8.0, -3.0]),
        ];
        let within = |max_nodes: usize| {
            let options = MeshOptions {
                max_nodes: Some(max_nodes),
                ..MeshOptions::new(4.0)
            };
            mesh(&parts, &options)
        };
        let whole = within(20_000).unwrap();
        assert!(overlap(&whole, 0.0).is_none());
        let mut refused = 0;
        for tenths in 4..10 {
            let limit = whole.positions.len() * tenths / 10;
            match within(limit) {
                Ok(made) => {
                    assert!(made.positions.len() <= limit);
                    assert!(overlap(&made, 0.0).is_none(), "{limit}");
                }
                Err((parts, MeshError::Wall(WallDefect::Coarse { gap, .. }))) => {
                    about(gap, 0.002, 0.01);
                    assert_eq!(parts, [0, 1]);
                    refused += 1;
                }
                Err((_, MeshError::TooManyNodes { .. })) => {}
                Err(other) => panic!("{other:?}"),
            }
        }
        assert!(refused > 0);
    }

    /// A face that leaves a common wall at a small angle or at none has elements that
    /// meet those of the other part there. They may be behind them by what counts as
    /// touching and no more.
    #[test]
    fn a_curved_face_that_leaves_a_wall_does_not_overlap() {
        let mut faults = Vec::new();
        for size in [4.0, 20.0] {
            for around in [6.0, 12.0] {
                let options = MeshOptions {
                    elements_per_circle: around,
                    ..MeshOptions::new(size)
                };
                let mut look = |name: &str, parts: &[Shape], extent: f64| {
                    let case = format!("{name}, {size}, {around}");
                    match mesh(parts, &options) {
                        Ok(made) => {
                            assert_eq!(walls(&made).len(), 1, "{case}");
                            if let Some(at) = overlap(&made, 1.1 * crate::touch::TOUCHING * extent)
                            {
                                faults.push(format!("{case}: {at:?}"));
                            }
                        }
                        Err((_, error)) => faults.push(format!("{case}: {error}")),
                    }
                };
                for radius in [0.5, 2.0, 5.0] {
                    let foot = shapes::foot([24.0, 20.0, 12.0], radius).moved([8.0, 9.0, 5.0]);
                    let plate = shapes::block([40.0, 40.0, 5.0]);
                    look(&format!("foot {radius}"), &[plate, foot], 24.0);
                }
                for less in [0.01, 0.04] {
                    let pin = shapes::tapered(4.0, 4.0 - less).moved([9.0, 8.0, 0.0]);
                    look(&format!("pin {less}"), &[shapes::bored_plate(), pin], 8.0);
                }
            }
        }
        assert!(faults.is_empty(), "{}", faults.join("\n"));
    }

    /// A pin that gets wider after a common wall is in the plate there.
    #[test]
    fn parts_that_overlap_beside_a_wall_are_refused() {
        for more in [5e-4, 0.002, 0.01, 0.05, 0.3] {
            for size in [2.0, 6.0, 20.0] {
                let pin = shapes::tapered(4.0, 4.0 + more).moved([9.0, 8.0, 0.0]);
                let found = defect(mesh(&[shapes::bored_plate(), pin], &MeshOptions::new(size)));
                assert_eq!(found.0, [0, 1]);
            }
        }
    }

    /// Far away places are rounded. That may make it unknown whether parts touch, but
    /// never give them a wall that they do not have here, nor take one from them.
    #[test]
    fn far_from_the_origin_a_gap_stays_a_gap() {
        let state = |found: Result<SharedMesh, Fault>| match found {
            Ok(made) => format!("{} walls", walls(&made).len()),
            Err((_, MeshError::Wall(WallDefect::Gap { .. }))) => "gap".to_owned(),
            Err((_, MeshError::Wall(WallDefect::Far { .. }))) => "far".to_owned(),
            Err((_, error)) => format!("refused: {error}"),
        };
        // The smaller part is 10 long: 0.00004 and 0.0004 are the limits.
        for (gap, known) in [
            (0.0, "1 walls"),
            (3e-5, "1 walls"),
            (5e-5, "gap"),
            (2e-4, "gap"),
            (3.9e-4, "gap"),
            (5e-4, "0 walls"),
            (2e-3, "0 walls"),
        ] {
            for away in [0.0, 1e3, 1e6, 1e8, 1e9, 2e9, 1e10, 1e12] {
                for to in [[1.0, 0.0, 0.0], [0.3, -1.0, 0.7]] {
                    let to = to.map(|c| c * away);
                    let pin = shapes::cylinder(4.0 - gap, 10.0).moved([9.0, 8.0, -3.0]);
                    let bored = [shapes::bored_plate(), pin].map(|shape| shape.moved(to));
                    let blocks = [
                        shapes::block([10.0, 8.0, 6.0]),
                        shapes::block([10.0, 8.0, 6.0]).moved([10.0 + gap, 0.0, 0.0]),
                    ]
                    .map(|shape| shape.moved(to));
                    for (name, parts) in [("pin", bored), ("blocks", blocks)] {
                        let found = state(mesh(&parts, &MeshOptions::new(4.0)));
                        let is_known = found == known;
                        // Two units in the last place are 0.0000004 at 1e9.
                        let may_not_be = away > 1e9 || (away > 0.0 && gap > 3.8e-4 && gap < 4.2e-4);
                        let is_refused = !found.ends_with("walls");
                        assert!(
                            is_known || (may_not_be && is_refused),
                            "{name}, {gap} at {away}: {found} in place of {known}"
                        );
                        assert!(away < 1e12 || found == "far", "{name}, {gap}: {found}");
                    }
                }
            }
        }
    }

    /// The closest point on a spline is not as exact as on a plane, so a part with one
    /// is too far away sooner.
    #[test]
    fn a_part_with_a_spline_is_too_far_away_sooner() {
        for (gap, count) in [(0.0, 1), (0.002, 0)] {
            for (away, is_known) in [(0.0, true), (1e6, true), (1e9, false), (1e12, false)] {
                let parts = [
                    shapes::of_the_list("fillet-variable"),
                    shapes::block([30.0, 20.0, 10.0]).moved([10.0, 15.0, 20.0 + gap]),
                ]
                .map(|shape| shape.moved([away, 0.0, 0.0]));
                let found = mesh(&parts, &MeshOptions::new(10.0));
                if is_known {
                    assert_eq!(walls(&found.unwrap()).len(), count, "{gap} at {away}");
                } else {
                    let found = defect(found).1;
                    assert!(matches!(found, WallDefect::Far { .. }), "{found:?}");
                }
            }
        }
    }

    /// The rim of the wall runs beside the edges of the plate, over triangles as long as
    /// the plate and as narrow as the strip between them.
    #[test]
    fn a_round_foot_stands_close_to_the_edges_of_a_plate() {
        for k in 0..8 {
            let radius = 4.5 + 0.06 * f64::from(k);
            let parts = [
                shapes::block([70.0, 50.0, 5.0]).moved([0.0, 0.0, 10.0]),
                shapes::cylinder(radius, 10.0).moved([5.0, 5.0, 0.0]),
                shapes::cylinder(radius, 10.0).moved([5.0, 45.0, 0.0]),
            ];
            for size in [4.0, 8.0] {
                let made = mesh(&parts, &MeshOptions::new(size));
                let made = made.unwrap_or_else(|(_, e)| panic!("{radius}, {size}: {e}"));
                let found = walls(&made);
                assert_eq!(found.len(), 2, "{radius}, {size}");
                about(found[0].1, PI * radius * radius, 0.06);
            }
        }
    }

    /// The limit is for the nodes of all parts, and both get larger elements.
    #[test]
    fn the_node_limit_is_for_all_parts_together() {
        let bars = || {
            [
                shapes::block([60.0, 20.0, 20.0]),
                shapes::block([40.0, 20.0, 20.0]).moved([60.0, 0.0, 0.0]),
            ]
        };
        let free = mesh(&bars(), &MeshOptions::new(4.0)).unwrap();
        assert!(free.coarsened.is_none());
        let limit = free.positions.len() / 2;
        let options = MeshOptions {
            max_nodes: Some(limit),
            ..MeshOptions::new(4.0)
        };
        let made = mesh(&bars(), &options).unwrap();
        assert!(made.positions.len() <= limit);
        assert!(made.positions.len() > limit / 2, "{}", made.positions.len());
        assert_eq!(walls(&made).len(), 1);
        let coarsened = made.coarsened.unwrap();
        assert!(coarsened.factor > 1.0);
        assert_eq!(coarsened.max_nodes, limit);
        let few = MeshOptions {
            max_nodes: Some(20),
            ..MeshOptions::new(4.0)
        };
        let (_, error) = mesh(&bars(), &few).unwrap_err();
        assert!(matches!(error, MeshError::TooManyNodes { .. }), "{error}");
    }

    /// A size on a common wall holds on both sides of it, whichever part has it.
    #[test]
    fn a_size_on_a_common_wall_is_one_for_both_parts() {
        let bars = [
            shapes::block([60.0, 20.0, 20.0]),
            shapes::block([40.0, 20.0, 20.0]).moved([60.0, 0.0, 0.0]),
        ];
        let options = MeshOptions::new(8.0);
        let plain = mesh(&bars, &options).unwrap();
        let wall = &plain.walls[0];
        let parts = bars.each_ref().map(Shape::part);
        for k in 0..2 {
            let size = [FaceSize {
                face: wall.faces[k],
                size: 2.0,
            }];
            let mut asked: [(&dyn Part, &[FaceSize]); 2] = [(&parts[0], &[]), (&parts[1], &[])];
            asked[k].1 = &size;
            let made = mesh_shared_with(&asked, &options).unwrap();
            let count = |made: &SharedMesh| made.walls[0].triangles[0].len();
            assert!(count(&made) > 8 * count(&plain), "{}", count(&made));
            let crate::local::Outcome::Applied { mean_edge, .. } =
                made.parts[k].sized_faces[0].outcome
            else {
                panic!("{:?}", made.parts[k].sized_faces)
            };
            assert!((1.0..2.5).contains(&mean_edge), "{mean_edge}");
            for (part, plain) in made.parts.iter().zip(&plain.parts) {
                assert!(part.mesh.tets.len() > 2 * plain.mesh.tets.len());
            }
        }
    }

    /// Every case at many sizes, as it is and turned in space, where nothing is exact.
    #[test]
    fn walls_are_shared_at_every_size_and_in_every_place() {
        type Case = (&'static str, fn() -> Vec<Shape>, usize);
        let cases: [Case; 7] = [
            (
                "lap",
                || {
                    vec![
                        shapes::block([60.0, 20.0, 5.0]),
                        shapes::block([60.0, 20.0, 5.0]).moved([59.9, 0.0, 5.0]),
                    ]
                },
                1,
            ),
            (
                "pin",
                || {
                    vec![
                        shapes::bored_plate(),
                        shapes::cylinder(4.0, 10.0).moved([9.0, 8.0, -3.0]),
                    ]
                },
                1,
            ),
            (
                "plug",
                || {
                    vec![
                        shapes::bored_plate(),
                        shapes::cylinder(4.0, 4.0).moved([9.0, 8.0, 0.0]),
                    ]
                },
                1,
            ),
            (
                "disc on disc",
                || {
                    vec![
                        shapes::cylinder(10.0, 5.0),
                        shapes::cylinder(6.0, 5.0).moved([2.0, 1.0, 5.0]),
                    ]
                },
                1,
            ),
            (
                "discs side by side",
                || {
                    vec![
                        shapes::cylinder(10.0, 5.0),
                        shapes::cylinder(8.0, 5.0).moved([9.0, 1.0, 5.0]),
                    ]
                },
                1,
            ),
            (
                "disc inside a border it touches",
                || {
                    vec![
                        shapes::block([30.0, 20.0, 5.0]),
                        shapes::cylinder(10.0, 5.0).moved([15.0, 10.0, 5.0]),
                    ]
                },
                1,
            ),
            (
                "cross",
                || {
                    vec![
                        shapes::block([60.0, 10.0, 5.0]),
                        shapes::block([10.0, 60.0, 5.0]).moved([20.0, -25.0, 5.0]),
                        shapes::block([10.0, 10.0, 5.0]).moved([30.0, 0.0, 5.0]),
                    ]
                },
                3,
            ),
        ];
        let mut faults = Vec::new();
        for (name, make, count) in cases {
            for turned in [false, true] {
                for size in [3.0, 5.0, 8.0, 15.0] {
                    let shapes = make().into_iter();
                    let shapes: Vec<Shape> = if turned {
                        shapes.map(Shape::elsewhere).collect()
                    } else {
                        shapes.collect()
                    };
                    match mesh(&shapes, &MeshOptions::new(size)) {
                        Ok(made) if walls(&made).len() == count => {}
                        Ok(made) => faults.push(format!(
                            "{name} {turned} {size}: {} walls",
                            walls(&made).len()
                        )),
                        Err((parts, error)) => {
                            faults.push(format!("{name} {turned} {size}: {parts:?} {error}"));
                        }
                    }
                }
            }
        }
        assert!(faults.is_empty(), "{}", faults.join("\n"));
    }
}
