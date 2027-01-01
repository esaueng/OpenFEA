//! Sizes and places far from the usual: they are refused at once or give a
//! mesh, and never keep the browser busy or end it.

#![allow(clippy::unwrap_used, clippy::panic)]

use std::f64::consts::FRAC_PI_2;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use openfea_mesher::part::{Curve, KernelError, Part, Surface, Triangulation};
use openfea_mesher::remus::RemusSolid;
use openfea_mesher::{
    LastTry, MeshError, MeshOptions, SurfaceDefect, mesh_quadratic, mesh_several_with, mesh_solid,
    mesh_surface,
};
use openfea_tetra::math::Point3;
use remus_math::mat::Mat4;
use remus_operations::blend_ops::fillet_v2;
use remus_operations::boolean::{BooleanOp, boolean};
use remus_operations::primitives::{make_box, make_cylinder, make_sphere, make_torus};
use remus_operations::transform::transform_solid;
use remus_topology::Topology;
use remus_topology::explorer::solid_edges;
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

/// A tube of outer radius `r` with a wall of `wall`.
fn tube(topo: &mut Topology, r: f64, wall: f64, length: f64) -> SolidId {
    let rod = make_cylinder(topo, r, length).unwrap();
    let bore = make_cylinder(topo, r - wall, length + 20.0).unwrap();
    transform_solid(topo, bore, &Mat4::translation(0.0, 0.0, -10.0)).unwrap();
    boolean(topo, BooleanOp::Cut, rod, bore).unwrap()
}

/// The kernel gives such parts triangles as long as they are. They must not
/// be cut into many more than the mesh has in the end.
#[test]
fn a_limit_close_to_what_a_long_part_needs_is_enough() {
    let mut topo = Topology::new();
    let parts = [
        (tube(&mut topo, 10.0, 2.0, 100.0), 2.0),
        (tube(&mut topo, 50.0, 1.0, 150.0), 5.0),
        (make_cylinder(&mut topo, 5.0, 500.0).unwrap(), 2.0),
        (make_box(&mut topo, 20.0, 20.0, 2000.0).unwrap(), 10.0),
    ];
    // The kernel starts this one with six times the triangles it needs.
    let pipe = make_cylinder(&mut topo, 15.0, 80.0).unwrap();
    let branch = make_cylinder(&mut topo, 10.0, 40.0).unwrap();
    let place = Mat4::translation(0.0, 0.0, 40.0) * Mat4::rotation_x(FRAC_PI_2);
    transform_solid(&mut topo, branch, &place).unwrap();
    let tee = boolean(&mut topo, BooleanOp::Fuse, pipe, branch).unwrap();
    for (solid, size) in parts.into_iter().chain([(tee, 5.0)]) {
        let part = RemusSolid::new(&topo, solid).unwrap();
        let mut options = MeshOptions::new(size);
        let needed = mesh_surface(&part, &options).unwrap().triangles.len();
        options.max_triangles = needed * 11 / 10;
        assert_eq!(
            mesh_surface(&part, &options).unwrap().triangles.len(),
            needed
        );
        options.max_triangles = needed - 1;
        assert!(matches!(
            mesh_surface(&part, &options),
            Err(MeshError::TooManyTriangles { limit }) if limit == needed - 1
        ));
    }
    // The first triangles of a thin ring are so narrow that splitting them
    // makes four times what it needs, unless short edges are merged between.
    let ring = make_torus(&mut topo, 20.0, 1.0, 16).unwrap();
    let part = RemusSolid::new(&topo, ring).unwrap();
    let mut options = MeshOptions::new(5.0);
    let needed = mesh_surface(&part, &options).unwrap().triangles.len();
    for percent in [105, 120, 150, 200] {
        options.max_triangles = needed * percent / 100;
        let count = mesh_surface(&part, &options).unwrap().triangles.len();
        assert!(count <= options.max_triangles && count > needed * 9 / 10);
    }
    options.max_triangles = needed / 2;
    assert!(mesh_surface(&part, &options).is_err());
    // So a node limit it fits into changes nothing about its size.
    let solid = tube(&mut topo, 10.0, 2.0, 100.0);
    let part = RemusSolid::new(&topo, solid).unwrap();
    let mut options = MeshOptions::new(2.0);
    options.max_nodes = Some(30_000);
    assert!(mesh_solid(&part, &options).unwrap().coarsened.is_none());
}

fn longest_edge(mesh: &openfea_mesher::SurfaceMesh<'_>) -> f64 {
    let at = |v: u32| mesh.positions[v as usize];
    let sides = |t: &[u32; 3]| [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])];
    let lengths = mesh.triangles.iter().flat_map(sides);
    lengths
        .map(|(a, b)| (at(b) - at(a)).length())
        .fold(0.0, f64::max)
}

#[test]
fn no_edge_of_a_long_part_is_much_longer_than_asked_for() {
    let mut topo = Topology::new();
    let parts = [
        (make_box(&mut topo, 20.0, 20.0, 2000.0).unwrap(), 10.0),
        (make_box(&mut topo, 10.0, 10.0, 3000.0).unwrap(), 10.0),
        (make_box(&mut topo, 50.0, 5.0, 3000.0).unwrap(), 8.0),
    ];
    for (solid, size) in parts {
        let part = RemusSolid::new(&topo, solid).unwrap();
        let mesh = mesh_surface(&part, &MeshOptions::new(size)).unwrap();
        let longest = longest_edge(&mesh);
        assert!(longest < 1.5 * size, "{longest} instead of {size}");
    }
    // Beside the thin web the planned nodes are close together in places, and
    // the edges get enough of them long before all pieces are short.
    let mut beam = make_box(&mut topo, 30.0, 50.0, 2000.0).unwrap();
    for x in [-1.0, 17.0] {
        let side = make_box(&mut topo, 14.0, 42.0, 2020.0).unwrap();
        transform_solid(&mut topo, side, &Mat4::translation(x, 4.0, -10.0)).unwrap();
        beam = boolean(&mut topo, BooleanOp::Cut, beam, side).unwrap();
    }
    let part = RemusSolid::new(&topo, beam).unwrap();
    let longest = longest_edge(&mesh_surface(&part, &MeshOptions::new(15.0)).unwrap());
    assert!(longest < 1.5 * 15.0, "{longest} instead of 15");
    // The inner circle bulges towards the chords of the outer one, so that it
    // can only be divided after that. The elements are smaller than asked for
    // around the thin wall, but the size grows between them.
    let solid = tube(&mut topo, 50.0, 0.2, 50.0);
    let part = RemusSolid::new(&topo, solid).unwrap();
    for size in [8.0, 10.0] {
        let longest = longest_edge(&mesh_surface(&part, &MeshOptions::new(size)).unwrap());
        assert!(longest < 2.0 * size, "{longest} instead of {size}");
    }
}

/// Around the inside of a bend the first triangles are strips over all of its
/// 90 degrees. A node in the middle of their longest side is so far off it that
/// it would turn a neighbour over.
#[test]
fn the_strips_around_a_bend_are_divided() {
    let mut topo = Topology::new();
    let block = make_box(&mut topo, 93.0, 60.0, 50.0).unwrap();
    let room = make_box(&mut topo, 95.0, 60.0, 50.0).unwrap();
    transform_solid(&mut topo, room, &Mat4::translation(-1.0, 3.0, 3.0)).unwrap();
    let angle = boolean(&mut topo, BooleanOp::Cut, block, room).unwrap();
    let mut edges = solid_edges(&topo, angle).unwrap();
    edges.retain(|&e| {
        let edge = topo.edge(e).unwrap();
        [edge.start(), edge.end()].iter().all(|&v| {
            let at = topo.vertex(v).unwrap().point();
            (at.y() - 3.0).abs() < 1e-9 && (at.z() - 3.0).abs() < 1e-9
        })
    });
    assert_eq!(edges.len(), 1);
    let sheet = fillet_v2(&mut topo, angle, &edges, 12.0).unwrap().solid;
    let part = RemusSolid::new(&topo, sheet).unwrap();
    for size in [1.9, 2.0, 2.1] {
        let longest = longest_edge(&mesh_surface(&part, &MeshOptions::new(size)).unwrap());
        assert!(longest < 1.5 * size, "{longest} instead of {size}");
    }
}

/// A limit below what the largest elements need is noticed when they can not
/// get any larger.
#[test]
fn an_impossible_node_limit_ends_the_search() {
    let mut topo = Topology::new();
    let solid = bored_block(&mut topo);
    let kernel = RemusSolid::new(&topo, solid).unwrap();
    for size in [20.0, 0.01] {
        let part = Watched {
            part: &kernel,
            made: Mutex::default(),
        };
        let mut options = MeshOptions::new(size);
        options.max_nodes = Some(20);
        assert!(matches!(
            mesh_quadratic(&part, &options),
            Err(MeshError::TooManyNodes {
                limit: 20,
                last: None
            })
        ));
        let tries = part.made.into_inner().unwrap().len();
        // The largest size is ten times the part, 1000, for the smallest
        // elements too, which are a fifth of the others.
        let factor: f64 = 5.0 * 1000.0 / size;
        let most = factor.log(1.67).ceil() + 3.0;
        assert!((tries as f64) <= most, "{tries} tries, not {most}");
        // After three that were given up early the largest size is tried, and
        // nothing in between. Without that there were 13 tries at 20.
        assert!(tries <= 5, "{tries} tries at {size}");
    }
}

/// Each of these fits into the limit alone, and all together can not at any size.
/// That is said before the nodes are shared and a mesh is looked for in each share.
#[test]
fn parts_that_can_not_fit_together_are_refused_at_once() {
    let mut topo = Topology::new();
    let solid = bored_block(&mut topo);
    let kernel = RemusSolid::new(&topo, solid).unwrap();
    let mut options = MeshOptions::new(20.0);
    options.max_nodes = Some(200);
    assert!(mesh_quadratic(&kernel, &options).is_ok());
    let part = Watched {
        part: &kernel,
        made: Mutex::default(),
    };
    let four: [(&dyn Part, _); 4] = [(&part, &[][..]); 4];
    let refused = mesh_several_with(&four, &options).map(|made| made.len());
    assert!(
        matches!(
            refused,
            Err((
                _,
                MeshError::TooManyNodes {
                    limit: 200,
                    last: None
                }
            ))
        ),
        "{refused:?}"
    );
    let tries = part.made.into_inner().unwrap().len();
    assert!(tries <= 12, "{tries} tries");
}

/// A cube of many flush pillars is no larger than a plain one, but it needs a node
/// at each of their corners. It says nothing about how many the others need.
#[test]
fn a_part_with_more_faces_is_no_copy_of_one_with_the_same_size() {
    const SIDE: usize = 4;
    let mut topo = Topology::new();
    let width = 100.0 / SIDE as f64;
    let pillars = (0..SIDE * SIDE).map(|k| {
        let pillar = make_box(&mut topo, width, width, 100.0).unwrap();
        let [x, y] = [k / SIDE, k % SIDE].map(|at| width * at as f64);
        transform_solid(&mut topo, pillar, &Mat4::translation(x, y, 0.0)).unwrap();
        pillar
    });
    let pillars: Vec<_> = pillars.collect();
    let join = |all: SolidId, one| boolean(&mut topo, BooleanOp::Fuse, all, one).unwrap();
    let split = pillars.into_iter().reduce(join).unwrap();
    let plain = make_box(&mut topo, 100.0, 100.0, 100.0).unwrap();
    let [split, plain] = [split, plain].map(|solid| RemusSolid::new(&topo, solid).unwrap());
    assert!(split.face_count() > SIDE * SIDE, "{}", split.face_count());
    let mut parts: Vec<(&dyn Part, _)> = vec![(&plain, &[][..]); 41];
    parts[0].0 = &split;
    // With large elements the first needs 294 nodes and each of the others 26. That is
    // 1,334 for all, but 12,054 if they were like the first.
    let limit = 5_000;
    let mut options = MeshOptions::new(20.0);
    options.max_nodes = Some(limit);
    let made = mesh_several_with(&parts, &options).unwrap();
    let sum: usize = made.iter().map(|mesh| mesh.1.positions.len()).sum();
    assert!(sum <= limit, "{sum} of {limit}");
}

/// A bore close to the side of a block. For some sizes the curved elements
/// would lose its shape, and the nodes hardly get fewer over a wide range of
/// sizes. Neither ends the search as long as larger elements would do.
#[test]
fn every_node_limit_that_can_be_kept_is_kept() {
    for (wall, least) in [(0.1, 1050), (0.2, 750), (0.3, 750)] {
        let mut topo = Topology::new();
        let block = make_box(&mut topo, 40.0, 30.0, 20.0).unwrap();
        let bore = make_cylinder(&mut topo, 5.0, 60.0).unwrap();
        let place = Mat4::translation(20.0, 5.0 + wall, -5.0);
        transform_solid(&mut topo, bore, &place).unwrap();
        let solid = boolean(&mut topo, BooleanOp::Cut, block, bore).unwrap();
        let part = RemusSolid::new(&topo, solid).unwrap();
        for limit in (least..2400).step_by(150) {
            let mut options = MeshOptions::new(2.0);
            options.min_size = 1.8;
            options.thickness_factor = 0.0;
            options.strip_factor = 0.0;
            options.max_nodes = Some(limit);
            match mesh_quadratic(&part, &options) {
                Ok((_, ten)) => assert!(ten.positions.len() <= limit),
                Err(refusal) => panic!("wall {wall}, limit {limit}: {refusal}"),
            }
        }
    }
}

/// A part whose edges are off its faces, but only while the kernel is asked
/// for triangles of some sizes.
struct Fickle<'a> {
    part: &'a dyn Part,
    /// Between these distances from the faces.
    faulty: [f64; 2],
    is_faulty: AtomicBool,
    asked: Mutex<Vec<f64>>,
}

#[derive(Debug)]
struct FickleCurve<'a> {
    curve: Arc<dyn Curve + 'a>,
    is_faulty: &'a AtomicBool,
}

impl Curve for FickleCurve<'_> {
    fn range(&self) -> (f64, f64) {
        self.curve.range()
    }
    fn at(&self, t: f64) -> Point3 {
        let mut p = self.curve.at(t);
        if self.is_faulty.load(Ordering::Relaxed) {
            let (from, to) = self.range();
            let f = (t - from) / (to - from);
            let off = 4.0 * f * (1.0 - f);
            p.0 = p.0.map(|c| c + off);
        }
        p
    }
    fn ends(&self) -> [Point3; 2] {
        self.curve.ends()
    }
    fn knots(&self) -> &[f64] {
        self.curve.knots()
    }
    fn pieces(&self) -> usize {
        self.curve.pieces()
    }
}

impl Part for Fickle<'_> {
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
        Ok(Arc::new(FickleCurve {
            curve: self.part.curve(edge)?,
            is_faulty: &self.is_faulty,
        }))
    }
    fn vertices(&self) -> &[Point3] {
        self.part.vertices()
    }
    fn triangulate(&self, chord: f64, turn: f64) -> Result<Triangulation, KernelError> {
        let [from, to] = self.faulty;
        self.asked.lock().unwrap().push(chord);
        // The first question is about the part and not about a size.
        let is_first = self.asked.lock().unwrap().len() == 1;
        let is_faulty = !is_first && from < chord && chord < to;
        self.is_faulty.store(is_faulty, Ordering::Relaxed);
        self.part.triangulate(chord, turn)
    }
}

/// With a node limit it is not the caller who chose the size, so one at which
/// the mesh is of no use is no reason to give up.
#[test]
fn the_search_goes_on_after_a_size_that_does_not_work() {
    let mut topo = Topology::new();
    let solid = make_box(&mut topo, 60.0, 50.0, 40.0).unwrap();
    let kernel = RemusSolid::new(&topo, solid).unwrap();
    let mesh = |size: f64, limit: Option<usize>, faulty: [f64; 2]| {
        let part = Fickle {
            part: &kernel,
            faulty: faulty.map(|size| 0.02 * size),
            is_faulty: AtomicBool::new(false),
            asked: Mutex::default(),
        };
        let mut options = MeshOptions::new(size);
        options.max_nodes = limit;
        let used = mesh_quadratic(&part, &options).map(|(m, ten)| {
            (
                ten.positions.len(),
                m.coarsened.map_or(size, |c| c.used_size),
            )
        });
        (used, part.asked.into_inner().unwrap().len())
    };
    let limit = 6_000;
    let (plain, _) = mesh(1.0, Some(limit), [0.0, 0.0]);
    let (nodes, size) = plain.unwrap();
    assert!(nodes <= limit && size > 3.0, "{nodes} {size}");
    for start in [1.0, 0.01] {
        let (other, _) = mesh(start, Some(limit), [2.0, 1.3 * size]);
        let (nodes, used) = other.unwrap();
        assert!(nodes <= limit && used >= 1.3 * size, "{nodes} {used}");
    }
    // If nothing works both reasons are given: the node limit, for which the
    // elements were made larger, and what is wrong with those.
    let (refusal, asked) = mesh(1.0, Some(limit), [2.0, 1e9]);
    let refusal = refusal.unwrap_err();
    assert!(
        matches!(
            &refusal,
            MeshError::TooManyNodes { limit: 6_000, last: Some(LastTry { factor, fault }) }
                if *factor > 3.0 && matches!(**fault, MeshError::BadSurface(_))
        ),
        "{refusal:?}"
    );
    let text = refusal.to_string();
    assert!(
        text.contains("6000 nodes") && text.contains("the surface mesh is not usable"),
        "{text}"
    );
    assert!(asked < 20, "{asked}");
    // Two millimetres are given up for the volume alone, before there is a
    // surface with a fault. With enough nodes for it the fault is found.
    let (other, _) = mesh(2.0, Some(20_000), [1.9, 2.1]);
    assert!(other.unwrap().0 <= 20_000);
    let (refusal, _) = mesh(2.0, Some(80_000), [1.9, 2.1]);
    assert!(matches!(refusal, Err(MeshError::BadSurface(_))));
    // At the size asked for the fault is reported as it is.
    for limit in [None, Some(1_000_000)] {
        let (refusal, asked) = mesh(8.0, limit, [2.0, 10.0]);
        assert!(matches!(refusal, Err(MeshError::BadSurface(_))));
        assert!(asked < 4);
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
    // Some 3,000 elements in one straight line.
    let thinner = make_box(&mut topo, 2.0, 2.0, 6000.0).unwrap();
    let part = RemusSolid::new(&topo, thinner).unwrap();
    for size in [2.0, 4.0, 6.0] {
        let m = mesh_surface(&part, &MeshOptions::new(size)).unwrap();
        let least = 48_000.0 / (0.866 * size * size);
        let count = m.triangles.len() as f64;
        assert!(count < 3.0 * least.max(12_000.0), "{size}: {count}");
        assert!(m.report.min_shape > 0.2, "{size}: {:?}", m.report);
    }
}
