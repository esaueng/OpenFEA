//! The bodies of a file as the app counts them, and which of them are joined.
//!
//! The kernel joins two bodies exactly and says for each face of the result
//! from which face it comes. Where faces of both lie on each other it names one
//! of them, so [`super::origins`] looks for the others and checks what it said.

use super::origins::{origins, Look};
use crate::{
    check_closed, is_whole_ball, pieces, refusal, shells_of, signed_volume, Refusal, TriangleMesh,
};
use remus_operations::boolean::{boolean_with_entity_evolution, BooleanOp};
use remus_operations::measure::solid_bounding_box;
use remus_operations::tessellate::tessellate_solid_grouped_with_tolerance;
use remus_topology::explorer::solid_faces;
use remus_topology::face::FaceId;
use remus_topology::shell::Shell;
use remus_topology::solid::{Solid, SolidId};
use remus_topology::Topology;
use std::collections::HashMap;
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

/// The lowest and the highest corner of the box around a body.
type Around = [[f64; 3]; 2];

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
fn coarse(
    topology: &Topology,
    solid: SolidId,
) -> Result<(TriangleMesh, Vec<u32>), (&'static str, String)> {
    tessellate_solid_grouped_with_tolerance(topology, solid, 1e9, 0.12)
        .map_err(|error| ("untriangulated", error.to_string()))
}

/// In how many pieces a solid is. A hollow is not one of them.
fn count_pieces(topology: &Topology, solid: SolidId) -> Result<usize, String> {
    let (mesh, offsets) = coarse(topology, solid).map_err(|error| error.1)?;
    check_closed(&mesh, &offsets)?;
    let faces: Vec<_> = (0..offsets.len() - 1).map(|face| vec![face]).collect();
    let pieces = pieces(&mesh, &offsets, &faces);
    let outwards = |piece: &&Vec<Vec<usize>>| {
        signed_volume(&mesh, &offsets, piece.iter().flatten().copied()) > 0.0
    };
    Ok(pieces.iter().filter(outwards).count())
}

/// Join all of these that touch or overlap, directly or through others. Bodies
/// that only touch at a point or along a line stay apart where the kernel says
/// so.
///
/// The union does not depend on the order, but whether the kernel can make it
/// does: one inside another can be in its way as long as that is not there. So
/// after a refusal it starts again from the largest, and then from the last.
///
/// # Errors
/// The kernel can not join two of them, or it is not certain from which face of
/// the file each face comes.
pub fn join(topology: &mut Topology, bodies: Vec<Body>) -> Result<Vec<Body>, Refusal> {
    let mut all = Vec::with_capacity(bodies.len());
    for body in bodies {
        let around = around(topology, body.solid)?;
        all.push((body, around));
    }
    let size = |[low, high]: &Around| (0..3).map(|k| high[k] - low[k]).product::<f64>();
    let mut largest = all.clone();
    largest.sort_by(|a, b| size(&b.1).total_cmp(&size(&a.1)));
    let last = all.iter().rev().cloned().collect();
    let mut joined = join_in_order(topology, all.clone());
    for order in [largest, last] {
        if all.len() > 2 && joined.is_err() {
            joined = join_in_order(topology, order).or(joined);
        }
    }
    let mut joined = joined?;
    joined.sort_by_key(|body| body.bodies[0]);

    let all: Vec<Body> = all.into_iter().map(|body| body.0).collect();
    let looks = looks_at(topology, &all, &joined)?;
    for body in joined.iter_mut().filter(|body| body.bodies.len() > 1) {
        let parts: Vec<(&Body, &Look<'_>)> = all
            .iter()
            .zip(&looks)
            .filter(|(part, _)| body.bodies.contains(&part.bodies[0]))
            .filter_map(|(part, look)| Some((part, look.as_ref()?)))
            .collect();
        body.faces = origins(topology, body, &parts)
            .map_err(|what| refusal("unmeshed", format!("{}: {what}", names(&body.bodies))))?;
    }
    Ok(joined)
}

fn join_in_order(
    topology: &mut Topology,
    bodies: Vec<(Body, Around)>,
) -> Result<Vec<Body>, Refusal> {
    let mut left: Vec<Option<(Body, Around)>> = bodies.into_iter().map(Some).collect();
    // What came of each two that are still there: nothing in common, or why the
    // kernel could not join them. That may change when one of them grows.
    let mut tried: HashMap<(usize, usize), Option<String>> = HashMap::new();
    while let Some((i, j)) = next_two(&left, &tried) {
        let (Some((a, around_a)), Some((b, around_b))) = (&left[i], &left[j]) else {
            break;
        };
        let said = if meet(around_a, around_b) {
            fuse(topology, a, b)
        } else {
            Ok(None)
        };
        if let Ok(Some(both)) = said {
            let around = around(topology, both.solid)?;
            left[i] = Some((both, around));
            left[j] = None;
            tried.retain(|(a, b), _| ![i, j].iter().any(|k| k == a || k == b));
        } else {
            tried.insert((i, j), said.err());
        }
    }
    let failed = tried.into_iter().filter_map(|(k, said)| Some((k, said?)));
    if let Some(((i, j), said)) = failed.min() {
        let names = [i, j].map(|k| {
            let body = left[k].as_ref();
            body.map_or_else(String::new, |body| names(&body.0.bodies))
        });
        return Err(refusal(
            "unmeshed",
            format!("{} and {} can not be joined: {said}", names[0], names[1]),
        ));
    }
    Ok(left.into_iter().flatten().map(|body| body.0).collect())
}

/// The next two bodies that were not tried yet.
fn next_two(
    left: &[Option<(Body, Around)>],
    tried: &HashMap<(usize, usize), Option<String>>,
) -> Option<(usize, usize)> {
    let there = || (0..left.len()).filter(|&k| left[k].is_some());
    there()
        .flat_map(|i| there().filter(move |&j| j > i).map(move |j| (i, j)))
        .find(|two| !tried.contains_key(two))
}

/// A closer look at the bodies that were joined.
fn looks_at<'t>(
    topology: &'t Topology,
    all: &[Body],
    joined: &[Body],
) -> Result<Vec<Option<Look<'t>>>, Refusal> {
    let is_joined = |body: &Body| {
        let whole = |whole: &&Body| whole.bodies.contains(&body.bodies[0]);
        joined
            .iter()
            .find(whole)
            .is_some_and(|whole| whole.bodies.len() > 1)
    };
    all.iter()
        .map(|body| {
            is_joined(body)
                .then(|| Look::new(topology, body.solid))
                .transpose()
                .map_err(|what| refusal("unmeshed", format!("{}: {what}", names(&body.bodies))))
        })
        .collect()
}

/// The union of two bodies, or none if it is still in two pieces.
fn fuse(topology: &mut Topology, a: &Body, b: &Body) -> Result<Option<Body>, String> {
    let mut from: HashMap<usize, &Vec<u32>> = HashMap::new();
    for body in [a, b] {
        let faces = solid_faces(topology, body.solid).map_err(|error| error.to_string())?;
        from.extend(faces.iter().map(|face| face.index()).zip(&body.faces));
    }
    let (solid, made) = boolean_with_entity_evolution(topology, BooleanOp::Fuse, a.solid, b.solid)
        .map_err(|error| error.to_string())?;
    if count_pieces(topology, solid)? > 1 {
        return Ok(None);
    }
    let made: HashMap<usize, Option<usize>> = made.faces.into_iter().collect();
    let faces = solid_faces(topology, solid)
        .map_err(|error| error.to_string())?
        .iter()
        .map(|face| Some((*from.get(&(*made.get(&face.index())?)?)?).clone()))
        .collect::<Option<Vec<_>>>()
        .ok_or("the kernel does not say where a face comes from")?;
    let mut bodies = [&a.bodies[..], &b.bodies[..]].concat();
    bodies.sort_unstable();
    Ok(Some(Body {
        solid,
        bodies,
        faces,
    }))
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

fn around(topology: &Topology, solid: SolidId) -> Result<Around, Refusal> {
    let around =
        solid_bounding_box(topology, solid).map_err(|error| refusal("unmeasurable", error))?;
    Ok([around.min, around.max].map(|p| [p.x(), p.y(), p.z()]))
}

/// Whether two boxes meet, or come so close that the bodies in them may touch.
fn meet(a: &Around, b: &Around) -> bool {
    let size = (0..3).map(|k| a[1][k] - a[0][k]).fold(1.0, f64::max);
    let near = 1e-5 * size;
    (0..3).all(|k| a[0][k] <= b[1][k] + near && b[0][k] <= a[1][k] + near)
}
