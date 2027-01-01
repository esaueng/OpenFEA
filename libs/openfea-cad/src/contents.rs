//! What a STEP file says it holds, seen before Remus reads it.
//!
//! Remus passes over some bodies without an error, and the order of the
//! bodies and the seams of a ball can not be told from its answer. A look at
//! the entities finds these files, so that they are refused with a reason.

use crate::{refusal, Refusal};
use std::collections::{HashMap, HashSet};

/// A solid with flat faces that have no edges of their own.
const FACETED: &str = "FACETED_BREP";
const SOLIDS: [&str; 2] = ["MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS"];

#[derive(Default)]
pub struct Contents {
    sections: usize,
    solids: HashSet<u64>,
    /// Everything else that is a body or a part of one, with its type.
    others: HashMap<u64, String>,
    /// Bodies that are only a coarse copy of a solid.
    copies: HashMap<u64, u64>,
    /// What each `GEOMETRIC_SET` and each shape representation refers to, in its order.
    sets: HashMap<u64, Vec<u64>>,
    representations: Vec<Vec<u64>>,
    vertex_loops: bool,
    spheres: HashSet<u64>,
    /// The surface of each face.
    faces: HashMap<u64, u64>,
    /// Closed shells of one face and of two.
    small_shells: Vec<Vec<u64>>,
    /// Faces of closed shells. A representation can name one again, to say something about it.
    shell_faces: HashSet<u64>,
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
        self.vertex_loops |= is_a(record, "VERTEX_LOOP");
        if SOLIDS.iter().any(|name| is_a(record, name)) && !is_a(record, FACETED) {
            self.solids.insert(id);
            return;
        }
        if record.contains("SHAPE_REPRESENTATION(") {
            self.representations.push(references(record).collect());
            return;
        }
        if is_a(record, "GEOMETRIC_SET") {
            self.sets.insert(id, references(record).collect());
            return;
        }
        if is_a(record, "SPHERICAL_SURFACE") {
            self.spheres.insert(id);
        } else if is_a(record, "ADVANCED_FACE") {
            self.faces
                .extend(references(record).last().map(|surface| (id, surface)));
        } else if is_a(record, "CLOSED_SHELL") {
            let faces: Vec<u64> = references(record).collect();
            self.shell_faces.extend(&faces);
            if faces.len() < 3 {
                self.small_shells.push(faces);
            }
        }
        let faceted = is_a(record, FACETED).then_some(FACETED);
        if let Some(name) = faceted.or_else(|| body_type(record)) {
            // The last attribute names the exact solid or shell.
            if name.starts_with("TESSELLATED_") && !record.ends_with("$)") {
                self.copies
                    .extend(references(record).last().map(|exact| (id, exact)));
            }
            self.others.insert(id, name.to_owned());
        }
    }

    fn on_sphere(&self, face: u64) -> bool {
        self.faces
            .get(&face)
            .is_some_and(|surface| self.spheres.contains(surface))
    }

    fn has_balls_of(&self, faces: usize) -> bool {
        self.small_shells
            .iter()
            .any(|shell| shell.len() == faces && shell.iter().all(|&face| self.on_sphere(face)))
    }

    /// Whether a ball can be bounded by a single point, which Remus cuts in two.
    pub fn has_balls(&self) -> bool {
        self.vertex_loops && self.has_balls_of(1)
    }

    /// The type of an item that Remus passes over although it is a body.
    fn unread(&self, item: u64) -> Option<&str> {
        if let Some(set) = self.sets.get(&item) {
            // Datum axes and points come as sets of curves.
            return set
                .iter()
                .find_map(|part| self.others.get(part))
                .map(String::as_str);
        }
        let is_copy = self.copies.get(&item).is_some_and(|exact| {
            self.solids.contains(exact)
                || self
                    .others
                    .get(exact)
                    .is_some_and(|name| name == "CLOSED_SHELL")
        });
        self.others
            .get(&item)
            .filter(|_| !is_copy && !self.shell_faces.contains(&item))
            .map(String::as_str)
    }

    /// The items of all representations, each once: a file can list a large set
    /// in as many of them.
    fn listed(&self) -> impl Iterator<Item = u64> + '_ {
        let mut seen = HashSet::new();
        let items = self.representations.iter().flatten().copied();
        items.filter(move |&item| seen.insert(item))
    }

    pub fn check(&self) -> Result<(), Refusal> {
        if self.sections > 1 {
            return Err(refusal("unsupported", "the file has several DATA sections"));
        }
        if let Some(name) = self.listed().find_map(|item| self.unread(item)) {
            let code = if name == FACETED {
                "unsupported"
            } else {
                "not-solid"
            };
            return Err(refusal(code, format!("the file holds a {name}")));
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
        if self.has_balls() && self.has_balls_of(2) {
            return Err(refusal(
                "unsupported",
                "the file holds a ball of one face and a ball of two",
            ));
        }
        Ok(())
    }
}

/// The type in the record that stands for a face, a shell, a surface or a solid.
fn body_type(record: &str) -> Option<&str> {
    record
        .split('(')
        .map(|part| part.rsplit(')').next().unwrap_or_default())
        .take(if record.starts_with('(') {
            usize::MAX
        } else {
            1
        })
        .find(|name| {
            *name == "BLOCK"
                || !name.ends_with("CURVE")
                    && ["FACE", "SHELL", "SURFACE", "SOLID", "BREP"]
                        .iter()
                        .any(|part| name.contains(part))
        })
}

/// `NAME(...)`, or a complex record `(... NAME(...) ...)` that includes it.
pub(crate) fn is_a(record: &str, name: &str) -> bool {
    record.match_indices(name).any(|(at, _)| {
        matches!(
            record[..at].bytes().next_back(),
            None | Some(b'(') | Some(b')')
        ) && record[at + name.len()..].starts_with('(')
    })
}

pub(crate) fn references(record: &str) -> impl Iterator<Item = u64> + '_ {
    record.split('#').skip(1).filter_map(|rest| {
        let end = rest
            .bytes()
            .position(|byte| !byte.is_ascii_digit())
            .unwrap_or(rest.len());
        rest[..end].parse().ok()
    })
}

/// Calls `visit` with each statement, without spaces, comments and the text of strings.
pub(crate) fn for_each_statement(text: &str, mut visit: impl FnMut(&str)) {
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

// At the end, because the line numbers of the code above are in the committed
// cad.wasm.
#[cfg(feature = "solids")]
impl Contents {
    /// Whether a representation lists a body with exact faces. The triangles of a
    /// tessellated one and a body that nothing lists are no part to analyse.
    pub fn lists_exact_body(&self) -> bool {
        let is_exact = |item: &u64| {
            self.solids.contains(item)
                || self
                    .others
                    .get(item)
                    .is_some_and(|name| !name.starts_with("TESSELLATED_"))
        };
        self.listed().any(|item| {
            is_exact(&item)
                || self
                    .sets
                    .get(&item)
                    .is_some_and(|set| set.iter().any(is_exact))
        })
    }
}
