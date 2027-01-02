//! Whether our own code agrees with what Remus says of a STEP file.
//!
//! The check of Remus says nothing of an item beside a solid that it does not
//! know, and it puts right in its own answer what the other readers take as
//! the file says it, such as a face that is inside out. So its answer counts
//! only if nothing here speaks against it: [`is_known`] looks at the file
//! alone, and [`agrees`] has the reader of this crate read it as well.
//! Otherwise another program is asked.

use crate::contents::{for_each_statement, is_a, references};
use crate::{read_bodies, refusal, Fineness, Limits, Refusal};
use remus_io::step::StepImportDiagnostic;
use std::collections::{HashMap, HashSet};

/// Coarse, because the reader only has to say whether the triangles close.
const FINENESS: Fineness = Fineness {
    chord_ratio: 2e-3,
    angle: 0.5,
};
const NO_LIMITS: Limits = Limits {
    bodies: usize::MAX,
    faces: usize::MAX,
    vertices: usize::MAX,
    triangles: usize::MAX,
};

/// Bodies that the check counts, or the reader refuses, where a representation lists them.
const BODIES: [&str; 9] = [
    "MANIFOLD_SOLID_BREP",
    "BREP_WITH_VOIDS",
    "FACETED_BREP",
    "SHELL_BASED_SURFACE_MODEL",
    "FACE_BASED_SURFACE_MODEL",
    "OPEN_SHELL",
    "CLOSED_SHELL",
    "ADVANCED_FACE",
    "FACE_SURFACE",
];
/// What has no surface and so can lie beside a solid.
const THIN: [&str; 12] = [
    "AXIS1_PLACEMENT",
    "AXIS2_PLACEMENT_2D",
    "AXIS2_PLACEMENT_3D",
    "CARTESIAN_POINT",
    "VERTEX_POINT",
    "LINE",
    "POLYLINE",
    "CIRCLE",
    "ELLIPSE",
    "PARABOLA",
    "HYPERBOLA",
    "B_SPLINE_CURVE_WITH_KNOTS",
];

/// Notes of a drawing, which some programs list among the shape: a text, its
/// leader and its arrow. What they are made of is not looked at.
const NOTES: [&str; 11] = [
    "ANNOTATION_CURVE_OCCURRENCE",
    "ANNOTATION_OCCURRENCE",
    "ANNOTATION_PLACEHOLDER_OCCURRENCE",
    "ANNOTATION_PLANE",
    "ANNOTATION_SYMBOL_OCCURRENCE",
    "ANNOTATION_TEXT_OCCURRENCE",
    "COMPOSITE_TEXT",
    "DRAUGHTING_CALLOUT",
    "LEADER_DIRECTED_CALLOUT",
    "TEXT_LITERAL",
    "TEXT_LITERAL_WITH_EXTENT",
];

enum Entity {
    Body,
    Thin,
    Note,
    /// An occurrence of another representation, whose items are looked at there.
    Mapped,
    Set(Vec<u64>),
}

impl Entity {
    fn of(record: &str) -> Option<Self> {
        let name = &record[..record.find('(')?];
        match name {
            "MAPPED_ITEM" => Some(Self::Mapped),
            "GEOMETRIC_SET" | "GEOMETRIC_CURVE_SET" => {
                Some(Self::Set(references(record).collect()))
            }
            _ if BODIES.contains(&name) || name.starts_with("TESSELLATED_") => Some(Self::Body),
            _ if NOTES.contains(&name) => Some(Self::Note),
            _ if THIN.contains(&name) || name.ends_with("_CURVE") => Some(Self::Thin),
            // A record of several types, as a rational spline has.
            "" if is_a(record, "CURVE") => Some(Self::Thin),
            "" if NOTES.iter().any(|note| is_a(record, note)) => Some(Self::Note),
            "" => BODIES
                .iter()
                .any(|body| is_a(record, body))
                .then_some(Self::Body),
            _ => None,
        }
    }
}

/// Every item of the file's shape is of a type known here.
///
/// # Errors
/// Names the first that is not.
pub fn is_known(text: &str) -> Result<(), Refusal> {
    let mut entities = HashMap::new();
    // Each item once: a file can list a large set in as many representations.
    let mut seen = HashSet::new();
    let mut listed = Vec::new();
    for_each_statement(text, |statement| {
        let Some((id, record)) = statement
            .strip_prefix('#')
            .and_then(|rest| rest.split_once('='))
            .and_then(|(id, record)| Some((id.parse::<u64>().ok()?, record)))
        else {
            return;
        };
        if record.contains("SHAPE_REPRESENTATION(") {
            // The list of items, which comes after the name. What follows it is the
            // context. A record that places a part in another has no list.
            let items = record.split_once(",(#").map_or("", |(_, rest)| rest);
            let items = items.split(')').next().unwrap_or_default();
            let items = format!("#{items}");
            listed.extend(references(&items).filter(|&item| seen.insert(item)));
        } else if let Some(entity) = Entity::of(record) {
            entities.insert(id, entity);
        }
    });
    let is_thin = |item: &u64| matches!(entities.get(item), Some(Entity::Thin));
    for item in listed {
        let known = match entities.get(&item) {
            Some(Entity::Set(items)) => items.iter().all(is_thin),
            Some(Entity::Body | Entity::Thin | Entity::Note | Entity::Mapped) => true,
            _ => false,
        };
        if !known {
            return Err(refusal(
                "unsupported",
                format!("#{item}, which the file lists as shape, is of no known type"),
            ));
        }
    }
    Ok(())
}

/// The reader finds the file closed or not as the check does, with as many
/// faces, and Remus noticed nothing that makes its answer or the triangles of
/// a face doubtful. With `inside_out` Remus turned whole solids round, and the
/// reader has to find them closed as they are stated.
///
/// # Errors
/// Says what speaks against the check.
pub fn agrees(
    bytes: &[u8],
    closed: bool,
    inside_out: bool,
    faces: usize,
    noticed: &[StepImportDiagnostic],
) -> Result<(), Refusal> {
    let is_doubt = |notice: &&StepImportDiagnostic| {
        // These count for an open part too, of which Remus says others as well.
        // The surfaces are in none of its numbers. Its triangles of a face are
        // those of the loop put in order, which the other readers do not do.
        matches!(
            notice,
            StepImportDiagnostic::EdgesOffFaces { .. }
                | StepImportDiagnostic::LoopReordered { .. }
                | StepImportDiagnostic::SurfacesNotRead { .. }
        ) || (closed && !is_harmless(notice) && !(inside_out && is_turning(notice)))
    };
    if let Some(notice) = noticed.iter().find(is_doubt) {
        return Err(refusal("unsupported", format!("{notice:?}")));
    }
    let read = read_bodies(bytes, FINENESS, NO_LIMITS, inside_out);
    if !closed {
        // A refusal can have another reason, but does not speak against it.
        return match read {
            Ok(_) => Err(refusal("unsupported", "only the reader finds it closed")),
            Err(_) => Ok(()),
        };
    }
    let read: usize = read?.iter().map(|body| body.surfaces.len()).sum();
    if read == faces {
        return Ok(());
    }
    Err(refusal(
        "unsupported",
        format!("the check counts {faces} faces and the reader {read}"),
    ))
}

/// What Remus says of a solid that it turned round as a whole.
fn is_turning(notice: &StepImportDiagnostic) -> bool {
    matches!(
        notice,
        StepImportDiagnostic::FaceNormalsInward { .. }
            | StepImportDiagnostic::SolidTurnedRound { .. }
    )
}

/// Something was moved or named otherwise within the accuracy of the file, or
/// a part of the assembly that is only points and lines was left out.
/// What is not listed here, and what the kernel may add, is a reason to ask.
fn is_harmless(notice: &StepImportDiagnostic) -> bool {
    matches!(
        notice,
        StepImportDiagnostic::UntrimmedNurbsDomainRecovered { .. }
            | StepImportDiagnostic::VertexMovedToCarrierCorner { .. }
            | StepImportDiagnostic::EdgeCurveClosedOntoVertices { .. }
            | StepImportDiagnostic::OuterBoundRetagged { .. }
            | StepImportDiagnostic::ClosedCircleVertexReseated { .. }
            | StepImportDiagnostic::NullStraightEdgeRemoved { .. }
            | StepImportDiagnostic::LegacyConePcurve { .. }
            | StepImportDiagnostic::ComponentsWithoutBody { .. }
    )
}
