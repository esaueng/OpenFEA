//! More calls: a STEP file or an exact body of Remus in, a mesh of ten-node
//! tetrahedra out. Behind the feature `mesher`, which the committed `cad.wasm`
//! has. The app calls the first one.
//!
//! The faces of a STEP file have the numbers that `read_step` gives them, and
//! those of a body the place that they have in it. A file with several bodies is
//! refused unless the caller says which of them to mesh, and which to join first
//! ([`Selection`]).

mod bodies;
#[cfg(feature = "joining")]
mod joining;
#[cfg(feature = "joining")]
mod origins;
mod several;

use crate::contents::Contents;
use crate::{decode, is_whole_ball, refusal, shells_of, Refusal};
use openfea_mesher::part::Part;
use openfea_mesher::remus::RemusSolid;
use openfea_mesher::{
    mesh_quadratic_with, FaceSize, MeshError, MeshOptions, Outcome, QuadraticMesh, SizedFace,
    SolidMesh, Unused, WallDefect,
};
use remus_io::arena_io::deserialize_solids;
use remus_io::limits::ImportLimits;
use remus_io::step::read_step_structure_with_limits;
use remus_operations::tessellate::tessellate_solid_grouped_with_tolerance;
use remus_topology::explorer::solid_faces;
use remus_topology::solid::SolidId;
use remus_topology::Topology;
use serde::{Deserialize, Serialize};
use several::{BodyMade, LineMade, WallMade};
use std::collections::HashSet;

pub use several::{
    BodiesMesh, Fuse, Joined, Line, MeshedBody, Selection, Share, Shared, SharedWall, Which,
};

/// A mesh of the only body of a file, in millimetres, or of that of a document, in its unit.
#[derive(Debug)]
pub struct BodyMesh {
    /// Boundary triangles have the face numbers of the call as tags.
    pub mesh: QuadraticMesh,
    /// How many faces the body has, with a triangle or without. Only known of a body that was meshed on its own.
    pub face_count: Option<usize>,
    pub coarsening: Option<Coarsening>,
    pub stretching: Option<Stretching>,
    /// What became of each size asked for on a face, in the same order.
    pub face_sizes: Vec<SizedFace>,
}

/// How much larger the elements were made to stay within the node limit.
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Coarsening {
    pub requested_size: f64,
    pub used_size: f64,
    pub factor: f64,
    /// Nodes that the requested size needs, if that is known.
    pub needed_nodes: Option<usize>,
    pub max_nodes: usize,
}

/// How much longer the elements are along straight pieces of the body than
/// across them, to stay within the node limit.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stretching {
    /// The largest one.
    pub factor: f64,
    /// How much larger than elsewhere they may be across the pieces.
    pub across: f64,
    /// How much stiffer in twist they make a piece than its section is, as a part of that: the most
    /// for any piece. Above 0.05 or so the result in twist is wrong and has to be shown as that.
    pub twist: f64,
    /// How much stiffer they are than the section where its walls bend across the piece, as under
    /// pressure inside or on one wall, as a part of that: the most for any piece and wall. Above
    /// 0.05 or so that has to be shown where something presses on the walls.
    pub walls: f64,
    /// Their length over the width of the widest flat wall of a piece that is at least 20 times as
    /// wide as thick, zero without one: the most for any piece. The load at which thin walls buckle
    /// was 11 to 30% too high at 0.2 to 0.25 and 16 to 72% at 0.4 to 0.6, and 52% at 0.23 in a
    /// section with walls of different thickness, so it has to be shown with a buckling analysis.
    pub panel: f64,
    pub runs: Vec<Run>,
    /// Nodes that the requested size needs without this, if that is known.
    pub needed_nodes: Option<usize>,
    pub max_nodes: usize,
}

/// A straight piece with longer elements, between two points on its axis.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct Run {
    pub from: [f64; 3],
    pub to: [f64; 3],
    /// How much longer they are halfway.
    pub factor: f64,
}

/// Mesh the body of a STEP file.
///
/// # Errors
/// Refuses options that make no sense, a file that `read_step` refuses before it looks at triangles, one
/// that does not hold exactly one body, and a body that the mesher refuses.
pub fn mesh_step(bytes: &[u8], options: &MeshOptions) -> Result<BodyMesh, Refusal> {
    mesh_step_with(bytes, options, &[])
}

/// The same with sizes on single faces, by the numbers that `read_step` gives them.
///
/// # Errors
/// As [`mesh_step`], and for a size that makes no sense.
pub fn mesh_step_with(
    bytes: &[u8],
    options: &MeshOptions,
    sizes: &[FaceSize],
) -> Result<BodyMesh, Refusal> {
    check(options)?;
    let text = decode(bytes);
    let contents = Contents::of(&text);
    contents.check()?;
    let mut topology = Topology::new();
    let read = read_step_structure_with_limits(&text, &mut topology, ImportLimits::default())
        .map_err(|error| refusal("unreadable", error))?;
    let solid = only(&read.solids, "file")?;
    let numbers = face_numbers(&topology, solid, &contents)?;
    let own = own_faces(sizes, numbers.len(), |face, number| numbers[face] == number);
    let every: Vec<FaceSize> = own.concat();
    let mut made = mesh_body(&topology, solid, options, &every)?;
    made.face_sizes = in_numbers(sizes, &own, &made.face_sizes, &made.mesh);
    made.face_count = numbers.last().map(|&last| last as usize + 1);
    renumber(&mut made.mesh, &numbers);
    Ok(made)
}

/// Mesh the body of an arena document (`remus_io::arena_io`), which holds a solid as a program with
/// the same kernel has it, to the last bit. Nothing is converted on the way.
///
/// The document does not say what its unit of length is. The sizes in `options` are taken to be in the
/// same one, and so is the mesh. A face has its place in `solid_faces` as its number.
///
/// # Errors
/// Refuses options that make no sense, bytes that are not such a document, one that does not hold
/// exactly one solid and nothing else, and a body that the mesher refuses.
pub fn mesh_arena(bytes: &[u8], options: &MeshOptions) -> Result<BodyMesh, Refusal> {
    mesh_arena_with(bytes, options, &[])
}

/// The same with sizes on single faces.
///
/// # Errors
/// As [`mesh_arena`], and for a size that makes no sense.
pub fn mesh_arena_with(
    bytes: &[u8],
    options: &MeshOptions,
    sizes: &[FaceSize],
) -> Result<BodyMesh, Refusal> {
    check(options)?;
    let mut topology = Topology::new();
    let solids =
        deserialize_solids(bytes, &mut topology).map_err(|error| refusal("unreadable", error))?;
    mesh_body(&topology, only(&solids, "document")?, options, sizes)
}

/// Mesh several bodies of a STEP file. A solid of the file in several pieces is as
/// many bodies, and all faces are counted over the whole file.
///
/// # Errors
/// As [`mesh_step_with`] for each body, for a selection that the file has no
/// bodies for, and where bodies can not be joined or it is not certain which
/// face of the file a face of joined bodies is on.
pub fn mesh_step_bodies(
    bytes: &[u8],
    options: &MeshOptions,
    sizes: &[FaceSize],
    selection: &Selection,
) -> Result<BodiesMesh, Refusal> {
    check(options)?;
    let text = decode(bytes);
    let contents = Contents::of(&text);
    contents.check()?;
    let mut topology = Topology::new();
    let read = read_step_structure_with_limits(&text, &mut topology, ImportLimits::default())
        .map_err(|error| refusal("unreadable", error))?;
    let balls = contents.has_balls();
    several::mesh_bodies(
        &mut topology,
        &read.solids,
        balls,
        options,
        sizes,
        selection,
    )
}

/// The same for the solids of an arena document.
///
/// # Errors
/// As [`mesh_step_bodies`], and for bytes that are not such a document.
pub fn mesh_arena_bodies(
    bytes: &[u8],
    options: &MeshOptions,
    sizes: &[FaceSize],
    selection: &Selection,
) -> Result<BodiesMesh, Refusal> {
    check(options)?;
    let mut topology = Topology::new();
    let solids =
        deserialize_solids(bytes, &mut topology).map_err(|error| refusal("unreadable", error))?;
    several::mesh_bodies(&mut topology, &solids, false, options, sizes, selection)
}

fn check(options: &MeshOptions) -> Result<(), Refusal> {
    options
        .validate()
        .map_err(|error| refusal("unmeshed", error))
}

fn only(solids: &[SolidId], source: &str) -> Result<SolidId, Refusal> {
    match solids {
        [solid] => Ok(*solid),
        _ => Err(refusal(
            "unsupported",
            format!("the {source} holds {} bodies", solids.len()),
        )),
    }
}

/// Mesh a solid whose faces are numbered by their place in `solid_faces`.
fn mesh_body(
    topology: &Topology,
    solid: SolidId,
    options: &MeshOptions,
    sizes: &[FaceSize],
) -> Result<BodyMesh, Refusal> {
    let part = RemusSolid::new(topology, solid).map_err(|error| refusal("unreadable", error))?;
    let (solid_mesh, mesh) = mesh_quadratic_with(&part, options, sizes).map_err(refused)?;
    Ok(BodyMesh {
        face_count: Some(part.face_count()),
        ..finished(solid_mesh, mesh)
    })
}

impl From<openfea_mesher::Coarsening> for Coarsening {
    fn from(made: openfea_mesher::Coarsening) -> Self {
        Self {
            requested_size: made.requested_size,
            used_size: made.used_size,
            factor: made.factor,
            needed_nodes: made.needed_nodes,
            max_nodes: made.max_nodes,
        }
    }
}

/// Why the mesher has no mesh.
fn refused(error: MeshError) -> Refusal {
    let code = match error {
        MeshError::TooManyNodes { .. } | MeshError::TooManyTriangles { .. } => "too-large",
        MeshError::SeparateLumps { .. } => "unsupported",
        MeshError::Wall(WallDefect::Uneven { .. } | WallDefect::Coarse { .. }) => "unmeshed",
        MeshError::Wall(_) => "unsupported",
        _ => "unmeshed",
    };
    refusal(code, error)
}

fn finished(solid_mesh: SolidMesh<'_>, mesh: QuadraticMesh) -> BodyMesh {
    BodyMesh {
        mesh,
        face_count: None,
        coarsening: solid_mesh.coarsened.map(Coarsening::from),
        stretching: solid_mesh.stretched.map(|made| Stretching {
            factor: made.factor,
            across: made.across,
            twist: made.twist,
            walls: made.walls,
            panel: made.panel,
            runs: made
                .runs
                .iter()
                .map(|run| Run {
                    from: run.ends[0].0,
                    to: run.ends[1].0,
                    factor: run.factor,
                })
                .collect(),
            needed_nodes: made.needed_nodes,
            max_nodes: made.max_nodes,
        }),
        face_sizes: solid_mesh.sized_faces,
    }
}

/// The sizes for those of the `count` faces of the solid that are on the face
/// with the number of each, as both halves of a ball are. A number that no face
/// has stays one that none has.
fn own_faces(
    sizes: &[FaceSize],
    count: usize,
    is_on: impl Fn(usize, u32) -> bool,
) -> Vec<Vec<FaceSize>> {
    let own = |size: &FaceSize| {
        let faces = (0..count).filter(|&face| is_on(face, size.face));
        let own = faces.map(|face| FaceSize {
            face: face as u32,
            ..*size
        });
        let mut own: Vec<FaceSize> = own.collect();
        if own.is_empty() {
            own.push(FaceSize {
                face: u32::MAX,
                ..*size
            });
        }
        own
    };
    sizes.iter().map(own).collect()
}

/// What became of the sizes, from what became of those of [`own_faces`] in
/// `mesh`, whose faces have the numbers of the solid.
fn in_numbers(
    sizes: &[FaceSize],
    own: &[Vec<FaceSize>],
    made: &[SizedFace],
    mesh: &QuadraticMesh,
) -> Vec<SizedFace> {
    let mut made = made.iter();
    let one = |(size, own): (&FaceSize, &Vec<FaceSize>)| {
        let made: Vec<Outcome> = made
            .by_ref()
            .take(own.len())
            .map(|made| made.outcome)
            .collect();
        let is_applied = |outcome: &Outcome| matches!(outcome, Outcome::Applied { .. });
        // On a face that another size asked for as well only the smaller is.
        let mut outcome = *made.iter().find(|made| is_applied(made)).or(made.first())?;
        if let Outcome::Applied {
            mean_edge,
            longest_edge,
            ..
        } = &mut outcome
        {
            if own.len() > 1 {
                let on = own.iter().zip(&made).filter(|(_, made)| is_applied(made));
                let on: Vec<u32> = on.map(|(own, _)| own.face).collect();
                (*mean_edge, *longest_edge) = edges_on(mesh, &on);
            }
        }
        Some(SizedFace {
            face: size.face,
            requested_size: size.size,
            outcome,
        })
    };
    sizes.iter().zip(own).filter_map(one).collect()
}

/// Mean and largest length of the edges on these faces together, between the
/// corners of the elements. One between two of the faces counts once.
fn edges_on(mesh: &QuadraticMesh, faces: &[u32]) -> (f64, f64) {
    let mut seen = HashSet::new();
    let (mut sum, mut longest) = (0.0, 0.0_f64);
    let all = mesh.triangles.iter().zip(&mesh.tags);
    for (t, _) in all.filter(|(_, tag)| faces.contains(tag)) {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            if seen.insert((a.min(b), a.max(b))) {
                let [p, q] = [a, b].map(|v| mesh.positions[v as usize]);
                let length = (q - p).length();
                sum += length;
                longest = longest.max(length);
            }
        }
    }
    (sum / seen.len().max(1) as f64, longest)
}

/// Give the faces of a mesh other numbers.
fn renumber(mesh: &mut QuadraticMesh, numbers: &[u32]) {
    let number = |face: &mut u32| *face = numbers[*face as usize];
    mesh.tags.iter_mut().for_each(number);
    for edge in &mut mesh.straightened {
        edge.faces.iter_mut().for_each(number);
    }
}

/// The number that `read_step` gives each face of a solid in one piece: the
/// place in `solid_faces`, but one number for both halves of a ball.
fn face_numbers(
    topology: &Topology,
    solid: SolidId,
    contents: &Contents,
) -> Result<Vec<u32>, Refusal> {
    let unmeasurable = |error| refusal("unmeasurable", error);
    let faces = solid_faces(topology, solid).map_err(unmeasurable)?;
    if !contents.has_balls() {
        return Ok((0..faces.len() as u32).collect());
    }
    let surfaces = faces
        .iter()
        .map(|&face| topology.face(face).map(|face| face.surface()))
        .collect::<Result<Vec<_>, _>>()
        .map_err(unmeasurable)?;
    // The angle alone makes this fine enough to tell a half ball by its area.
    // Triangles as small as the elements could be far too many.
    let (mesh, offsets) = tessellate_solid_grouped_with_tolerance(topology, solid, 1e9, 0.12)
        .map_err(|error| refusal("untriangulated", error))?;
    let mut numbers = Vec::with_capacity(faces.len());
    let mut next = 0;
    for shell in shells_of(topology, solid).map_err(unmeasurable)? {
        let whole = is_whole_ball(&mesh, &offsets, &surfaces, &shell);
        for _ in shell {
            numbers.push(next);
            next += u32::from(!whole);
        }
        next += u32::from(whole);
    }
    Ok(numbers)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StraightEdge {
    faces: [u32; 2],
    at: [f64; 3],
    by: f64,
    length: f64,
}

/// What became of a size on a face.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FaceSizeMade {
    face: u32,
    requested_size: f64,
    /// The requested one times the factor of the coarsening. None if it was not
    /// applied, and so are the edges on the face then.
    used_size: Option<f64>,
    mean_edge: Option<f64>,
    longest_edge: Option<f64>,
    /// Why it was not applied.
    unused: Option<&'static str>,
}

impl From<&SizedFace> for FaceSizeMade {
    fn from(made: &SizedFace) -> Self {
        let (sizes, unused) = match made.outcome {
            Outcome::Applied {
                used_size,
                mean_edge,
                longest_edge,
            } => (Some([used_size, mean_edge, longest_edge]), None),
            Outcome::Unused(why) => (
                None,
                Some(match why {
                    Unused::NotFiner => "not-finer",
                    Unused::NoSuchFace => "no-such-face",
                    Unused::FinerRule => "finer-rule",
                }),
            ),
        };
        Self {
            face: made.face,
            requested_size: made.requested_size,
            used_size: sizes.map(|s| s[0]),
            mean_edge: sizes.map(|s| s[1]),
            longest_edge: sizes.map(|s| s[2]),
            unused,
        }
    }
}

/// The arrays follow the header one after another: nodes as three `f64`,
/// tetrahedra as ten `u32`, boundary triangles as six, and the face of each.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Header<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    refusal: Option<&'a Refusal>,
    /// Zero, or left out where there is a list of bodies.
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<u32>,
    nodes: usize,
    tets: usize,
    triangles: usize,
    /// How many faces the body has. Each should have a triangle.
    #[serde(skip_serializing_if = "Option::is_none")]
    face_count: Option<usize>,
    /// The worst shape of an element with its curved edges (`curved_sicn`).
    min_sicn: f64,
    coarsening: Option<Coarsening>,
    stretching: Option<Stretching>,
    straightened: Vec<StraightEdge>,
    /// Left out if no sizes on faces were asked for.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    face_sizes: Vec<FaceSizeMade>,
    /// These three only where the caller says which bodies to mesh.
    #[serde(skip_serializing_if = "Option::is_none")]
    bodies: Option<Vec<BodyMade<'a>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    faces: Option<&'a [Vec<u32>]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hidden_faces: Option<&'a [u32]>,
    /// Only where the bodies share nodes.
    #[serde(skip_serializing_if = "Option::is_none")]
    walls: Option<Vec<WallMade<'a>>>,
    /// Only where such bodies touch along a line or at a point.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    lines: Vec<LineMade>,
    /// Only where such bodies overlapped and were joined.
    #[serde(skip_serializing_if = "<[_]>::is_empty")]
    joined: &'a [Joined],
}

impl<'a> Header<'a> {
    fn refused(refusal: &'a Refusal) -> Self {
        Self {
            refusal: Some(refusal),
            body: Some(0),
            ..Self::default()
        }
    }
}

fn words(data: &mut Vec<u8>, all: impl Iterator<Item = u32>) {
    all.for_each(|value| data.extend(value.to_le_bytes()));
}

fn straight_edges(mesh: &QuadraticMesh) -> impl Iterator<Item = StraightEdge> + '_ {
    mesh.straightened.iter().map(|edge| StraightEdge {
        faces: edge.faces,
        at: edge.at.0,
        by: edge.by,
        length: edge.length,
    })
}

fn encode(answer: &Result<BodyMesh, Refusal>) -> Vec<u8> {
    let mut data: Vec<u8> = Vec::new();
    let header = match answer {
        Err(refusal) => Header::refused(refusal),
        Ok(BodyMesh {
            mesh,
            face_count,
            coarsening,
            stretching,
            face_sizes,
        }) => {
            let coordinates = mesh.positions.iter().flat_map(|point| point.0);
            coordinates.for_each(|value| data.extend(value.to_le_bytes()));
            let corners = mesh.tets.iter().flatten();
            let corners = corners.chain(mesh.triangles.iter().flatten());
            words(&mut data, corners.chain(&mesh.tags).copied());
            Header {
                body: Some(0),
                nodes: mesh.positions.len(),
                tets: mesh.tets.len(),
                triangles: mesh.triangles.len(),
                face_count: *face_count,
                min_sicn: mesh.report.min_sicn,
                coarsening: *coarsening,
                stretching: stretching.clone(),
                straightened: straight_edges(mesh).collect(),
                face_sizes: face_sizes.iter().map(FaceSizeMade::from).collect(),
                ..Header::default()
            }
        }
    };
    encoded(&header, data)
}

fn encoded(header: &Header<'_>, data: Vec<u8>) -> Vec<u8> {
    let mut header = serde_json::to_vec(header).unwrap_or_default();
    // The coordinates start at a multiple of eight bytes.
    header.resize((header.len() + 4).next_multiple_of(8) - 4, b' ');
    let mut out = Vec::with_capacity(4 + header.len() + data.len());
    out.extend((header.len() as u32).to_le_bytes());
    out.extend(header);
    out.extend(data);
    out
}

/// The options as they come from JavaScript: zero stands for the default, and
/// for no limit on the nodes. A missing argument comes as NaN and is refused
/// like every other value that makes no sense.
fn options(size: f64, min_size: f64, elements_per_circle: f64, max_nodes: usize) -> MeshOptions {
    let mut options = MeshOptions::new(size);
    if min_size != 0.0 {
        options.min_size = min_size;
    }
    if elements_per_circle != 0.0 {
        options.elements_per_circle = elements_per_circle;
    }
    options.max_nodes = (max_nodes > 0).then_some(max_nodes);
    options
}

/// The options of a call as a document. One that is left out has its default.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Wanted {
    size: f64,
    min_size: Option<f64>,
    elements_per_circle: Option<f64>,
    max_nodes: Option<usize>,
    #[serde(default)]
    face_sizes: Vec<WantedFaceSize>,
    bodies: Option<Selection>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WantedFaceSize {
    face: u32,
    size: f64,
}

/// The options, the sizes on faces and the bodies from such a document.
fn wanted(bytes: &[u8]) -> Result<(MeshOptions, Vec<FaceSize>, Option<Selection>), Refusal> {
    let wanted: Wanted = serde_json::from_slice(bytes)
        .map_err(|error| refusal("unmeshed", format!("the options can not be read: {error}")))?;
    let usual = MeshOptions::new(wanted.size);
    let options = MeshOptions {
        min_size: wanted.min_size.unwrap_or(usual.min_size),
        elements_per_circle: wanted
            .elements_per_circle
            .unwrap_or(usual.elements_per_circle),
        max_nodes: wanted.max_nodes,
        ..usual
    };
    let size = |rule: &WantedFaceSize| FaceSize {
        face: rule.face,
        size: rule.size,
    };
    let sizes = wanted.face_sizes.iter().map(size).collect();
    Ok((options, sizes, wanted.bodies))
}

/// Reads `input`, which is given back, and leaks the encoded answer of `mesh`.
///
/// # Safety
/// `input` must come from `cad_alloc(length)` and hold `length` bytes.
unsafe fn answer(
    input: *mut u8,
    length: usize,
    mesh: impl FnOnce(&[u8]) -> Vec<u8>,
) -> *mut [usize; 2] {
    let bytes = take(input, length);
    let encoded = Box::leak(mesh(&bytes).into_boxed_slice());
    Box::into_raw(Box::new([encoded.as_mut_ptr() as usize, encoded.len()]))
}

/// The bytes in `input`, which is given back.
///
/// # Safety
/// `input` must come from `cad_alloc(length)` and hold `length` bytes.
unsafe fn take(input: *mut u8, length: usize) -> Vec<u8> {
    let bytes = std::slice::from_raw_parts(input, length).to_vec();
    let layout = std::alloc::Layout::from_size_align_unchecked(length.max(1), 8);
    std::alloc::dealloc(input, layout);
    bytes
}

/// Meshes the STEP file in `input`, which came from `cad_alloc(length)` and is
/// given back here. Zero for an option other than `size` means its default,
/// and no limit for `max_nodes`. Returns a block like `cad_read_step`.
///
/// # Safety
/// `input` must come from `cad_alloc(length)` and hold `length` bytes.
#[cfg_attr(feature = "step", no_mangle)]
pub unsafe extern "C" fn cad_mesh_step(
    input: *mut u8,
    length: usize,
    size: f64,
    min_size: f64,
    elements_per_circle: f64,
    max_nodes: usize,
) -> *mut [usize; 2] {
    let options = options(size, min_size, elements_per_circle, max_nodes);
    answer(input, length, |bytes| encode(&mesh_step(bytes, &options)))
}

/// The same for the arena document in `input`, with sizes in its unit.
///
/// # Safety
/// `input` must come from `cad_alloc(length)` and hold `length` bytes.
#[no_mangle]
pub unsafe extern "C" fn cad_mesh_arena(
    input: *mut u8,
    length: usize,
    size: f64,
    min_size: f64,
    elements_per_circle: f64,
    max_nodes: usize,
) -> *mut [usize; 2] {
    let options = options(size, min_size, elements_per_circle, max_nodes);
    answer(input, length, |bytes| encode(&mesh_arena(bytes, &options)))
}

/// As `cad_mesh_step`, with the options as a JSON document in `options`, which
/// is given back as well:
///
/// ```json
/// {
///   "size": 8,
///   "minSize": 1.6,
///   "elementsPerCircle": 12,
///   "maxNodes": 100000,
///   "faceSizes": [{ "face": 4, "size": 1.5 }],
///   "bodies": { "only": [0, 1, 3], "fuse": [[0, 1]], "share": true }
/// }
/// ```
///
/// Only `size` is needed. A name that is not known is refused. With `faceSizes`
/// the header of the answer has a list of the same name that says what became of
/// each.
///
/// Without `bodies` a file with more than one is refused. With it `only` has the
/// bodies to mesh, or all if it is left out, and `fuse` the groups to join
/// first, or `"touching"` for all that touch or overlap. The header of the answer
/// then has `bodies` with what is in it for each mesh, `faces` with the faces of
/// the file for each tag of a triangle, and `hiddenFaces`. The first body that
/// each tetrahedron is in follows the other arrays, as one `u32` each.
///
/// With `share` bodies that touch have the same nodes and triangles there. A list
/// of groups in place of `true` does so within each group, which has to be one piece
/// then, and every other body keeps nodes of its own. The
/// triangles of each such wall follow those on the outside of all bodies, once and
/// seen from the first of the two. `walls` of the header says which they are, and the
/// bodies and faces on both sides. Each of `bodies` then counts all nodes that its
/// elements have and its triangles on the outside.
/// Bodies that touch along a line or at a point and have no wall in common share no
/// nodes there, and `lines` of the header says which and where. With `"overlapping"`
/// for `fuse` bodies that overlap are joined, which `joined` of the header says.
///
/// # Safety
/// `input` must come from `cad_alloc(length)` and hold `length` bytes, and
/// `options` from `cad_alloc(options_length)` and hold as many.
#[cfg_attr(feature = "step", no_mangle)]
pub unsafe extern "C" fn cad_mesh_step_with(
    input: *mut u8,
    length: usize,
    options: *mut u8,
    options_length: usize,
) -> *mut [usize; 2] {
    let options = wanted(&take(options, options_length));
    answer(input, length, |bytes| match options {
        Err(refusal) => encode(&Err(refusal)),
        Ok((options, sizes, None)) => encode(&mesh_step_with(bytes, &options, &sizes)),
        Ok((options, sizes, Some(selection))) => {
            several::encode(&mesh_step_bodies(bytes, &options, &sizes, &selection))
        }
    })
}

/// The same for the arena document in `input`, with sizes in its unit and the
/// faces by their place in the body.
///
/// # Safety
/// As `cad_mesh_step_with`.
#[no_mangle]
pub unsafe extern "C" fn cad_mesh_arena_with(
    input: *mut u8,
    length: usize,
    options: *mut u8,
    options_length: usize,
) -> *mut [usize; 2] {
    let options = wanted(&take(options, options_length));
    answer(input, length, |bytes| match options {
        Err(refusal) => encode(&Err(refusal)),
        Ok((options, sizes, None)) => encode(&mesh_arena_with(bytes, &options, &sizes)),
        // Left out of the file that only meshes single bodies.
        Ok((_, _, Some(_))) if !cfg!(feature = "step") => encode(&Err(refusal(
            "unsupported",
            "this build meshes one body at a time",
        ))),
        Ok((options, sizes, Some(selection))) => {
            several::encode(&mesh_arena_bodies(bytes, &options, &sizes, &selection))
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{read_step, Fineness, Limits};
    use remus_io::arena_io::serialize_solids;
    use remus_operations::boolean::{boolean, BooleanOp};
    use remus_operations::primitives::make_box;

    const BALL: &str = "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#10=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#15),#27);
#12=CARTESIAN_POINT('',(3.,4.,5.));
#13=DIRECTION('',(0.,0.,1.));
#14=DIRECTION('',(1.,0.,0.));
#15=MANIFOLD_SOLID_BREP('',#16);
#16=CLOSED_SHELL('',(#17));
#17=ADVANCED_FACE('',(#18),#22,.T.);
#18=FACE_BOUND('',#19,.T.);
#19=VERTEX_LOOP('',#20);
#20=VERTEX_POINT('',#21);
#21=CARTESIAN_POINT('',(3.,4.,-5.));
#22=SPHERICAL_SURFACE('',#23,10.);
#23=AXIS2_PLACEMENT_3D('',#12,#13,#14);
#27=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#28,#29,#30))REPRESENTATION_CONTEXT('',''));
#28=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#29=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#30=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
ENDSEC;
END-ISO-10303-21;
";

    fn fixture(name: &str) -> Vec<u8> {
        let folder = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../openfea-mesh-intake/fixtures/"
        );
        std::fs::read(format!("{folder}{name}.step")).unwrap()
    }

    /// Area, and centre times area, of each face.
    fn measures(
        faces: usize,
        triangles: impl Iterator<Item = (u32, [[f64; 3]; 3])>,
    ) -> Vec<[f64; 4]> {
        let mut sums = vec![[0.0; 4]; faces];
        for (face, [a, b, c]) in triangles {
            let side = |p: [f64; 3]| [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
            let (u, v) = (side(b), side(c));
            let turned = |i: usize, j: usize| u[i] * v[j] - u[j] * v[i];
            let area = turned(1, 2).hypot(turned(2, 0)).hypot(turned(0, 1)) / 2.0;
            let sum = &mut sums[face as usize];
            sum[3] += area;
            (0..3).for_each(|i| sum[i] += area * (a[i] + b[i] + c[i]) / 3.0);
        }
        sums
    }

    /// A second ball beside the first, or as a hollow in it.
    fn two_balls(hollow: bool) -> String {
        let (solids, body, more, x) = if hollow {
            (
                "(#15)",
                "BREP_WITH_VOIDS('',#16,(#41))",
                "#41=ORIENTED_CLOSED_SHELL('',*,#40,.F.);",
                "3.",
            )
        } else {
            (
                "(#15,#41)",
                "MANIFOLD_SOLID_BREP('',#16)",
                "#41=MANIFOLD_SOLID_BREP('',#40);",
                "33.",
            )
        };
        let more = format!(
            "#40=CLOSED_SHELL('',(#42));
{more}
#42=ADVANCED_FACE('',(#43),#47,.T.);
#43=FACE_BOUND('',#44,.T.);
#44=VERTEX_LOOP('',#45);
#45=VERTEX_POINT('',#46);
#46=CARTESIAN_POINT('',({x},4.,1.));
#47=SPHERICAL_SURFACE('',#48,4.);
#48=AXIS2_PLACEMENT_3D('',#49,#13,#14);
#49=CARTESIAN_POINT('',({x},4.,5.));
ENDSEC;
END-ISO"
        );
        BALL.replace("(#15)", solids)
            .replace("MANIFOLD_SOLID_BREP('',#16)", body)
            .replace("ENDSEC;\nEND-ISO", &more)
    }

    #[test]
    fn files_that_cannot_be_meshed_are_refused_by_name() {
        let refused = |text: &str| {
            let refusal = mesh_step(text.as_bytes(), &MeshOptions::new(5.0)).unwrap_err();
            (refusal.code, refusal.message)
        };
        assert_eq!(
            refused(&two_balls(false)),
            ("unsupported", "the file holds 2 bodies".into())
        );
        // The mesher could mesh this one. The reader refuses it, because it
        // leaves out a body.
        let more = BALL.replace("DATA;", "DATA;\nENDSEC;\nDATA;");
        assert_eq!(
            refused(&more),
            ("unsupported", "the file has several DATA sections".into())
        );
        let wrong = MeshOptions::new(-5.0);
        let refusal = mesh_step(BALL.as_bytes(), &wrong).unwrap_err();
        assert_eq!(refusal.code, "unmeshed");
        let coarse = MeshOptions::new(1e-4);
        let refusal = mesh_step(&fixture("box-with-bore"), &coarse).unwrap_err();
        assert_eq!(refusal.code, "too-large");
    }

    #[test]
    fn straight_edges_get_the_numbers_of_the_reader_too() {
        let mut mesh = mesh_step(BALL.as_bytes(), &MeshOptions::new(5.0))
            .unwrap()
            .mesh;
        mesh.tags = vec![2, 0, 1];
        mesh.straightened = vec![openfea_mesher::quadratic::Straightened {
            node: 0,
            faces: [1, 2],
            at: mesh.positions[0],
            by: 0.5,
            length: 2.0,
        }];
        renumber(&mut mesh, &[4, 5, 7]);
        assert_eq!(mesh.tags, [7, 4, 5]);
        assert_eq!(mesh.straightened[0].faces, [5, 7]);
    }

    #[test]
    fn options_left_out_have_their_defaults_and_wrong_ones_are_refused() {
        let usual = MeshOptions::new(5.0);
        assert_eq!(options(5.0, 0.0, 0.0, 0), usual);
        let given = options(5.0, 0.5, 24.0, 1000);
        assert_eq!(
            (
                given.max_size,
                given.min_size,
                given.elements_per_circle,
                given.max_nodes
            ),
            (5.0, 0.5, 24.0, Some(1000))
        );
        for wrong in [f64::NAN, -1.0, f64::NEG_INFINITY] {
            for made in [
                options(wrong, 0.0, 0.0, 0),
                options(5.0, wrong, 0.0, 0),
                options(5.0, 0.0, wrong, 0),
            ] {
                assert!(made.validate().is_err(), "{made:?}");
            }
        }
    }

    /// Every argument has a place of its own in both calls.
    #[test]
    fn the_calls_take_their_arguments_in_the_order_they_say() {
        type Call = unsafe extern "C" fn(*mut u8, usize, f64, f64, f64, usize) -> *mut [usize; 2];
        let options = MeshOptions {
            min_size: 2.0,
            elements_per_circle: 9.0,
            max_nodes: Some(2_500),
            ..MeshOptions::new(7.0)
        };
        let step = fixture("box-with-bore");
        let arena = document(&step);
        for (call, bytes, made) in [
            (cad_mesh_step as Call, &step, mesh_step(&step, &options)),
            (cad_mesh_arena, &arena, mesh_arena(&arena, &options)),
        ] {
            let call = |size: f64, min_size: f64, circle: f64, max_nodes: usize| unsafe {
                let input = crate::ffi::cad_alloc(bytes.len());
                input.copy_from_nonoverlapping(bytes.as_ptr(), bytes.len());
                let block = call(input, bytes.len(), size, min_size, circle, max_nodes);
                let [at, length] = *Box::from_raw(block);
                let answer = std::slice::from_raw_parts_mut(at as *mut u8, length);
                Box::from_raw(answer).to_vec()
            };
            assert!(made.is_ok());
            let made = encode(&made);
            assert!(made == call(7.0, 2.0, 9.0, 2_500));
            for other in [
                call(8.0, 2.0, 9.0, 2_500),
                call(7.0, 1.0, 9.0, 2_500),
                call(7.0, 2.0, 24.0, 2_500),
                call(7.0, 2.0, 9.0, 600),
            ] {
                assert!(made != other);
            }
        }
    }

    /// Calls with a document for the options.
    fn call_with(
        call: unsafe extern "C" fn(*mut u8, usize, *mut u8, usize) -> *mut [usize; 2],
        bytes: &[u8],
        options: &str,
    ) -> Vec<u8> {
        unsafe {
            let given = |bytes: &[u8]| {
                let input = crate::ffi::cad_alloc(bytes.len());
                input.copy_from_nonoverlapping(bytes.as_ptr(), bytes.len());
                input
            };
            let (input, wanted) = (given(bytes), given(options.as_bytes()));
            let [at, length] = *Box::from_raw(call(input, bytes.len(), wanted, options.len()));
            let answer = std::slice::from_raw_parts_mut(at as *mut u8, length);
            Box::from_raw(answer).to_vec()
        }
    }

    fn header(answer: &[u8]) -> serde_json::Value {
        let end = 4 + u32::from_le_bytes(answer[..4].try_into().unwrap()) as usize;
        serde_json::from_slice(&answer[4..end]).unwrap()
    }

    #[test]
    fn a_document_of_options_says_what_the_arguments_do() {
        let options = MeshOptions {
            min_size: 2.0,
            elements_per_circle: 9.0,
            max_nodes: Some(2_500),
            ..MeshOptions::new(7.0)
        };
        let text = r#"{"size":7,"minSize":2,"elementsPerCircle":9,"maxNodes":2500}"#;
        let step = fixture("box-with-bore");
        let arena = document(&step);
        assert!(call_with(cad_mesh_step_with, &step, text) == encode(&mesh_step(&step, &options)));
        assert!(
            call_with(cad_mesh_arena_with, &arena, text) == encode(&mesh_arena(&arena, &options))
        );
        let usual = encode(&mesh_step(&step, &MeshOptions::new(7.0)));
        assert!(call_with(cad_mesh_step_with, &step, r#"{"size":7}"#) == usual);
        for wrong in [
            "",
            "{}",
            r#"{"size":-7}"#,
            r#"{"size":7,"bodies":[0]}"#,
            r#"{"size":7,"faceSizes":[{"face":-1,"size":1}]}"#,
            r#"{"size":7,"faceSizes":[{"face":1,"size":0}]}"#,
        ] {
            let header = header(&call_with(cad_mesh_step_with, &step, wrong));
            assert_eq!(header["refusal"]["code"], "unmeshed", "{wrong}");
        }
    }

    #[test]
    fn the_answer_says_what_became_of_each_size_on_a_face() {
        let text = r#"{"size":7,"faceSizes":[
            {"face":0,"size":2},{"face":1,"size":8},{"face":70,"size":1},{"face":0,"size":3}]}"#;
        let header = header(&call_with(
            cad_mesh_step_with,
            &fixture("box-with-bore"),
            text,
        ));
        let [used, coarse, stray, second] = &header["faceSizes"].as_array().unwrap()[..] else {
            panic!("four")
        };
        assert_eq!(
            (&used["face"], &used["requestedSize"], &used["usedSize"]),
            (&0.into(), &2.0.into(), &2.0.into())
        );
        let mean = used["meanEdge"].as_f64().unwrap();
        assert!(mean > 1.6 && mean < 2.2, "{mean}");
        assert!(used["longestEdge"].as_f64().unwrap() < 3.0);
        assert!(used["unused"].is_null());
        for (one, why) in [
            (coarse, "not-finer"),
            (stray, "no-such-face"),
            (second, "finer-rule"),
        ] {
            assert_eq!(one["unused"], why);
            assert!(one["usedSize"].is_null() && one["meanEdge"].is_null());
        }
    }

    /// The kernel holds a ball as two halves. The reader shows it as one face, and
    /// a size for that is one for both.
    #[test]
    fn a_size_on_a_ball_holds_all_around_it() {
        let ball = two_balls(true);
        let rule = FaceSize { face: 1, size: 1.0 };
        let made = mesh_step_with(ball.as_bytes(), &MeshOptions::new(4.0), &[rule]).unwrap();
        let [one] = made.face_sizes[..] else {
            panic!("one size")
        };
        assert_eq!((one.face, one.requested_size), (1, 1.0));
        assert!(matches!(one.outcome, Outcome::Applied { .. }));
        let mesh = &made.mesh;
        let mut halves = [(0.0, 0.0); 2];
        for (t, _) in mesh.triangles.iter().zip(&mesh.tags).filter(|t| *t.1 == 1) {
            let [a, b, c] = [t[0], t[1], t[2]].map(|v| mesh.positions[v as usize]);
            let half = &mut halves[usize::from(a.0[2] + b.0[2] + c.0[2] > 15.0)];
            half.0 += (b - a).length();
            half.1 += 1.0;
        }
        for (sum, count) in halves {
            assert!((0.8..=1.15).contains(&(sum / count)), "{}", sum / count);
        }
    }

    /// Every edge of such a face counts once, also where its two halves meet.
    #[test]
    fn the_edges_of_a_ball_are_measured_once_each() {
        let rule = FaceSize { face: 0, size: 2.0 };
        let made = mesh_step_with(BALL.as_bytes(), &MeshOptions::new(4.0), &[rule]).unwrap();
        let mesh = &made.mesh;
        let sides = mesh
            .triangles
            .iter()
            .flat_map(|t| [(0, 1), (1, 2), (2, 0)].map(|(i, j)| (t[i].min(t[j]), t[i].max(t[j]))));
        let sides: std::collections::BTreeSet<_> = sides.collect();
        let length = |(a, b): &(u32, u32)| {
            (mesh.positions[*b as usize] - mesh.positions[*a as usize]).length()
        };
        let mean = sides.iter().map(length).sum::<f64>() / sides.len() as f64;
        let longest = sides.iter().map(length).fold(0.0, f64::max);
        let Outcome::Applied {
            mean_edge,
            longest_edge,
            ..
        } = made.face_sizes[0].outcome
        else {
            panic!("applied")
        };
        assert!((mean_edge / mean - 1.0).abs() < 1e-12, "{mean_edge} {mean}");
        assert_eq!(longest_edge, longest);
    }

    /// The bodies of a STEP file as an arena document.
    fn document(step: &[u8]) -> Vec<u8> {
        let mut topology = Topology::new();
        let text = decode(step);
        let limits = ImportLimits::default();
        let read = read_step_structure_with_limits(&text, &mut topology, limits).unwrap();
        serialize_solids(&topology, &read.solids).unwrap()
    }

    /// A body comes out of a document as it went in, so its mesh is the same to
    /// the last bit, and so are its faces.
    #[test]
    fn a_document_gives_the_mesh_of_the_body_in_it() {
        for name in ["box-with-bore", "filleted-block", "l-bracket-gusset"] {
            let step = fixture(name);
            let options = MeshOptions::new(6.0);
            let ours = mesh_arena(&document(&step), &options).unwrap();
            let theirs = mesh_step(&step, &options).unwrap();
            assert_eq!(ours.mesh, theirs.mesh, "{name}");
        }
    }

    /// The document has no unit. Whatever it is, sizes are in it, and so is the mesh.
    #[test]
    fn a_document_is_meshed_in_its_own_unit() {
        let mesh = |unit: f64| {
            let mut topology = Topology::new();
            let part = |topology: &mut Topology, [x, y, z]: [f64; 3]| {
                make_box(topology, x * unit, y * unit, z * unit).unwrap()
            };
            let solid = part(&mut topology, [40.0, 30.0, 6.0]);
            let slot = part(&mut topology, [10.0, 50.0, 3.0]);
            let solid = boolean(&mut topology, BooleanOp::Cut, solid, slot).unwrap();
            let document = serialize_solids(&topology, &[solid]).unwrap();
            let faces = solid_faces(&topology, solid).unwrap().len();
            let made = mesh_arena(&document, &MeshOptions::new(5.0 * unit)).unwrap();
            assert_eq!(made.mesh.tags.iter().max(), Some(&(faces as u32 - 1)));
            made.mesh
        };
        let volume = 40.0 * 30.0 * 6.0 - 10.0 * 30.0 * 3.0;
        for unit in [1.0, 0.1, 1e-3, 1.0 / 25.4] {
            let made = mesh(unit);
            let off = made.report.volume / (volume * unit.powi(3)) - 1.0;
            assert!(off.abs() < 1e-9, "{unit}: {off}");
            assert!(made.tets.len() > 200 && made.tets.len() < 2_000);
        }
    }

    #[test]
    fn documents_that_cannot_be_meshed_are_refused_by_name() {
        let options = MeshOptions::new(5.0);
        let refused = |bytes: &[u8]| mesh_arena(bytes, &options).unwrap_err();
        let two = refused(&document(two_balls(false).as_bytes()));
        assert_eq!(
            (two.code, &*two.message),
            ("unsupported", "the document holds 2 bodies")
        );
        let whole = document(&fixture("box-with-bore"));
        for bytes in [&b""[..], b"{}", &whole[..whole.len() / 2], BALL.as_bytes()] {
            assert_eq!(refused(bytes).code, "unreadable");
        }
        let refused = |options: &MeshOptions| mesh_arena(&whole, options).unwrap_err().code;
        assert_eq!(refused(&MeshOptions::new(-5.0)), "unmeshed");
        assert_eq!(refused(&MeshOptions::new(1e-4)), "too-large");
    }

    /// Reads an answer the way JavaScript does.
    #[test]
    fn an_answer_holds_the_mesh_in_the_order_it_says() {
        let options = MeshOptions {
            max_nodes: Some(2_000),
            ..MeshOptions::new(3.0)
        };
        let made = mesh_step(&fixture("box-with-bore"), &options);
        let answer = encode(&made);
        let BodyMesh { mut mesh, .. } = made.unwrap();
        let word = |at: usize| u32::from_le_bytes(answer[at..at + 4].try_into().unwrap());
        let start = 4 + word(0) as usize;
        assert_eq!(start % 8, 0);
        let header: serde_json::Value = serde_json::from_slice(&answer[4..start]).unwrap();
        let count = |name: &str| header[name].as_u64().unwrap() as usize;
        let (nodes, tets, triangles) = (count("nodes"), count("tets"), count("triangles"));
        assert_eq!(
            [nodes, tets, triangles],
            [mesh.positions.len(), mesh.tets.len(), mesh.triangles.len()]
        );
        assert!(header.get("refusal").is_none());
        assert_eq!(header["body"], 0);
        assert_eq!(header["minSicn"], mesh.report.min_sicn);
        assert_eq!(header["faceCount"], 7);
        assert_eq!(header["coarsening"]["maxNodes"], 2_000);
        assert!(header["stretching"].is_null());
        let corners = start + 24 * nodes;
        let rims = corners + 40 * tets;
        let tags = rims + 24 * triangles;
        assert_eq!(answer.len(), tags + 4 * triangles);
        for (i, point) in mesh.positions.iter().enumerate() {
            for k in 0..3 {
                let at = start + 24 * i + 8 * k;
                let value = f64::from_le_bytes(answer[at..at + 8].try_into().unwrap());
                assert_eq!(value.to_bits(), point.0[k].to_bits());
            }
        }
        let words = |at: usize, values: Vec<u32>| {
            for (i, value) in values.into_iter().enumerate() {
                assert_eq!(word(at + 4 * i), value);
            }
        };
        words(corners, mesh.tets.concat());
        words(rims, mesh.triangles.concat());
        words(tags, mesh.tags.clone());

        mesh.straightened = vec![openfea_mesher::quadratic::Straightened {
            node: 0,
            faces: [5, 6],
            at: mesh.positions[0],
            by: 0.5,
            length: 2.0,
        }];
        let first = mesh.positions[0].0;
        let answer = encode(&Ok(BodyMesh {
            mesh,
            face_count: None,
            coarsening: None,
            stretching: Some(Stretching {
                factor: 2.5,
                across: 1.25,
                twist: 0.02,
                walls: 0.03,
                panel: 0.4,
                runs: vec![Run {
                    from: [0.0; 3],
                    to: [0.0, 0.0, 9.0],
                    factor: 2.5,
                }],
                needed_nodes: None,
                max_nodes: 7,
            }),
            face_sizes: Vec::new(),
        }));
        let start = 4 + u32::from_le_bytes(answer[..4].try_into().unwrap()) as usize;
        let header: serde_json::Value = serde_json::from_slice(&answer[4..start]).unwrap();
        assert!(header["coarsening"].is_null());
        assert_eq!(
            header["stretching"],
            serde_json::json!({
                "factor": 2.5,
                "across": 1.25,
                "twist": 0.02,
                "walls": 0.03,
                "panel": 0.4,
                "runs": [{ "from": [0.0, 0.0, 0.0], "to": [0.0, 0.0, 9.0], "factor": 2.5 }],
                "neededNodes": null,
                "maxNodes": 7
            })
        );
        assert_eq!(
            header["straightened"],
            serde_json::json!([{ "faces": [5, 6], "at": first, "by": 0.5, "length": 2.0 }])
        );

        assert!(header.get("faceSizes").is_none());
        assert!(header.get("faceCount").is_none());

        let answer = encode(&Err(refusal("unmeshed", "why")));
        let header: serde_json::Value = serde_json::from_slice(&answer[4..]).unwrap();
        assert_eq!(header["refusal"]["code"], "unmeshed");
        assert_eq!(header["nodes"], 0);
    }

    /// The engine package reads the number of the face in these words.
    #[test]
    fn a_face_without_triangles_is_named() {
        let defect = openfea_mesher::SurfaceDefect::EmptyFace { face: 3 };
        let refusal = refused(MeshError::BadSurface(defect));
        assert_eq!(refusal.code, "unmeshed");
        assert!(refusal.message.ends_with("face 3 has no triangles"));
    }

    /// The faces of the mesh are the faces of the view under the same numbers.
    #[test]
    fn faces_have_the_numbers_of_the_reader() {
        let limits = Limits {
            bodies: 10,
            faces: 1_000,
            vertices: 1_000_000,
            triangles: 1_000_000,
        };
        for (name, bytes, size, count) in [
            ("ball", BALL.as_bytes().to_vec(), 3.0, 1),
            ("hollow ball", two_balls(true).into_bytes(), 3.0, 2),
            ("box-with-bore", fixture("box-with-bore"), 5.0, 7),
            ("l-bracket-gusset", fixture("l-bracket-gusset"), 5.0, 11),
            ("multi-hole-plate", fixture("multi-hole-plate"), 5.0, 11),
        ] {
            let fineness = Fineness {
                chord_ratio: 1e-4,
                angle: 0.12,
            };
            let bodies = read_step(&bytes, fineness, limits).unwrap();
            let [body] = &bodies[..] else {
                panic!("{name}: one body")
            };
            let faces = body.face_offsets.len() - 1;
            let shown = measures(
                faces,
                (0..faces).flat_map(|face| {
                    body.indices
                        [body.face_offsets[face] as usize..body.face_offsets[face + 1] as usize]
                        .chunks_exact(3)
                        .map(move |triangle| {
                            let corner = |k: usize| {
                                let at = 3 * triangle[k] as usize;
                                [0, 1, 2].map(|i| f64::from(body.positions[at + i]))
                            };
                            (face as u32, [corner(0), corner(1), corner(2)])
                        })
                }),
            );
            let made = mesh_step(&bytes, &MeshOptions::new(size)).unwrap().mesh;
            let meshed = measures(
                faces,
                made.triangles.iter().zip(&made.tags).flat_map(|(t, &tag)| {
                    let at = |k: usize| made.positions[t[k] as usize].0;
                    [[0, 3, 5], [3, 1, 4], [5, 4, 2], [3, 4, 5]].map(|c| (tag, c.map(at)))
                }),
            );
            assert_eq!(faces, count, "{name}");
            for (face, (a, b)) in shown.iter().zip(&meshed).enumerate() {
                assert!(
                    (a[3] / b[3] - 1.0).abs() < 0.02,
                    "{name}, face {face}: {a:?} {b:?}"
                );
                let apart = (0..3)
                    .map(|i| (a[i] / a[3] - b[i] / b[3]).powi(2))
                    .sum::<f64>()
                    .sqrt();
                assert!(apart < 0.01 * a[3].sqrt(), "{name}, face {face}: {apart}");
            }
        }
    }

    /// Whether a file holds a ball is found out without a triangulation as
    /// fine as the elements, which the kernel refuses for these sizes.
    #[test]
    fn a_ball_is_no_work_for_the_kernel_at_any_size() {
        for text in [BALL.to_owned(), two_balls(true)] {
            for size in [1e-3, 1e-5, 1e-9] {
                let refused = mesh_step(text.as_bytes(), &MeshOptions::new(size)).unwrap_err();
                assert_eq!(refused.code, "too-large", "{size}: {}", refused.message);
            }
            let limited = MeshOptions {
                max_nodes: Some(5_000),
                ..MeshOptions::new(1e-5)
            };
            let made = mesh_step(text.as_bytes(), &limited).unwrap().mesh;
            let balls = if text == BALL { 1 } else { 2 };
            assert_eq!(made.tags.iter().max(), Some(&(balls - 1)));
        }
    }

    #[test]
    fn a_node_limit_is_kept_and_told() {
        let limited = MeshOptions {
            max_nodes: Some(2_000),
            ..MeshOptions::new(3.0)
        };
        let made = mesh_step(&fixture("box-with-bore"), &limited).unwrap();
        let coarsening = made.coarsening.unwrap();
        assert!(made.mesh.positions.len() <= 2_000 && coarsening.factor > 1.0);
        let refused = mesh_step(b"ISO-10303-21;", &limited).unwrap_err();
        assert_eq!(refused.code, "unreadable");
    }

    /// Each ball of the file has one face, which the kernel cuts in two.
    #[test]
    fn two_balls_are_two_bodies_with_a_face_each() {
        let file = two_balls(false);
        let options = MeshOptions::new(4.0);
        let made = mesh_step_bodies(file.as_bytes(), &options, &[], &Selection::default()).unwrap();
        assert_eq!(made.faces, [[0], [1]]);
        for (k, body) in made.bodies.iter().enumerate() {
            assert_eq!(body.bodies, [k as u32]);
            assert!(body.mesh.mesh.tags.iter().all(|tag| *tag == k as u32));
        }
        // Without a selection it is refused as before.
        let refusal = mesh_step(file.as_bytes(), &options).unwrap_err();
        assert_eq!(refusal.code, "unsupported");
    }
}
