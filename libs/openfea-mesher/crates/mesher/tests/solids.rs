//! Meshes of solids built with Remus itself, checked with code of their own:
//! the crate's built-in checks are only trusted after the last tests here
//! have shown that they catch damage.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::disallowed_types
)]

use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;

use openfea_mesher::quadratic::TET_EDGES;
use openfea_mesher::remus::RemusSolid;
use openfea_mesher::{
    MeshError, MeshOptions, QuadraticMesh, SolidMesh, SurfaceDefect, SurfaceMesh, VolumeDefect,
    curved_sicn, mesh_quadratic, mesh_solid, mesh_surface, sicn,
};
use openfea_tetra::math::Point3;
use remus_math::mat::Mat4;
use remus_operations::blend_ops::fillet_v2;
use remus_operations::boolean::{BooleanOp, boolean};
use remus_operations::primitives::{make_box, make_cone, make_cylinder, make_sphere, make_torus};
use remus_operations::transform::transform_solid;
use remus_topology::Topology;
use remus_topology::explorer::solid_edges;
use remus_topology::solid::SolidId;

/// Distance of a point from the boundary of the solid, by formula.
type Off = fn(Point3) -> f64;

struct Case {
    name: &'static str,
    topo: Topology,
    solid: SolidId,
    volume: f64,
    /// Vertices - edges + triangles over the whole boundary.
    euler: usize,
    size: f64,
    off: Off,
}

impl Case {
    fn part(&self) -> RemusSolid<'_> {
        part_of(&self.topo, self.solid)
    }
}

/// Distance from the boundary of the box `[0, s]`.
fn off_box(p: Point3, s: [f64; 3]) -> f64 {
    (0..3)
        .map(|k| p.0[k].abs().min((p.0[k] - s[k]).abs()))
        .fold(f64::INFINITY, f64::min)
}

fn case(
    name: &'static str,
    volume: f64,
    euler: usize,
    size: f64,
    build: impl FnOnce(&mut Topology) -> SolidId,
    off: Off,
) -> Case {
    let mut topo = Topology::new();
    let solid = build(&mut topo);
    Case {
        name,
        topo,
        solid,
        volume,
        euler,
        size,
        off,
    }
}

fn part_of(topo: &Topology, solid: SolidId) -> RemusSolid<'_> {
    RemusSolid::new(topo, solid).unwrap()
}

fn bored_plate(topo: &mut Topology) -> SolidId {
    let plate = make_box(topo, 40.0, 30.0, 6.0).unwrap();
    let tool = make_cylinder(topo, 5.0, 10.0).unwrap();
    transform_solid(topo, tool, &Mat4::translation(14.0, 15.0, -2.0)).unwrap();
    boolean(topo, BooleanOp::Cut, plate, tool).unwrap()
}

fn cases() -> Vec<Case> {
    let r3 = 27.0 * PI;
    vec![
        case(
            "box",
            20.0 * 12.0 * 8.0,
            2,
            4.0,
            |t| make_box(t, 20.0, 12.0, 8.0).unwrap(),
            |p| off_box(p, [20.0, 12.0, 8.0]),
        ),
        case(
            "cylinder",
            PI * 36.0 * 15.0,
            2,
            4.0,
            |t| make_cylinder(t, 6.0, 15.0).unwrap(),
            |p| {
                let r = p.0[0].hypot(p.0[1]);
                (r - 6.0).abs().min(p.0[2].abs()).min((p.0[2] - 15.0).abs())
            },
        ),
        case(
            "sphere",
            4.0 / 3.0 * PI * 512.0,
            2,
            4.0,
            |t| make_sphere(t, 8.0, 16).unwrap(),
            |p| ((p.0[0].powi(2) + p.0[1].powi(2) + p.0[2].powi(2)).sqrt() - 8.0).abs(),
        ),
        case(
            "cone",
            PI * 12.0 / 3.0 * (64.0 + 8.0 * 3.0 + 9.0),
            2,
            4.0,
            |t| make_cone(t, 8.0, 3.0, 12.0).unwrap(),
            |p| {
                let r = p.0[0].hypot(p.0[1]);
                let side = (r - 8.0 + 5.0 * p.0[2] / 12.0) * 12.0 / 13.0;
                side.abs().min(p.0[2].abs()).min((p.0[2] - 12.0).abs())
            },
        ),
        case(
            "torus",
            2.0 * PI * PI * 9.0 * 9.0,
            0,
            4.0,
            |t| make_torus(t, 9.0, 3.0, 16).unwrap(),
            |p| ((p.0[0].hypot(p.0[1]) - 9.0).hypot(p.0[2]) - 3.0).abs(),
        ),
        case(
            "bored plate",
            (40.0 * 30.0 - 25.0 * PI) * 6.0,
            0,
            5.0,
            bored_plate,
            |p| {
                let r = (p.0[0] - 14.0).hypot(p.0[1] - 15.0);
                (r - 5.0).abs().min(off_box(p, [40.0, 30.0, 6.0]))
            },
        ),
        case(
            "filleted block",
            // Core, slabs, quarter rods and the ball of the corners.
            14.0 * 9.0 * 6.0
                + 2.0 * 3.0 * (14.0 * 9.0 + 9.0 * 6.0 + 14.0 * 6.0)
                + 9.0 * PI * (14.0 + 9.0 + 6.0)
                + 4.0 / 3.0 * r3,
            2,
            3.0,
            |t| {
                let block = make_box(t, 20.0, 15.0, 12.0).unwrap();
                let edges = solid_edges(t, block).unwrap();
                fillet_v2(t, block, &edges, 3.0).unwrap().solid
            },
            |p| {
                // Distance to the inner box is 3 all over the surface.
                let d = [20.0, 15.0, 12.0].map(|s: f64| s - 6.0);
                let mut sum = 0.0;
                for (k, d) in d.into_iter().enumerate() {
                    let x = p.0[k] - 3.0;
                    sum += (x.clamp(0.0, d) - x).powi(2);
                }
                (sum.sqrt() - 3.0).abs()
            },
        ),
        case(
            "block with a void",
            20.0 * 20.0 * 20.0 - 4.0 / 3.0 * PI * 125.0,
            4,
            5.0,
            |t| {
                let block = make_box(t, 20.0, 20.0, 20.0).unwrap();
                let ball = make_sphere(t, 5.0, 16).unwrap();
                transform_solid(t, ball, &Mat4::translation(10.0, 10.0, 10.0)).unwrap();
                boolean(t, BooleanOp::Cut, block, ball).unwrap()
            },
            |p| {
                let c = [p.0[0] - 10.0, p.0[1] - 10.0, p.0[2] - 10.0];
                let r = c.iter().map(|x| x * x).sum::<f64>().sqrt();
                (r - 5.0).abs().min(off_box(p, [20.0; 3]))
            },
        ),
    ]
}

fn case_named(name: &str) -> Case {
    cases().into_iter().find(|c| c.name == name).unwrap()
}

fn det(p: [Point3; 4]) -> f64 {
    (p[1] - p[0]).dot((p[2] - p[0]).cross(p[3] - p[0]))
}

/// Edges shared by two triangles running opposite ways, one fan per node,
/// and the Euler characteristic.
fn assert_closed(name: &str, nodes: usize, triangles: &[[u32; 3]], euler: usize) {
    let mut next: HashMap<(u32, u32), u32> = HashMap::new();
    let mut degree = vec![0; nodes];
    for t in triangles {
        for k in 0..3 {
            let twice = next.insert((t[k], t[(k + 1) % 3]), t[(k + 2) % 3]);
            assert!(twice.is_none(), "{name}: edge used twice one way");
            degree[t[k] as usize] += 1;
        }
    }
    for &(a, b) in next.keys() {
        assert!(next.contains_key(&(b, a)), "{name}: open edge {a} {b}");
    }
    for &(v, start) in next.keys() {
        let (mut at, mut steps) = (next[&(v, start)], 1);
        while at != start {
            at = next[&(v, at)];
            steps += 1;
        }
        assert_eq!(steps, degree[v as usize], "{name}: node {v} is pinched");
    }
    assert_eq!(nodes + triangles.len(), next.len() / 2 + euler, "{name}");
}

fn check_surface(c: &Case, m: &SurfaceMesh<'_>) {
    let name = c.name;
    assert_closed(name, m.positions.len(), &m.triangles, c.euler);
    for &p in &m.positions {
        assert!((c.off)(p) < 1e-9, "{name}: {p:?} is off the surface");
    }
    // Outward triangles enclose a positive volume a little off the exact one,
    // and their middles are close to the surface.
    let volume: f64 = m
        .triangles
        .iter()
        .map(|t| {
            det([
                Point3::new(0.0, 0.0, 0.0),
                at(m, t[0]),
                at(m, t[1]),
                at(m, t[2]),
            ]) / 6.0
        })
        .sum();
    assert!((volume / c.volume - 1.0).abs() < 0.1, "{name}: {volume}");
    assert!((m.report.flat_volume - volume).abs() < 1e-9 * c.volume);
    assert!(
        (m.report.exact_volume / c.volume - 1.0).abs() < if name == "cone" { 2e-4 } else { 1e-6 },
        "{name}"
    );
    assert!(
        (m.report.curved_volume / c.volume - 1.0).abs() < 2e-3,
        "{name}"
    );
    let mut worst = 1.0_f64;
    for t in &m.triangles {
        let [a, b, d] = t.map(|v| at(m, v));
        worst = worst.min(openfea_mesher::work::shape(a, b, d));
        for (p, q) in [(a, b), (b, d), (d, a)] {
            let l = (q - p).length();
            assert!(l < 1.6 * c.size, "{name}: edge of {l}");
        }
    }
    assert!(worst > 0.5, "{name}: worst triangle {worst}");
}

fn at(m: &SurfaceMesh<'_>, v: u32) -> Point3 {
    m.positions[v as usize]
}

fn check_tets(c: &Case, m: &SolidMesh<'_>) {
    let name = c.name;
    let mut faces: HashMap<[u32; 3], usize> = HashMap::new();
    let mut volume = 0.0;
    let mut used: HashSet<u32> = HashSet::new();
    let mut worst = 1.0_f64;
    for (i, t) in m.tets.iter().enumerate() {
        let p = m.corners(i);
        assert!(det(p) > 0.0, "{name}: tet {i} is turned");
        volume += det(p) / 6.0;
        worst = worst.min(sicn(p));
        used.extend(t);
        for f in [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]] {
            let mut f = f.map(|k| t[k]);
            // Direction does not matter for counting.
            if f[0] > f[1] {
                f.swap(0, 1);
            }
            if f[1] > f[2] {
                f.swap(1, 2);
            }
            if f[0] > f[1] {
                f.swap(0, 1);
            }
            *faces.entry(f).or_default() += 1;
        }
    }
    assert!(faces.values().all(|&n| n <= 2), "{name}");
    let free: HashSet<[u32; 3]> = faces
        .iter()
        .filter(|(_, n)| **n == 1)
        .map(|(f, _)| *f)
        .collect();
    let boundary: HashSet<[u32; 3]> = m
        .surface
        .triangles
        .iter()
        .map(|t| {
            let lo = t[0].min(t[1]).min(t[2]);
            let hi = t[0].max(t[1]).max(t[2]);
            [lo, t[0] ^ t[1] ^ t[2] ^ lo ^ hi, hi]
        })
        .collect();
    assert_eq!(free, boundary, "{name}");
    assert_eq!(used.len(), m.positions.len(), "{name}: unused nodes");
    let enclosed = m.surface.report.flat_volume;
    assert!((volume / enclosed - 1.0).abs() < 1e-10, "{name}: {volume}");
    assert!(worst > 0.15, "{name}: worst tet {worst}");
}

#[test]
fn surfaces_are_closed_oriented_sized_and_on_the_exact_geometry() {
    for c in cases() {
        let part = c.part();
        let m = mesh_surface(&part, &MeshOptions::new(c.size))
            .unwrap_or_else(|e| panic!("{}: {e}", c.name));
        check_surface(&c, &m);
    }
}

#[test]
fn solids_are_filled_up_to_the_same_boundary() {
    for c in cases() {
        let part = c.part();
        let m = mesh_solid(&part, &MeshOptions::new(c.size))
            .unwrap_or_else(|e| panic!("{}: {e}", c.name));
        check_tets(&c, &m);
        let ten = m
            .to_quadratic()
            .unwrap_or_else(|e| panic!("{}: {e}", c.name));
        // Every boundary edge has its middle node on the exact surface, apart
        // from those the report lists.
        let mut seen = HashSet::new();
        let mut off = 0;
        for t in &ten.triangles {
            for k in 0..3 {
                if seen.insert(t[3 + k]) && (c.off)(ten.positions[t[3 + k] as usize]) > 1e-9 {
                    off += 1;
                }
            }
        }
        assert_eq!(off, ten.report.straightened_edges, "{}", c.name);
        assert!(off * 50 <= seen.len(), "{}: {off} straightened", c.name);
        // Shared middle nodes: one per edge of the four-node mesh.
        let edges: HashSet<(u32, u32)> = ten
            .tets
            .iter()
            .flat_map(|t| TET_EDGES.map(|[a, b]| (t[a].min(t[b]), t[a].max(t[b]))))
            .collect();
        assert_eq!(ten.positions.len(), m.positions.len() + edges.len());
        assert_eq!(ten.positions.len(), m.ten_node_count(), "{}", c.name);
        // Curving the elements buys back the volume the flat ones miss.
        let error = |v: f64| (v / c.volume - 1.0).abs();
        assert!(error(ten.report.volume) < 2e-3, "{}", c.name);
        assert!(error(ten.report.volume) <= error(m.surface.report.flat_volume) + 1e-9);
        assert!(ten.report.min_jacobian > 0.0);
    }
}

#[test]
fn round_edges_get_the_elements_per_circle_and_flat_faces_the_size() {
    let c = case_named("bored plate");
    // The last case asks for a minimum size far too large for the bore, which
    // still gets eight elements around it.
    for (per_circle, max, min) in [
        (12.0, 5.0, 1.0),
        (24.0, 5.0, 1.0),
        (12.0, 2.0, 1.0),
        (8.0, 20.0, 20.0),
    ] {
        let mut options = MeshOptions::new(max);
        options.elements_per_circle = per_circle;
        options.min_size = min;
        let part = c.part();
        let m = mesh_surface(&part, &options).unwrap();
        let rim = m
            .positions
            .iter()
            .filter(|p| p.0[2] == 0.0 && ((p.0[0] - 14.0).hypot(p.0[1] - 15.0) - 5.0).abs() < 1e-9)
            .count() as f64;
        let wanted = per_circle.max(10.0 * PI / max);
        assert!(
            rim >= wanted - 1e-9 && rim <= 1.5 * wanted,
            "{rim} for {wanted}"
        );
    }
}

#[test]
fn thin_walls_get_smaller_elements() {
    let longest = |side: f64, wall: f64, factor: f64| {
        let mut topo = Topology::new();
        let plate = make_box(&mut topo, side, side, wall).unwrap();
        let mut options = MeshOptions::new(10.0);
        options.thickness_factor = factor;
        options.strip_factor = 0.0;
        let part = part_of(&topo, plate);
        let m = mesh_surface(&part, &options).unwrap();
        m.triangles
            .iter()
            .flat_map(|t| [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]])
            .map(|[a, b]| (at(&m, b) - at(&m, a)).length())
            .fold(0.0, f64::max)
    };
    for side in [20.0, 25.0, 30.0, 40.0] {
        for wall in [1.4, 1.5, 1.8, 2.0] {
            let (with, without) = (longest(side, wall, 1.5), longest(side, wall, 0.0));
            assert!(with < 1.5 * 1.5 * wall, "{side} {wall}: {with}");
            assert!(without > 6.0, "{side} {wall}: {without}");
        }
    }
}

#[test]
fn the_same_input_gives_the_same_bytes() {
    for name in ["bored plate", "filleted block"] {
        let run = || {
            let c = case_named(name);
            let part = c.part();
            let m = mesh_solid(&part, &MeshOptions::new(c.size)).unwrap();
            let ten = m.to_quadratic().unwrap();
            let bits: Vec<[u64; 3]> = ten
                .positions
                .iter()
                .map(|p| p.0.map(f64::to_bits))
                .collect();
            (bits, ten.tets, ten.triangles, ten.tags)
        };
        assert_eq!(run(), run(), "{name}");
    }
}

#[test]
fn impossible_requests_are_refused() {
    let c = case_named("bored plate");
    let mut options = MeshOptions::new(5.0);
    options.max_triangles = 50;
    let part = c.part();
    assert!(matches!(
        mesh_surface(&part, &options),
        Err(MeshError::TooManyTriangles { .. })
    ));
    // More steps along an edge than any integer holds.
    let block = case_named("box");
    for size in [1e-9, 1e-30] {
        assert!(matches!(
            mesh_surface(&block.part(), &MeshOptions::new(size)),
            Err(MeshError::TooManyTriangles { limit: 400_000 })
        ));
    }
    assert!(matches!(
        mesh_solid(&part, &MeshOptions::new(-1.0)),
        Err(MeshError::InvalidOption {
            name: "max_size",
            ..
        })
    ));
}

#[test]
fn the_surface_check_catches_damage() {
    let c = case_named("bored plate");
    let part = c.part();
    let good = || mesh_surface(&part, &MeshOptions::new(c.size)).unwrap();
    assert!(good().check().is_ok());

    let mut m = good();
    m.triangles[3].swap(0, 1);
    assert!(matches!(m.check(), Err(SurfaceDefect::OpenEdges { .. })));

    let mut m = good();
    for t in &mut m.triangles {
        t.swap(0, 1);
    }
    assert!(matches!(m.check(), Err(SurfaceDefect::Orientation { .. })));

    let mut m = good();
    m.triangles.pop();
    m.tags.pop();
    assert!(matches!(m.check(), Err(SurfaceDefect::OpenEdges { .. })));

    // A node pushed off its face, and one pushed within it over its
    // neighbours.
    let inside = |m: &SurfaceMesh<'_>| {
        (0..m.positions.len())
            .find(|&v| m.sides[v].len() == 1 && m.positions[v].0[2] == 0.0)
            .unwrap()
    };
    let mut m = good();
    let v = inside(&m);
    m.positions[v] = m.positions[v] + openfea_tetra::math::Vec3::new(0.0, 0.0, 0.2);
    match m.check() {
        Err(SurfaceDefect::OffSurface { node, distance, .. }) => {
            assert_eq!(node as usize, v);
            assert!((distance - 0.2).abs() < 1e-12);
        }
        other => panic!("{other:?}"),
    }
    let mut m = good();
    let v = inside(&m);
    m.positions[v] = m.positions[v] + openfea_tetra::math::Vec3::new(9.0, 0.0, 0.0);
    assert!(m.check().is_err());

    let mut m = good();
    m.positions.push(Point3::new(1.0, 1.0, 1.0));
    m.sides.push(m.sides[0].clone());
    assert!(matches!(m.check(), Err(SurfaceDefect::StrayNodes { .. })));

    let mut m = good();
    m.report.exact_volume *= 1.02;
    assert!(matches!(m.check(), Err(SurfaceDefect::Volume { .. })));

    let mut m = good();
    let last = m.carriers.len() as u32 - 1;
    for t in &mut m.tags {
        if *t == last {
            *t = 0;
        }
    }
    assert!(matches!(m.check(), Err(SurfaceDefect::EmptyFace { .. })));
}

#[test]
fn the_solid_checks_catch_damage() {
    let c = case_named("cylinder");
    let part = c.part();
    let good = || mesh_solid(&part, &MeshOptions::new(c.size)).unwrap();
    assert!(good().check().is_ok());

    let mut m = good();
    m.tets[5].swap(0, 1);
    assert_eq!(m.check(), Err(VolumeDefect::Orientation { tet: 5 }));

    // Four nodes of a flat face, one of them lifted by the last digits: a
    // tetrahedron with a positive volume that is only rounding.
    let mut m = good();
    let face: Vec<u32> = (0..m.surface.positions.len() as u32)
        .filter(|&v| m.positions[v as usize].0[2] == 0.0)
        .collect();
    let [a, b, c, d] = [face[0], face[1], face[2], face[3]];
    m.positions[d as usize].0[2] = 1e-14;
    m.tets[5] = [a, b, c, d];
    let [p, q, r, s] = m.corners(5);
    if (q - p).cross(r - p).dot(s - p) < 0.0 {
        m.tets[5].swap(0, 1);
    }
    assert_eq!(m.check(), Err(VolumeDefect::Orientation { tet: 5 }));

    let mut m = good();
    m.tets.pop();
    assert!(matches!(m.check(), Err(VolumeDefect::Boundary { .. })));

    let mut m = good();
    let twice = m.tets[0];
    m.tets.push(twice);
    assert!(matches!(m.check(), Err(VolumeDefect::Boundary { .. })));

    let mut m = good();
    m.positions.push(Point3::new(1.0, 1.0, 1.0));
    assert_eq!(m.check(), Err(VolumeDefect::StrayNodes { count: 1 }));

    let mut m = good();
    m.positions[0] = m.positions[0] + (m.positions[0] - Point3::new(0.0, 0.0, 7.0)) * 1e-6;
    assert_eq!(m.check(), Err(VolumeDefect::MovedBoundary));

    let mut m = good();
    m.surface.report.exact_volume *= 1.02;
    assert!(matches!(
        m.to_quadratic(),
        Err(MeshError::BadVolume(VolumeDefect::Inexact { .. }))
    ));

    let ten = good().to_quadratic().unwrap();
    assert!(ten.check().is_ok());
    // A middle node pushed far enough in to fold its element.
    let mut bad = ten.clone();
    let [a, b, _, m, ..] = bad.triangles[0];
    let (p, q) = (bad.positions[a as usize], bad.positions[b as usize]);
    bad.positions[m as usize] = p + (q - p) * 0.1;
    assert!(matches!(bad.check(), Err(VolumeDefect::Orientation { .. })));
    // A node without a place, on the boundary and inside.
    let inside = |v: u32| !ten.triangles.iter().any(|t| t.contains(&v));
    let middles = || ten.tets.iter().flat_map(|t| t[4..].iter().copied());
    let hidden = middles().find(|&v| inside(v)).unwrap();
    let shown = middles().find(|&v| !inside(v)).unwrap();
    for node in [hidden, shown] {
        for x in [f64::NAN, f64::INFINITY] {
            let mut bad = ten.clone();
            bad.positions[node as usize].0[1] = x;
            assert_eq!(bad.check(), Err(VolumeDefect::NotANumber { node }));
        }
    }
    // One edge with two different middle nodes leaves a crack.
    let mut bad = ten;
    let m = bad.tets[0][4];
    let twin = bad.positions.len() as u32;
    bad.positions.push(bad.positions[m as usize]);
    bad.tets[0][4] = twin;
    assert!(matches!(bad.check(), Err(VolumeDefect::StrayNodes { .. })));
}

/// `a` with a box of sides `size` at `at` cut away.
fn cut_box(topo: &mut Topology, a: SolidId, size: [f64; 3], at: [f64; 3]) -> SolidId {
    let tool = make_box(topo, size[0], size[1], size[2]).unwrap();
    transform_solid(topo, tool, &Mat4::translation(at[0], at[1], at[2])).unwrap();
    boolean(topo, BooleanOp::Cut, a, tool).unwrap()
}

/// What the strip rule is for: the ledge is 0.8 wide on a block 20 thick, so
/// no wall and no curvature asks for small elements there.
#[test]
fn ledges_get_no_long_thin_triangles() {
    let mut topo = Topology::new();
    let block = make_box(&mut topo, 40.0, 40.0, 20.0).unwrap();
    let solid = cut_box(&mut topo, block, [50.0, 50.0, 30.0], [20.0, -5.0, 19.2]);
    let worst = |factor: f64| {
        let mut options = MeshOptions::new(10.0);
        options.strip_factor = factor;
        let part = part_of(&topo, solid);
        let m = mesh_solid(&part, &options).unwrap();
        let tet = (0..m.tets.len()).map(|t| sicn(m.corners(t)));
        (m.surface.report.min_shape, tet.fold(1.0, f64::min))
    };
    let (with, without) = (worst(MeshOptions::new(10.0).strip_factor), worst(0.0));
    assert!(with.0 > 0.45 && with.1 > 0.3, "{with:?}");
    assert!(without.0 < 0.2 && without.1 < 0.25, "{without:?}");
}

#[test]
fn separate_lumps_are_refused_unless_they_are_wanted() {
    let mut topo = Topology::new();
    let bar = make_box(&mut topo, 30.0, 6.0, 6.0).unwrap();
    let halves = cut_box(&mut topo, bar, [4.0, 10.0, 10.0], [12.0, -2.0, -2.0]);
    let mut options = MeshOptions::new(3.0);
    let part = part_of(&topo, halves);
    let refusal = mesh_solid(&part, &options).unwrap_err();
    assert!(matches!(refusal, MeshError::SeparateLumps { count: 2 }));
    assert!(refusal.to_string().contains("2 separate lumps"));
    options.separate_lumps = true;
    let m = mesh_solid(&part, &options).unwrap();
    assert_eq!((m.surface.report.lumps, m.surface.report.shells), (2, 2));
    assert_eq!(
        m.to_quadratic().unwrap().positions.len(),
        m.ten_node_count()
    );
    // A void is a second closed surface, but no second lump.
    let c = case_named("block with a void");
    let part = c.part();
    let mut m = mesh_solid(&part, &MeshOptions::new(c.size)).unwrap();
    assert_eq!((m.surface.report.lumps, m.surface.report.shells), (1, 2));
    m.surface.report.lumps = 2;
    assert_eq!(m.check(), Err(VolumeDefect::Pieces { count: 1 }));
}

#[test]
fn a_node_limit_coarsens_the_mesh_and_says_so() {
    let c = case_named("bored plate");
    let mut options = MeshOptions::new(2.0);
    let part = c.part();
    let free = mesh_solid(&part, &options).unwrap();
    assert_eq!(free.coarsened, None);
    let needed = free.ten_node_count();

    options.max_nodes = Some(needed);
    let same = mesh_solid(&part, &options).unwrap();
    assert_eq!(same.coarsened, None);
    assert_eq!(same.tets, free.tets);

    // One node too few, a third, and so few that the first mesh is given up.
    for limit in [needed - 1, needed / 3, needed / 12] {
        options.max_nodes = Some(limit);
        let (mesh, ten) = mesh_quadratic(&part, &options).unwrap();
        check_tets(&c, &mesh);
        let count = ten.positions.len();
        assert!(count <= limit && count * 2 > limit, "{count} of {limit}");
        let how = mesh.coarsened.unwrap();
        assert!(how.factor > 1.0);
        assert_eq!((how.max_nodes, how.requested_size), (limit, 2.0));
        assert!((how.used_size - 2.0 * how.factor).abs() < 1e-12);
        if let Some(n) = how.needed_nodes {
            assert_eq!(n, needed);
        }
        assert_eq!(how.needed_nodes.is_some(), limit * 2 > needed, "{limit}");
    }

    options.max_nodes = Some(40);
    let refusal = mesh_solid(&part, &options).unwrap_err();
    assert!(
        matches!(
            refusal,
            MeshError::TooManyNodes {
                limit: 40,
                last: None
            }
        ),
        "{refusal}"
    );
}

#[test]
fn elements_that_would_fold_are_refined_and_the_rest_is_listed() {
    // A bore 0.3 from the side of a block, far coarser than its wall.
    let mut topo = Topology::new();
    let block = make_box(&mut topo, 40.0, 30.0, 20.0).unwrap();
    let bore = make_cylinder(&mut topo, 5.0, 60.0).unwrap();
    transform_solid(&mut topo, bore, &Mat4::translation(20.0, 5.3, -5.0)).unwrap();
    let solid = boolean(&mut topo, BooleanOp::Cut, block, bore).unwrap();
    let part = part_of(&topo, solid);
    // How many of them one mesh has is up to where its nodes happen to be, and so
    // is whether one of them is too far off the bore.
    let (mut before, mut moved, mut after) = (0, 0, 0);
    for size in [
        10.0, 10.5, 11.0, 11.5, 12.0, 12.5, 13.0, 13.5, 14.0, 14.5, 15.0, 15.5,
    ] {
        let mut options = MeshOptions::new(size);
        options.min_size = 0.9 * size;
        options.elements_per_circle = 3.0;
        options.thickness_factor = 0.0;
        options.strip_factor = 0.0;
        let coarse = mesh_solid(&part, &options).unwrap();
        let (_, finer) = mesh_quadratic(&part, &options).unwrap();
        let plain = match coarse.to_quadratic() {
            Ok(plain) => plain,
            Err(e) => {
                assert!(is_lost(&e), "{e}");
                continue;
            }
        };
        // Without room for smaller elements about the same mesh comes back, with
        // inside nodes that may have moved to let more edges bend.
        options.max_nodes = Some(coarse.ten_node_count());
        let (_, same) = mesh_quadratic(&part, &options).unwrap();
        assert!(same.positions.len() <= coarse.ten_node_count());
        moved += same.straightened.len();
        before += plain.straightened.len();
        after += finer.straightened.len();
        let off = |p: Point3| ((p.0[0] - 20.0).hypot(p.0[1] - 5.3) - 5.0).abs();
        for s in &plain.straightened {
            // On the bore, by its name and its place, and off it by what it says.
            assert!(off(s.at) < 1e-9);
            for &face in &s.faces {
                assert!((face as usize) < coarse.surface.carriers.len());
            }
            let on_bore = |f: u32| !coarse.surface.carriers[f as usize].is_planar();
            assert!(s.faces.iter().any(|&f| on_bore(f)), "{s:?}");
            let near = |p: &Point3| ((*p - s.at).length() - s.by).abs() < 1e-9;
            assert!(plain.positions.iter().any(near), "{s:?}");
            // The sagitta of an arc of radius 5 over a chord that is no longer.
            assert!(s.by <= 5.0 - (25.0 - 0.25 * s.length * s.length).sqrt() + 1e-9);
        }
    }
    assert!(before > 10 && moved <= before, "{before} {moved}");
    assert!(after * 3 < before, "{before} {after}");
}

/// Whether edges had to stay so straight that the mesh is not the part.
fn is_lost(e: &MeshError) -> bool {
    matches!(e, MeshError::BadVolume(VolumeDefect::TooStraight { .. }))
}

/// The two walls of a tube bend the same way, but one bends into its elements and
/// the other away from them. With straight edges inside, elements as large as the
/// wall allows were squeezed to a shape of 0.03 and less.
#[test]
fn curved_elements_of_thin_walls_keep_their_shape() {
    for (r, wall, size, least) in [
        (4.0, 1.0, 3.0, 0.14),
        (7.5, 1.0, 5.0, 0.15),
        (7.5, 1.0, 10.0, 0.15),
        (30.0, 3.0, 10.0, 0.15),
    ] {
        let mut topo = Topology::new();
        let solid = make_cylinder(&mut topo, r, 60.0).unwrap();
        let bore = make_cylinder(&mut topo, r - wall, 80.0).unwrap();
        transform_solid(&mut topo, bore, &Mat4::translation(0.0, 0.0, -10.0)).unwrap();
        let solid = boolean(&mut topo, BooleanOp::Cut, solid, bore).unwrap();
        let part = part_of(&topo, solid);
        let (_, ten) = mesh_quadratic(&part, &MeshOptions::new(size)).unwrap();
        assert!(ten.straightened.is_empty(), "{r} {wall} {size}");
        let shape = |t: &[u32; 10]| curved_sicn(&t.map(|v| ten.positions[v as usize]));
        let worst = ten.tets.iter().map(shape).fold(f64::INFINITY, f64::min);
        assert!(worst > least, "{r} {wall} {size}: {worst}");
        assert!((worst - ten.report.min_sicn).abs() < 1e-12);
    }
}

/// Edges inside a flat face may follow the bore in it, but have to stay in the
/// plane, and those of the bore stay on it.
#[test]
fn edges_that_follow_leave_no_face() {
    let mut topo = Topology::new();
    let solid = bored_plate(&mut topo);
    let part = part_of(&topo, solid);
    let mut options = MeshOptions::new(8.0);
    options.elements_per_circle = 8.0;
    let (mesh, ten) = mesh_quadratic(&part, &options).unwrap();
    assert!(ten.straightened.is_empty());
    let mut followed = 0;
    for (t, &tag) in ten.triangles.iter().zip(&ten.tags) {
        let carrier = &mesh.surface.carriers[tag as usize];
        let at = t.map(|v| ten.positions[v as usize]);
        for k in 0..3 {
            let (a, b, middle) = (at[k], at[(k + 1) % 3], at[3 + k]);
            let half = a + (b - a) * 0.5;
            if carrier.is_planar() {
                let normal = (at[1] - at[0]).cross(at[2] - at[0]).normalize().unwrap();
                assert!(normal.dot(middle - at[0]).abs() < 1e-9);
                followed += usize::from((middle - half).length() > 1e-6);
            }
        }
    }
    // More than the edges round the bore, which are curved anyway.
    let curves = mesh.surface.curves.iter();
    let round: usize = curves.map(|c| c.nodes.len()).sum();
    assert!(followed > round, "{followed} {round}");
}

/// Around a bore in so few elements the smoothest way in would slide the middle
/// nodes of the flat faces beside it further than the surface may have them.
#[test]
fn edges_that_follow_keep_their_middle_node_near_the_middle() {
    let mut most = 0.0_f64;
    for y in [5.3, 5.5, 5.7, 5.9, 6.1, 6.3] {
        let mut topo = Topology::new();
        let block = make_box(&mut topo, 40.0, 30.0, 20.0).unwrap();
        let bore = make_cylinder(&mut topo, 5.0, 60.0).unwrap();
        transform_solid(&mut topo, bore, &Mat4::translation(20.0, y, -5.0)).unwrap();
        let solid = boolean(&mut topo, BooleanOp::Cut, block, bore).unwrap();
        let mut options = MeshOptions::new(10.0);
        options.min_size = 9.0;
        options.elements_per_circle = 3.0;
        options.thickness_factor = 0.0;
        options.strip_factor = 0.0;
        let part = part_of(&topo, solid);
        let (mut mesh, ten) = mesh_quadratic(&part, &options).unwrap();
        let mut seen = HashSet::new();
        for (t, &tag) in ten.triangles.iter().zip(&ten.tags) {
            for k in 0..3 {
                let (a, b) = (t[k], t[(k + 1) % 3]);
                let key = (a.min(b), a.max(b));
                // Those with the same flat face on both sides.
                let is_inside = !seen.insert((key, tag));
                if is_inside && mesh.surface.carriers[tag as usize].is_planar() {
                    let [from, to, middle] = [a, b, t[3 + k]].map(|v| ten.positions[v as usize]);
                    let before = mesh.surface.middles.insert(key, middle).unwrap();
                    most = most.max((middle - before).length() / (to - from).length());
                }
            }
        }
        // The surface with these nodes passes all of its own checks.
        mesh.surface.check().unwrap();
    }
    // Some of them are as far as they may be, which is a tenth.
    assert!(most > 0.09, "{most}");
}

/// With elements this large around a bore its edges turn by up to 90 degrees.
/// Straight, they are too far off it.
#[test]
fn a_mesh_that_would_lose_the_shape_is_refined_or_refused() {
    // Whether one mesh does is up to the last digit, and most of them do.
    let mut lost = 0;
    for step in 0..6 {
        let mut topo = Topology::new();
        let block = make_box(&mut topo, 40.0, 30.0, 20.0).unwrap();
        let bore = make_cylinder(&mut topo, 5.0, 60.0).unwrap();
        let at = Mat4::translation(f64::from(step).mul_add(1e-13, 20.0), 5.3, -5.0);
        transform_solid(&mut topo, bore, &at).unwrap();
        let solid = boolean(&mut topo, BooleanOp::Cut, block, bore).unwrap();
        let mut options = MeshOptions::new(100.0);
        options.min_size = 80.0;
        options.elements_per_circle = 3.0;
        options.thickness_factor = 0.0;
        options.strip_factor = 0.0;
        let part = part_of(&topo, solid);
        let coarse = mesh_solid(&part, &options).unwrap();
        let most = |ten: &QuadraticMesh| {
            let dents = ten.straightened.iter().map(|s| s.by / s.length);
            dents.fold(0.0, f64::max)
        };
        let (_, finer) = mesh_quadratic(&part, &options).unwrap();
        assert!(most(&finer) <= 0.15);
        options.max_nodes = Some(coarse.ten_node_count());
        let limited = mesh_quadratic(&part, &options).map(|(_, ten)| ten);
        for made in [coarse.to_quadratic(), limited] {
            match made {
                Ok(ten) => assert!(most(&ten) <= 0.15),
                Err(e) => {
                    assert!(is_lost(&e), "{e}");
                    lost += 1;
                }
            }
        }
    }
    assert!(lost > 0);
}
