//! One more call, for measuring the mesher in a browser: a STEP file in, a
//! mesh of ten-node tetrahedra out. Behind the feature `mesher`, which the
//! committed `cad.wasm` and the app do not have.
//!
//! Faces have the numbers that `read_step` gives them. Only files with one
//! body are meshed so far, and that is body 0.

use crate::contents::Contents;
use crate::{decode, is_whole_ball, refusal, shells_of, Refusal};
use openfea_mesher::remus::RemusSolid;
use openfea_mesher::{mesh_quadratic, MeshError, MeshOptions, QuadraticMesh};
use remus_io::limits::ImportLimits;
use remus_io::step::read_step_structure_with_limits;
use remus_operations::tessellate::tessellate_solid_grouped_with_tolerance;
use remus_topology::explorer::solid_faces;
use remus_topology::solid::SolidId;
use remus_topology::Topology;
use serde::Serialize;

/// A mesh of the only body of a file, in millimetres.
#[derive(Debug)]
pub struct BodyMesh {
    /// Boundary triangles have the face numbers of `read_step` as tags.
    pub mesh: QuadraticMesh,
    pub coarsening: Option<Coarsening>,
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

/// Mesh the body of a STEP file.
///
/// # Errors
/// Refuses a file that `read_step` refuses before it looks at triangles, one
/// that does not hold exactly one body, and a body that the mesher refuses.
pub fn mesh_step(bytes: &[u8], options: &MeshOptions) -> Result<BodyMesh, Refusal> {
    let text = decode(bytes);
    let contents = Contents::of(&text);
    contents.check()?;
    let mut topology = Topology::new();
    let read = read_step_structure_with_limits(&text, &mut topology, ImportLimits::default())
        .map_err(|error| refusal("unreadable", error))?;
    let [solid] = read.solids[..] else {
        return Err(refusal(
            "unsupported",
            format!("the file holds {} bodies", read.solids.len()),
        ));
    };
    let numbers = face_numbers(&topology, solid, &contents, options.max_size)?;
    let part = RemusSolid::new(&topology, solid).map_err(|error| refusal("unreadable", error))?;
    let (solid_mesh, mut mesh) = mesh_quadratic(&part, options).map_err(|error| {
        let code = match error {
            MeshError::TooManyNodes { .. } | MeshError::TooManyTriangles { .. } => "too-large",
            MeshError::SeparateLumps { .. } => "unsupported",
            _ => "unmeshed",
        };
        refusal(code, error)
    })?;
    let number = |face: &mut u32| *face = numbers[*face as usize];
    mesh.tags.iter_mut().for_each(number);
    for edge in &mut mesh.straightened {
        edge.faces.iter_mut().for_each(number);
    }
    Ok(BodyMesh {
        mesh,
        coarsening: solid_mesh.coarsened.map(|made| Coarsening {
            requested_size: made.requested_size,
            used_size: made.used_size,
            factor: made.factor,
            needed_nodes: made.needed_nodes,
            max_nodes: made.max_nodes,
        }),
    })
}

/// The number that `read_step` gives each face of a solid in one piece: the
/// place in `solid_faces`, but one number for both halves of a ball.
fn face_numbers(
    topology: &Topology,
    solid: SolidId,
    contents: &Contents,
    size: f64,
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
    let (mesh, offsets) = tessellate_solid_grouped_with_tolerance(topology, solid, size, 0.12)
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

/// The arrays follow the header one after another: nodes as three `f64`,
/// tetrahedra as ten `u32`, boundary triangles as six, and the face of each.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Header<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    refusal: Option<&'a Refusal>,
    body: u32,
    nodes: usize,
    tets: usize,
    triangles: usize,
    coarsening: Option<Coarsening>,
    straightened: Vec<StraightEdge>,
}

fn encode(answer: &Result<BodyMesh, Refusal>) -> Vec<u8> {
    let mut data: Vec<u8> = Vec::new();
    let header = match answer {
        Err(refusal) => Header {
            refusal: Some(refusal),
            ..Header::default()
        },
        Ok(BodyMesh { mesh, coarsening }) => {
            let coordinates = mesh.positions.iter().flat_map(|point| point.0);
            coordinates.for_each(|value| data.extend(value.to_le_bytes()));
            let corners = mesh.tets.iter().flatten();
            let words = corners.chain(mesh.triangles.iter().flatten());
            words
                .chain(&mesh.tags)
                .for_each(|value| data.extend(value.to_le_bytes()));
            Header {
                nodes: mesh.positions.len(),
                tets: mesh.tets.len(),
                triangles: mesh.triangles.len(),
                coarsening: *coarsening,
                straightened: mesh
                    .straightened
                    .iter()
                    .map(|edge| StraightEdge {
                        faces: edge.faces,
                        at: edge.at.0,
                        by: edge.by,
                        length: edge.length,
                    })
                    .collect(),
                ..Header::default()
            }
        }
    };
    let mut header = serde_json::to_vec(&header).unwrap_or_default();
    // The coordinates start at a multiple of eight bytes.
    header.resize((header.len() + 4).next_multiple_of(8) - 4, b' ');
    let mut out = Vec::with_capacity(4 + header.len() + data.len());
    out.extend((header.len() as u32).to_le_bytes());
    out.extend(header);
    out.extend(data);
    out
}

/// Meshes the STEP file in `input`, which came from `cad_alloc(length)` and is
/// given back here. Zero for an option other than `size` means its default,
/// and no limit for `max_nodes`. Returns a block like `cad_read_step`.
///
/// # Safety
/// `input` must come from `cad_alloc(length)` and hold `length` bytes.
#[no_mangle]
pub unsafe extern "C" fn cad_mesh_step(
    input: *mut u8,
    length: usize,
    size: f64,
    min_size: f64,
    elements_per_circle: f64,
    max_nodes: usize,
) -> *mut [usize; 2] {
    let bytes = std::slice::from_raw_parts(input, length).to_vec();
    let layout = std::alloc::Layout::from_size_align_unchecked(length.max(1), 8);
    std::alloc::dealloc(input, layout);
    let mut options = MeshOptions::new(size);
    if min_size > 0.0 {
        options.min_size = min_size;
    }
    if elements_per_circle > 0.0 {
        options.elements_per_circle = elements_per_circle;
    }
    options.max_nodes = (max_nodes > 0).then_some(max_nodes);
    let encoded = Box::leak(encode(&mesh_step(&bytes, &options)).into_boxed_slice());
    Box::into_raw(Box::new([encoded.as_mut_ptr() as usize, encoded.len()]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{read_step, Fineness, Limits};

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
}
