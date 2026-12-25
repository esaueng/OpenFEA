//! What a STEP file says it holds, seen before Remus reads it.
//!
//! Remus passes over some bodies without an error, and the order of the
//! bodies and the seams of a ball can not be told from its answer. A look at
//! the entities finds these files, so that they are refused with a reason.

use crate::{refusal, Refusal};
use std::collections::{HashMap, HashSet};

/// Bodies that are no solids.
const SURFACES: [&str; 6] = [
    "SHELL_BASED_SURFACE_MODEL",
    "FACE_BASED_SURFACE_MODEL",
    "GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION",
    "TESSELLATED_SOLID",
    "TESSELLATED_SHELL",
    "CSG_SOLID",
];
/// A solid with flat faces that have no edges of their own.
const FACETED: &str = "FACETED_BREP";
const SOLIDS: [&str; 2] = ["MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS"];

#[derive(Default)]
pub struct Contents {
    sections: usize,
    surface: Option<&'static str>,
    faceted: bool,
    solids: HashSet<u64>,
    /// What each shape representation refers to, in its order.
    representations: Vec<Vec<u64>>,
    vertex_loops: bool,
    spheres: HashSet<u64>,
    /// The surface of each face.
    faces: HashMap<u64, u64>,
    /// Closed shells of two faces.
    pairs: Vec<[u64; 2]>,
}

impl Contents {
    pub fn of(text: &str) -> Self {
        let mut contents = Self::default();
        for_each_statement(text, |statement| contents.add(statement));
        contents
    }

    fn add(&mut self, statement: &str) {
        if statement == "DATA" || statement.starts_with("DATA(") {
            self.sections += 1;
        }
        let Some((id, record)) = statement
            .strip_prefix('#')
            .and_then(|rest| rest.split_once('='))
            .and_then(|(id, record)| Some((id.parse().ok()?, record)))
        else {
            return;
        };
        self.surface = self
            .surface
            .or_else(|| SURFACES.into_iter().find(|name| is_a(record, name)));
        self.faceted |= is_a(record, FACETED);
        self.vertex_loops |= is_a(record, "VERTEX_LOOP");
        if SOLIDS.iter().any(|name| is_a(record, name)) {
            self.solids.insert(id);
        } else if record.contains("SHAPE_REPRESENTATION(") {
            self.representations.push(references(record).collect());
        } else if is_a(record, "SPHERICAL_SURFACE") {
            self.spheres.insert(id);
        } else if is_a(record, "ADVANCED_FACE") {
            self.faces
                .extend(references(record).last().map(|surface| (id, surface)));
        } else if is_a(record, "CLOSED_SHELL") {
            let mut faces = references(record);
            if let (Some(first), Some(second), None) = (faces.next(), faces.next(), faces.next()) {
                self.pairs.push([first, second]);
            }
        }
    }

    /// Whether a ball can be bounded by a single point, which Remus cuts in two.
    pub fn has_balls(&self) -> bool {
        self.vertex_loops
    }

    pub fn check(&self) -> Result<(), Refusal> {
        if let Some(name) = self.surface {
            return Err(refusal("not-solid", format!("the file holds a {name}")));
        }
        if self.faceted {
            return Err(refusal(
                "unsupported",
                format!("the file holds a {FACETED}"),
            ));
        }
        if self.sections > 1 {
            return Err(refusal("unsupported", "the file has several DATA sections"));
        }
        // Remus takes the solids by number, and the list is what counts.
        let sorted = |list: &Vec<u64>| {
            list.iter()
                .filter(|id| self.solids.contains(id))
                .is_sorted()
        };
        if !self.representations.iter().all(sorted) {
            return Err(refusal(
                "unsupported",
                "the file lists its solids in another order than it numbers them",
            ));
        }
        // Two halves the file has can not be told from two that Remus made.
        let on_sphere = |face: &u64| {
            self.faces
                .get(face)
                .is_some_and(|surface| self.spheres.contains(surface))
        };
        if self.vertex_loops && self.pairs.iter().any(|pair| pair.iter().all(on_sphere)) {
            return Err(refusal(
                "unsupported",
                "the file holds a ball of one face and a ball of two",
            ));
        }
        Ok(())
    }
}

/// `NAME(...)`, or a complex record `(... NAME(...) ...)` that includes it.
fn is_a(record: &str, name: &str) -> bool {
    record.match_indices(name).any(|(at, _)| {
        matches!(
            record[..at].bytes().next_back(),
            None | Some(b'(') | Some(b')')
        ) && record[at + name.len()..].starts_with('(')
    })
}

fn references(record: &str) -> impl Iterator<Item = u64> + '_ {
    record.split('#').skip(1).filter_map(|rest| {
        let end = rest
            .bytes()
            .position(|byte| !byte.is_ascii_digit())
            .unwrap_or(rest.len());
        rest[..end].parse().ok()
    })
}

/// Calls `visit` with each statement, without spaces, comments and the text of strings.
fn for_each_statement(text: &str, mut visit: impl FnMut(&str)) {
    let mut statement = String::new();
    let mut rest = text;
    while let Some(at) = rest.find(['\'', ';', '/']) {
        statement.extend(rest[..at].chars().filter(|letter| !letter.is_whitespace()));
        let after = &rest[at + 1..];
        rest = match rest.as_bytes()[at] {
            b';' => {
                visit(&statement);
                statement.clear();
                after
            }
            // A quote inside a string is written twice, which reads as two strings.
            b'\'' => after.split_once('\'').map_or("", |(_, rest)| rest),
            _ => match after.strip_prefix('*') {
                Some(comment) => comment.split_once("*/").map_or("", |(_, rest)| rest),
                None => after,
            },
        };
    }
}
