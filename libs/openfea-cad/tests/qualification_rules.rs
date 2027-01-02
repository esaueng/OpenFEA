//! Tests of the rules in `qualification.rs`: each one has to find the fault that
//! it is there for.

#![allow(clippy::unwrap_used)]

#[allow(dead_code)]
mod qualification;

use openfea_cad::mesh::BodyMesh;
use openfea_mesher::{Outcome as Applied, Straightened, Unused};
use qualification::{
    check, check_pieces, faults_of, judge, mesh, mesh_together, read_lists, read_part, run_all,
    thread_count, tries, Expected, List, Open, Outcome, Part, Pieces, Row, Source,
};
use std::collections::BTreeMap;

fn list() -> List {
    read_lists().0
}

fn part<'a>(list: &'a mut List, name: &str) -> &'a mut Part {
    list.parts
        .iter_mut()
        .find(|part| part.name == name)
        .unwrap()
}

/// The bar of 200 x 20 x 20 mm at its medium size.
fn bar() -> (List, BodyMesh, Expected) {
    let (mut list, bodies) = read_lists();
    let bar = part(&mut list, "beam-mm");
    let (bytes, expected) = read_part(bar, &bodies).unwrap();
    let made = mesh(bar, bar.sizes["medium"], &bytes).unwrap();
    assert_eq!(check(bar, &made, &expected).faults, Vec::<String>::new());
    (list, made, expected)
}

fn faults(list: &mut List, made: &BodyMesh, expected: &Expected) -> Vec<String> {
    check(part(list, "beam-mm"), made, expected).faults
}

/// Corners of a boundary triangle.
fn corners(made: &BodyMesh, triangle: usize) -> [[f64; 3]; 3] {
    let [a, b, c, ..] = made.mesh.triangles[triangle];
    [a, b, c].map(|v| made.mesh.positions[v as usize].0)
}

/// A straight edge between two triangles of one face takes nothing from the
/// face, so the area has to be as right as without it.
#[test]
fn a_straight_edge_inside_a_face_excuses_no_area() {
    let (mut list, mut made, mut expected) = bar();
    // An edge inside face 0, which is flat, and a place beside its middle.
    let of_face = |k: &usize| made.mesh.tags[*k] == 0;
    let mut seen = BTreeMap::new();
    let mut inside = None;
    for k in (0..made.mesh.tags.len()).filter(of_face) {
        let nodes = made.mesh.triangles[k];
        for side in 0..3 {
            if let Some(ends) = seen.insert(nodes[3 + side], (k, side)) {
                inside = inside.or(Some((nodes[3 + side], ends)));
            }
        }
    }
    let (node, (k, side)) = inside.unwrap();
    let ends = [side, (side + 1) % 3].map(|i| corners(&made, k)[i]);
    let [along, over] = [0, 1].map(|i| ends[1][i] - ends[0][i]);
    let length = along.hypot(over);
    // A tenth of its length to the side, on the face.
    let mut at = made.mesh.positions[node as usize];
    at.0[0] -= 0.1 * over;
    at.0[1] += 0.1 * along;
    assert!(ends.iter().all(|end| end[2] == 0.0), "{ends:?}");
    made.mesh.straightened.push(Straightened {
        node,
        faces: [0, 0],
        at,
        by: 0.1 * length,
        length,
    });
    assert_eq!(faults(&mut list, &made, &expected), Vec::<String>::new());

    // Half of what was allowed for such an edge before.
    let excused = 0.1 * length * length * 2.0 / 3.0 / expected.faces[0].area;
    expected.faces[0].area *= 1.0 + 0.005 + excused;
    let found = faults(&mut list, &made, &expected);
    assert!(
        found.len() == 1 && found[0].starts_with("face 0 has area"),
        "{found:?}"
    );
}

/// The mesher can not excuse an area with a place that is not on the face.
#[test]
fn a_straight_edge_belongs_on_its_face() {
    let (mut list, mut made, expected) = bar();
    let node = made.mesh.triangles[0][3];
    let mut at = made.mesh.positions[node as usize];
    at.0.iter_mut().for_each(|x| *x += 1.0);
    let mut edge = Straightened {
        node,
        faces: [made.mesh.tags[0]; 2],
        at,
        by: 3.0_f64.sqrt(),
        length: 10.0,
    };
    made.mesh.straightened.push(edge);
    let found = faults(&mut list, &made, &expected);
    assert!(found.iter().any(|f| f.contains("not on it")), "{found:?}");
    edge.by = 0.1;
    made.mesh.straightened = vec![edge];
    let found = faults(&mut list, &made, &expected);
    assert!(
        found[0].contains("is not where it is said to be"),
        "{found:?}"
    );
}

/// Two patches of the same size on opposite faces with each other's number leave
/// the area and the centre of both faces as they are.
#[test]
fn every_triangle_is_on_its_own_face() {
    let (mut list, mut made, expected) = bar();
    let area = |k: usize| {
        let [a, b, c] = corners(&made, k);
        let [u, v] = [b, c].map(|p| [0, 1, 2].map(|i| p[i] - a[i]));
        let normal = [0, 1, 2].map(|i| {
            let (j, k) = ((i + 1) % 3, (i + 2) % 3);
            u[j] * v[k] - u[k] * v[j]
        });
        normal.iter().map(|x| x * x).sum::<f64>().sqrt() / 2.0
    };
    // The bottom and the face across from it.
    let across = (0..expected.faces.len())
        .find(|&f| {
            let [from, to] = [0, f].map(|f| expected.faces[f].center);
            from[..2] == to[..2] && from[2] != to[2]
        })
        .unwrap() as u32;
    let of = |face: u32| -> Vec<usize> {
        let all = 0..made.mesh.tags.len();
        all.filter(|&k| made.mesh.tags[k] == face).collect()
    };
    let (below, above) = (of(0), of(across));
    // The two triangles that are most alike.
    let pairs = below
        .iter()
        .flat_map(|&i| above.iter().map(move |&k| (i, k)));
    let unlike = |&(i, k): &(usize, usize)| {
        let [a, b] = [i, k].map(|t| corners(&made, t));
        let apart = |i: usize| (0..3).map(|c| a[c][i] - b[c][i]).sum::<f64>().abs() / 3.0;
        (area(i) - area(k)).abs() + apart(0) + apart(1)
    };
    let (i, k) = pairs
        .min_by(|a, b| unlike(a).total_cmp(&unlike(b)))
        .unwrap();
    made.mesh.tags.swap(i, k);
    let found = faults(&mut list, &made, &expected);
    assert!(
        found.len() == 2
            && found
                .iter()
                .all(|f| f.starts_with("1 triangles have the number")),
        "{found:?}"
    );
}

/// A boundary triangle that is not the outer face of an element can fold without
/// changing area, centre, volume or the shape of the elements by much.
#[test]
fn a_folded_boundary_triangle_is_no_face_of_an_element() {
    let (mut list, mut made, expected) = bar();
    made.mesh.triangles[0][3] = made.mesh.triangles[0][0];
    let found = faults(&mut list, &made, &expected);
    assert_eq!(
        found,
        [
            "1 boundary triangles are not outer faces of the elements, or there twice",
            "1 outer faces of the elements have no boundary triangle"
        ]
    );
}

/// What is folded counts in full where no edge was put back.
#[test]
fn folds_in_the_mesh_add_to_the_area() {
    let (mut list, mut made, expected) = bar();
    for (nodes, tag) in made.mesh.triangles.iter_mut().zip(&made.mesh.tags) {
        if *tag == 0 {
            nodes[3] = nodes[0];
        }
    }
    let found = faults(&mut list, &made, &expected);
    assert!(
        found.iter().any(|f| f.starts_with("face 0 has area")),
        "{found:?}"
    );
}

#[test]
fn the_boundary_is_all_of_the_outer_faces_once() {
    let twice = "1 boundary triangles are not outer faces of the elements, or there twice";
    let without = "1 outer faces of the elements have no boundary triangle";
    let (mut list, mut made, expected) = bar();
    let whole = made.mesh.triangles.clone();
    let tags = made.mesh.tags.clone();

    made.mesh.triangles.pop();
    made.mesh.tags.pop();
    let found = faults(&mut list, &made, &expected);
    assert!(found.iter().any(|f| f == without), "{found:?}");
    assert!(found.iter().all(|f| f != twice), "{found:?}");

    (made.mesh.triangles, made.mesh.tags) = (whole.clone(), tags.clone());
    made.mesh.triangles.push(whole[0]);
    made.mesh.tags.push(tags[0]);
    let found = faults(&mut list, &made, &expected);
    assert!(found.iter().any(|f| f == twice), "{found:?}");
    assert!(found.iter().all(|f| f != without), "{found:?}");

    // Turned inwards.
    (made.mesh.triangles, made.mesh.tags) = (whole.clone(), tags);
    let [a, b, c, ab, bc, ca] = whole[0];
    made.mesh.triangles[0] = [a, c, b, ca, bc, ab];
    let found = faults(&mut list, &made, &expected);
    assert!(found.iter().any(|f| f == twice), "{found:?}");
    assert!(found.iter().any(|f| f == without), "{found:?}");
}

/// A size on a face has to be applied, and the triangles there have to be as small.
#[test]
fn a_size_on_a_face_has_to_be_met() {
    let name = "validation-plate-fine-hole";
    let (mut list, bodies) = read_lists();
    let plate = part(&mut list, name);
    let (bytes, expected) = read_part(plate, &bodies).unwrap();
    let made = mesh(plate, plate.sizes["medium"], &bytes).unwrap();
    assert_eq!(check(plate, &made, &expected).faults, Vec::<String>::new());

    // Without them the hole has the size that its curvature asks for.
    let sizes = std::mem::take(&mut plate.face_sizes);
    let mut coarse = mesh(plate, plate.sizes["medium"], &bytes).unwrap();
    plate.face_sizes = sizes;
    let found = check(plate, &coarse, &expected).faults;
    assert!(
        found[0].contains("something about 0 sizes on faces"),
        "{found:?}"
    );
    // The mesher is not believed.
    coarse.face_sizes.clone_from(&made.face_sizes);
    let found = check(plate, &coarse, &expected).faults;
    assert!(
        found.len() == 1 && found[0].contains("where 1.5 was asked for"),
        "{found:?}"
    );
    let mut made = made;
    made.face_sizes[0].outcome = Applied::Unused(Unused::NotFiner);
    let found = check(plate, &made, &expected).faults;
    assert!(found[0].contains("was not applied"), "{found:?}");

    let faults = |list: &List| faults_of(list, &bodies);
    part(&mut list, name).face_sizes[0].size = 4.0;
    assert!(faults(&list)[0].contains("is not below all others"));
    part(&mut list, name).face_sizes.clear();
    assert!(faults(&list)[0].contains("a local size needs its faces"));
}

/// A part of several bodies at its medium size.
fn several(name: &str) -> (List, BodyMesh, Pieces, Expected) {
    let (mut list, bodies) = read_lists();
    let part = part(&mut list, name);
    let (bytes, expected) = read_part(part, &bodies).unwrap();
    let (made, pieces) = mesh_together(part, part.sizes["medium"], &bytes).unwrap();
    let found = check_pieces(part, &made, Some(&pieces), &expected).faults;
    assert_eq!(found, Vec::<String>::new());
    (list, made, pieces, expected)
}

/// What is said of the faces of joined bodies is not believed: which face of the
/// file a triangle is on, which are gone, and how much is left of the others.
#[test]
fn the_faces_of_joined_bodies_are_those_of_the_file() {
    let name = "overlapping-t-bar";
    let (mut list, made, mut pieces, mut expected) = several(name);
    let part = part(&mut list, name);
    let faults = |pieces: &Pieces, expected: &Expected| {
        check_pieces(part, &made, Some(pieces), expected).faults
    };

    // A face that is on one plane with another of the other body.
    let both = pieces.faces.iter().position(|on| on.len() == 2).unwrap();
    let second = pieces.faces[both].pop().unwrap();
    let found = faults(&pieces, &expected);
    let start = format!("face {second} has area");
    assert!(found[0].starts_with(&start), "{found:?}");
    pieces.faces[both].push(second);

    pieces.faces.swap(0, 1);
    let found = faults(&pieces, &expected);
    assert!(found.iter().any(|f| f.contains("not on it")), "{found:?}");
    pieces.faces.swap(0, 1);

    let gone = pieces.hidden.pop().unwrap();
    let found = faults(&pieces, &expected);
    assert!(
        found.len() == 1 && found[0].contains("are said to be inside"),
        "{found:?}"
    );
    pieces.hidden.push(gone);

    // As large as before it was joined.
    expected.faces[gone as usize].area = 200.0;
    let found = faults(&pieces, &expected);
    assert!(
        found[0] == format!("face {gone} has no triangles"),
        "{found:?}"
    );
    expected.faces[gone as usize].area = 0.0;

    let other = (0..expected.faces.len())
        .find(|face| expected.faces[*face].area > 0.0)
        .unwrap();
    expected.faces[other].area = 0.0;
    let found = faults(&pieces, &expected);
    assert!(
        found[0] == format!("face {other} has still triangles"),
        "{found:?}"
    );
}

/// Each body has a piece of its own, with all of its volume and only its faces.
#[test]
fn bodies_that_are_not_joined_are_not_mixed_up() {
    let name = "pin-in-block";
    let (mut list, made, mut pieces, mut expected) = several(name);
    let part = part(&mut list, name);
    let faults = |pieces: &Pieces, expected: &Expected| {
        check_pieces(part, &made, Some(pieces), expected).faults
    };

    let (first, second) = (pieces.bodies[0].0.clone(), pieces.bodies[1].0.clone());
    pieces.bodies[0].0.clone_from(&second);
    pieces.bodies[1].0 = first;
    let found = faults(&pieces, &expected);
    assert!(
        found.len() == 2 && found.iter().all(|f| f.contains("of another body")),
        "{found:?}"
    );
    pieces.bodies[1].0 = second;
    let found = faults(&pieces, &expected);
    assert!(
        found[0].contains("are made of the bodies [1, 1]"),
        "{found:?}"
    );

    let (_, _, pieces, _) = several(name);
    // The sum is right.
    expected.volumes[0] -= 1000.0;
    expected.volumes[1] += 1000.0;
    let found = faults(&pieces, &expected);
    assert!(
        found.len() == 1 && found[0].starts_with("the boundary encloses"),
        "{found:?}"
    );
}

/// What is said of common walls is not believed either.
#[test]
fn bodies_that_share_nodes_have_one_wall() {
    let name = "stepped-pin-shared";
    let (mut list, mut made, mut pieces, expected) = several(name);
    let faults = |list: &mut List, made: &BodyMesh, pieces: &Pieces| {
        check_pieces(part(list, name), made, Some(pieces), &expected).faults
    };
    let shared = |pieces: &mut Pieces| pieces.shared.take().unwrap();

    // A node that is there twice, with a number for each body.
    let mut common = shared(&mut pieces);
    let on_wall = made.mesh.triangles[common.walls[0].1[1][0]][0] as usize;
    let number = common.numbers[on_wall];
    common.numbers[on_wall] = u32::MAX;
    pieces.shared = Some(common);
    let found = faults(&mut list, &made, &pieces);
    assert!(
        found.len() == 2
            && found[0].starts_with("there are two nodes at")
            && found[1].starts_with("the bodies have other triangles"),
        "{found:?}"
    );
    let mut common = shared(&mut pieces);
    common.numbers[on_wall] = number;

    // A wall that is not named, and one that no faces have.
    let wall = common.walls.remove(0);
    pieces.shared = Some(common);
    let found = faults(&mut list, &made, &pieces);
    assert!(
        found.len() == 1 && found[0].ends_with("share no nodes"),
        "{found:?}"
    );
    let mut common = shared(&mut pieces);
    common.walls.insert(0, wall);
    common.walls[0].0[0] = vec![0];
    pieces.shared = Some(common);
    let found = faults(&mut list, &made, &pieces);
    assert!(
        found.len() == 2 && found[0].ends_with("do not touch"),
        "{found:?}"
    );
    let mut common = shared(&mut pieces);
    common.walls[0].0[0] = vec![part(&mut list, name).bodies.as_ref().unwrap().share[0].faces[0]];

    // Half of it.
    let half = common.walls[0].1[0].len() / 2;
    for own in &mut common.walls[0].1 {
        own.truncate(half);
    }
    pieces.shared = Some(common);
    let found = faults(&mut list, &made, &pieces);
    assert!(
        found.len() == 1 && found[0].contains("touch on"),
        "{found:?}"
    );

    // One number in two places.
    made.mesh.positions[on_wall].0[0] += 1e-9;
    let found = faults(&mut list, &made, &pieces);
    assert!(
        found.iter().any(|f| f.ends_with("is in two places")),
        "{found:?}"
    );
}

#[test]
fn several_bodies_say_what_is_known_of_them() {
    let (mut list, bodies) = read_lists();
    let mut found = |name: &str, change: fn(&mut Part)| {
        change(part(&mut list, name));
        let found = faults_of(&list, &bodies);
        list = read_lists().0;
        assert_eq!(found.len(), 1, "{found:?}");
        found[0].clone()
    };
    let together = |part: &mut Part| part.bodies = None;
    assert!(found("pin-in-block", together).contains("only several bodies"));
    let no_walls = |part: &mut Part| part.bodies.as_mut().unwrap().share.clear();
    assert!(found("pin-in-block-shared", no_walls).contains("only shared walls"));
    let joined = "pin-in-block-joined";
    let no_volume = |part: &mut Part| part.bodies.as_mut().unwrap().volumes.clear();
    assert!(found(joined, no_volume).contains("only joined bodies"));
    let no_place = |part: &mut Part| {
        let left = &mut part.bodies.as_mut().unwrap().left;
        let left = left.iter_mut().find(|left| left.area > 0.0);
        left.unwrap().center = None;
    };
    assert!(found(joined, no_place).contains("needs a centre"));
}

/// A fixture and a body of one name are two parts.
#[test]
fn a_part_is_known_by_its_source_too() {
    let name = "l-bracket-gusset";
    let (mut list, bodies) = read_lists();
    let mut other = read_lists().0;
    let at = other.parts.iter().position(|p| p.name == name).unwrap();
    let mut body = other.parts.swap_remove(at);
    // There is no such body, so it must not get the file of the fixture.
    body.source = Source::OpenZcad;
    list.parts.push(body);
    let tries = tries(&list, &[name.to_owned()]);
    let outcomes = run_all(&tries, &bodies, 2);
    for (place, job) in tries.iter().enumerate() {
        let is_fixture = job.part.source == Source::Fixture;
        assert_eq!(matches!(outcomes[&place], Outcome::Meshed(_)), is_fixture);
        assert_eq!(
            matches!(outcomes[&place], Outcome::Unreadable(_)),
            !is_fixture
        );
    }
    assert_eq!(tries.len(), 4);
}

/// The command line and the reports have the name alone.
#[test]
fn a_name_is_given_once() {
    let (mut list, bodies) = read_lists();
    assert_eq!(faults_of(&list, &bodies), Vec::<String>::new());
    let at = list.parts.iter().position(|p| p.name == "beam-mm").unwrap();
    let mut fixture = read_lists().0.parts.swap_remove(at);
    fixture.source = Source::Fixture;
    list.parts.push(fixture);
    let found = faults_of(&list, &bodies);
    assert!(
        found.contains(&"two parts of the list are called beam-mm".to_owned()),
        "{found:?}"
    );
}

fn meshed() -> Outcome {
    let (mut list, made, expected) = bar();
    Outcome::Meshed(check(part(&mut list, "beam-mm"), &made, &expected))
}

fn row(outcome: &mut Outcome) -> &mut Row {
    match outcome {
        Outcome::Meshed(row) => row,
        _ => unreachable!(),
    }
}

#[test]
fn no_try_is_left_out() {
    let list = list();
    let only = ["beam-mm".to_owned()];
    let tries = tries(&list, &only);
    assert_eq!(tries.len(), 2);
    let mut outcomes = BTreeMap::from([(0, meshed()), (1, meshed())]);
    assert_eq!(judge(&tries, &outcomes), Vec::<String>::new());

    row(outcomes.get_mut(&0).unwrap()).faults.push("bad".into());
    assert_eq!(judge(&tries, &outcomes), ["beam-mm at 6.73 (fine): bad"]);

    outcomes.insert(0, Outcome::Unreadable("no access".into()));
    let found = judge(&tries, &outcomes);
    assert_eq!(found, ["beam-mm at 6.73 (fine): no access"]);

    outcomes.remove(&0);
    let found = judge(&tries, &outcomes);
    assert_eq!(found, ["beam-mm at 6.73 (fine) was not tried"]);

    assert_eq!(judge(&[], &BTreeMap::new()), ["no part was tried"]);
}

#[test]
fn a_file_that_can_not_be_read_is_a_fault() {
    let (mut list, bodies) = read_lists();
    let bar = part(&mut list, "beam-mm");
    // A folder in place of a file is there and can not be read.
    bar.name = "../bodies".into();
    let missing = read_part(bar, &bodies).err().unwrap();
    assert!(missing.contains("can not be read"), "{missing}");
}

#[test]
fn no_threads_are_refused() {
    assert_eq!(thread_count("6"), Ok(6));
    for text in ["0", "", "-1", "all", "1.5"] {
        assert!(thread_count(text).is_err(), "{text}");
    }
}

#[test]
fn an_open_part_is_followed_by_size() {
    const REFUSAL: &str = "the surface mesh is not usable: triangle 1 (unmeshed)";
    let mut list = list();
    let (_, bodies) = read_lists();
    let name = "loft-square-to-round";
    // No part of the list is open now, so make one so.
    part(&mut list, name).not_meshed_yet = Some(Open {
        sizes: ["medium", "fine"].map(String::from).into(),
        refusal: "the surface mesh is not usable".into(),
        cause: "an example".into(),
    });
    let refused = || Outcome::Refused(REFUSAL.into());
    let only = [name.to_owned()];
    // Fine comes before medium.
    let judged = |list: &List, fine, medium| {
        let outcomes = BTreeMap::from([(0, fine), (1, medium)]);
        judge(&tries(list, &only), &outcomes)
    };
    assert_eq!(judged(&list, refused(), refused()), Vec::<String>::new());

    let found = judged(&list, refused(), meshed());
    assert!(
        found.len() == 1 && found[0].contains("(medium) is meshed now"),
        "{found:?}"
    );
    let found = judged(&list, refused(), Outcome::Refused("too large".into()));
    assert!(
        found.len() == 1 && found[0].contains("(medium): no mesh"),
        "{found:?}"
    );

    // Once the list says that only the fine size is open, the other one counts.
    let open = part(&mut list, name).not_meshed_yet.as_mut().unwrap();
    open.sizes.remove("medium");
    assert_eq!(faults_of(&list, &bodies), Vec::<String>::new());
    assert_eq!(judged(&list, refused(), meshed()), Vec::<String>::new());
    let found = judged(&list, refused(), refused());
    assert!(
        found.len() == 1 && found[0].contains("(medium): no mesh"),
        "{found:?}"
    );

    let open = part(&mut list, name).not_meshed_yet.as_mut().unwrap();
    open.sizes.clear();
    let found = faults_of(&list, &bodies);
    assert!(found[0].contains("at which of its sizes"), "{found:?}");
    let open = part(&mut list, name).not_meshed_yet.as_mut().unwrap();
    open.sizes.insert("huge".into());
    assert_eq!(faults_of(&list, &bodies).len(), 1);
}
