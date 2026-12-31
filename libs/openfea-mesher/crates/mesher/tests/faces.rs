//! Sizes asked for on single faces, together with everything else that has a
//! say in the size of the elements.

#![allow(clippy::unwrap_used, clippy::panic)]

use std::f64::consts::PI;

use openfea_mesher::remus::RemusSolid;
use openfea_mesher::{
    FaceSize, MeshError, MeshOptions, Outcome, SolidMesh, Unused, mesh_quadratic,
    mesh_quadratic_with, mesh_solid, mesh_solid_with,
};
use openfea_tetra::math::Point3;
use remus_math::mat::Mat4;
use remus_operations::boolean::{BooleanOp, boolean};
use remus_operations::primitives::{make_box, make_cylinder, make_torus};
use remus_operations::transform::transform_solid;
use remus_topology::Topology;
use remus_topology::solid::SolidId;

const fn rule(face: u32, size: f64) -> FaceSize {
    FaceSize { face, size }
}

fn limited(size: f64, nodes: usize) -> MeshOptions {
    MeshOptions {
        max_nodes: Some(nodes),
        ..MeshOptions::new(size)
    }
}

/// 100 by 60 by 10 with a bore of radius 8 in the middle.
fn bored_plate(topo: &mut Topology) -> SolidId {
    let plate = make_box(topo, 100.0, 60.0, 10.0).unwrap();
    let tool = make_cylinder(topo, 8.0, 20.0).unwrap();
    transform_solid(topo, tool, &Mat4::translation(50.0, 30.0, -5.0)).unwrap();
    boolean(topo, BooleanOp::Cut, plate, tool).unwrap()
}

/// A tube along z from zero.
fn tube(topo: &mut Topology, r: f64, wall: f64, length: f64) -> SolidId {
    let rod = make_cylinder(topo, r, length).unwrap();
    let bore = make_cylinder(topo, r - wall, length + 20.0).unwrap();
    transform_solid(topo, bore, &Mat4::translation(0.0, 0.0, -10.0)).unwrap();
    boolean(topo, BooleanOp::Cut, rod, bore).unwrap()
}

/// The number of the face all of whose triangles have their corners where
/// `is_there` says.
fn face(mesh: &SolidMesh<'_>, is_there: impl Fn(Point3) -> bool) -> u32 {
    let faces = 0..mesh.surface.carriers.len() as u32;
    let own = |face: u32| {
        let all = mesh.surface.triangles.iter().zip(&mesh.surface.tags);
        all.filter(move |(_, tag)| **tag == face)
            .flat_map(|(t, _)| t.map(|v| mesh.positions[v as usize]))
    };
    let mut found = faces.filter(|&face| own(face).all(&is_there));
    let face = found.next().unwrap();
    assert!(found.next().is_none());
    face
}

/// The size used on the only face, and the mean and the largest edge there.
fn applied(mesh: &SolidMesh<'_>) -> [f64; 3] {
    match mesh.sized_faces[..] {
        [one] => match one.outcome {
            Outcome::Applied {
                used_size,
                mean_edge,
                longest_edge,
            } => [used_size, mean_edge, longest_edge],
            Outcome::Unused(why) => panic!("{why:?}"),
        },
        _ => panic!("{:?}", mesh.sized_faces),
    }
}

/// All edges of the elements: their middles and lengths.
fn edges(mesh: &SolidMesh<'_>) -> Vec<(Point3, f64)> {
    let mut all: Vec<[u32; 2]> = Vec::new();
    for t in &mesh.tets {
        for i in 0..4 {
            all.extend((0..i).map(|j| [t[i].min(t[j]), t[i].max(t[j])]));
        }
    }
    all.sort_unstable();
    all.dedup();
    let measured = |ends: [u32; 2]| {
        let [p, q] = ends.map(|v| mesh.positions[v as usize]);
        (p + (q - p) * 0.5, (q - p).length())
    };
    all.into_iter().map(measured).collect()
}

/// Mean and largest length of the edges whose distance is in a range.
fn between(all: &[(Point3, f64)], range: [f64; 2], away: impl Fn(Point3) -> f64) -> [f64; 2] {
    let near = all.iter().filter(|(p, _)| {
        let d = away(*p);
        d >= range[0] && d < range[1]
    });
    let (sum, count, most) = near.fold((0.0, 0.0, 0.0_f64), |(sum, count, most), (_, l)| {
        (sum + l, count + 1.0, most.max(*l))
    });
    assert!(count > 0.0);
    [sum / count, most]
}

#[test]
fn a_face_gets_its_size_and_it_grows_by_half_the_distance() {
    let mut topo = Topology::new();
    let solid = make_box(&mut topo, 80.0, 60.0, 40.0).unwrap();
    let part = RemusSolid::new(&topo, solid).unwrap();
    let options = MeshOptions::new(10.0);
    let plain = mesh_solid(&part, &options).unwrap();
    let low = face(&plain, |p| p.0[2].abs() < 1e-9);
    let mesh = mesh_solid_with(&part, &options, &[rule(low, 2.0)]).unwrap();
    let [used, mean, longest] = applied(&mesh);
    assert!((used - 2.0).abs() < 1e-12);
    assert!((1.7..=2.2).contains(&mean), "{mean}");
    assert!(longest <= 2.0 * 1.5, "{longest}");
    // On the surface and inside.
    let all = edges(&mesh);
    for from in [0.0, 2.0, 4.0, 8.0, 12.0, 16.0, 24.0] {
        let to = from + 2.0;
        let [mean, most] = between(&all, [from, to], |p| p.0[2]);
        let size = |d: f64| (0.5 * d + 2.0).min(10.0);
        assert!(
            mean > 0.7 * size(from) && mean < 1.2 * size(to),
            "{from}: {mean}"
        );
        assert!(most < 1.75 * size(to), "{from}: {most}");
    }
    // Without the rule the edges on the face are as long as everywhere.
    let [before, _] = between(&edges(&plain), [0.0, 1e-9], |p| p.0[2]);
    assert!(before > 8.0, "{before}");
    // Elsewhere it is as it was.
    let [before, _] = between(&edges(&plain), [30.0, 41.0], |p| p.0[2]);
    let [after, _] = between(&all, [30.0, 41.0], |p| p.0[2]);
    assert!((after / before - 1.0).abs() < 0.1, "{before} {after}");
}

#[test]
fn the_wall_of_a_hole_is_refined_alone() {
    let mut topo = Topology::new();
    let solid = bored_plate(&mut topo);
    let part = RemusSolid::new(&topo, solid).unwrap();
    let options = MeshOptions::new(8.0);
    let away = |p: Point3| (p.0[0] - 50.0).hypot(p.0[1] - 30.0) - 8.0;
    let plain = mesh_solid(&part, &options).unwrap();
    let wall = face(&plain, |p| away(p).abs() < 1e-6);
    // Below the least size for curvature, which is 1.6.
    let (mesh, ten) = mesh_quadratic_with(&part, &options, &[rule(wall, 1.0)]).unwrap();
    let [_, mean, longest] = applied(&mesh);
    assert!((0.85..=1.1).contains(&mean), "{mean}");
    assert!(longest < 1.5, "{longest}");
    let volume = 10.0 * (100.0 * 60.0 - PI * 64.0);
    assert!((ten.report.volume / volume - 1.0).abs() < 1e-6);
    // As fine everywhere it needs many times the nodes.
    let fine = mesh_solid(&part, &MeshOptions::new(1.0)).unwrap();
    assert!(4 * mesh.ten_node_count() < fine.ten_node_count());
}

/// Curvature and a thin wall ask for less than the rule does, and get it.
#[test]
fn a_size_on_a_face_never_makes_its_elements_larger() {
    let mut topo = Topology::new();
    let ring = make_torus(&mut topo, 20.0, 3.0, 16).unwrap();
    let sheet = make_box(&mut topo, 60.0, 40.0, 1.0).unwrap();
    for (solid, size) in [(ring, 6.0), (sheet, 9.0)] {
        let part = RemusSolid::new(&topo, solid).unwrap();
        let options = MeshOptions::new(10.0);
        let plain = mesh_solid(&part, &options).unwrap();
        let faces = 0..plain.surface.carriers.len() as u32;
        let rules: Vec<FaceSize> = faces.map(|face| rule(face, size)).collect();
        let mesh = mesh_solid_with(&part, &options, &rules).unwrap();
        assert!(mesh.tets.len() as f64 > 0.97 * plain.tets.len() as f64);
        for one in &mesh.sized_faces {
            assert!(
                matches!(one.outcome, Outcome::Applied { mean_edge, .. } if mean_edge < 0.7 * size)
            );
        }
    }
}

/// All sizes grow by the same factor.
#[test]
fn a_node_limit_makes_the_elements_on_the_face_larger_too() {
    let mut topo = Topology::new();
    let solid = bored_plate(&mut topo);
    let part = RemusSolid::new(&topo, solid).unwrap();
    let plain = mesh_solid(&part, &MeshOptions::new(8.0)).unwrap();
    let wall = face(&plain, |p| {
        ((p.0[0] - 50.0).hypot(p.0[1] - 30.0) - 8.0).abs() < 1e-6
    });
    let free = mesh_solid_with(&part, &MeshOptions::new(8.0), &[rule(wall, 0.8)]).unwrap();
    let limit = free.ten_node_count() / 3;
    let (mesh, ten) = mesh_quadratic_with(&part, &limited(8.0, limit), &[rule(wall, 0.8)]).unwrap();
    assert!(ten.positions.len() <= limit);
    let made = mesh.coarsened.unwrap();
    assert!(made.factor > 1.2);
    let [used, mean, _] = applied(&mesh);
    assert!((used - 0.8 * made.factor).abs() < 1e-9);
    assert!((0.8..=1.15).contains(&(mean / used)), "{mean} {used}");
    // A size a million times too small still leads to a mesh.
    let tiny = rule(wall, 1e-6);
    let mesh = mesh_solid_with(&part, &limited(8.0, 20_000), &[tiny]).unwrap();
    assert!(mesh.ten_node_count() <= 20_000);
    assert!(mesh.ten_node_count() > 8_000, "{}", mesh.ten_node_count());
}

#[test]
fn sizes_far_too_small_on_a_face_are_refused_at_once() {
    let mut topo = Topology::new();
    let solid = bored_plate(&mut topo);
    let part = RemusSolid::new(&topo, solid).unwrap();
    for size in [0.01, 1e-6, 1e-100, 1e-300] {
        let refused = mesh_solid_with(&part, &MeshOptions::new(8.0), &[rule(0, size)]);
        assert!(
            matches!(refused, Err(MeshError::TooManyTriangles { .. })),
            "{size}"
        );
    }
    for size in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        let refused = mesh_quadratic_with(&part, &MeshOptions::new(8.0), &[rule(0, size)]);
        assert!(
            matches!(
                refused,
                Err(MeshError::InvalidOption {
                    name: "face_sizes",
                    ..
                })
            ),
            "{size}"
        );
    }
}

#[test]
fn sizes_that_can_not_be_applied_change_nothing_and_say_why() {
    let mut topo = Topology::new();
    let solid = bored_plate(&mut topo);
    let part = RemusSolid::new(&topo, solid).unwrap();
    for options in [MeshOptions::new(8.0), limited(4.0, 9_000)] {
        let size = options.max_size;
        let (plain, ten) = mesh_quadratic(&part, &options).unwrap();
        let rules = [rule(0, size), rule(1, 2.0 * size), rule(99, 1.0)];
        let (mesh, same) = mesh_quadratic_with(&part, &options, &rules).unwrap();
        assert_eq!(ten, same);
        assert_eq!(plain.tets, mesh.tets);
        assert!(plain.sized_faces.is_empty());
        let why = [Unused::NotFiner, Unused::NotFiner, Unused::NoSuchFace];
        for ((made, asked), why) in mesh.sized_faces.iter().zip(&rules).zip(why) {
            assert_eq!((made.face, made.requested_size), (asked.face, asked.size));
            assert_eq!(made.outcome, Outcome::Unused(why));
        }
    }
}

/// Nothing is drawn out where the size of the end is felt.
#[test]
fn elements_get_longer_only_beyond_where_a_face_is_felt() {
    let mut topo = Topology::new();
    let solid = make_box(&mut topo, 10.0, 10.0, 3000.0).unwrap();
    let part = RemusSolid::new(&topo, solid).unwrap();
    let options = limited(6.0, 8_000);
    let plain = mesh_solid(&part, &options).unwrap();
    let end = face(&plain, |p| p.0[2].abs() < 1e-9);
    let from = |mesh: &SolidMesh<'_>| {
        let [run] = mesh.stretched.as_ref().unwrap().runs[..] else {
            panic!("one piece")
        };
        run.ends[0].0[2].min(run.ends[1].0[2])
    };
    assert!(from(&plain) < 12.0);
    let (mesh, ten) = mesh_quadratic_with(&part, &options, &[rule(end, 1.0)]).unwrap();
    assert!(ten.positions.len() <= 8_000 && mesh.coarsened.is_none());
    // The size is 6 from a distance of 10 on.
    assert!(from(&mesh) > 20.0, "{}", from(&mesh));
    let [_, mean, longest] = applied(&mesh);
    assert!(
        (0.85..=1.1).contains(&mean) && longest < 1.5,
        "{mean} {longest}"
    );
    let [mean, most] = between(&edges(&mesh), [4.0, 6.0], |p| p.0[2]);
    assert!((2.5..=5.0).contains(&mean) && most < 7.5, "{mean} {most}");
}

/// The face runs along the pipe. Around it the elements are as small as asked
/// for, and along it they are longer, which the answer says.
#[test]
fn a_face_along_a_straight_piece_keeps_its_size_across() {
    let mut topo = Topology::new();
    let solid = tube(&mut topo, 20.0, 5.0, 2000.0);
    let part = RemusSolid::new(&topo, solid).unwrap();
    let options = limited(12.0, 60_000);
    let plain = mesh_solid(&part, &options).unwrap();
    let radius = |p: Point3| p.0[0].hypot(p.0[1]);
    let bore = face(&plain, |p| (radius(p) - 15.0).abs() < 1e-6);
    let (mesh, ten) = mesh_quadratic_with(&part, &options, &[rule(bore, 3.0)]).unwrap();
    assert!(ten.positions.len() <= 60_000 && mesh.coarsened.is_none());
    assert!(mesh.stretched.as_ref().unwrap().factor > 1.5);
    let [used, mean, longest] = applied(&mesh);
    assert!((used - 3.0).abs() < 1e-12);
    assert!(mean > 3.0 && longest > 6.0, "{mean} {longest}");
    let around = |r: f64| {
        let at = |v: u32| mesh.surface.positions[v as usize];
        let sides = mesh
            .surface
            .triangles
            .iter()
            .flat_map(|t| [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]].map(|side| side.map(at)));
        let on = |p: Point3| (radius(p) - r).abs() < 1e-6 && (p.0[2] - 1000.0).abs() < 500.0;
        let level = sides.filter(|[p, q]| on(*p) && on(*q) && (p.0[2] - q.0[2]).abs() < 1e-6);
        level.map(|[p, q]| (q - p).length()).fold(0.0, f64::max)
    };
    assert!(around(15.0) < 3.0 * 1.5, "{}", around(15.0));
    // On the other side of the wall the size is 5.5.
    assert!(around(20.0) < 5.5 * 1.5, "{}", around(20.0));
}

/// Neither the size of the mesh nor what was asked for on the face hangs on the
/// last digit of a coordinate or a size.
#[test]
fn the_last_digit_does_not_decide_about_a_size_on_a_face() {
    let mesh = |turn: f64, by: f64| {
        let mut topo = Topology::new();
        let solid = bored_plate(&mut topo);
        transform_solid(&mut topo, solid, &Mat4::rotation_z(turn)).unwrap();
        let part = RemusSolid::new(&topo, solid).unwrap();
        let options = MeshOptions::new(8.0 * by);
        let faces = part_faces(&part, &options);
        let mesh = mesh_solid_with(&part, &options, &[rule(faces, 1.5 * by)]).unwrap();
        let [_, mean, _] = applied(&mesh);
        (mesh.ten_node_count() as f64, mean)
    };
    let (nodes, mean) = mesh(0.0, 1.0);
    for (turn, by) in [
        (1e-15, 1.0),
        (0.0, 1.0 + 1e-15),
        (0.0, 1.0 - 1e-15),
        (0.3, 1.0),
    ] {
        let (other, edge) = mesh(turn, by);
        assert!(
            (other / nodes - 1.0).abs() < 0.05,
            "{turn} {by}: {nodes} {other}"
        );
        assert!(
            (edge / mean - 1.0).abs() < 0.03,
            "{turn} {by}: {mean} {edge}"
        );
    }
}

/// The wall of the hole, which is the only round face.
fn part_faces(part: &RemusSolid<'_>, options: &MeshOptions) -> u32 {
    let plain = mesh_solid(part, options).unwrap();
    let round = plain.surface.carriers.iter().position(|c| !c.is_planar());
    round.unwrap() as u32
}

/// How much larger than the rule wants the elements inside get, most of all: their
/// longest edge over the size at their middle, `size` and half the distance `away`
/// from the face. Those with a side on the surface have the size of that.
fn largest_inside(mesh: &SolidMesh<'_>, size: f64, away: impl Fn(Point3) -> f64) -> f64 {
    let outer = mesh.surface.positions.len() as u32;
    let inner = mesh
        .tets
        .iter()
        .filter(|t| t.iter().filter(|v| **v < outer).count() < 3);
    let part = |t: &[u32; 4]| {
        let p = t.map(|v| mesh.positions[v as usize]);
        let middle = p[0] + ((p[1] - p[0]) + (p[2] - p[0]) + (p[3] - p[0])) * 0.25;
        let edges = [(0, 1), (0, 2), (0, 3), (1, 2), (1, 3), (2, 3)];
        let longest = edges
            .map(|(i, j)| (p[j] - p[i]).length())
            .into_iter()
            .fold(0.0, f64::max);
        longest / (0.5 * away(middle) + size).min(mesh.surface.size.max_size())
    };
    inner.map(part).fold(0.0, f64::max)
}

/// The end of a narrow pocket is small and in the middle of a block, whose walls
/// are far away and coarse.
#[test]
fn a_size_on_a_face_holds_inside_between_coarse_walls() {
    for (block, pocket, size) in [
        ([40.0, 40.0, 40.0], 2.0, 0.5),
        ([40.0, 40.0, 40.0], 2.0, 0.25),
        ([60.0, 60.0, 24.0], 1.0, 0.25),
        ([100.0, 30.0, 30.0], 3.0, 0.4),
    ] {
        let mut topo = Topology::new();
        let [x, y, z] = block;
        let solid = make_box(&mut topo, x, y, z).unwrap();
        let tool = make_box(&mut topo, pocket, pocket, z).unwrap();
        let to = Mat4::translation(0.5 * (x - pocket), 0.5 * (y - pocket), 0.5 * z);
        transform_solid(&mut topo, tool, &to).unwrap();
        let solid = boolean(&mut topo, BooleanOp::Cut, solid, tool).unwrap();
        let part = RemusSolid::new(&topo, solid).unwrap();
        let options = MeshOptions::new(x);
        let plain = mesh_solid(&part, &options).unwrap();
        let floor = face(&plain, |p| (p.0[2] - 0.5 * z).abs() < 1e-9);
        let mesh = mesh_solid_with(&part, &options, &[rule(floor, size)]).unwrap();
        let away = |p: Point3| {
            let side = |k: usize, l: f64| ((p.0[k] - 0.5 * l).abs() - 0.5 * pocket).max(0.0);
            side(0, x).hypot(side(1, y)).hypot(p.0[2] - 0.5 * z)
        };
        let most = largest_inside(&mesh, size, away);
        // Up to 2.08 where only the corners of the elements were asked.
        assert!(most < 1.8, "{block:?}: {most}");
    }
}

/// A general size far above the part is as good as one of the part, and one that
/// is hardly a number at all does not switch the others off.
#[test]
fn no_size_is_too_large_or_too_small_for_the_others() {
    let mut topo = Topology::new();
    let solid = make_box(&mut topo, 10.0, 10.0, 10.0).unwrap();
    let part = RemusSolid::new(&topo, solid).unwrap();
    let made = |size: f64, small: f64, nodes| {
        mesh_solid_with(&part, &limited(size, nodes), &[rule(0, small)])
    };
    for general in [20.0, 1e30, 1.79e308, f64::MAX] {
        let mesh = made(general, 0.1, 500).unwrap();
        assert!(mesh.ten_node_count() <= 500);
        let [used, mean, longest] = applied(&mesh);
        let coarser = mesh.coarsened.unwrap();
        assert!((used - 0.1 * coarser.factor).abs() < 1e-12 * used);
        assert!(coarser.factor.is_finite() && coarser.used_size.is_finite());
        assert!(mean < 1.3 * used, "{general}: {mean} for {used}");
        assert!(longest < 2.0 * used, "{general}: {longest} for {used}");
        // Without a limit it is there at once.
        let mesh = made(general, 1.0, 100_000).unwrap();
        let [used, mean, _] = applied(&mesh);
        assert!((used - 1.0).abs() < 1e-12 && mean < 1.3 && mesh.coarsened.is_none());
    }
    for small in [1e-9, 1e-30, 1e-300, 5e-324] {
        for general in [5.0, f64::MAX] {
            match made(general, small, 500) {
                Ok(mesh) => {
                    let [used, mean, _] = applied(&mesh);
                    assert!(mean < 1.3 * used, "{small} {general}: {mean} for {used}");
                }
                Err(e) => assert!(matches!(e, MeshError::TooManyNodes { .. }), "{e}"),
            }
            let all = mesh_solid_with(&part, &MeshOptions::new(general), &[rule(0, small)]);
            assert!(all.is_err(), "{small} {general}");
        }
    }
}
