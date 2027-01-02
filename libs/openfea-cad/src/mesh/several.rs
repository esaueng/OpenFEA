//! Meshes of several bodies of a file in one answer.
//!
//! Any of the bodies can be left out, and any can be joined to one before that.
//! Those that are not joined have a mesh each and share no nodes, also where
//! they touch or overlap, unless the caller asks for the same nodes where they touch.

use super::bodies::{bodies_of, names, Body};
#[cfg(feature = "joining")]
use super::joining::join;
use super::{
    encoded, finished, in_numbers, refused, straight_edges, words, BodyMesh, Coarsening,
    FaceSizeMade, Header, StraightEdge, Stretching,
};
use crate::{refusal, Refusal};
use openfea_mesher::part::Part;
use openfea_mesher::remus::RemusSolid;
use openfea_mesher::{
    check_face_sizes, mesh_several_with, mesh_shared_within, too_far, FaceSize, MeshError,
    MeshOptions, Outcome, Point3, SharedMesh, SizedFace, Unused, WallDefect,
};
use remus_topology::explorer::solid_vertices;
use remus_topology::solid::SolidId;
use remus_topology::Topology;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// Which bodies of a file to mesh, by the numbers that `read_step` gives them.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Selection {
    /// Only these, or all.
    pub only: Option<Vec<u32>>,
    /// Which of them to join first, or none.
    pub fuse: Option<Fuse>,
    /// Which of them have the same nodes where they touch.
    #[serde(default)]
    pub share: Share,
}

/// The bodies that share nodes.
#[derive(Clone, Debug, Deserialize)]
#[serde(untagged)]
pub enum Share {
    /// All or none.
    All(bool),
    /// Those of each group among themselves, which have to be one piece then.
    Groups(Vec<Vec<u32>>),
}

impl Default for Share {
    fn default() -> Self {
        Self::All(false)
    }
}

impl Share {
    const fn is_wanted(&self) -> bool {
        match self {
            Self::All(all) => *all,
            Self::Groups(groups) => !groups.is_empty(),
        }
    }

    /// A number for each of these bodies, the same for those of one group.
    fn groups(&self, ready: &[Body]) -> Result<Vec<u32>, Refusal> {
        let Self::Groups(groups) = self else {
            return Ok(vec![0; ready.len()]);
        };
        let wrong = |what: String| Err(refusal("unmeshed", what));
        let mut of: Vec<Option<u32>> = vec![None; ready.len()];
        for (number, group) in (0..).zip(groups) {
            if group.len() < 2 {
                return wrong("a group to share nodes has less than two bodies".to_owned());
            }
            for body in group {
                let Some(k) = ready.iter().position(|own| own.bodies.contains(body)) else {
                    return wrong(format!("body {body}, counted from 0, is not meshed"));
                };
                let is_twice = group.iter().filter(|own| *own == body).count() > 1;
                if is_twice || of[k].is_some_and(|own| own != number) {
                    let twice = names(&[*body]);
                    return wrong(format!("{twice} is named twice to share nodes"));
                }
                of[k] = Some(number);
            }
        }
        let alone = groups.len() as u32..;
        let all = of.into_iter().zip(alone);
        Ok(all.map(|(group, own)| group.unwrap_or(own)).collect())
    }

    /// Refuse a group that is in pieces, also where these touch along a line or at a
    /// point: one of them would be loose.
    fn hold(&self, groups: &[u32], made: &Shared, ready: &[Body]) -> Result<(), Refusal> {
        if matches!(self, Self::All(_)) {
            return Ok(());
        }
        let mut piece: Vec<usize> = (0..ready.len()).collect();
        for wall in &made.walls {
            let [a, b] = wall.meshes.map(|k| piece[k]);
            piece
                .iter_mut()
                .filter(|own| **own == b)
                .for_each(|own| *own = a);
        }
        for (k, group) in groups.iter().enumerate() {
            let first = groups.iter().position(|own| own == group).unwrap_or(k);
            if piece[first] != piece[k] {
                let apart = |line: &&Line| piece[line.meshes[0]] != piece[line.meshes[1]];
                if let Some(line) = made.lines.iter().find(apart) {
                    let both = line.meshes.map(|k| ready[k].bodies.clone()).concat();
                    return Err(refusal(
                        "unsupported",
                        format!(
                            "{} touch only along a line or at a point, at {}",
                            names(&both),
                            place(line.at)
                        ),
                    ));
                }
                let (one, other) = (names(&ready[first].bodies), names(&ready[k].bodies));
                return Err(refusal(
                    "unmeshed",
                    format!("these do not touch: {one}; {other}"),
                ));
            }
        }
        Ok(())
    }
}

/// The bodies to join before they are meshed.
#[derive(Clone, Debug, Deserialize)]
#[serde(untagged)]
pub enum Fuse {
    /// All of a kind.
    All(Which),
    /// Those of each group, which have to become one piece.
    Groups(Vec<Vec<u32>>),
}

/// The words for that.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Which {
    /// Those that touch or overlap.
    Touching,
    /// Those that overlap. Only with [`Selection::share`], which finds them.
    Overlapping,
}

/// The meshes of the bodies, each with nodes of its own.
#[derive(Debug)]
pub struct BodiesMesh {
    /// In the order of the first body of each.
    pub bodies: Vec<MeshedBody>,
    /// What the tags of the boundary triangles stand for: the faces of the file
    /// that these triangles are on. Two or more where joined bodies lie flush.
    pub faces: Vec<Vec<u32>>,
    /// The faces of the bodies that were meshed that are on no triangle, because
    /// they are inside a joined body.
    pub hidden_faces: Vec<u32>,
    /// What became of each size asked for on a face, in the same order, and
    /// whether that face is there at all but not on any mesh.
    pub face_sizes: Vec<(SizedFace, bool)>,
    /// The most nodes allowed, for all of them.
    pub max_nodes: Option<usize>,
    /// Which nodes are the same, if that was asked for.
    pub shared: Option<Shared>,
    /// What was joined because it overlaps, in this order.
    pub joined: Vec<Joined>,
}

/// Two bodies that were joined because they overlap. Either can be several that were
/// joined before.
#[derive(Clone, Debug, Serialize)]
pub struct Joined {
    pub bodies: [Vec<u32>; 2],
    /// A place where they overlapped.
    pub at: [f64; 3],
}

/// How the meshes of bodies that share nodes are one.
#[derive(Debug)]
pub struct Shared {
    /// All nodes, each once.
    pub positions: Vec<Point3>,
    /// Where the nodes of each body are in that list.
    pub nodes: Vec<Vec<u32>>,
    pub walls: Vec<SharedWall>,
    /// Where bodies touch along a line or at a point and are not connected.
    pub lines: Vec<Line>,
    /// The elements of all bodies were made larger together.
    pub coarsening: Option<Coarsening>,
}

/// Where two bodies touch.
#[derive(Debug)]
pub struct SharedWall {
    /// Places in [`BodiesMesh::bodies`].
    pub meshes: [usize; 2],
    /// The faces of the file that are there, those of each body.
    pub faces: [Vec<u32>; 2],
    /// The place of all of them in [`BodiesMesh::faces`].
    pub tag: u32,
    /// The boundary triangles of each body there, in the same order.
    pub triangles: [Vec<u32>; 2],
}

/// Two bodies that have no wall in common and touch along a line or at a point.
#[derive(Clone, Copy, Debug)]
pub struct Line {
    /// Places in [`BodiesMesh::bodies`].
    pub meshes: [usize; 2],
    pub at: [f64; 3],
}

/// A body, or several that were joined.
#[derive(Debug)]
pub struct MeshedBody {
    pub bodies: Vec<u32>,
    /// Its tags are places in [`BodiesMesh::faces`]. The sizes are not in it.
    pub mesh: BodyMesh,
}

impl Selection {
    /// The bodies to mesh, from those of the file.
    fn of(&self, topology: &mut Topology, all: Vec<Body>) -> Result<Vec<Body>, Refusal> {
        let wrong = |what: String| Err(refusal("unmeshed", what));
        let count = all.len() as u32;
        let mut wanted: BTreeSet<u32> = (0..count).collect();
        if let Some(only) = &self.only {
            wanted = only.iter().copied().collect();
            if wanted.is_empty() || wanted.len() < only.len() {
                return wrong("the bodies to mesh are none, or one is named twice".to_owned());
            }
        }
        // Not with `names`, which counts from one: the caller has to find it again.
        let missing = |body: u32| format!("there is no body {body} among {count}, counted from 0");
        if let Some(body) = wanted.iter().find(|body| **body >= count) {
            return wrong(missing(*body));
        }
        let take = |of: &BTreeSet<u32>| -> Vec<Body> {
            let is_there = |body: &&Body| of.contains(&body.bodies[0]);
            all.iter().filter(is_there).cloned().collect()
        };
        let groups = match &self.fuse {
            None => return Ok(take(&wanted)),
            Some(Fuse::All(Which::Touching)) => return join(topology, take(&wanted)),
            Some(Fuse::All(Which::Overlapping)) if self.share.is_wanted() => {
                return Ok(take(&wanted))
            }
            Some(Fuse::All(Which::Overlapping)) => {
                return wrong("only bodies that share nodes are joined where they overlap".into())
            }
            Some(Fuse::Groups(groups)) => groups,
        };
        let mut ready = Vec::new();
        for group in groups {
            let own: BTreeSet<u32> = group.iter().copied().collect();
            if own.is_empty() || own.len() < group.len() {
                return wrong("a group to join is empty, or names a body twice".to_owned());
            }
            if let Some(body) = own.iter().find(|body| **body >= count) {
                return wrong(missing(*body));
            }
            if let Some(body) = own.iter().find(|body| !wanted.remove(body)) {
                return wrong(format!(
                    "{} is in two groups to join, or not one of those to mesh",
                    names(&[*body])
                ));
            }
            let mut joined = join(topology, take(&own))?;
            if joined.len() > 1 {
                let apart: Vec<_> = joined.iter().map(|body| names(&body.bodies)).collect();
                return wrong(format!("these do not touch: {}", apart.join("; ")));
            }
            ready.append(&mut joined);
        }
        ready.extend(take(&wanted));
        ready.sort_by_key(|body| body.bodies[0]);
        Ok(ready)
    }
}

/// Never gets here, as [`mesh_bodies`] refuses it first.
#[cfg(not(feature = "joining"))]
fn join(_: &mut Topology, _: Vec<Body>) -> Result<Vec<Body>, Refusal> {
    Err(can_not_join())
}

/// What a build without the feature `joining` says to `fuse`. It must not mesh the
/// bodies apart, as if that were the same.
#[cfg(not(feature = "joining"))]
fn can_not_join() -> Refusal {
    refusal(
        "no-joining",
        "this build of the mesher can not join bodies, only mesh them apart",
    )
}

/// The place of the finest size for each face of the file, of equal ones the first.
/// No other can be applied.
fn finest(sizes: &[FaceSize]) -> HashMap<u32, usize> {
    let mut finest: HashMap<u32, usize> = HashMap::new();
    for (k, size) in sizes.iter().enumerate() {
        let best = finest.entry(size.face).or_insert(k);
        if size.size < sizes[*best].size {
            *best = k;
        }
    }
    finest
}

/// The sizes for the faces of one body, and none for others. With many bodies and
/// many sizes there would be no memory for all of them at each body.
struct Sizes {
    /// By the numbers of the file, in the order asked for.
    asked: Vec<FaceSize>,
    /// Each of them for the faces of the body that are on that face.
    each: Vec<Vec<FaceSize>>,
}

impl Sizes {
    fn on(body: &Body, sizes: &[FaceSize], finest: &HashMap<u32, usize>) -> Self {
        let mut found: BTreeMap<usize, Vec<FaceSize>> = BTreeMap::new();
        for (face, set) in (0..).zip(&body.faces) {
            for &k in set.iter().filter_map(|number| finest.get(number)) {
                found.entry(k).or_default().push(FaceSize {
                    face,
                    size: sizes[k].size,
                });
            }
        }
        Self {
            asked: found.keys().map(|&k| sizes[k]).collect(),
            each: found.into_values().collect(),
        }
    }
}

/// The reason where a solid is too far from the origin for a mesh.
#[cold]
#[inline(never)]
fn far_away(topology: &Topology, solids: &[SolidId]) -> Option<Refusal> {
    solids.iter().find_map(|solid| {
        let corners = solid_vertices(topology, *solid).ok()?.into_iter();
        let place = |corner| {
            let at = topology.vertex(corner).ok()?.point();
            Some(Point3::new(at.x(), at.y(), at.z()))
        };
        too_far(&corners.map(place).collect::<Option<Vec<_>>>()?).map(refused)
    })
}

pub(super) fn mesh_bodies(
    topology: &mut Topology,
    solids: &[SolidId],
    balls: bool,
    options: &MeshOptions,
    sizes: &[FaceSize],
    selection: &Selection,
) -> Result<BodiesMesh, Refusal> {
    #[cfg(not(feature = "joining"))]
    if selection.fuse.is_some() {
        return Err(can_not_join());
    }
    let all = bodies_of(topology, solids, balls);
    let all = all.map_err(|error| {
        // Where the places of the bodies count, rounding of them is the better reason.
        let far = selection
            .share
            .is_wanted()
            .then(|| far_away(topology, solids));
        far.flatten().unwrap_or(error)
    })?;
    if all.is_empty() {
        return Err(refusal("no-solids", "the file holds no solids"));
    }
    let count = all
        .iter()
        .flat_map(|body| body.faces.iter().flatten())
        .max();
    let count = count.map_or(0, |last| last + 1);
    check_face_sizes(sizes).map_err(refused)?;
    let mut ready = selection.of(topology, all.clone())?;
    let finest = finest(sizes);
    let mut joined = Vec::new();
    let Made {
        meshes: made,
        mut shared,
        sizes: own,
    } = loop {
        match mesh_each(topology, &ready, options, sizes, &finest, &selection.share)? {
            Ok(made) => break made,
            Err((which, MeshError::Wall(WallDefect::Overlap { at })))
                if matches!(selection.fuse, Some(Fuse::All(Which::Overlapping))) =>
            {
                joined.push(join_two(topology, &all, &mut ready, &which, at)?);
            }
            Err((which, error)) => return Err(refused_for(&which, error, &ready)),
        }
    };

    let mut faces: BTreeSet<Vec<u32>> =
        ready.iter().flat_map(|body| &body.faces).cloned().collect();
    let walls = || shared.iter().flat_map(|shared| &shared.walls);
    faces.extend(walls().map(SharedWall::both));
    let faces: Vec<Vec<u32>> = faces.into_iter().collect();
    let tag_of = |set: &Vec<u32>| faces.binary_search(set).unwrap_or_default() as u32;
    for wall in shared.iter_mut().flat_map(|shared| &mut shared.walls) {
        wall.tag = tag_of(&wall.both());
    }
    let seen: BTreeSet<u32> = faces.iter().flatten().copied().collect();
    let is_meshed = |body: &&Body| ready.iter().any(|r| r.bodies.contains(&body.bodies[0]));
    let theirs = all
        .iter()
        .filter(is_meshed)
        .flat_map(|body| body.faces.iter().flatten());
    let hidden: BTreeSet<u32> = theirs
        .filter(|face| !seen.contains(face))
        .copied()
        .collect();

    let mut on_faces: HashMap<u32, SizedFace> = HashMap::new();
    let mut bodies = Vec::with_capacity(ready.len());
    for ((body, own), mut mesh) in ready.iter().zip(&own).zip(made) {
        let sized = in_numbers(&own.asked, &own.each, &mesh.face_sizes, &mesh.mesh);
        mesh.face_sizes.clear();
        on_faces.extend(sized.into_iter().map(|sized| (sized.face, sized)));
        let numbers: Vec<u32> = body.faces.iter().map(tag_of).collect();
        super::renumber(&mut mesh.mesh, &numbers);
        bodies.push(MeshedBody {
            bodies: body.bodies.clone(),
            mesh,
        });
    }
    let became = |(k, size): (usize, &FaceSize)| {
        let found = on_faces.get(&size.face);
        let outcome = match found.map(|sized| sized.outcome) {
            None => Outcome::Unused(Unused::NoSuchFace),
            Some(outcome) if finest[&size.face] == k => outcome,
            Some(Outcome::Unused(Unused::NotFiner)) => Outcome::Unused(Unused::NotFiner),
            Some(_) if size.size >= options.max_size => Outcome::Unused(Unused::NotFiner),
            Some(_) => Outcome::Unused(Unused::FinerRule),
        };
        let sized = SizedFace {
            face: size.face,
            requested_size: size.size,
            outcome,
        };
        (sized, found.is_none() && size.face < count)
    };
    let face_sizes = sizes.iter().enumerate().map(became).collect();
    Ok(BodiesMesh {
        bodies,
        faces,
        hidden_faces: hidden.into_iter().collect(),
        face_sizes,
        max_nodes: options.max_nodes,
        shared,
        joined,
    })
}

/// The meshes of the bodies, in their order.
struct Made {
    meshes: Vec<BodyMesh>,
    shared: Option<Shared>,
    sizes: Vec<Sizes>,
}

/// Mesh these bodies, or say which of them can not be.
fn mesh_each(
    topology: &Topology,
    ready: &[Body],
    options: &MeshOptions,
    sizes: &[FaceSize],
    finest: &HashMap<u32, usize>,
    share: &Share,
) -> Result<Result<Made, (Vec<usize>, MeshError)>, Refusal> {
    let mut parts = Vec::with_capacity(ready.len());
    for body in ready {
        let part = RemusSolid::new(topology, body.solid);
        parts.push(part.map_err(|error| refusal("unreadable", error))?);
    }
    let own: Vec<Sizes> = ready
        .iter()
        .map(|body| Sizes::on(body, sizes, finest))
        .collect();
    let every: Vec<Vec<FaceSize>> = own.iter().map(|own| own.each.concat()).collect();
    let asked: Vec<(&dyn Part, &[FaceSize])> = parts
        .iter()
        .zip(&every)
        .map(|(part, sizes)| (part as &dyn Part, &sizes[..]))
        .collect();
    let (meshes, shared) = if share.is_wanted() {
        let groups = share.groups(ready)?;
        let made = match mesh_shared_within(&asked, &groups, options) {
            Ok(made) => made,
            Err(failed) => return Ok(Err(failed)),
        };
        let (made, shared) = apart(made, ready);
        share.hold(&groups, &shared, ready)?;
        (made, Some(shared))
    } else {
        let made = match mesh_several_with(&asked, options) {
            Ok(made) => made,
            Err((k, error)) => return Ok(Err((vec![k], error))),
        };
        let made = made.into_iter();
        let made = made.map(|(solid_mesh, mesh)| finished(solid_mesh, mesh));
        (made.collect(), None)
    };
    Ok(Ok(Made {
        meshes,
        shared,
        sizes: own,
    }))
}

/// The bodies with these places in the list, as the file counts them.
fn bodies_at(which: &[usize], ready: &[Body]) -> Vec<u32> {
    let mut bodies: Vec<u32> = which
        .iter()
        .flat_map(|&k| ready[k].bodies.clone())
        .collect();
    bodies.sort_unstable();
    bodies.dedup();
    bodies
}

fn refused_for(which: &[usize], error: MeshError, ready: &[Body]) -> Refusal {
    let Refusal { code, message } = refused(error);
    let bodies = bodies_at(which, ready);
    if bodies.is_empty() {
        return refusal(code, message);
    }
    refusal(code, format!("{}: {message}", names(&bodies)))
}

/// Put two of the bodies that overlap in one. They are made anew from those of the file.
fn join_two(
    topology: &mut Topology,
    all: &[Body],
    ready: &mut Vec<Body>,
    which: &[usize],
    at: Point3,
) -> Result<Joined, Refusal> {
    let both = bodies_at(which, ready);
    let fails = |why: &str| {
        let (names, place) = (names(&both), place(at.0));
        let what = format!("{names} overlap at {place} and can not be joined: {why}");
        refusal("overlap", what)
    };
    let &[a, b] = which else {
        return Err(fails("it is not known which two"));
    };
    let parts = all.iter().filter(|body| both.contains(&body.bodies[0]));
    let made = join(topology, parts.cloned().collect());
    let made = made.map_err(|refusal| fails(&refusal.message))?;
    let [one] = &made[..] else {
        return Err(fails("they stay apart"));
    };
    let bodies = [a, b].map(|k| ready[k].bodies.clone());
    ready[a.min(b)] = one.clone();
    ready.remove(a.max(b));
    ready.sort_by_key(|body| body.bodies[0]);
    Ok(Joined { bodies, at: at.0 })
}

/// A place as it is written in a message.
fn place([x, y, z]: [f64; 3]) -> String {
    let short = |x: f64| (x * 1e4).round() / 1e4 + 0.0;
    format!("({}, {}, {})", short(x), short(y), short(z))
}

/// The mesh of each body, and what they have in common.
fn apart(made: SharedMesh, ready: &[Body]) -> (Vec<BodyMesh>, Shared) {
    let coarsening = made.coarsened.map(Coarsening::from);
    let walls = made.walls.into_iter().map(|wall| SharedWall {
        meshes: wall.parts,
        faces: [0, 1].map(|k| ready[wall.parts[k]].faces[wall.faces[k] as usize].clone()),
        tag: 0,
        triangles: wall.triangles,
    });
    let walls = walls.collect();
    let lines = made.lines.iter().map(|line| Line {
        meshes: line.parts,
        at: line.at.0,
    });
    let lines = lines.collect();
    let (mut meshes, mut nodes) = (Vec::new(), Vec::new());
    for part in made.parts {
        nodes.push(part.nodes);
        meshes.push(BodyMesh {
            mesh: part.mesh,
            face_count: None,
            coarsening,
            stretching: None,
            face_sizes: part.sized_faces,
        });
    }
    let shared = Shared {
        positions: made.positions,
        nodes,
        walls,
        lines,
        coarsening,
    };
    (meshes, shared)
}

impl SharedWall {
    /// The faces of both bodies, in ascending order.
    fn both(&self) -> Vec<u32> {
        let mut both = self.faces.concat();
        both.sort_unstable();
        both
    }
}

/// What the answer says about each common wall.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WallMade<'a> {
    /// The two bodies, as the elements name them.
    bodies: [u32; 2],
    /// The faces of the file there, those of each.
    faces: &'a [Vec<u32>; 2],
    /// Its first triangle and how many there are.
    first: usize,
    triangles: usize,
}

/// What the answer says about two bodies that touch along a line or at a point.
#[derive(Serialize)]
pub(super) struct LineMade {
    /// As the elements name them.
    bodies: [u32; 2],
    at: [f64; 3],
}

/// What the answer says about each of the meshes.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BodyMade<'a> {
    /// The bodies of the file that it is made of.
    bodies: &'a [u32],
    nodes: usize,
    tets: usize,
    triangles: usize,
    min_sicn: f64,
    // With the share of the nodes that it was given.
    coarsening: Option<Coarsening>,
    stretching: Option<Stretching>,
    straightened: Vec<StraightEdge>,
}

/// The answer: the arrays of a single body for all of them one after another,
/// and then the first body that each tetrahedron is in.
pub(super) fn encode(answer: &Result<BodiesMesh, Refusal>) -> Vec<u8> {
    let made = match answer {
        Ok(made) => made,
        Err(refusal) => return encoded(&Header::refused(refusal), Vec::new()),
    };
    if let Some(shared) = &made.shared {
        return encode_shared(made, shared);
    }
    let meshes = || made.bodies.iter().map(|body| &body.mesh.mesh);
    let mut data = Vec::new();
    for mesh in meshes() {
        let coordinates = mesh.positions.iter().flat_map(|point| point.0);
        coordinates.for_each(|value| data.extend(value.to_le_bytes()));
    }
    let mut starts = Vec::with_capacity(made.bodies.len());
    let mut next = 0;
    for mesh in meshes() {
        starts.push(next);
        next += mesh.positions.len() as u32;
    }
    for (mesh, start) in meshes().zip(&starts) {
        words(
            &mut data,
            mesh.tets.iter().flatten().map(|node| node + start),
        );
    }
    for (mesh, start) in meshes().zip(&starts) {
        words(
            &mut data,
            mesh.triangles.iter().flatten().map(|node| node + start),
        );
    }
    for mesh in meshes() {
        words(&mut data, mesh.tags.iter().copied());
    }
    for body in &made.bodies {
        let own = std::iter::repeat(body.bodies[0]);
        words(&mut data, own.take(body.mesh.mesh.tets.len()));
    }
    let bodies: Vec<BodyMade<'_>> = made.bodies.iter().map(BodyMade::from).collect();
    let sum = |of: fn(&BodyMade<'_>) -> usize| bodies.iter().map(of).sum();
    let sicn = bodies.iter().map(|body| body.min_sicn);
    let header = Header {
        nodes: sum(|body| body.nodes),
        tets: sum(|body| body.tets),
        triangles: sum(|body| body.triangles),
        min_sicn: sicn.fold(f64::INFINITY, f64::min),
        coarsening: made.coarsening(),
        stretching: made.stretching(),
        straightened: meshes().flat_map(straight_edges).collect(),
        face_sizes: made.said_of_sizes(),
        faces: Some(&made.faces),
        hidden_faces: Some(&made.hidden_faces),
        bodies: Some(bodies),
        ..Header::default()
    };
    encoded(&header, data)
}

/// The answer where bodies share nodes. Every node is in it once. The triangles are
/// those on the outside of each body, and then those of each common wall, once and
/// seen from the first of its two bodies.
fn encode_shared(made: &BodiesMesh, shared: &Shared) -> Vec<u8> {
    let mut data = Vec::new();
    let coordinates = shared.positions.iter().flat_map(|point| point.0);
    coordinates.for_each(|value| data.extend(value.to_le_bytes()));
    let meshes = || {
        let meshes = made.bodies.iter().map(|body| &body.mesh.mesh);
        meshes.zip(&shared.nodes)
    };
    for (mesh, nodes) in meshes() {
        let corners = mesh.tets.iter().flatten();
        words(&mut data, corners.map(|node| nodes[*node as usize]));
    }
    let mut on_walls: Vec<HashSet<u32>> = vec![HashSet::new(); made.bodies.len()];
    for wall in &shared.walls {
        for (mesh, triangles) in wall.meshes.iter().zip(&wall.triangles) {
            on_walls[*mesh].extend(triangles);
        }
    }
    let mut bodies: Vec<BodyMade<'_>> = made.bodies.iter().map(BodyMade::from).collect();
    let mut tags = Vec::new();
    let six = |k: usize, t: u32| {
        let own = made.bodies[k].mesh.mesh.triangles[t as usize];
        own.map(|node| shared.nodes[k][node as usize])
    };
    for (k, body) in bodies.iter_mut().enumerate() {
        let before = tags.len();
        for (t, tag) in (0..).zip(&made.bodies[k].mesh.mesh.tags) {
            if !on_walls[k].contains(&t) {
                words(&mut data, six(k, t).into_iter());
                tags.push(*tag);
            }
        }
        body.triangles = tags.len() - before;
    }
    let mut walls = Vec::with_capacity(shared.walls.len());
    for wall in &shared.walls {
        walls.push(WallMade {
            bodies: wall.meshes.map(|k| made.bodies[k].bodies[0]),
            faces: &wall.faces,
            first: tags.len(),
            triangles: wall.triangles[0].len(),
        });
        for t in &wall.triangles[0] {
            words(&mut data, six(wall.meshes[0], *t).into_iter());
            tags.push(wall.tag);
        }
    }
    words(&mut data, tags.iter().copied());
    for body in &made.bodies {
        let own = std::iter::repeat(body.bodies[0]);
        words(&mut data, own.take(body.mesh.mesh.tets.len()));
    }
    // An edge on a common wall is one for both.
    let mut seen = HashSet::new();
    let straightened = meshes().flat_map(|(mesh, nodes)| {
        let edges = mesh.straightened.iter().zip(straight_edges(mesh));
        edges.map(|(edge, said)| (nodes[edge.node as usize], said))
    });
    let straightened = straightened.filter(|(node, _)| seen.insert(*node));
    let straightened = straightened.map(|(_, said)| said).collect();
    let lines = shared.lines.iter().map(|line| LineMade {
        bodies: line.meshes.map(|k| made.bodies[k].bodies[0]),
        at: line.at,
    });
    let header = Header {
        nodes: shared.positions.len(),
        tets: bodies.iter().map(|body| body.tets).sum(),
        triangles: tags.len(),
        min_sicn: bodies
            .iter()
            .map(|body| body.min_sicn)
            .fold(f64::INFINITY, f64::min),
        coarsening: shared.coarsening,
        straightened,
        face_sizes: made.said_of_sizes(),
        faces: Some(&made.faces),
        hidden_faces: Some(&made.hidden_faces),
        bodies: Some(bodies),
        walls: Some(walls),
        lines: lines.collect(),
        joined: &made.joined,
        ..Header::default()
    };
    encoded(&header, data)
}

impl<'a> From<&'a MeshedBody> for BodyMade<'a> {
    fn from(body: &'a MeshedBody) -> Self {
        let BodyMesh {
            mesh,
            coarsening,
            stretching,
            ..
        } = &body.mesh;
        Self {
            bodies: &body.bodies,
            nodes: mesh.positions.len(),
            tets: mesh.tets.len(),
            triangles: mesh.triangles.len(),
            min_sicn: mesh.report.min_sicn,
            coarsening: *coarsening,
            stretching: stretching.clone(),
            straightened: straight_edges(mesh).collect(),
        }
    }
}

impl BodiesMesh {
    fn said_of_sizes(&self) -> Vec<FaceSizeMade> {
        let all = self.face_sizes.iter().map(|(sized, is_hidden)| {
            let mut said = FaceSizeMade::from(sized);
            if *is_hidden {
                said.unused = Some("not-meshed");
            }
            said
        });
        all.collect()
    }

    /// Nodes that all bodies need at the sizes asked for, if that is known.
    fn needed(&self) -> Option<usize> {
        let needed = |body: &MeshedBody| {
            let BodyMesh {
                mesh,
                coarsening,
                stretching,
                ..
            } = &body.mesh;
            match (coarsening, stretching) {
                (Some(made), _) => made.needed_nodes,
                (None, Some(made)) => made.needed_nodes,
                (None, None) => Some(mesh.positions.len()),
            }
        };
        self.bodies.iter().map(needed).sum()
    }

    /// That of the body whose elements were made larger the most, with the nodes
    /// of all.
    fn coarsening(&self) -> Option<Coarsening> {
        let all = self.bodies.iter().filter_map(|body| body.mesh.coarsening);
        let most = all.max_by(|a, b| a.factor.total_cmp(&b.factor))?;
        Some(Coarsening {
            needed_nodes: self.needed(),
            max_nodes: self.max_nodes.unwrap_or(most.max_nodes),
            ..most
        })
    }

    /// The straight pieces of all bodies, with the largest of each figure and the
    /// nodes of all.
    fn stretching(&self) -> Option<Stretching> {
        let all = self
            .bodies
            .iter()
            .filter_map(|body| body.mesh.stretching.clone());
        let most = all.reduce(|a, b| Stretching {
            factor: a.factor.max(b.factor),
            across: a.across.max(b.across),
            twist: a.twist.max(b.twist),
            walls: a.walls.max(b.walls),
            panel: a.panel.max(b.panel),
            runs: [a.runs, b.runs].concat(),
            ..a
        })?;
        Some(Stretching {
            needed_nodes: self.needed(),
            max_nodes: self.max_nodes.unwrap_or(most.max_nodes),
            ..most
        })
    }
}

// Some of what is here only serves the tests that join bodies.
#[cfg(test)]
#[cfg_attr(not(feature = "joining"), allow(dead_code, unused_imports))]
mod tests {
    use super::super::{mesh_arena_bodies, mesh_arena_with, mesh_step_bodies};
    use super::*;
    use crate::{read_step, Fineness, Limits};
    use remus_io::arena_io::serialize_solids;
    use remus_io::step::writer::write_step;
    use remus_math::mat::Mat4;
    use remus_operations::boolean::{boolean, BooleanOp};
    use remus_operations::primitives::{make_box, make_cylinder, make_sphere};
    use remus_operations::transform::transform_solid;
    use std::f64::consts::PI;

    /// Bodies to put into a file.
    struct Parts(Topology, Vec<SolidId>);

    impl Parts {
        fn new() -> Self {
            Self(Topology::new(), Vec::new())
        }

        fn add(&mut self, solid: SolidId, to: Mat4) {
            transform_solid(&mut self.0, solid, &to).unwrap();
            self.1.push(solid);
        }

        fn block(mut self, at: [f64; 3], size: [f64; 3]) -> Self {
            let solid = make_box(&mut self.0, size[0], size[1], size[2]).unwrap();
            self.add(solid, Mat4::translation(at[0], at[1], at[2]));
            self
        }

        fn rod(mut self, at: [f64; 3], radius: f64, height: f64) -> Self {
            let solid = make_cylinder(&mut self.0, radius, height).unwrap();
            self.add(solid, Mat4::translation(at[0], at[1], at[2]));
            self
        }

        /// The last body without the one before it, which stays.
        fn cut(mut self) -> Self {
            let [.., tool, solid] = self.1[..] else {
                panic!("two bodies")
            };
            let cut = boolean(&mut self.0, BooleanOp::Cut, solid, tool).unwrap();
            *self.1.last_mut().unwrap() = cut;
            self
        }

        fn moved(mut self, to: &Mat4) -> Self {
            for &solid in &self.1 {
                transform_solid(&mut self.0, solid, to).unwrap();
            }
            self
        }

        fn arena(&self) -> Vec<u8> {
            serialize_solids(&self.0, &self.1).unwrap()
        }

        fn mesh(&self, size: f64, selection: &str) -> Result<BodiesMesh, Refusal> {
            let selection = serde_json::from_str(selection).unwrap();
            mesh_arena_bodies(&self.arena(), &MeshOptions::new(size), &[], &selection)
        }
    }

    /// The volume of each mesh.
    fn volumes(made: &BodiesMesh) -> Vec<f64> {
        let volume = |body: &MeshedBody| body.mesh.mesh.report.volume;
        made.bodies.iter().map(volume).collect()
    }

    /// The area on each set of faces of the file.
    fn areas(made: &BodiesMesh) -> BTreeMap<Vec<u32>, f64> {
        let mut areas = BTreeMap::new();
        for body in &made.bodies {
            let mesh = &body.mesh.mesh;
            for (t, tag) in mesh.triangles.iter().zip(&mesh.tags) {
                let [a, b, c] = [t[0], t[1], t[2]].map(|v| mesh.positions[v as usize]);
                let set = made.faces[*tag as usize].clone();
                *areas.entry(set).or_insert(0.0) += 0.5 * (b - a).cross(c - a).length();
            }
        }
        areas
    }

    fn near(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-6 * b.abs().max(1.0)
    }

    #[track_caller]
    fn same(found: &BTreeMap<Vec<u32>, f64>, known: &[(&[u32], f64)]) {
        let known: BTreeMap<Vec<u32>, f64> = known.iter().map(|(k, v)| (k.to_vec(), *v)).collect();
        let is_same = found.len() == known.len()
            && found
                .iter()
                .zip(&known)
                .all(|(a, b)| a.0 == b.0 && near(*a.1, *b.1));
        assert!(is_same, "{found:?} for {known:?}");
    }

    /// The faces of a block are at z low and high, y low and high, x low and
    /// high... in the order of the kernel, here by where they are.
    fn block_faces() -> [usize; 6] {
        let parts = Parts::new().block([0.0; 3], [1.0; 3]);
        let made = parts.mesh(1.0, "{}").unwrap();
        let mesh = &made.bodies[0].mesh.mesh;
        let mut place = [0; 6];
        for (t, tag) in mesh.triangles.iter().zip(&mesh.tags) {
            for k in 0..3 {
                for (side, at) in [0.0, 1.0].into_iter().enumerate() {
                    if t.iter().all(|v| mesh.positions[*v as usize].0[k] == at) {
                        place[2 * k + side] = *tag as usize;
                    }
                }
            }
        }
        place
    }

    fn two_blocks() -> Parts {
        Parts::new()
            .block([0.0; 3], [60.0, 20.0, 20.0])
            .block([60.0, 0.0, 0.0], [40.0, 20.0, 20.0])
    }

    #[test]
    fn one_body_of_two_is_meshed_alone() {
        let made = two_blocks().mesh(10.0, r#"{"only": [1]}"#).unwrap();
        assert_eq!(made.bodies.len(), 1);
        assert_eq!(made.bodies[0].bodies, [1]);
        assert!(near(volumes(&made)[0], 16_000.0));
        assert_eq!(made.faces, (6..12).map(|k| vec![k]).collect::<Vec<_>>());
        assert!(made.hidden_faces.is_empty());
        let sum: f64 = areas(&made).values().sum();
        assert!(near(sum, 4.0 * 800.0 + 2.0 * 400.0));
    }

    /// And each mesh is the one that the body has in a file of its own.
    #[test]
    fn bodies_that_are_not_joined_have_a_mesh_each() {
        let parts = two_blocks();
        let made = parts.mesh(10.0, "{}").unwrap();
        assert_eq!(made.faces, (0..12).map(|k| vec![k]).collect::<Vec<_>>());
        for (k, volume) in [24_000.0, 16_000.0].into_iter().enumerate() {
            assert_eq!(made.bodies[k].bodies, [k as u32]);
            assert!(near(volumes(&made)[k], volume));
            let alone = serialize_solids(&parts.0, &parts.1[k..=k]).unwrap();
            let alone = mesh_arena_with(&alone, &MeshOptions::new(10.0), &[])
                .unwrap()
                .mesh;
            let mesh = &made.bodies[k].mesh.mesh;
            assert_eq!(mesh.positions, alone.positions);
            assert_eq!(mesh.tets, alone.tets);
            let tags: Vec<u32> = alone.tags.iter().map(|tag| tag + 6 * k as u32).collect();
            assert_eq!(mesh.tags, tags);
        }
    }

    /// One list of nodes, the wall once, and both bodies name their faces as before.
    #[test]
    fn bodies_share_the_nodes_of_their_common_wall() {
        let [x0, x1, ..] = block_faces().map(|k| k as u32);
        let made = two_blocks().mesh(10.0, r#"{"share": true}"#).unwrap();
        assert!(near(volumes(&made)[0], 24_000.0) && near(volumes(&made)[1], 16_000.0));
        assert!(made.hidden_faces.is_empty());
        let shared = made.shared.as_ref().unwrap();
        let [wall] = &shared.walls[..] else {
            panic!("{:?}", shared.walls)
        };
        assert_eq!(wall.meshes, [0, 1]);
        assert_eq!(wall.faces, [vec![x1], vec![6 + x0]]);
        let mut both = vec![x1, 6 + x0];
        both.sort_unstable();
        assert_eq!(made.faces[wall.tag as usize], both);
        // The mesh of each body still has all of its faces.
        let areas = areas(&made);
        assert!(near(areas[&vec![x1]], 400.0) && near(areas[&vec![6 + x0]], 400.0));

        let answer = encode(&Ok(made));
        let length = u32::from_le_bytes(answer[..4].try_into().unwrap()) as usize;
        let header: serde_json::Value = serde_json::from_slice(&answer[4..4 + length]).unwrap();
        let count = |name: &str| header[name].as_u64().unwrap() as usize;
        let (nodes, tets, triangles) = (count("nodes"), count("tets"), count("triangles"));
        assert_eq!(
            answer.len(),
            4 + length + 24 * nodes + 40 * tets + 28 * triangles + 4 * tets
        );
        let wall = &header["walls"][0];
        assert_eq!(wall["bodies"], serde_json::json!([0, 1]));
        assert_eq!(wall["faces"], serde_json::json!([[x1], [6 + x0]]));
        let on_it = wall["triangles"].as_u64().unwrap() as usize;
        assert_eq!(wall["first"].as_u64().unwrap() as usize + on_it, triangles);
        let bodies = header["bodies"].as_array().unwrap();
        let sum = |name: &str| {
            bodies
                .iter()
                .map(|b| b[name].as_u64().unwrap())
                .sum::<u64>()
        };
        assert_eq!(sum("triangles") as usize + on_it, triangles);
        assert_eq!(sum("tets") as usize, tets);
        assert!(sum("nodes") as usize > nodes);
    }

    /// Groups share nodes among themselves and with nobody else.
    #[test]
    fn groups_of_bodies_share_nodes() {
        let row = || two_blocks().block([100.0, 0.0, 0.0], [40.0, 20.0, 20.0]);
        let walls = |selection: &str| -> Vec<[usize; 2]> {
            let made = row().mesh(10.0, selection).unwrap();
            assert_eq!(made.bodies.len(), 3);
            let shared = made.shared.iter().flat_map(|shared| &shared.walls);
            shared.map(|wall| wall.meshes).collect()
        };
        assert_eq!(walls(r#"{"share": true}"#), [[0, 1], [1, 2]]);
        assert_eq!(walls(r#"{"share": [[0, 1]]}"#), [[0, 1]]);
        assert_eq!(walls(r#"{"share": [[2, 1]]}"#), [[1, 2]]);
        assert_eq!(walls(r#"{"share": [[0, 2, 1]]}"#), [[0, 1], [1, 2]]);
        assert_eq!(walls(r#"{"share": []}"#), [[0; 2]; 0]);
        for (selection, known) in [
            // The one between them is not in the group.
            (
                r#"{"share": [[0, 2]]}"#,
                "these do not touch: body 1; body 3",
            ),
            (r#"{"share": [[0]]}"#, "less than two"),
            (r#"{"share": [[0, 1], [1, 2]]}"#, "body 2 is named twice"),
            (
                r#"{"share": [[0, 3]]}"#,
                "body 3, counted from 0, is not meshed",
            ),
            (
                r#"{"only": [0, 1], "share": [[1, 2]]}"#,
                "body 2, counted from 0, is not",
            ),
        ] {
            let Refusal { code, message } = row().mesh(10.0, selection).unwrap_err();
            assert_eq!(code, "unmeshed");
            assert!(message.contains(known), "{message}");
        }
    }

    #[test]
    fn bodies_with_no_common_wall_are_refused_by_number() {
        let refused = |parts: Parts, selection: &str| {
            let Refusal { code, message } = parts.mesh(10.0, selection).unwrap_err();
            (code, message)
        };
        let share = r#"{"share": true}"#;
        let block = || Parts::new().block([0.0; 3], [60.0, 20.0, 20.0]);
        let over = || block().block([50.0, 0.0, 0.0], [40.0, 20.0, 20.0]);
        let (code, message) = refused(over(), share);
        assert_eq!(code, "unsupported");
        assert!(
            message.starts_with("bodies 1 and 2: they overlap at ("),
            "{message}"
        );
        // Only what is meshed has to fit.
        assert!(over().mesh(10.0, r#"{"only": [1], "share": true}"#).is_ok());
        let (code, message) = refused(block().block([60.001, 0.0, 0.0], [40.0, 20.0, 20.0]), share);
        assert_eq!(code, "unsupported");
        assert!(message.contains("they are 1.00e-3 apart"), "{message}");
        let without = two_blocks().mesh(10.0, r#"{"share": false}"#).unwrap();
        assert!(without.shared.is_none());
    }

    /// Two blocks that have only an edge in common are not connected, and the answer says
    /// where. A group of them would be in two pieces.
    #[test]
    fn a_line_is_named_and_connects_nothing() {
        let corner = || {
            let first = Parts::new().block([0.0; 3], [60.0, 20.0, 20.0]);
            first.block([60.0, 20.0, 0.0], [40.0, 20.0, 20.0])
        };
        let made = corner().mesh(10.0, r#"{"share": true}"#);
        let shared = made.as_ref().unwrap().shared.as_ref().unwrap();
        assert!(shared.walls.is_empty());
        let [a, b] = [0, 1].map(|k| shared.nodes[k].iter().collect::<HashSet<_>>());
        assert!(a.is_disjoint(&b));
        let said = header(&encode(&made));
        assert_eq!(said["lines"].as_array().unwrap().len(), 1);
        assert_eq!(said["lines"][0]["bodies"], serde_json::json!([0, 1]));
        assert_eq!(said["lines"][0]["at"][0], 60.0);
        assert_eq!(said["lines"][0]["at"][1], 20.0);
        assert!(said.get("joined").is_none());
        let refusal = corner().mesh(10.0, r#"{"share": [[0, 1]]}"#).unwrap_err();
        let Refusal { code, message } = refusal;
        assert_eq!(code, "unsupported");
        let known = "bodies 1 and 2 touch only along a line or at a point, at (60, 20, ";
        assert!(message.starts_with(known), "{message}");
        // With a wall there is none.
        let made = two_blocks().mesh(10.0, r#"{"share": true}"#);
        assert!(header(&encode(&made)).get("lines").is_none());
    }

    /// Bodies that overlap are joined when the mesher finds them, and no others.
    #[test]
    #[cfg(feature = "joining")]
    fn bodies_that_overlap_are_joined() {
        // The second and third overlap, and so do the third and the fourth. The first
        // touches the second, and the last one the fourth along an edge.
        let row = || {
            Parts::new()
                .block([0.0; 3], [20.0, 20.0, 20.0])
                .block([20.0, 0.0, 0.0], [20.0, 20.0, 20.0])
                .block([35.0, 5.0, 5.0], [20.0, 10.0, 10.0])
                .block([50.0, 0.0, 0.0], [20.0, 20.0, 20.0])
                .block([70.0, 20.0, 0.0], [20.0, 20.0, 20.0])
        };
        let made = row().mesh(6.0, r#"{"fuse": "overlapping", "share": true}"#);
        let found = made.as_ref().unwrap();
        let bodies: Vec<_> = found.bodies.iter().map(|body| &body.bodies[..]).collect();
        assert_eq!(bodies, [&[0][..], &[1, 2, 3], &[4]]);
        assert!(near(volumes(found)[1], 2.0 * 8000.0 + 1000.0));
        let shared = found.shared.as_ref().unwrap();
        assert_eq!(shared.walls.len(), 1);
        assert_eq!(shared.walls[0].meshes, [0, 1]);
        assert_eq!(shared.lines.len(), 1);
        assert_eq!(shared.lines[0].meshes, [1, 2]);
        let joined: Vec<_> = found.joined.iter().map(|two| two.bodies.clone()).collect();
        assert_eq!(joined, [[vec![1], vec![2]], [vec![1, 2], vec![3]]]);
        for (two, x) in found.joined.iter().zip([35.0..=40.0, 50.0..=55.0]) {
            assert!(x.contains(&two.at[0]), "{two:?}");
            assert!(two.at[1..].iter().all(|y| (5.0..=15.0).contains(y)));
        }
        let said = header(&encode(&made));
        assert_eq!(said["joined"].as_array().unwrap().len(), 2);
        assert_eq!(
            said["joined"][1]["bodies"],
            serde_json::json!([[1, 2], [3]])
        );
        // In groups too, which then name a body that is in a joined one.
        let made = row()
            .mesh(6.0, r#"{"fuse": "overlapping", "share": [[0, 1, 2, 3]]}"#)
            .unwrap();
        assert_eq!(made.bodies.len(), 3);
        assert_eq!(made.joined.len(), 2);
        // Those of different groups are not compared.
        let made = row()
            .mesh(6.0, r#"{"fuse": "overlapping", "share": [[0, 1], [3]]}"#)
            .unwrap_err();
        assert!(made.message.contains("less than two"), "{}", made.message);
        let made = row()
            .mesh(6.0, r#"{"fuse": "overlapping", "share": [[0, 1]]}"#)
            .unwrap();
        assert!(made.joined.is_empty());
        // Where nothing overlaps the mesh is the same as without.
        let [with, without] = [
            r#"{"fuse": "overlapping", "share": true}"#,
            r#"{"share": true}"#,
        ]
        .map(|selection| encode(&two_blocks().mesh(10.0, selection)));
        assert!(with == without);
        let refusal = row().mesh(6.0, r#"{"fuse": "overlapping"}"#).unwrap_err();
        assert!(refusal.message.contains("share nodes"));
    }

    /// Bolts thinner than their holes touch the plate with their heads. Each keeps more
    /// nodes around the narrow strip between its shank and the rim of the hole than
    /// the plate has there, which then gets them too.
    #[test]
    fn a_bolt_with_clearance_shares_what_is_under_its_head() {
        let mut parts = Parts::new();
        let topology = &mut parts.0;
        let mut plate = make_box(topology, 110.0, 30.0, 14.0).unwrap();
        let mut bolts = Vec::new();
        for k in 0..3 {
            let to = |z: f64| Mat4::translation(20.0 + 35.0 * f64::from(k), 15.0, z);
            let mut rod = |radius: f64, height: f64, z: f64| {
                let solid = make_cylinder(topology, radius, height).unwrap();
                transform_solid(topology, solid, &to(z)).unwrap();
                solid
            };
            let (hole, shank, head) = (
                rod(4.0, 16.0, -1.0),
                rod(3.8, 16.0, 0.0),
                rod(7.0, 5.0, 14.0),
            );
            plate = boolean(topology, BooleanOp::Cut, plate, hole).unwrap();
            bolts.push(boolean(topology, BooleanOp::Fuse, shank, head).unwrap());
        }
        parts.1 = vec![plate];
        parts.1.extend(bolts);
        for size in [4.0, 6.0, 8.0] {
            let made = parts.mesh(size, r#"{"share": true}"#).unwrap();
            let walls = &made.shared.as_ref().unwrap().walls;
            let pairs: Vec<_> = walls.iter().map(|wall| wall.meshes).collect();
            assert_eq!(pairs, [[0, 1], [0, 2], [0, 3]], "{size}");
        }
    }

    /// Groups are joined first, and then share the walls that are left.
    #[test]
    #[cfg(feature = "joining")]
    fn joined_bodies_share_nodes_with_the_others() {
        let three = two_blocks().block([0.0, 20.0, 0.0], [100.0, 10.0, 20.0]);
        let made = three
            .mesh(10.0, r#"{"fuse": [[0, 1]], "share": true}"#)
            .unwrap();
        assert_eq!(made.bodies.len(), 2);
        let walls = &made.shared.as_ref().unwrap().walls;
        assert!(!walls.is_empty() && walls.iter().all(|wall| wall.meshes == [0, 1]));
        assert!(near(volumes(&made)[0], 40_000.0) && near(volumes(&made)[1], 20_000.0));
    }

    #[test]
    #[cfg(feature = "joining")]
    fn two_blocks_that_touch_become_one() {
        let [x0, x1, y0, y1, z0, z1] = block_faces().map(|k| k as u32);
        for fuse in [r#"{"fuse": "touching"}"#, r#"{"fuse": [[1, 0]]}"#] {
            let made = two_blocks().mesh(10.0, fuse).unwrap();
            assert_eq!(made.bodies.len(), 1);
            assert_eq!(made.bodies[0].bodies, [0, 1]);
            assert!(near(volumes(&made)[0], 40_000.0));
            let mut hidden = [x1, 6 + x0];
            hidden.sort_unstable();
            assert_eq!(made.hidden_faces, hidden);
            same(
                &areas(&made),
                &[
                    (&[x0], 400.0),
                    (&[y0], 1200.0),
                    (&[y1], 1200.0),
                    (&[z0], 1200.0),
                    (&[z1], 1200.0),
                    (&[6 + x1], 400.0),
                    (&[6 + y0], 800.0),
                    (&[6 + y1], 800.0),
                    (&[6 + z0], 800.0),
                    (&[6 + z1], 800.0),
                ],
            );
        }
    }

    /// Where they overlap their sides lie on each other, and a load on either
    /// one acts there. The kernel names one of the two.
    #[test]
    #[cfg(feature = "joining")]
    fn faces_that_lie_on_each_other_are_both_named() {
        let [x0, x1, y0, y1, z0, z1] = block_faces().map(|k| k as u32);
        let parts = Parts::new()
            .block([0.0; 3], [60.0, 20.0, 20.0])
            .block([50.0, 0.0, 0.0], [40.0, 20.0, 20.0]);
        let made = parts.mesh(10.0, r#"{"fuse": "touching"}"#).unwrap();
        assert!(near(volumes(&made)[0], 36_000.0));
        let sides = [y0, y1, z0, z1];
        let mut known: Vec<(Vec<u32>, f64)> = vec![(vec![x0], 400.0), (vec![6 + x1], 400.0)];
        for k in sides {
            known.push((vec![k], 1000.0));
            known.push((vec![k, 6 + k], 200.0));
            known.push((vec![6 + k], 600.0));
        }
        let known: Vec<(&[u32], f64)> = known.iter().map(|(k, area)| (&k[..], *area)).collect();
        same(&areas(&made), &known);
        let mut hidden = [x1, 6 + x0];
        hidden.sort_unstable();
        assert_eq!(made.hidden_faces, hidden);
    }

    /// Joined bodies with round faces, and what is known of each.
    #[test]
    #[cfg(feature = "joining")]
    fn round_bodies_are_joined_too() {
        let plate = || Parts::new().block([0.0; 3], [40.0, 40.0, 5.0]);
        let circle = PI * 36.0;
        let cases = [
            (
                "on",
                plate().rod([20.0, 20.0, 5.0], 6.0, 15.0),
                8000.0 + 15.0 * circle,
                1,
            ),
            (
                "into",
                plate().rod([20.0, 20.0, 2.0], 6.0, 15.0),
                8000.0 + 12.0 * circle,
                1,
            ),
            (
                "through",
                plate().rod([20.0, 20.0, -5.0], 6.0, 15.0),
                8000.0 + 10.0 * circle,
                0,
            ),
            (
                "pin in its hole",
                Parts::new()
                    .rod([20.0, 20.0, -3.0], 6.0, 15.0)
                    .block([0.0; 3], [40.0, 40.0, 5.0])
                    .cut(),
                8000.0 + 10.0 * circle,
                1,
            ),
            (
                "rods with one radius",
                Parts::new()
                    .rod([0.0; 3], 6.0, 12.0)
                    .rod([0.0, 0.0, 10.0], 6.0, 15.0),
                25.0 * circle,
                2,
            ),
        ];
        for (name, parts, volume, hidden) in cases {
            let made = parts.mesh(5.0, r#"{"fuse": "touching"}"#).unwrap();
            assert_eq!(made.bodies.len(), 1, "{name}");
            let found = volumes(&made)[0];
            assert!(
                (found / volume - 1.0).abs() < 1e-3,
                "{name}: {found} for {volume}"
            );
            assert_eq!(
                made.hidden_faces.len(),
                hidden,
                "{name}: {:?}",
                made.hidden_faces
            );
        }
    }

    /// Both rods have a wall there, and only the two together are the wall.
    #[test]
    #[cfg(feature = "joining")]
    fn walls_that_lie_on_each_other_are_both_named() {
        let parts = Parts::new()
            .rod([0.0; 3], 6.0, 12.0)
            .rod([0.0, 0.0, 10.0], 6.0, 15.0);
        let made = parts.mesh(3.0, r#"{"fuse": "touching"}"#).unwrap();
        let both: Vec<_> = made.faces.iter().filter(|set| set.len() == 2).collect();
        assert_eq!(both.len(), 1, "{:?}", made.faces);
        let area = areas(&made)[both[0]];
        assert!((area / (2.0 * PI * 6.0 * 2.0) - 1.0).abs() < 0.05, "{area}");
    }

    /// Sines and cosines are off in the last digit, so no two faces are flush to
    /// the last bit.
    #[test]
    #[cfg(feature = "joining")]
    fn rounding_does_not_change_what_is_joined() {
        for k in 0..12 {
            let angle = 0.1 + 0.27 * f64::from(k);
            let to = Mat4::translation(f64::from(k) * 1.7, -31.3, 1e3 / 3.0)
                * Mat4::rotation_z(angle)
                * Mat4::rotation_y(0.7 * angle);
            let made = two_blocks()
                .moved(&to)
                .mesh(10.0, r#"{"fuse": "touching"}"#)
                .unwrap();
            assert_eq!((made.bodies.len(), made.faces.len()), (1, 10), "{k}");
            assert!(near(volumes(&made)[0], 40_000.0), "{k}");
            let parts = Parts::new()
                .block([0.0; 3], [60.0, 20.0, 20.0])
                .block([50.0, 0.0, 0.0], [40.0, 20.0, 20.0])
                .moved(&to);
            let made = parts.mesh(10.0, r#"{"fuse": "touching"}"#).unwrap();
            assert_eq!((made.bodies.len(), made.faces.len()), (1, 14), "{k}");
            assert!(near(volumes(&made)[0], 36_000.0), "{k}");
        }
    }

    /// Only the bodies of a group are joined, others that touch are not.
    #[test]
    #[cfg(feature = "joining")]
    fn groups_say_what_is_joined() {
        let three = || two_blocks().block([100.0, 0.0, 0.0], [10.0, 20.0, 20.0]);
        let made = three().mesh(10.0, r#"{"fuse": [[1, 2]]}"#).unwrap();
        let bodies: Vec<_> = made.bodies.iter().map(|body| &body.bodies[..]).collect();
        assert_eq!(bodies, [&[0][..], &[1, 2]]);
        assert!(near(volumes(&made)[0], 24_000.0) && near(volumes(&made)[1], 20_000.0));
        // The first and the last are only joined by the one between them.
        let made = three().mesh(10.0, r#"{"fuse": [[2, 0, 1]]}"#).unwrap();
        assert_eq!(made.bodies[0].bodies, [0, 1, 2]);
        assert!(near(volumes(&made)[0], 44_000.0));
        let made = three()
            .mesh(10.0, r#"{"only": [0, 2], "fuse": "touching"}"#)
            .unwrap();
        assert_eq!(made.bodies.len(), 2);
    }

    #[test]
    #[cfg(feature = "joining")]
    fn what_can_not_be_joined_is_refused() {
        let said = |parts: Parts, selection: &str| {
            let refusal = parts.mesh(10.0, selection).unwrap_err();
            assert_eq!(refusal.code, "unmeshed", "{}", refusal.message);
            refusal.message
        };
        let apart = || {
            Parts::new()
                .block([0.0; 3], [10.0; 3])
                .block([10.01, 0.0, 0.0], [10.0; 3])
        };
        let what = said(apart(), r#"{"fuse": [[0, 1]]}"#);
        assert_eq!(what, "these do not touch: body 1; body 2");
        let corner = || {
            Parts::new()
                .block([0.0; 3], [10.0; 3])
                .block([10.0; 3], [10.0; 3])
        };
        said(corner(), r#"{"fuse": [[0, 1]]}"#);
        for parts in [apart(), corner()] {
            let made = parts.mesh(10.0, r#"{"fuse": "touching"}"#).unwrap();
            assert_eq!(made.bodies.len(), 2);
        }
        let edge = || {
            Parts::new()
                .block([0.0; 3], [10.0; 3])
                .block([10.0, 10.0, 0.0], [10.0; 3])
        };
        for fuse in [r#"{"fuse": [[0, 1]]}"#, r#"{"fuse": "touching"}"#] {
            let what = said(edge(), fuse);
            assert!(
                what.starts_with("body 1 and body 2 can not be joined"),
                "{what}"
            );
        }
        for wrong in [
            r#"{"only": []}"#,
            r#"{"only": [2]}"#,
            r#"{"only": [0, 0]}"#,
            r#"{"fuse": [[]]}"#,
            r#"{"fuse": [[0, 0]]}"#,
            r#"{"fuse": [[0, 2]]}"#,
            r#"{"fuse": [[0], [0, 1]]}"#,
            r#"{"only": [0], "fuse": [[0, 1]]}"#,
        ] {
            said(two_blocks(), wrong);
        }
        for wrong in [r#"{"fuse": "all"}"#, r#"{"fuse": 1}"#, r#"{"onyl": [0]}"#] {
            assert!(serde_json::from_str::<Selection>(wrong).is_err(), "{wrong}");
        }
    }

    /// A solid of the file in two pieces is two bodies, and a ball has one face.
    #[test]
    fn bodies_and_faces_have_the_numbers_of_the_reader() {
        let mut parts = Parts::new()
            .block([0.0; 3], [60.0, 20.0, 20.0])
            .block([20.0, -5.0, -5.0], [10.0, 30.0, 30.0]);
        let tool = parts.1.pop().unwrap();
        parts.1[0] = boolean(&mut parts.0, BooleanOp::Cut, parts.1[0], tool).unwrap();
        let ball = make_sphere(&mut parts.0, 8.0, 16).unwrap();
        parts.add(ball, Mat4::translation(100.0, 0.0, 0.0));
        let parts = parts.block([0.0, 50.0, 0.0], [5.0, 6.0, 7.0]);
        let step = write_step(&parts.0, &parts.1).unwrap();
        let fineness = Fineness {
            chord_ratio: 1e-3,
            angle: 0.1,
        };
        let limits = Limits {
            bodies: 9,
            faces: 99,
            vertices: 99_999,
            triangles: 99_999,
        };
        let read = read_step(step.as_bytes(), fineness, limits).unwrap();
        let made = mesh_step_bodies(
            step.as_bytes(),
            &MeshOptions::new(2.0),
            &[],
            &Selection::default(),
        )
        .unwrap();
        assert_eq!((read.len(), made.bodies.len()), (4, 4));
        let areas = areas(&made);
        let mut number = 0;
        for body in &read {
            for face in body.face_offsets.windows(2) {
                let corner = |v: &u32| {
                    let at = 3 * *v as usize;
                    openfea_mesher::Point3([0, 1, 2].map(|k| f64::from(body.positions[at + k])))
                };
                let own = body.indices[face[0] as usize..face[1] as usize].chunks_exact(3);
                let area: f64 = own
                    .map(|t| {
                        let [a, b, c] = [corner(&t[0]), corner(&t[1]), corner(&t[2])];
                        0.5 * (b - a).cross(c - a).length()
                    })
                    .sum();
                let found = areas[&vec![number]];
                assert!(
                    (found / area - 1.0).abs() < 0.03,
                    "{number}: {found} for {area}"
                );
                number += 1;
            }
        }
        assert_eq!(number as usize, made.faces.len());
    }

    #[test]
    #[cfg(feature = "joining")]
    fn sizes_on_faces_follow_the_faces_of_the_file() {
        let [_, x1, _, _, _, z1] = block_faces().map(|k| k as u32);
        let parts = Parts::new()
            .block([0.0; 3], [60.0, 20.0, 20.0])
            .block([50.0, 0.0, 0.0], [40.0, 20.0, 20.0])
            .block([200.0, 0.0, 0.0], [10.0; 3]);
        let size = |face: u32, size: f64| FaceSize { face, size };
        // The two tops lie on each other in part, and the smaller size counts.
        let sizes = [
            size(z1, 4.0),
            size(6 + z1, 2.0),
            size(x1, 1.0),
            size(12, 1.0),
            size(18, 1.0),
        ];
        let selection = serde_json::from_str(r#"{"only": [0, 1], "fuse": [[0, 1]]}"#).unwrap();
        let options = MeshOptions::new(10.0);
        let made = mesh_arena_bodies(&parts.arena(), &options, &sizes, &selection).unwrap();
        for (k, wanted) in [(0, 4.0), (1, 2.0)] {
            let (sized, is_hidden) = &made.face_sizes[k];
            let Outcome::Applied {
                used_size,
                mean_edge,
                ..
            } = sized.outcome
            else {
                panic!("{sized:?}")
            };
            assert!(!is_hidden && used_size == wanted);
            assert!(
                mean_edge > 0.6 * wanted && mean_edge < 1.15 * wanted,
                "{mean_edge}"
            );
        }
        // One is inside, one on a body left out, and one nowhere.
        assert_eq!([2, 3, 4].map(|k| made.face_sizes[k].1), [true, true, false]);
        let answer = encode(&Ok(made));
        let header = header(&answer);
        let unused = |k: usize| header["faceSizes"][k]["unused"].clone();
        assert_eq!(unused(0), serde_json::Value::Null);
        assert_eq!(
            [unused(2), unused(3), unused(4)],
            ["not-meshed", "not-meshed", "no-such-face"]
        );
    }

    fn header(answer: &[u8]) -> serde_json::Value {
        let length = u32::from_le_bytes(answer[..4].try_into().unwrap()) as usize;
        serde_json::from_slice(&answer[4..4 + length]).unwrap()
    }

    /// The nodes are for all bodies together.
    #[test]
    fn bodies_share_the_nodes_that_are_allowed() {
        let parts = || {
            Parts::new()
                .block([0.0; 3], [60.0, 50.0, 40.0])
                .block([100.0, 0.0, 0.0], [20.0, 20.0, 20.0])
                .rod([200.0, 0.0, 0.0], 3.0, 8.0)
        };
        let mesh = |max_nodes| {
            let options = MeshOptions {
                max_nodes,
                ..MeshOptions::new(4.0)
            };
            mesh_arena_bodies(&parts().arena(), &options, &[], &Selection::default()).unwrap()
        };
        let count = |made: &BodiesMesh| -> usize {
            made.bodies
                .iter()
                .map(|body| body.mesh.mesh.positions.len())
                .sum()
        };
        let all = mesh(None);
        let enough = mesh(Some(count(&all)));
        assert!(enough
            .bodies
            .iter()
            .all(|body| body.mesh.coarsening.is_none()));
        assert_eq!(count(&enough), count(&all));
        for part in [2, 5] {
            let limit = count(&all) / part;
            let less = mesh(Some(limit));
            let nodes = count(&less);
            assert!(nodes <= limit && nodes > limit / 2, "{nodes} of {limit}");
            let said = less.coarsening().unwrap();
            assert_eq!(said.max_nodes, limit);
            assert!(said.factor > 1.0);
        }
    }

    #[test]
    fn the_answer_has_the_body_of_each_element() {
        let made = two_blocks().mesh(10.0, r#"{"only": [1, 0]}"#);
        let counts: Vec<[usize; 4]> = made
            .as_ref()
            .unwrap()
            .bodies
            .iter()
            .map(|body| {
                let mesh = &body.mesh.mesh;
                [
                    mesh.positions.len(),
                    mesh.tets.len(),
                    mesh.triangles.len(),
                    mesh.tags.len(),
                ]
            })
            .collect();
        let answer = encode(&made);
        let header = header(&answer);
        let sum = |k: usize| counts.iter().map(|count| count[k]).sum::<usize>();
        for (k, name) in ["nodes", "tets", "triangles"].into_iter().enumerate() {
            assert_eq!(header[name], sum(k));
        }
        assert!(header.get("body").is_none());
        assert_eq!(header["bodies"][1]["bodies"], serde_json::json!([1]));
        assert_eq!(header["faces"].as_array().unwrap().len(), 12);
        let words: Vec<u32> = answer
            [answer.len() - 4 * (10 * sum(1) + 6 * sum(2) + sum(2) + sum(1))..]
            .chunks_exact(4)
            .map(|word| u32::from_le_bytes(word.try_into().unwrap()))
            .collect();
        let bodies = &words[words.len() - sum(1)..];
        for (tet, body) in words.chunks_exact(10).zip(bodies) {
            let is_second = tet.iter().map(|node| *node as usize >= counts[0][0]);
            assert!(
                is_second.clone().all(|is| is == (*body == 1)),
                "{tet:?} {body}"
            );
        }
        assert_eq!(
            bodies.iter().filter(|body| **body == 1).count(),
            counts[1][1]
        );
        let refused = encode(&two_blocks().mesh(10.0, r#"{"only": [7]}"#));
        assert!(refused.windows(8).any(|w| w == b"unmeshed"));
    }

    /// Blocks with whole numbers as corners. On each unit square of the outside
    /// of all together lie the faces of the blocks that end there.
    fn counted(blocks: &[[[i32; 3]; 2]]) -> (f64, BTreeMap<Vec<u32>, f64>) {
        let place = block_faces();
        let is_in = |block: &[[i32; 3]; 2], cell: [i32; 3]| {
            (0..3).all(|k| block[0][k] <= cell[k] && cell[k] < block[1][k])
        };
        let is_full = |cell| blocks.iter().any(|block| is_in(block, cell));
        let (mut volume, mut areas) = (0.0, BTreeMap::new());
        for n in 0..512 {
            let cell = [n % 8, n / 8 % 8, n / 64];
            if !is_full(cell) {
                continue;
            }
            volume += 1.0;
            for (side, way) in (0..6).map(|side| (side, 2 * (side as i32 % 2) - 1)) {
                let mut next = cell;
                next[side / 2] += way;
                if is_full(next) {
                    continue;
                }
                let own = blocks
                    .iter()
                    .enumerate()
                    .filter(|(_, block)| is_in(block, cell));
                let set: Vec<u32> = own.map(|(b, _)| (6 * b + place[side]) as u32).collect();
                *areas.entry(set).or_insert(0.0) += 1.0;
            }
        }
        (volume, areas)
    }

    /// Every face comes from where the squares say, or the blocks are refused.
    #[test]
    #[cfg(feature = "joining")]
    fn blocks_on_a_grid_are_joined_as_counted() {
        let mut state = 7_u64;
        let mut below = |n: u64| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            ((state >> 33) % n) as i32
        };
        let (mut joined, mut refused) = (0, 0);
        for case in 0..100 {
            let blocks: Vec<[[i32; 3]; 2]> = (0..2 + case % 3)
                .map(|_| {
                    let low = [0; 3].map(|_: i32| below(4));
                    [low, low.map(|low| low + 1 + below(4))]
                })
                .collect();
            let parts = blocks.iter().fold(Parts::new(), |parts, [low, high]| {
                let size = [0, 1, 2].map(|k| f64::from(high[k] - low[k]));
                parts.block(low.map(f64::from), size)
            });
            let made = match parts.mesh(4.0, r#"{"fuse": "touching"}"#) {
                Ok(made) => made,
                Err(refusal) => {
                    // Two of them have nothing in common but a piece of an edge, or all
                    // together meet at a point.
                    let is_edge = |a: &[[i32; 3]; 2], b: &[[i32; 3]; 2]| {
                        let common = |k: usize| a[1][k].min(b[1][k]) - a[0][k].max(b[0][k]);
                        let mut common = [0, 1, 2].map(common);
                        common.sort_unstable();
                        common[..2] == [0, 0] && common[2] > 0
                    };
                    let is_there = blocks.iter().any(|a| blocks.iter().any(|b| is_edge(a, b)));
                    assert!(
                        is_there || refusal.message.contains("the boundary touches itself"),
                        "{blocks:?}: {}",
                        refusal.message
                    );
                    refused += 1;
                    continue;
                }
            };
            if made.bodies.len() > 1 {
                continue;
            }
            joined += 1;
            let (volume, known) = counted(&blocks);
            assert!(near(volumes(&made)[0], volume), "{blocks:?}");
            let known: Vec<(&[u32], f64)> = known.iter().map(|(k, area)| (&k[..], *area)).collect();
            same(&areas(&made), &known);
        }
        assert!(joined > 50 && refused < 25, "{joined} {refused}");
    }

    /// A face of a body inside another, too close below its top for the kernel to tell
    /// them apart. The top stays in one piece, and only a part of it is on that face.
    /// Within a gap of a millionth and a bit it counts as all.
    #[test]
    #[cfg(feature = "joining")]
    fn a_face_that_covers_a_part_of_another_is_not_named_for_all_of_it() {
        let two = |parts: Parts, size: f64| {
            let made = parts.mesh(size, r#"{"fuse": "touching"}"#);
            made.is_ok_and(|made| made.faces.iter().any(|set| set.len() > 1))
        };
        for from in [[0.0; 3], [1e5, -2e5, 3e5]] {
            let [x, y, z] = from;
            for (size, depth) in [(10_000.0, 1e-5), (100.0, 5e-7)] {
                let near = 1e-6 + 1e-9 * size * 3.0_f64.sqrt();
                let half = 0.5 * size;
                let gaps = [0.05, 0.005, 5e-4, 5e-6].map(|part| part * size);
                for gap in gaps.into_iter().chain([10.0 * near, 1.2 * near]) {
                    let inner = [size - 2.0 * gap, size - 2.0 * gap, half - depth];
                    let blocks = Parts::new()
                        .block(from, [size; 3])
                        .block([x + gap, y + gap, z + half], inner);
                    assert!(!two(blocks, size), "{gap} of {size} at {from:?}");
                    let rods = Parts::new().rod(from, half, size);
                    let rods = rods.rod([x, y, z + half], half - gap, half - depth);
                    assert!(!two(rods, size), "{gap} round {size} at {from:?}");
                }
            }
            let rods = Parts::new().rod(from, 50.0, 100.0);
            assert!(two(rods.rod([x, y, z + 50.0], 50.0, 50.0), 100.0));
        }
    }

    /// The kernel covers the notch in a side of the first block with triangles there,
    /// and takes them away again with others that are turned over.
    #[test]
    #[cfg(feature = "joining")]
    fn a_face_with_a_notch_is_told_far_from_the_origin_too() {
        let to = Mat4::translation(1e5, 2e4, -3e4) * Mat4::rotation_z(0.3) * Mat4::rotation_y(0.2);
        let parts = Parts::new()
            .block([15.0, 10.0, 5.0], [20.0, 10.0, 15.0])
            .block([5.0, 15.0, 10.0], [15.0, 10.0, 5.0])
            .moved(&to);
        let made = parts.mesh(10.0, r#"{"fuse": "touching"}"#).unwrap();
        assert_eq!(made.faces, (0..12).map(|k| vec![k]).collect::<Vec<_>>());
    }

    /// The number after the largest one there is.
    #[test]
    fn a_body_that_is_not_there_is_named_as_it_was_asked_for() {
        let said = |selection: &str| two_blocks().mesh(10.0, selection).unwrap_err().message;
        for number in [2, u32::MAX] {
            let what = said(&format!(r#"{{"only": [0, {number}]}}"#));
            assert_eq!(
                what,
                format!("there is no body {number} among 2, counted from 0")
            );
            #[cfg(feature = "joining")]
            {
                let what = said(&format!(r#"{{"fuse": [[1, {number}]]}}"#));
                assert!(what.contains(&number.to_string()), "{what}");
            }
        }
    }

    /// No mesh of the bodies apart, which would look like an answer.
    #[test]
    #[cfg(not(feature = "joining"))]
    fn a_build_that_can_not_join_says_so() {
        for fuse in [r#"{"fuse": "touching"}"#, r#"{"fuse": [[0, 1]]}"#] {
            let said = two_blocks().mesh(10.0, fuse).unwrap_err();
            assert_eq!(said.code, "no-joining");
            assert!(said.message.contains("can not join bodies"));
        }
    }
}
