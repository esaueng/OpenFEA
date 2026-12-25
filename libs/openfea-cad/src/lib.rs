//! STEP files in, display triangles per B-rep face out.
//!
//! Remus reads the file and triangulates its exact faces. This crate only
//! decides what counts as a usable answer: a file is either read completely
//! or refused with a reason, so the app can never show, and later analyse, a
//! part that lost a body or a face on the way in.

mod ffi;

use remus_io::limits::ImportLimits;
use remus_io::step::read_step_structure_with_limits;
use remus_operations::measure::solid_bounding_box;
use remus_operations::tessellate::{
    edge_census, tessellate_solid_grouped_with_tolerance, TriangleMesh,
};
use remus_topology::explorer::solid_faces;
use remus_topology::face::FaceSurface;
use remus_topology::Topology;
use serde::Serialize;
use std::collections::{BTreeSet, HashMap};

/// How fine the triangles are.
#[derive(Clone, Copy, Debug)]
pub struct Fineness {
    /// Largest distance between a triangle and its face, as a share of the
    /// mean side length of the box around all bodies.
    pub chord_ratio: f64,
    /// Largest turn of the surface normal between neighbours, in radians.
    pub angle: f64,
}

/// More than the viewer can hold; the caller has the same limits.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub bodies: usize,
    pub faces: usize,
    pub vertices: usize,
    pub triangles: usize,
}

#[derive(Debug, Default)]
pub struct Body {
    pub name: String,
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
    /// Start of each face's triangles in `indices`, and the end of the last.
    pub face_offsets: Vec<u32>,
}

/// Why a file was not read. `code` is stable; `message` is for diagnosis.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Refusal {
    pub code: &'static str,
    pub message: String,
}

fn refusal(code: &'static str, message: impl ToString) -> Refusal {
    Refusal {
        code,
        message: message.to_string(),
    }
}

/// Read every solid of a STEP file, placed where the file's assembly puts it.
///
/// # Errors
/// Refuses a file that Remus cannot read, that holds bodies which are not
/// solids, or whose triangles do not close around each solid.
pub fn read_step(bytes: &[u8], fineness: Fineness, limits: Limits) -> Result<Vec<Body>, Refusal> {
    let text = decode(bytes);
    if let Some(entity) = unread_body(&text) {
        return Err(refusal("not-solid", format!("the file holds a {entity}")));
    }
    let mut topology = Topology::new();
    let read = read_step_structure_with_limits(&text, &mut topology, ImportLimits::default())
        .map_err(|error| refusal("unreadable", error))?;
    if read.solids.is_empty() {
        return Err(refusal("no-solids", "the file holds no solids"));
    }
    if read.solids.len() > limits.bodies {
        return Err(refusal(
            "too-large",
            format!("{} bodies", read.solids.len()),
        ));
    }

    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for &solid in &read.solids {
        let bounds =
            solid_bounding_box(&topology, solid).map_err(|error| refusal("unmeasurable", error))?;
        for (axis, (min, max)) in [
            (bounds.min.x(), bounds.max.x()),
            (bounds.min.y(), bounds.max.y()),
            (bounds.min.z(), bounds.max.z()),
        ]
        .into_iter()
        .enumerate()
        {
            low[axis] = low[axis].min(min);
            high[axis] = high[axis].max(max);
        }
    }
    let mean_side = (0..3).map(|axis| high[axis] - low[axis]).sum::<f64>() / 3.0;
    let chord = mean_side * fineness.chord_ratio;
    if !(chord.is_finite() && chord > 0.0) {
        return Err(refusal("unmeasurable", "the bodies have no size"));
    }

    let mut bodies = Vec::with_capacity(read.solids.len());
    let (mut faces, mut vertices, mut triangles) = (0, 0, 0);
    for (index, &solid) in read.solids.iter().enumerate() {
        let (mesh, face_offsets) =
            tessellate_solid_grouped_with_tolerance(&topology, solid, chord, fineness.angle)
                .map_err(|error| {
                    refusal("untriangulated", format!("body {}: {error}", index + 1))
                })?;
        faces += face_offsets.len().saturating_sub(1);
        vertices += mesh.positions.len();
        triangles += mesh.indices.len() / 3;
        if faces > limits.faces || vertices > limits.vertices || triangles > limits.triangles {
            return Err(refusal(
                "too-large",
                format!("over {faces} faces or {triangles} triangles"),
            ));
        }
        check_closed(&mesh, &face_offsets)
            .map_err(|what| refusal("not-closed", format!("body {}: {what}", index + 1)))?;
        let product = read.solid_nodes[index].map(|node| read.nodes[node].name.clone());
        let own = || {
            topology
                .attributes()
                .solid(solid)
                .and_then(|attributes| attributes.name.clone())
        };
        let name = product
            .filter(|name| !name.trim().is_empty())
            .or_else(own)
            .unwrap_or_default();
        let surfaces = solid_faces(&topology, solid)
            .and_then(|faces| {
                faces
                    .into_iter()
                    .map(|face| topology.face(face).map(|face| face.surface()))
                    .collect::<Result<Vec<_>, _>>()
            })
            .map_err(|error| refusal("unmeasurable", error))?;
        let faces = if text.contains("VERTEX_LOOP") {
            whole_balls(&mesh, &face_offsets, &surfaces)
        } else {
            (0..surfaces.len()).map(|face| vec![face]).collect()
        };
        let shape = topology
            .solid(solid)
            .map_err(|error| refusal("unmeasurable", error))?;
        let outside = topology
            .shell(shape.outer_shell())
            .map_err(|error| refusal("unmeasurable", error))?
            .faces()
            .len();
        // The faces of the outer shell come first. A hollow has a shell of its own.
        let split = faces.partition_point(|parts| parts[0] < outside);
        let mut pieces = pieces(&mesh, &face_offsets, &faces[..split]);
        if pieces.len() > 1 && split < faces.len() {
            // The file does not say which of the pieces has the hollow.
            return Err(refusal(
                "unsupported",
                format!("body {} is hollow and in pieces", index + 1),
            ));
        }
        if let [whole] = &mut pieces[..] {
            // A walk is only needed to take a solid apart.
            *whole = faces;
        }
        for piece in pieces {
            let mut body = split_by_face(&mesh, &face_offsets, &surfaces, &piece);
            body.name.clone_from(&name);
            bodies.push(body);
        }
    }
    Ok(bodies)
}

/// STEP text is ASCII with escapes. Old exporters still write Latin-1 names,
/// which must not cost the user the whole file.
fn decode(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_owned(),
        Err(_) => bytes.iter().map(|&byte| char::from(byte)).collect(),
    }
}

/// A body the solid reader passes over without an error.
fn unread_body(text: &str) -> Option<&'static str> {
    [
        "SHELL_BASED_SURFACE_MODEL",
        "FACE_BASED_SURFACE_MODEL",
        "GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION",
        "TESSELLATED_SOLID",
        "TESSELLATED_SHELL",
        "CSG_SOLID",
    ]
    .into_iter()
    .find(|entity| {
        text.match_indices(entity).any(|(at, _)| {
            // `=ENTITY(` or a part of a complex record `( ... ENTITY(...)`, not a word inside a name.
            let before = text[..at].trim_end().chars().next_back();
            let after = text[at + entity.len()..].trim_start().chars().next();
            matches!(before, Some('=' | '(' | ')')) && after == Some('(')
        })
    })
}

/// Every edge is shared by two triangles that run along it in opposite
/// directions, each face has triangles, and the surface points outwards.
fn check_closed(mesh: &TriangleMesh, face_offsets: &[u32]) -> Result<(), String> {
    if let Some(face) = face_offsets.windows(2).position(|pair| pair[1] <= pair[0]) {
        return Err(format!("face {} has no triangles", face + 1));
    }
    let census = edge_census(mesh);
    if census.boundary_edges > 0 || census.non_manifold_edges > 0 {
        return Err(format!(
            "{} open and {} shared edges",
            census.boundary_edges, census.non_manifold_edges
        ));
    }
    let mut volume = 0.0;
    for triangle in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [0, 1, 2].map(|corner| mesh.positions[triangle[corner] as usize]);
        volume += a.x() * (b.y() * c.z() - b.z() * c.y()) - a.y() * (b.x() * c.z() - b.z() * c.x())
            + a.z() * (b.x() * c.y() - b.y() * c.x());
    }
    if volume > 0.0 {
        Ok(())
    } else {
        Err("the surface points inwards".into())
    }
}

/// The faces of the file, each as the faces Remus made of it. Remus cuts a
/// ball, which a file bounds by a single point (`VERTEX_LOOP`), into two
/// halves one after the other; projects count the faces of the file.
fn whole_balls(
    mesh: &TriangleMesh,
    face_offsets: &[u32],
    surfaces: &[&FaceSurface],
) -> Vec<Vec<usize>> {
    let half_ball = |face: usize| match surfaces[face] {
        FaceSurface::Sphere(sphere) => {
            let area: f64 = mesh.indices
                [face_offsets[face] as usize..face_offsets[face + 1] as usize]
                .chunks_exact(3)
                .map(|triangle| {
                    let [a, b, c] =
                        [0, 1, 2].map(|corner| mesh.positions[triangle[corner] as usize]);
                    (b - a).cross(c - a).length() / 2.0
                })
                .sum();
            let expected = 2.0 * std::f64::consts::PI * sphere.radius() * sphere.radius();
            ((area / expected - 1.0).abs() < 0.03).then(|| (sphere.center(), sphere.radius()))
        }
        _ => None,
    };
    let mut faces: Vec<Vec<usize>> = Vec::with_capacity(surfaces.len());
    let mut face = 0;
    while face < surfaces.len() {
        let whole = face + 1 < surfaces.len()
            && half_ball(face).is_some()
            && half_ball(face) == half_ball(face + 1);
        faces.push(if whole {
            vec![face, face + 1]
        } else {
            vec![face]
        });
        face += if whole { 2 } else { 1 };
    }
    faces
}

/// The faces of each part of a solid that hangs together. One solid in a file
/// can be several parts that do not touch, and the user sees those as bodies.
///
/// Parts come in the order of their first face. In a part, the next face is
/// the first one of the file that shares an edge with the faces before it.
/// This is the order OpenCASCADE was seen to give such a solid, and projects
/// count faces in it.
fn pieces(mesh: &TriangleMesh, face_offsets: &[u32], faces: &[Vec<usize>]) -> Vec<Vec<Vec<usize>>> {
    let mut neighbours = vec![BTreeSet::new(); faces.len()];
    let mut sides: HashMap<(u32, u32), usize> = HashMap::new();
    for (face, parts) in faces.iter().enumerate() {
        for &part in parts {
            let corners =
                &mesh.indices[face_offsets[part] as usize..face_offsets[part + 1] as usize];
            for triangle in corners.chunks_exact(3) {
                for (from, to) in [(0, 1), (1, 2), (2, 0)] {
                    let (from, to) = (triangle[from], triangle[to]);
                    let other = *sides.entry((from.min(to), from.max(to))).or_insert(face);
                    if other != face {
                        neighbours[face].insert(other);
                        neighbours[other].insert(face);
                    }
                }
            }
        }
    }
    let mut pieces = Vec::new();
    let mut taken = vec![false; faces.len()];
    for first in 0..faces.len() {
        if taken[first] {
            continue;
        }
        let mut piece = Vec::new();
        let mut reached = BTreeSet::from([first]);
        while let Some(face) = reached.pop_first() {
            taken[face] = true;
            piece.push(faces[face].clone());
            reached.extend(neighbours[face].iter().filter(|&&next| !taken[next]));
        }
        pieces.push(piece);
    }
    pieces
}

/// Remus shares corner points between faces. The viewer needs one normal per
/// point, so a point on a sharp edge has to exist once per face.
fn split_by_face(
    mesh: &TriangleMesh,
    face_offsets: &[u32],
    surfaces: &[&FaceSurface],
    faces: &[Vec<usize>],
) -> Body {
    let mut body = Body {
        face_offsets: vec![0],
        ..Body::default()
    };
    // Where a point of `mesh` went, and for which face.
    let mut placed = vec![(u32::MAX, 0_u32); mesh.positions.len()];
    for (face, parts) in faces.iter().enumerate() {
        let corners: Vec<u32> = parts
            .iter()
            .flat_map(|&part| {
                &mesh.indices[face_offsets[part] as usize..face_offsets[part + 1] as usize]
            })
            .copied()
            .collect();
        let surface = surfaces[parts[0]];
        let first = body.positions.len() / 3;
        let mut points = Vec::new();
        for &corner in &corners {
            let slot = &mut placed[corner as usize];
            if slot.0 != face as u32 {
                *slot = (face as u32, (first + points.len()) as u32);
                points.push(corner);
            }
            body.indices.push(slot.1);
        }
        // Sum of the triangle normals at each point, weighted by area.
        let mut sums = vec![[0.0_f64; 3]; points.len()];
        for triangle in corners.chunks_exact(3) {
            let [a, b, c] = [0, 1, 2].map(|corner| mesh.positions[triangle[corner] as usize]);
            let (u, v) = (b - a, c - a);
            let normal = [
                u.y() * v.z() - u.z() * v.y(),
                u.z() * v.x() - u.x() * v.z(),
                u.x() * v.y() - u.y() * v.x(),
            ];
            for corner in triangle {
                let sum = &mut sums[placed[*corner as usize].1 as usize - first];
                (0..3).for_each(|axis| sum[axis] += normal[axis]);
            }
        }
        for (point, sum) in points.into_iter().zip(sums) {
            let position = mesh.positions[point as usize];
            let mut normal = unit(sum).unwrap_or([0.0; 3]);
            // The exact one where it has a formula, on the side the triangles show.
            if !matches!(surface, FaceSurface::Plane { .. } | FaceSurface::Nurbs(_)) {
                if let Some((u, v)) = surface.project_point(position) {
                    let exact = surface.normal(u, v);
                    let exact = [exact.x(), exact.y(), exact.z()];
                    let along: f64 = (0..3).map(|axis| exact[axis] * normal[axis]).sum();
                    if along.abs() > 0.5 {
                        normal = exact.map(|value| value * along.signum());
                    }
                }
            }
            body.positions.extend([
                position.x() as f32,
                position.y() as f32,
                position.z() as f32,
            ]);
            body.normals.extend(normal.map(|value| value as f32));
        }
        body.face_offsets.push(body.indices.len() as u32);
    }
    body
}

fn unit(vector: [f64; 3]) -> Option<[f64; 3]> {
    let length = vector.iter().map(|value| value * value).sum::<f64>().sqrt();
    (length > 0.0).then(|| vector.map(|value| value / length))
}
