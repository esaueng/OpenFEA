//! The bodies of a file as the app counts them.

use crate::{
    check_closed, is_whole_ball, pieces, refusal, shells_of, signed_volume, Refusal, TriangleMesh,
};
use remus_operations::tessellate::tessellate_solid_grouped_with_tolerance;
use remus_topology::explorer::solid_faces;
use remus_topology::face::FaceId;
use remus_topology::shell::Shell;
use remus_topology::solid::{Solid, SolidId};
use remus_topology::Topology;
use std::ops::Range;

/// One body in one piece.
#[derive(Clone, Debug)]
pub struct Body {
    pub solid: SolidId,
    /// The bodies of the file that it consists of, in ascending order.
    pub bodies: Vec<u32>,
    /// The faces of the file that each of its faces is on, in ascending order.
    /// They are counted over the whole file. One for a body of the file.
    pub faces: Vec<Vec<u32>>,
}

/// The bodies of a file, with the numbers that `read_step` gives them and their
/// faces. A solid in several pieces is as many bodies. With `balls` the two
/// halves of a ball have one number.
///
/// # Errors
/// As `read_step`, where it can not tell the bodies or their order.
pub fn bodies_of(
    topology: &mut Topology,
    solids: &[SolidId],
    balls: bool,
) -> Result<Vec<Body>, Refusal> {
    let mut bodies: Vec<Body> = Vec::with_capacity(solids.len());
    let mut next = 0;
    for (place, &solid) in solids.iter().enumerate() {
        let faces = solid_faces(topology, solid).map_err(|error| refusal("unmeasurable", error))?;
        for piece in pieces_of(topology, solid, &faces, balls)
            .map_err(|(code, what)| refusal(code, format!("solid {}: {what}", place + 1)))?
        {
            let own: Vec<FaceId> = piece.iter().flatten().map(|&face| faces[face]).collect();
            let mut numbers = Vec::with_capacity(own.len());
            for parts in &piece {
                numbers.extend(parts.iter().map(|_| vec![next]));
                next += 1;
            }
            let solid = if own.len() == faces.len() {
                solid
            } else {
                let shell = Shell::new(own).map_err(|error| refusal("unmeasurable", error))?;
                let shell = topology.add_shell(shell);
                topology.add_solid(Solid::new(shell, Vec::new()))
            };
            bodies.push(Body {
                solid,
                bodies: vec![bodies.len() as u32],
                faces: numbers,
            });
        }
    }
    Ok(bodies)
}

type Pieces = Vec<Vec<Vec<usize>>>;

/// The faces of each piece of a solid, in the order in which `read_step` counts
/// them. Those that count as one are together.
fn pieces_of(
    topology: &Topology,
    solid: SolidId,
    faces: &[FaceId],
    balls: bool,
) -> Result<Pieces, (&'static str, String)> {
    let unmeasurable = |error: remus_topology::TopologyError| ("unmeasurable", error.to_string());
    let (mesh, offsets) = coarse(topology, solid)?;
    check_closed(&mesh, &offsets).map_err(|what| ("not-closed", what))?;
    let surfaces = faces
        .iter()
        .map(|&face| topology.face(face).map(|face| face.surface()))
        .collect::<Result<Vec<_>, _>>()
        .map_err(unmeasurable)?;
    let joined = |shell: Range<usize>| {
        if balls && is_whole_ball(&mesh, &offsets, &surfaces, &shell) {
            vec![shell.collect()]
        } else {
            shell.map(|face| vec![face]).collect::<Vec<_>>()
        }
    };
    let volume =
        |faces: &[Vec<usize>]| signed_volume(&mesh, &offsets, faces.iter().flatten().copied());
    let unsupported = |what: &str| Err(("unsupported", what.to_owned()));
    let mut shells = shells_of(topology, solid)
        .map_err(unmeasurable)?
        .into_iter();
    let outside = joined(shells.next().unwrap_or_default());
    let hollows: Vec<_> = shells.map(joined).collect();
    if hollows.iter().any(|hollow| volume(hollow) >= 0.0) {
        return unsupported("a hollow is not turned inwards");
    }
    let found = pieces(&mesh, &offsets, &outside);
    if found.iter().any(|piece| volume(piece) <= 0.0) {
        return unsupported("the outer shell has a hollow or points inwards");
    }
    if found.len() == 1 {
        return Ok(vec![outside
            .into_iter()
            .chain(hollows.into_iter().flatten())
            .collect()]);
    }
    if !hollows.is_empty() {
        return unsupported("it is hollow and in pieces");
    }
    if found.iter().filter(|piece| piece.len() == 1).count() > 1 {
        return unsupported("it has several pieces of a single face");
    }
    Ok(found)
}

/// Triangles that tell how the faces hang together.
pub(super) fn coarse(
    topology: &Topology,
    solid: SolidId,
) -> Result<(TriangleMesh, Vec<u32>), (&'static str, String)> {
    tessellate_solid_grouped_with_tolerance(topology, solid, 1e9, 0.12)
        .map_err(|error| ("untriangulated", error.to_string()))
}

/// "body 3" or "bodies 1, 2 and 4", counted from one as the app shows them.
pub fn names(bodies: &[u32]) -> String {
    let all: Vec<String> = bodies.iter().map(|body| (body + 1).to_string()).collect();
    match &all[..] {
        [] => "no body".to_owned(),
        [one] => format!("body {one}"),
        [most @ .., last] => format!("bodies {} and {last}", most.join(", ")),
    }
}
