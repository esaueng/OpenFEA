//! Closes the gaps of a STEP part, and writes it as an exact STEP file.
//!
//! Remus joins and covers the faces. Whether the part is still the same one is
//! for the app to say, with the limits it has for every repair, so this module
//! hands over the measures of before and after and sets no limit of its own.

use crate::check::{answer_with, check_step, is_exact, taken, unreadable};
use crate::stated::is_known;
use crate::{decode, refusal, Refusal};
use remus_io::step::{
    repair_step_solids, StepRepairDoubt, StepRepairOptions, StepRepairRefusal, StepShapeCounts,
    StepUnreadable,
};
use serde::Serialize;

/// The gaps that may be covered, as in the app's other repair.
const MOST_OPENINGS: usize = 16;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Measures {
    pub solids: usize,
    pub faces: usize,
    pub loose_faces: usize,
    pub open_edges: usize,
    pub has_solid_without_volume: bool,
    /// Cubic millimetres. None when there is no solid.
    pub volume: Option<f64>,
    /// Of the box around everything, in millimetres.
    pub diagonal: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repair {
    pub tolerance: f64,
    /// New faces over openings.
    pub caps: usize,
    /// Why the result may not be the part that was meant.
    pub doubts: Vec<&'static str>,
    pub before: Measures,
    pub after: Measures,
    /// Empty when the part could not be closed. `after` then says what is left.
    #[serde(skip)]
    pub step: String,
}

/// Close the gaps of the part in a STEP file.
///
/// # Errors
/// Refuses a file that this kernel can not read or a part that it can not
/// close, although another may.
pub fn repair_step(bytes: &[u8]) -> Result<Repair, Refusal> {
    // First, as an attempt can take seconds.
    is_known(&decode(bytes))?;
    let options = StepRepairOptions::default()
        .with_max_openings(MOST_OPENINGS)
        .with_max_changes(f64::MAX, f64::MAX);
    let error = match repair_step_solids(bytes, &options) {
        Ok(repaired) => {
            is_exact(bytes)?;
            let report = &repaired.report;
            // The check refuses these as well (`stated.rs`).
            let is_wrong = |doubt: &&StepRepairDoubt| {
                matches!(
                    doubt,
                    StepRepairDoubt::ReorderedLoops | StepRepairDoubt::EdgesOffFaces
                )
            };
            if let Some(doubt) = report.doubts().iter().find(is_wrong) {
                return Err(refusal("unsupported", format!("{doubt:?}")));
            }
            // The new file is closed only if the check says so as well.
            let check = check_step(repaired.step.as_bytes(), None)?;
            if check.solids != report.after.solids
                || check.loose_faces + check.unread_faces > 0
                || check.has_solid_without_volume
                || check.inside_out_solids + check.mixed_solids > 0
            {
                return Err(refusal("unsupported", "the repaired file is not closed"));
            }
            return Ok(Repair {
                tolerance: report.tolerance_mm,
                caps: report.new_faces,
                doubts: report.doubts().iter().map(word_for).collect(),
                before: measures(&report.before),
                after: measures(&report.after),
                step: repaired.step,
            });
        }
        Err(error) => error,
    };
    let (Some(before), Some(tolerance)) = (error.before, error.tolerance_mm) else {
        return Err(match &error.refusal {
            StepRepairRefusal::Unreadable(StepUnreadable::NoFaces) => {
                refusal("unreadable", "the file has no faces")
            }
            StepRepairRefusal::Unreadable(reason) => unreadable(reason),
            other => refusal("unsupported", other.to_string()),
        });
    };
    is_exact(bytes)?;
    let mut after = measures(&before);
    match error.refusal {
        // These are about the part.
        StepRepairRefusal::NoSolid { open_edges }
        | StepRepairRefusal::LooseFaces { open_edges, .. }
            if before.solids == 0 =>
        {
            after.solids = 0;
            after.open_edges = open_edges;
        }
        StepRepairRefusal::TooManyOpenings { .. } => after.solids = 0,
        StepRepairRefusal::NoVolume => {
            after.solids = after.solids.max(1);
            after.loose_faces = 0;
            after.has_solid_without_volume = true;
        }
        // The fault can be this kernel's. Faces beside a solid are left over even
        // if they are copies of its own, which another repair may drop.
        other => return Err(refusal("unsupported", other.to_string())),
    }
    Ok(Repair {
        tolerance,
        caps: 0,
        doubts: Vec::new(),
        before: measures(&before),
        after,
        step: String::new(),
    })
}

/// The app says each of these in a sentence.
fn word_for(doubt: &StepRepairDoubt) -> &'static str {
    match doubt {
        StepRepairDoubt::SeveralNewFaces => "several-new-faces",
        StepRepairDoubt::CurvedFace => "curved-face",
        StepRepairDoubt::SeparatePieces => "separate-pieces",
        StepRepairDoubt::SeveralSolids => "several-solids",
        StepRepairDoubt::UnreadFaces => "unread-faces",
        StepRepairDoubt::UnplacedBodies => "unplaced-bodies",
        StepRepairDoubt::TurnedSolids => "turned-solids",
        StepRepairDoubt::TurnedFaces => "turned-faces",
        // The enum may grow with the kernel.
        _ => "other",
    }
}

fn measures(counts: &StepShapeCounts) -> Measures {
    Measures {
        solids: counts.solids,
        faces: counts.faces,
        loose_faces: counts.loose_faces,
        open_edges: counts.open_edges,
        has_solid_without_volume: false,
        volume: (counts.solids > 0).then_some(counts.volume_mm3),
        diagonal: counts.diagonal_mm,
    }
}

/// Repairs the STEP file in `input`, which came from `cad_alloc(length)` and is
/// given back here. Returns a block like `cad_read_step`: after the header
/// comes the repaired file.
///
/// # Safety
/// `input` must come from `cad_alloc(length)` and hold `length` bytes.
#[no_mangle]
pub unsafe extern "C" fn cad_repair_step(input: *mut u8, length: usize) -> *mut [usize; 2] {
    match repair_step(&taken(input, length)) {
        Ok(repair) => answer_with(&repair, repair.step.as_bytes()),
        Err(refusal) => answer_with(&serde_json::json!({ "refusal": refusal }), &[]),
    }
}
