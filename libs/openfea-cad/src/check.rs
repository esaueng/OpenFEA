//! Whether a STEP file holds closed solids, and its triangles if asked for.
//!
//! Remus counts and measures. This module says which of its answers are about
//! the part, and takes them only where the rest of this crate agrees
//! (`stated.rs`). Everything else is refused with a reason.

use crate::contents::Contents;
use crate::stated::{agrees, is_known};
use crate::{decode, refusal, Limits, Refusal};
use remus_io::step::{
    check_step_solids, StepCheckOptions, StepFaceTriangles, StepImportDiagnostic, StepSolidCheck,
    StepSolidOutcome, StepUnreadable,
};
use serde::Serialize;

/// Counts are of the whole file, with every placement of a part.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub solids: usize,
    pub faces: usize,
    pub loose_faces: usize,
    pub open_edges: usize,
    /// Faces of which the file does not hold all, and which are in no other count.
    pub unread_faces: usize,
    pub has_solid_without_volume: bool,
    /// Solids whose faces all point inwards. The triangles are turned round.
    pub inside_out_solids: usize,
    /// Solids of which some faces point inwards and others outwards, so that
    /// nobody knows what they enclose. No other fault is looked for then.
    pub mixed_solids: usize,
    #[serde(skip)]
    pub pictures: Vec<Picture>,
}

/// The triangles of a body. A point on an edge exists once per face.
#[derive(Debug, Default)]
pub struct Picture {
    pub positions: Vec<f32>,
    pub indices: Vec<u32>,
    /// Start of each face's triangles in `indices`, and the end of the last.
    pub face_offsets: Vec<u32>,
}

/// Say what a STEP file holds. With `limits`, also show it.
///
/// # Errors
/// Refuses a file of which this reader can not tell what it holds, and one of
/// which the check and the reader say different things.
pub fn check_step(bytes: &[u8], limits: Option<&Limits>) -> Result<Check, Refusal> {
    let options = StepCheckOptions::default().with_triangles(limits.is_some());
    let found = check_step_solids(bytes, &options);
    match &found.outcome {
        StepSolidOutcome::Unreadable(StepUnreadable::NoFaces) => return Ok(Check::default()),
        StepSolidOutcome::Unreadable(reason) => return Err(unreadable(reason)),
        // The fault can be this kernel's.
        StepSolidOutcome::FacesNotTriangulated => {
            let faces = &found.untriangulated_faces;
            return Err(refusal(
                "untriangulated",
                format!("{} faces, the first is #{}", faces.len(), faces[0]),
            ));
        }
        StepSolidOutcome::SolidVolumeUndecided => {
            return Err(refusal(
                "unmeasurable",
                "whether a solid has a volume can not be told",
            ));
        }
        StepSolidOutcome::FaceSidesUndecided if contradict(&found) == 0 => {
            return Err(refusal(
                "mixed-sides",
                "on which side of its faces a solid has its material can not be told",
            ));
        }
        StepSolidOutcome::FaceSidesUndecided
        | StepSolidOutcome::NoSolid
        | StepSolidOutcome::SolidWithoutVolume
        | StepSolidOutcome::LooseFaces
        | StepSolidOutcome::ClosedSolids => {}
        // The enum may grow with the kernel.
        other => return Err(refusal("unsupported", format!("{other:?}"))),
    }
    is_exact(bytes)?;
    // They may stand in the wrong place, or be missing where they stand twice.
    if found.unplaced_bodies > 0 {
        return Err(refusal(
            "unsupported",
            format!(
                "the file does not say where {} of its bodies belong",
                found.unplaced_bodies
            ),
        ));
    }
    is_known(&decode(bytes))?;
    let closed = found.outcome == StepSolidOutcome::ClosedSolids;
    let inside_out = found.turned_solids > 0;
    agrees(bytes, closed, inside_out, found.faces, &found.diagnostics)?;
    Ok(Check {
        solids: found.solids.len(),
        faces: found.faces,
        loose_faces: found.loose_faces,
        open_edges: found.open_edges,
        unread_faces: found.unread_faces.len(),
        has_solid_without_volume: found
            .solids
            .iter()
            .any(|solid| solid.has_volume == Some(false)),
        inside_out_solids: found.turned_solids,
        mixed_solids: contradict(&found),
        pictures: match limits {
            Some(limits) => pictures(&found, limits)?,
            None => Vec::new(),
        },
    })
}

/// Solids whose faces are known to contradict each other, each counted once
/// however often the file places it.
fn contradict(found: &StepSolidCheck) -> usize {
    let is_one = |notice: &&StepImportDiagnostic| {
        matches!(
            notice,
            StepImportDiagnostic::SolidSidesUndecided {
                contradict: true,
                ..
            }
        )
    };
    found.diagnostics.iter().filter(is_one).count()
}

/// Why Remus does not say what is in a file.
pub(crate) fn unreadable(reason: &StepUnreadable) -> Refusal {
    match reason {
        StepUnreadable::Damaged { reason } => refusal("damaged", reason),
        StepUnreadable::Contradictory { reason } => refusal("unreadable", reason),
        StepUnreadable::Unsupported { reason } => refusal("unsupported", reason),
        StepUnreadable::LimitExceeded { reason } => refusal("too-large", reason),
        // The enum may grow with the kernel.
        other => refusal("unsupported", format!("{other:?}")),
    }
}

/// Refuse a file without a body of exact faces, which Remus takes as well.
pub(crate) fn is_exact(bytes: &[u8]) -> Result<(), Refusal> {
    if Contents::of(&decode(bytes)).lists_exact_body() {
        return Ok(());
    }
    Err(refusal(
        "unsupported",
        "the file lists no body with exact faces",
    ))
}

/// One picture per solid in the order of the file, then one of all loose faces.
fn pictures(found: &StepSolidCheck, limits: &Limits) -> Result<Vec<Picture>, Refusal> {
    let faces = &found.triangles;
    let vertices: usize = faces.iter().map(|face| face.mesh.positions.len()).sum();
    let triangles: usize = faces.iter().map(|face| face.mesh.indices.len() / 3).sum();
    if faces.len() > limits.faces || vertices > limits.vertices || triangles > limits.triangles {
        return Err(refusal(
            "too-large",
            format!("{} faces and {triangles} triangles", faces.len()),
        ));
    }
    let (solid, loose): (Vec<_>, Vec<_>) = faces.iter().partition(|face| face.in_solid);
    let mut bodies: Vec<Vec<&StepFaceTriangles>> = solid
        .chunk_by(|left, right| left.body == right.body)
        .map(<[_]>::to_vec)
        .collect();
    if !loose.is_empty() {
        bodies.push(loose);
    }
    if bodies.len() > limits.bodies {
        return Err(refusal("too-large", format!("{} bodies", bodies.len())));
    }
    Ok(bodies.iter().map(|faces| picture(faces)).collect())
}

fn picture(faces: &[&StepFaceTriangles]) -> Picture {
    let mut picture = Picture {
        face_offsets: vec![0],
        ..Picture::default()
    };
    for face in faces {
        let first = (picture.positions.len() / 3) as u32;
        let points = face.mesh.positions.iter();
        picture.positions.extend(
            points.flat_map(|point| [point.x() as f32, point.y() as f32, point.z() as f32]),
        );
        let corners = face.mesh.indices.iter();
        picture.indices.extend(corners.map(|corner| first + corner));
        picture.face_offsets.push(picture.indices.len() as u32);
    }
    picture
}

impl Picture {
    fn sizes(&self) -> [usize; 3] {
        [
            self.positions.len(),
            self.indices.len(),
            self.face_offsets.len(),
        ]
    }
}

#[derive(Serialize)]
struct Header<'a> {
    #[serde(flatten)]
    check: &'a Check,
    /// For each picture, how many positions, indices and face offsets it has.
    pictures: Vec<[usize; 3]>,
}

/// The file in `input`, which came from `cad_alloc(length)` and is given back.
///
/// # Safety
/// `input` must come from `cad_alloc(length)` and hold `length` bytes.
pub(crate) unsafe fn taken(input: *mut u8, length: usize) -> Vec<u8> {
    let bytes = std::slice::from_raw_parts(input, length).to_vec();
    let layout = std::alloc::Layout::from_size_align_unchecked(length.max(1), 8);
    std::alloc::dealloc(input, layout);
    bytes
}

/// A block for `cad_free` with a header as in `ffi.rs`, and `data` after it.
pub(crate) fn answer_with(header: &impl Serialize, data: &[u8]) -> *mut [usize; 2] {
    let mut header = serde_json::to_vec(header).unwrap_or_default();
    header.resize(header.len().next_multiple_of(4), b' ');
    let mut out = (header.len() as u32).to_le_bytes().to_vec();
    out.extend(header);
    out.extend(data);
    let out = Box::leak(out.into_boxed_slice());
    Box::into_raw(Box::new([out.as_mut_ptr() as usize, out.len()]))
}

/// The arrays of the pictures one after another.
fn arrays(pictures: &[Picture]) -> Vec<u8> {
    let mut out = Vec::new();
    for picture in pictures {
        let floats = picture.positions.iter();
        out.extend(floats.flat_map(|value| value.to_le_bytes()));
        let words = picture.indices.iter().chain(&picture.face_offsets);
        out.extend(words.flat_map(|value| value.to_le_bytes()));
    }
    out
}

/// Checks the STEP file in `input`, which came from `cad_alloc(length)` and is
/// given back here. The limits are for its triangles, and all zero for none.
/// Returns a block like `cad_read_step`.
///
/// # Safety
/// `input` must come from `cad_alloc(length)` and hold `length` bytes.
#[no_mangle]
pub unsafe extern "C" fn cad_check_step(
    input: *mut u8,
    length: usize,
    bodies: usize,
    faces: usize,
    vertices: usize,
    triangles: usize,
) -> *mut [usize; 2] {
    let limits = Limits {
        bodies,
        faces,
        vertices,
        triangles,
    };
    match check_step(&taken(input, length), (bodies > 0).then_some(&limits)) {
        Ok(check) => {
            let sizes = check.pictures.iter().map(Picture::sizes).collect();
            let header = Header {
                check: &check,
                pictures: sizes,
            };
            answer_with(&header, &arrays(&check.pictures))
        }
        Err(refusal) => answer_with(&serde_json::json!({ "refusal": refusal }), &[]),
    }
}
