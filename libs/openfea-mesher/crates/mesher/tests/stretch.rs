//! Longer elements along the straight pieces of long thin parts, where the
//! node limit needs them.

#![allow(clippy::unwrap_used)]

use std::f64::consts::{FRAC_PI_2, PI};

use openfea_mesher::remus::RemusSolid;
use openfea_mesher::stretch::LARGEST;
use openfea_mesher::{
    MeshError, MeshOptions, QuadraticMesh, SolidMesh, Stretching, mesh_quadratic, mesh_solid, sicn,
};
use openfea_tetra::math::Point3;
use remus_math::mat::Mat4;
use remus_operations::blend_ops::fillet_v2;
use remus_operations::boolean::{BooleanOp, boolean};
use remus_operations::primitives::{make_box, make_cylinder};
use remus_operations::transform::transform_solid;
use remus_topology::Topology;
use remus_topology::explorer::solid_edges;
use remus_topology::solid::SolidId;

/// A tube along z from zero, of outer radius `r` with a wall of `wall`.
fn tube(topo: &mut Topology, r: f64, wall: f64, length: f64) -> SolidId {
    let rod = make_cylinder(topo, r, length).unwrap();
    let bore = make_cylinder(topo, r - wall, length + 20.0).unwrap();
    transform_solid(topo, bore, &Mat4::translation(0.0, 0.0, -10.0)).unwrap();
    boolean(topo, BooleanOp::Cut, rod, bore).unwrap()
}

fn limited(size: f64, nodes: usize) -> MeshOptions {
    let mut options = MeshOptions::new(size);
    options.max_nodes = Some(nodes);
    options
}

/// The sides of the boundary triangles.
fn sides<'m>(mesh: &'m SolidMesh<'_>) -> impl Iterator<Item = [Point3; 2]> + 'm {
    let at = |v: u32| mesh.surface.positions[v as usize];
    let ends = |t: &[u32; 3]| [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]];
    let all = mesh.surface.triangles.iter().flat_map(ends);
    all.map(move |ends| ends.map(at))
}

/// The longest side with both ends where `is_there` says, and the longest
/// one measured square to z.
fn longest(mesh: &SolidMesh<'_>, is_there: impl Fn(Point3) -> bool) -> (f64, f64) {
    let (mut all, mut across) = (0.0_f64, 0.0_f64);
    for [p, q] in sides(mesh).filter(|s| s.iter().all(|&p| is_there(p))) {
        let d = q - p;
        all = all.max(d.length());
        across = across.max(d.0[0].hypot(d.0[1]));
    }
    assert!(all > 0.0);
    (all, across)
}

fn check(mesh: &SolidMesh<'_>, ten: &QuadraticMesh, volume: f64, limit: usize) -> Stretching {
    assert!(ten.positions.len() <= limit, "{}", ten.positions.len());
    assert!(ten.report.min_jacobian > 0.0);
    // The app refuses less.
    assert!(ten.report.min_sicn >= 0.05, "{}", ten.report.min_sicn);
    let off = (ten.report.volume / volume - 1.0).abs();
    assert!(off < 1e-3, "{off}");
    let made = mesh.stretched.clone().unwrap();
    assert!(made.factor > 1.0 && made.factor <= LARGEST);
    assert_eq!(made.max_nodes, limit);
    made
}

/// With equal sides it needs five times as many nodes, and larger elements
/// let the two walls cross.
#[test]
fn a_thin_tube_gets_longer_elements_and_not_larger_ones() {
    let mut topo = Topology::new();
    let solid = tube(&mut topo, 4.0, 1.0, 1200.0);
    let part = RemusSolid::new(&topo, solid).unwrap();
    let (mesh, ten) = mesh_quadratic(&part, &limited(5.0, 24_000)).unwrap();
    let made = check(&mesh, &ten, PI * 7.0 * 1200.0, 24_000);
    assert!(mesh.coarsened.is_none());
    assert!(ten.straightened.is_empty());
    let [run] = made.runs[..] else {
        unreachable!("{made:?}")
    };
    // Along the axis, up to a few widths from both ends.
    let mut ends = run.ends.map(|p| {
        assert!(p.0[0].hypot(p.0[1]) < 1e-6, "{p:?}");
        p.0[2]
    });
    ends.sort_by(f64::total_cmp);
    assert!(ends[0] > 8.0 && ends[0] < 20.0 && (ends[0] + ends[1] - 1200.0).abs() < 1e-6);
    // The nodes are on the exact faces and as close around the tube as ever.
    for p in &mesh.surface.positions {
        let r = p.0[0].hypot(p.0[1]);
        let is_end = p.0[2].abs() < 1e-9 || (p.0[2] - 1200.0).abs() < 1e-9;
        let is_wall = (r - 3.0).abs() < 1e-6 || (r - 4.0).abs() < 1e-6;
        assert!(is_end || is_wall, "{p:?}");
    }
    let (_, across) = longest(&mesh, |_| true);
    let (at_the_end, _) = longest(&mesh, |p| p.0[2] < 8.0);
    let (halfway, _) = longest(&mesh, |p| p.0[2] > 300.0 && p.0[2] < 900.0);
    assert!(across < 4.0, "{across}");
    assert!(at_the_end < 4.0, "{at_the_end}");
    assert!(halfway > 8.0 && halfway < 16.0, "{halfway}");
}

#[test]
fn a_mesh_within_the_limit_stays_as_it_is() {
    let mut topo = Topology::new();
    let solid = tube(&mut topo, 4.0, 1.0, 200.0);
    let part = RemusSolid::new(&topo, solid).unwrap();
    let (free, all) = mesh_quadratic(&part, &MeshOptions::new(5.0)).unwrap();
    let (kept, same) = mesh_quadratic(&part, &limited(5.0, all.positions.len() + 1)).unwrap();
    assert!(free.stretched.is_none() && kept.stretched.is_none() && kept.coarsened.is_none());
    assert_eq!(all.tets, same.tets);
    assert_eq!(all.positions, same.positions);
    // A little less does not need the largest stretch.
    let limit = all.positions.len() * 9 / 10;
    let (mesh, ten) = mesh_quadratic(&part, &limited(5.0, limit)).unwrap();
    let made = check(&mesh, &ten, PI * 7.0 * 200.0, limit);
    assert!(made.factor < 0.9 * LARGEST, "{}", made.factor);
    // Counted before a few nodes are added where elements would fold.
    let needed = made.needed_nodes.unwrap() as f64;
    assert!((needed / all.positions.len() as f64 - 1.0).abs() < 0.01);
}

#[test]
fn nothing_is_stretched_at_a_hole() {
    let mut topo = Topology::new();
    let pipe = tube(&mut topo, 6.0, 1.0, 500.0);
    let hole = make_cylinder(&mut topo, 1.5, 40.0).unwrap();
    let place = Mat4::translation(0.0, 0.0, 200.0) * Mat4::rotation_x(FRAC_PI_2);
    transform_solid(&mut topo, hole, &place).unwrap();
    let solid = boolean(&mut topo, BooleanOp::Cut, pipe, hole).unwrap();
    let part = RemusSolid::new(&topo, solid).unwrap();
    let (mesh, ten) = mesh_quadratic(&part, &limited(4.0, 25_000)).unwrap();
    let holes = 2.0 * PI * 1.5 * 1.5;
    let made = check(&mesh, &ten, PI * 11.0 * 500.0 - holes, 25_000);
    assert!(mesh.coarsened.is_none());
    assert_eq!(made.runs.len(), 2);
    for run in &made.runs {
        let [a, b] = run.ends.map(|p| p.0[2]);
        let is_apart = a.max(b) < 190.0 || a.min(b) > 210.0;
        assert!(is_apart, "{run:?}");
    }
    let (at_the_hole, _) = longest(&mesh, |p| (p.0[2] - 200.0).abs() < 10.0);
    assert!(at_the_hole < 5.0, "{at_the_hole}");
}

/// Elements of 8 mm and more can not follow a wall of 1 mm around a tube of
/// 22 mm, and larger ones even less. In the straight piece they are only as
/// large as the wall allows, and still the size asked for elsewhere.
#[test]
fn walls_that_cross_get_smaller_elements() {
    let mut topo = Topology::new();
    let solid = tube(&mut topo, 11.0, 1.0, 3000.0);
    let part = RemusSolid::new(&topo, solid).unwrap();
    assert!(mesh_quadratic(&part, &MeshOptions::new(40.0)).is_err());
    let limit = 90_000;
    let (mesh, ten) = mesh_quadratic(&part, &limited(40.0, limit)).unwrap();
    let made = check(&mesh, &ten, PI * 21.0 * 3000.0, limit);
    assert!(mesh.coarsened.is_none() && ten.straightened.is_empty());
    assert_eq!(made.needed_nodes, None);
    let (_, across) = longest(&mesh, |p| p.0[2] > 100.0 && p.0[2] < 2900.0);
    assert!(across < 6.0, "{across}");
}

/// Here the mesh of the size asked for is finished with fewer nodes than allowed,
/// but the wall is so thin for it that many edges would have to stay straight.
#[test]
fn curved_walls_that_cross_get_smaller_elements_too() {
    let mut topo = Topology::new();
    let solid = tube(&mut topo, 14.0, 1.5, 1500.0);
    let part = RemusSolid::new(&topo, solid).unwrap();
    let limit = 41_667;
    let (mesh, ten) = mesh_quadratic(&part, &limited(40.0, limit)).unwrap();
    let made = check(&mesh, &ten, PI * 26.5 * 1.5 * 1500.0, limit);
    assert!(mesh.coarsened.is_none() && ten.straightened.is_empty());
    assert!(made.needed_nodes.is_some_and(|n| n <= limit));
    assert!(ten.report.min_sicn > 0.1, "{}", ten.report.min_sicn);
}

/// The limit of the app.
const APP: usize = 166_666;

fn flattest(mesh: &SolidMesh<'_>) -> f64 {
    let all = 0..mesh.tets.len();
    all.map(|t| sicn(mesh.corners(t)))
        .fold(f64::INFINITY, f64::min)
}

/// 545, 429 and 343 times as long as wide. The last two need larger elements
/// round the tube than the wall asks for.
#[test]
fn stock_pipes_keep_the_size_asked_for() {
    for (r, across) in [(11.0, 1.0), (14.0, 1.0), (17.5, 1.5)] {
        let mut topo = Topology::new();
        let solid = tube(&mut topo, r, 1.0, 12_000.0);
        let part = RemusSolid::new(&topo, solid).unwrap();
        let (mesh, ten) = mesh_quadratic(&part, &limited(5.0, APP)).unwrap();
        let volume = PI * (2.0 * r - 1.0) * 12_000.0;
        let made = check(&mesh, &ten, volume, APP);
        assert!(mesh.coarsened.is_none() && ten.straightened.is_empty());
        assert!((ten.report.volume / volume - 1.0).abs() < 1e-4);
        assert!(
            made.across >= across && made.across < across + 0.5,
            "{made:?}"
        );
        // That of the curved elements is lower.
        assert!(flattest(&mesh) > 0.065, "{}", flattest(&mesh));
        // The nodes along the edges are in order, and each edge is there.
        assert_eq!(mesh.surface.curves.len(), 4);
        for curve in &mesh.surface.curves {
            assert!(curve.s.windows(2).all(|s| s[0] < s[1]));
        }
    }
}

/// With the size asked for left as it is, few elements of this wall bend.
#[test]
fn coarse_sizes_leave_no_edges_straight() {
    let mut topo = Topology::new();
    let solid = tube(&mut topo, 7.5, 1.0, 6000.0);
    let part = RemusSolid::new(&topo, solid).unwrap();
    for size in [20.0, 40.0] {
        let (mesh, ten) = mesh_quadratic(&part, &limited(size, APP)).unwrap();
        check(&mesh, &ten, PI * 14.0 * 6000.0, APP);
        assert!(ten.straightened.is_empty(), "{}", ten.straightened.len());
    }
}

/// A mesh with equal sides fits the limit here, but there are no nodes left for
/// the elements that would fold.
#[test]
fn edges_do_not_stay_straight_for_want_of_nodes() {
    let mut topo = Topology::new();
    let solid = tube(&mut topo, 6.0, 0.8, 300.0);
    let part = RemusSolid::new(&topo, solid).unwrap();
    // Before nodes move, and without smaller elements where some fold.
    let first = mesh_solid(&part, &MeshOptions::new(20.0)).unwrap();
    let many = |ten: QuadraticMesh| ten.straightened.len() > 10;
    assert!(first.to_quadratic().map_or(true, many));
    let limit = first.ten_node_count() + first.ten_node_count() / 100;
    let (mesh, ten) = mesh_quadratic(&part, &limited(20.0, limit)).unwrap();
    let made = check(&mesh, &ten, PI * 11.2 * 0.8 * 300.0, limit);
    assert!(mesh.coarsened.is_none() && ten.straightened.is_empty());
    assert!(made.needed_nodes.is_some_and(|n| n <= limit));
    // With enough of them the mesh is the one without a limit, or a better one if
    // many edges are straight in that.
    let (free, all) = mesh_quadratic(&part, &MeshOptions::new(20.0)).unwrap();
    let enough = 2 * all.positions.len();
    let (mesh, ten) = mesh_quadratic(&part, &limited(20.0, enough)).unwrap();
    if mesh.stretched.is_none() {
        assert!(free.positions == mesh.positions && all.triangles == ten.triangles);
    } else {
        assert!(ten.straightened.len() <= all.straightened.len());
    }
}

/// A box with its four long edges round.
fn round_box(topo: &mut Topology, side: f64, r: f64, length: f64) -> SolidId {
    round_bar(topo, [side; 2], r, length)
}

/// The same with two different sides.
fn round_bar(topo: &mut Topology, [wide, high]: [f64; 2], r: f64, length: f64) -> SolidId {
    let solid = make_box(topo, wide, high, length).unwrap();
    let upright: Vec<_> = solid_edges(topo, solid)
        .unwrap()
        .into_iter()
        .filter(|&edge| {
            let edge = topo.edge(edge).unwrap();
            let [a, b] = [edge.start(), edge.end()].map(|v| topo.vertex(v).unwrap().point());
            (a.z() - b.z()).abs() > 1.0
        })
        .collect();
    assert_eq!(upright.len(), 4);
    let round = fillet_v2(topo, solid, &upright, r).unwrap().solid;
    let place = Mat4::translation(-0.5 * wide, -0.5 * high, 0.0);
    transform_solid(topo, round, &place).unwrap();
    round
}

/// A square tube with the radii of cold-formed sections, and its volume.
fn hollow_section(topo: &mut Topology, side: f64, wall: f64, length: f64) -> (SolidId, f64) {
    let hole = 2.0_f64.mul_add(-wall, side);
    let outside = round_box(topo, side, 1.5 * wall, length);
    let inside = round_box(topo, hole, 0.5 * wall, length + 100.0);
    transform_solid(topo, inside, &Mat4::translation(0.0, 0.0, -50.0)).unwrap();
    let solid = boolean(topo, BooleanOp::Cut, outside, inside).unwrap();
    let area = |side: f64, r: f64| side * side - (4.0 - PI) * r * r;
    let section = area(side, 1.5 * wall) - area(hole, 0.5 * wall);
    (solid, section * length)
}

/// 40 x 40 x 3 mm, 6 m long, and 40 x 40 x 2 and 20 x 20 x 1.5 mm, 12 m long,
/// where no size of the whole mesh fits the limit, because of the inner corners
/// of 1.5, 1 and 0.75 mm. At 12 and 40 mm elements at those fold until several
/// nodes are moved together.
#[test]
fn hollow_sections_with_round_corners_fit() {
    for (side, wall, length, sizes) in [
        (40.0, 3.0, 6000.0, &[5.0, 10.0][..]),
        (40.0, 2.0, 12_000.0, &[12.0]),
        (20.0, 1.5, 12_000.0, &[10.0, 40.0]),
    ] {
        let mut topo = Topology::new();
        let (solid, volume) = hollow_section(&mut topo, side, wall, length);
        let part = RemusSolid::new(&topo, solid).unwrap();
        for &size in sizes {
            let (mesh, ten) = mesh_quadratic(&part, &limited(size, APP)).unwrap();
            check(&mesh, &ten, volume, APP);
            assert!(mesh.coarsened.is_none() && ten.straightened.is_empty());
            // That of the curved elements is lower.
            assert!(flattest(&mesh) > 0.059, "{}", flattest(&mesh));
        }
    }
}

/// The walls bend under pressure inside, and elements whose nodes on the two
/// sides of a wall take turns can not follow that: these were 35% and 22% too
/// stiff there.
#[test]
fn walls_of_hollow_sections_bend_as_they_should() {
    for (side, wall, length) in [(50.0, 1.5, 6000.0), (50.0, 2.0, 12_000.0)] {
        let mut topo = Topology::new();
        let (solid, _) = hollow_section(&mut topo, side, wall, length);
        let part = RemusSolid::new(&topo, solid).unwrap();
        let (mesh, _) = mesh_quadratic(&part, &limited(10.0, APP)).unwrap();
        let made = mesh.stretched.unwrap();
        assert!(mesh.coarsened.is_none() && made.across > 1.0);
        assert!(made.walls > 0.0 && made.walls < 0.1, "{}", made.walls);
    }
}

/// How much too stiff the walls are across a section with chambers in rows, whose
/// corners have these radii outside and inside. Its mesh has to have the size asked
/// for.
fn chambers(sides: [f64; 2], wall: f64, rows: [u32; 2], radii: [f64; 2], along: [f64; 2]) -> f64 {
    let [length, size] = along;
    let mut topo = Topology::new();
    let mut solid = round_bar(&mut topo, sides, radii[0], length);
    let wide = [0, 1].map(|k| (sides[k] - wall) / f64::from(rows[k]) - wall);
    for (i, j) in (0..rows[0]).flat_map(|i| (0..rows[1]).map(move |j| (i, j))) {
        let hole = round_bar(&mut topo, wide, radii[1], length + 100.0);
        let place = |k: usize, i: u32| {
            (f64::from(i) + 0.5).mul_add(wide[k] + wall, 0.5 * (wall - sides[k]))
        };
        let place = Mat4::translation(place(0, i), place(1, j), -50.0);
        transform_solid(&mut topo, hole, &place).unwrap();
        solid = boolean(&mut topo, BooleanOp::Cut, solid, hole).unwrap();
    }
    let area = |[a, b]: [f64; 2], r: f64| a * b - (4.0 - PI) * r * r;
    let holes = f64::from(rows[0] * rows[1]) * area(wide, radii[1]);
    let volume = length * (area(sides, radii[0]) - holes);
    let part = RemusSolid::new(&topo, solid).unwrap();
    let (mesh, ten) = mesh_quadratic(&part, &limited(size, APP)).unwrap();
    let made = check(&mesh, &ten, volume, APP);
    assert!(mesh.coarsened.is_none() && ten.straightened.is_empty());
    made.walls
}

/// With nodes that face each other across the walls the element at an inner corner
/// folds at every size, and with others it does not.
#[test]
fn a_section_with_four_chambers_keeps_the_size_asked_for() {
    let walls = chambers([60.0; 2], 2.0, [2, 2], [3.0, 1.0], [1800.0, 10.0]);
    assert!(walls > 0.0 && walls < 0.1, "{walls}");
}

/// Here such nodes are a little too many, also with the shortest ends.
#[test]
fn a_section_with_three_chambers_keeps_the_size_asked_for() {
    let walls = chambers([60.0, 20.0], 1.5, [3, 1], [1.0, 0.5], [1900.0, 12.0]);
    assert!(walls > 0.0 && walls < 0.35, "{walls}");
}

/// A square tube of 50 x 2 mm with a fin of 80 x 1 mm. Under pressure inside, the
/// change of shape of the whole bar is 14% too small, but the fin gives so much
/// more than the walls that these did not show under loads on all of the section.
#[test]
fn a_thin_fin_does_not_hide_the_walls_of_a_tube() {
    const LENGTH: f64 = 6000.0;
    let mut topo = Topology::new();
    let (tube, _) = hollow_section(&mut topo, 50.0, 2.0, LENGTH);
    let fin = make_box(&mut topo, 81.0, 1.0, LENGTH).unwrap();
    transform_solid(&mut topo, fin, &Mat4::translation(24.0, -0.5, 0.0)).unwrap();
    let solid = boolean(&mut topo, BooleanOp::Fuse, tube, fin).unwrap();
    let part = RemusSolid::new(&topo, solid).unwrap();
    let (mesh, _) = mesh_quadratic(&part, &limited(10.0, APP)).unwrap();
    let made = mesh.stretched.unwrap();
    assert!(made.walls > 0.12 && made.walls < 0.2, "{}", made.walls);
}

/// How long the elements are for the width of a wall, which says whether they can
/// follow the waves in which it buckles.
#[test]
fn the_length_of_elements_comes_with_the_width_of_the_widest_wall() {
    const LENGTH: f64 = 3000.0;
    let mut topo = Topology::new();
    let (solid, _) = hollow_section(&mut topo, 100.0, 2.0, LENGTH);
    let part = RemusSolid::new(&topo, solid).unwrap();
    let panel = |nodes: usize| {
        let (mesh, _) = mesh_quadratic(&part, &limited(13.0, nodes)).unwrap();
        // Of the sides that are in one line with the bar.
        let long = sides(&mesh)
            .filter(|[p, q]| (*q - *p).0[..2].iter().all(|d| d.abs() < 1e-6))
            .map(|[p, q]| (q - p).length());
        // The walls are 94 mm wide between the inner corners.
        let expected = long.fold(0.0, f64::max) / 94.0;
        let made = mesh.stretched.unwrap().panel;
        assert!((made / expected - 1.0).abs() < 1e-6, "{made} {expected}");
        made
    };
    let [usual, few] = [APP, 60_000].map(panel);
    assert!(usual > 0.15 && few > 1.5 * usual, "{usual} {few}");
}

/// With 1.05 widths left as they are on both sides of the hole and at the ends
/// there are not enough nodes, so it is only half a width.
#[test]
fn the_ends_of_straight_pieces_get_shorter_where_they_need_too_many_nodes() {
    let mut topo = Topology::new();
    let (section, volume) = hollow_section(&mut topo, 40.0, 3.0, 700.0);
    let drill = make_cylinder(&mut topo, 5.5, 60.0).unwrap();
    let place = Mat4::translation(0.0, 30.0, 400.0) * Mat4::rotation_x(FRAC_PI_2);
    transform_solid(&mut topo, drill, &place).unwrap();
    let solid = boolean(&mut topo, BooleanOp::Cut, section, drill).unwrap();
    let part = RemusSolid::new(&topo, solid).unwrap();
    let limit = 38_000;
    let (mesh, ten) = mesh_quadratic(&part, &limited(10.0, limit)).unwrap();
    let volume = volume - 6.0 * PI * 5.5 * 5.5;
    let made = check(&mesh, &ten, volume, limit);
    assert!(mesh.coarsened.is_none() && ten.straightened.is_empty());
    assert!(flattest(&mesh) > 0.059, "{}", flattest(&mesh));
    assert_eq!(made.runs.len(), 2);
    let mut ends: Vec<f64> = made
        .runs
        .iter()
        .flat_map(|run| run.ends.map(|p| p.0[2]))
        .collect();
    ends.sort_by(f64::total_cmp);
    for (end, there) in ends.iter().zip([20.0, 374.5, 425.5, 680.0]) {
        assert!((end - there).abs() < 1e-3, "{ends:?}");
    }
}

/// Elements longer than the largest stretch would be needed.
#[test]
fn a_pipe_that_can_not_fit_is_refused_with_the_limit() {
    let mut topo = Topology::new();
    let solid = tube(&mut topo, 11.0, 1.0, 12_000.0);
    let part = RemusSolid::new(&topo, solid).unwrap();
    let refusal = mesh_quadratic(&part, &limited(5.0, 40_000)).unwrap_err();
    let MeshError::TooManyNodes { limit, last } = &refusal else {
        unreachable!("{refusal}")
    };
    // The length is the reason, whatever was wrong with larger elements.
    let last = last.as_ref().map(|last| (last.factor, &*last.fault));
    assert!(
        matches!(last, Some((1.0, MeshError::TooLong { nodes })) if nodes > limit),
        "{refusal}"
    );
    let text = refusal.to_string();
    assert!(
        text.contains("40000 nodes; at the size asked for"),
        "{text}"
    );
}

/// Two bars at a right angle, turned so that neither lies along an axis.
#[test]
fn each_leg_of_a_frame_is_stretched_its_own_way() {
    let mut topo = Topology::new();
    let turn = Mat4::rotation_x(0.4) * Mat4::rotation_z(0.7);
    let upright = make_box(&mut topo, 5.0, 5.0, 200.0).unwrap();
    let lying = make_box(&mut topo, 150.0, 5.0, 5.0).unwrap();
    let frame = boolean(&mut topo, BooleanOp::Fuse, upright, lying).unwrap();
    transform_solid(&mut topo, frame, &turn).unwrap();
    let part = RemusSolid::new(&topo, frame).unwrap();
    let options = MeshOptions::new(2.0);
    let needed = mesh_quadratic(&part, &options).unwrap().1.positions.len();
    let limit = needed / 2;
    let (mesh, ten) = mesh_quadratic(&part, &limited(2.0, limit)).unwrap();
    let made = check(&mesh, &ten, 25.0 * (200.0 + 145.0), limit);
    assert!(mesh.coarsened.is_none());
    assert_eq!(made.runs.len(), 2);
    let [a, b] = [0, 1].map(|i| {
        let [p, q] = made.runs[i].ends;
        (q - p).normalize().unwrap()
    });
    assert!(a.dot(b).abs() < 1e-9);
}
