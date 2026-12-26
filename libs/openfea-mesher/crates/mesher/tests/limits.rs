//! Sizes and places far from the usual: they are refused at once or give a
//! mesh, and never keep the browser busy or end it.

#![allow(clippy::unwrap_used, clippy::panic)]

use std::sync::{Arc, Mutex};

use openfea_mesher::part::{Curve, KernelError, Part, Surface, Triangulation};
use openfea_mesher::remus::RemusSolid;
use openfea_mesher::{
    MeshError, MeshOptions, SurfaceDefect, mesh_quadratic, mesh_solid, mesh_surface,
};
use openfea_tetra::math::Point3;
use remus_math::mat::Mat4;
use remus_operations::boolean::{BooleanOp, boolean};
use remus_operations::primitives::{make_box, make_cylinder, make_sphere, make_torus};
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

/// A part that writes down how many triangles the kernel was asked for.
struct Watched<'a> {
    part: &'a RemusSolid<'a>,
    made: Mutex<Vec<usize>>,
}

impl Part for Watched<'_> {
    fn face_count(&self) -> usize {
        self.part.face_count()
    }
    fn surface(&self, face: u32) -> Result<Arc<dyn Surface + '_>, KernelError> {
        self.part.surface(face)
    }
    fn face_edges(&self, face: u32) -> &[u32] {
        self.part.face_edges(face)
    }
    fn curve(&self, edge: u32) -> Result<Arc<dyn Curve + '_>, KernelError> {
        self.part.curve(edge)
    }
    fn vertices(&self) -> &[Point3] {
        self.part.vertices()
    }
    fn triangulate(&self, chord: f64, turn: f64) -> Result<Triangulation, KernelError> {
        let out = self.part.triangulate(chord, turn)?;
        self.made.lock().unwrap().push(out.triangles.len());
        Ok(out)
    }
}

/// The kernel makes millions of triangles of a curved part if it is asked for
/// very small ones, and that alone takes minutes and gigabytes.
#[test]
fn the_kernel_is_never_asked_for_millions_of_triangles() {
    let mut topo = Topology::new();
    let parts = [
        make_sphere(&mut topo, 30.0, 16).unwrap(),
        make_torus(&mut topo, 30.0, 8.0, 16).unwrap(),
        make_cylinder(&mut topo, 20.0, 60.0).unwrap(),
        bored_block(&mut topo),
    ];
    for solid in parts {
        let kernel = RemusSolid::new(&topo, solid).unwrap();
        let mut most = Vec::new();
        for (size, max_nodes) in [
            (1e-3, None),
            (1e-6, None),
            (1e-3, Some(20_000)),
            (1e-6, Some(20_000)),
        ] {
            let part = Watched {
                part: &kernel,
                made: Mutex::default(),
            };
            let mut options = MeshOptions::new(size);
            options.max_nodes = max_nodes;
            match (mesh_quadratic(&part, &options), max_nodes) {
                (Err(MeshError::TooManyTriangles { .. }), None) => {}
                (Ok((_, ten)), Some(limit)) => assert!(ten.positions.len() <= limit),
                (other, _) => panic!("{size} {max_nodes:?}: {:?}", other.err()),
            }
            let made = part.made.into_inner().unwrap();
            most.push(*made.iter().max().unwrap());
        }
        // One look at the part is enough to refuse a size.
        assert_eq!(most[0], most[1]);
        assert!(
            most[0] < 5_000 && most[2..].iter().all(|n| *n < 100_000),
            "{most:?}"
        );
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

/// Elements can not be larger than the part, and to ask for that is no fault
/// of the part.
#[test]
fn sizes_far_too_large_mesh_the_part_or_say_what_is_missed() {
    let mut topo = Topology::new();
    let block = make_box(&mut topo, 10.0, 10.0, 10.0).unwrap();
    let plate = bored_block(&mut topo);
    let ball = make_sphere(&mut topo, 10.0, 16).unwrap();
    for (solid, is_flat) in [(block, true), (plate, true), (ball, false)] {
        let part = RemusSolid::new(&topo, solid).unwrap();
        let mut counts = Vec::new();
        for size in [1e5, 1e8, 1e12] {
            match mesh_quadratic(&part, &MeshOptions::new(size)) {
                Ok((_, ten)) => counts.push(ten.positions.len()),
                Err(MeshError::BadSurface(SurfaceDefect::Volume { .. })) if !is_flat => {}
                Err(other) => panic!("{size}: {other}"),
            }
        }
        assert_eq!(counts.len(), if is_flat { 3 } else { 0 });
        assert!(counts.iter().all(|n| *n == counts[0]), "{counts:?}");
    }
}

#[test]
fn a_node_limit_beyond_the_triangle_limit_makes_the_elements_larger_too() {
    let mut topo = Topology::new();
    let solid = bored_block(&mut topo);
    let part = RemusSolid::new(&topo, solid).unwrap();
    let mut options = MeshOptions::new(0.5);
    options.max_nodes = Some(1_000_000);
    options.max_triangles = 6_000;
    let m = mesh_solid(&part, &options).unwrap();
    assert!(m.coarsened.is_some() && m.surface.triangles.len() <= 6_000);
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
