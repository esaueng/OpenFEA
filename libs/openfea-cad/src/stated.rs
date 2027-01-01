//! Whether our own code agrees with what Remus says of a STEP file.
//!
//! The check of Remus counts how often each edge is used. It does not see that
//! the edges of a face make no loop, and it says nothing of a surface that it
//! does not read beside a solid. So its answer counts only if nothing here
//! speaks against it: [`is_known`] looks at the file alone, and [`agrees`]
//! has the reader of this crate read it as well. Otherwise another program is
//! asked.

use crate::contents::{for_each_statement, is_a, references};
use crate::{read_step, refusal, Fineness, Limits, Refusal};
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

enum Entity {
    Body,
    Thin,
    /// An occurrence of another representation, whose items are looked at there.
    Mapped,
    Set(Vec<u64>),
    /// Its edge, and whether it runs along it.
    Oriented(u64, bool),
    /// The vertices at its ends.
    Edge([u64; 2]),
}

impl Entity {
    fn of(record: &str) -> Option<Self> {
        let name = &record[..record.find('(')?];
        match name {
            "ORIENTED_EDGE" => Some(Self::Oriented(
                references(record).last()?,
                !record.ends_with(".F.)"),
            )),
            "EDGE_CURVE" => {
                let mut ends = references(record);
                Some(Self::Edge([ends.next()?, ends.next()?]))
            }
            "MAPPED_ITEM" => Some(Self::Mapped),
            "GEOMETRIC_SET" | "GEOMETRIC_CURVE_SET" => {
                Some(Self::Set(references(record).collect()))
            }
            _ if BODIES.contains(&name) || name.starts_with("TESSELLATED_") => Some(Self::Body),
            _ if THIN.contains(&name) || name.ends_with("_CURVE") => Some(Self::Thin),
            // A record of several types, as a rational spline has.
            "" if is_a(record, "CURVE") => Some(Self::Thin),
            "" => BODIES
                .iter()
                .any(|body| is_a(record, body))
                .then_some(Self::Body),
            _ => None,
        }
    }
}

/// Every item of the file's shape is of a type known here, and the edges of
/// every loop follow one another.
///
/// # Errors
/// Names the first entity of which neither can be said.
pub fn is_known(text: &str) -> Result<(), Refusal> {
    let mut entities = HashMap::new();
    let mut loops = Vec::new();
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
        if record.starts_with("EDGE_LOOP(") {
            loops.push((id, references(record).collect::<Vec<_>>()));
        } else if record.contains("SHAPE_REPRESENTATION(") {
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
            Some(Entity::Body | Entity::Thin | Entity::Mapped) => true,
            _ => false,
        };
        if !known {
            return Err(refusal(
                "unsupported",
                format!("#{item}, which the file lists as shape, is of no known type"),
            ));
        }
    }
    let ends = |edge: &u64| match entities.get(edge)? {
        Entity::Oriented(edge, forward) => match entities.get(edge)? {
            Entity::Edge([start, end]) if *forward => Some([*start, *end]),
            Entity::Edge([start, end]) => Some([*end, *start]),
            _ => None,
        },
        _ => None,
    };
    for (id, edges) in loops {
        let ends: Option<Vec<_>> = edges.iter().map(ends).collect();
        let follow = ends.is_some_and(|ends| {
            let next = ends.iter().cycle().skip(1);
            ends.iter().zip(next).all(|(edge, next)| edge[1] == next[0])
        });
        if !follow {
            return Err(refusal(
                "unsupported",
                format!("the edges of loop #{id} do not follow one another"),
            ));
        }
    }
    Ok(())
}

/// The reader finds the file closed or not as the check does, with as many
/// faces, and Remus noticed nothing that makes its answer or the triangles of
/// a face doubtful.
///
/// # Errors
/// Says what speaks against the check.
pub fn agrees(
    bytes: &[u8],
    closed: bool,
    faces: usize,
    noticed: &[StepImportDiagnostic],
) -> Result<(), Refusal> {
    let is_doubt = |notice: &&StepImportDiagnostic| {
        // Of a part that is open Remus says so, among other things.
        matches!(notice, StepImportDiagnostic::EdgesOffFaces { .. })
            || (closed && !is_harmless(notice))
    };
    if let Some(notice) = noticed.iter().find(is_doubt) {
        return Err(refusal("unsupported", format!("{notice:?}")));
    }
    let read = read_step(bytes, FINENESS, NO_LIMITS);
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

/// Something was moved or named otherwise within the accuracy of the file.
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
    )
}
