//! Joins bodies before they are meshed.
//!
//! The kernel joins two bodies exactly and says for each face of the result
//! from which face it comes. Where faces of both lie on each other it names one
//! of them, so [`super::origins`] looks for the others and checks what it said.
//!
//! The boolean operations of the kernel are more code than all else together, so
//! all of this is behind the feature `joining`.

use super::bodies::{coarse, names, Body};
use super::origins::{origins, Look};
use crate::{check_closed, pieces, refusal, signed_volume, Refusal};
use remus_operations::boolean::{boolean_with_entity_evolution, BooleanOp};
use remus_operations::measure::solid_bounding_box;
use remus_topology::explorer::solid_faces;
use remus_topology::solid::SolidId;
use remus_topology::Topology;
use std::collections::HashMap;

/// The lowest and the highest corner of the box around a body.
type Around = [[f64; 3]; 2];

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
