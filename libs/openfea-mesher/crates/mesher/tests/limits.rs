//! Sizes and places far from the usual: they are refused at once or give a
//! mesh, and never keep the browser busy or end it.

#![allow(clippy::unwrap_used, clippy::panic)]

use openfea_mesher::remus::RemusSolid;
use openfea_mesher::{MeshError, MeshOptions, mesh_quadratic, mesh_solid, mesh_surface};
use remus_math::mat::Mat4;
use remus_operations::boolean::{BooleanOp, boolean};
use remus_operations::primitives::{make_box, make_cylinder, make_sphere};
use remus_operations::transform::transform_solid;
use remus_topology::Topology;
use remus_topology::solid::SolidId;

fn bored_block(topo: &mut Topology) -> SolidId {
    let block = make_box(topo, 100.0, 100.0, 20.0).unwrap();
    let bore = make_cylinder(topo, 15.0, 40.0).unwrap();
    transform_solid(topo, bore, &Mat4::translation(50.0, 50.0, -10.0)).unwrap();
    boolean(topo, BooleanOp::Cut, block, bore).unwrap()
}

#[test]
fn sizes_far_too_small_are_refused_before_any_work() {
    let mut topo = Topology::new();
    let parts = [
        make_box(&mut topo, 100.0, 100.0, 100.0).unwrap(),
        bored_block(&mut topo),
    ];
    let too_many = |e: Option<MeshError>| matches!(e, Some(MeshError::TooManyTriangles { .. }));
    for solid in parts {
        let part = RemusSolid::new(&topo, solid).unwrap();
        for size in [0.1, 0.02, 0.005, 1e-3] {
            assert!(
                too_many(mesh_surface(&part, &MeshOptions::new(size)).err()),
                "{size}"
            );
        }
        // Small sizes that only an edge or a bend asks for.
        let mut options = MeshOptions::new(5.0);
        options.min_size = 1e-6;
        options.elements_per_circle = 1e8;
        let done = mesh_surface(&part, &options);
        if part.edge_count() > 12 {
            assert!(too_many(done.err()));
        } else {
            done.unwrap();
        }
    }
}

#[test]
fn a_node_limit_finds_a_size_however_small_the_first_one_was() {
    let mut topo = Topology::new();
    let solid = bored_block(&mut topo);
    let part = RemusSolid::new(&topo, solid).unwrap();
    for size in [0.2, 0.01, 1e-4] {
        let mut options = MeshOptions::new(size);
        options.max_nodes = Some(20_000);
        let m = mesh_solid(&part, &options).unwrap();
        let nodes = m.ten_node_count();
        assert!((8_000..=20_000).contains(&nodes), "size {size}: {nodes}");
        let used = m.coarsened.unwrap();
        assert!(used.used_size > 1.0 && used.needed_nodes.is_none());
    }
}

#[test]
fn a_part_far_from_the_origin_is_meshed() {
    for far in [0.0, 1e3, 1e4, 1e5, 1e6] {
        let mut topo = Topology::new();
        let ball = make_sphere(&mut topo, 8.0, 16).unwrap();
        transform_solid(&mut topo, ball, &Mat4::translation(far, -far, 0.5 * far)).unwrap();
        let part = RemusSolid::new(&topo, ball).unwrap();
        let (_, ten) = mesh_quadratic(&part, &MeshOptions::new(4.0)).unwrap();
        assert!(ten.straightened.is_empty(), "{far}");
    }
}

#[test]
fn a_part_too_large_for_numbers_is_refused() {
    for side in [1e155, 1e200, 1e300] {
        let mut topo = Topology::new();
        let cube = make_box(&mut topo, side, side, side).unwrap();
        let part = RemusSolid::new(&topo, cube).unwrap();
        for size in [5.0, side] {
            assert!(
                matches!(
                    mesh_quadratic(&part, &MeshOptions::new(size)),
                    Err(MeshError::Kernel(_))
                ),
                "{side} {size}"
            );
        }
    }
}

/// The starting triangles of a long bar are needles, and each has to become
/// many without all of them multiplying.
#[test]
fn a_long_thin_part_is_meshed() {
    let mut topo = Topology::new();
    let bar = make_box(&mut topo, 5.0, 5.0, 3000.0).unwrap();
    let rod = make_cylinder(&mut topo, 5.0, 4000.0).unwrap();
    for (solid, most) in [(bar, 8_000), (rod, 50_000)] {
        let part = RemusSolid::new(&topo, solid).unwrap();
        let m = mesh_surface(&part, &MeshOptions::new(5.0)).unwrap();
        assert!(m.triangles.len() < most, "{}", m.triangles.len());
        assert!(m.report.min_shape > 0.2, "{:?}", m.report);
    }
}
