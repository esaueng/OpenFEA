//! What happens when the kernel answers a little differently, or wrongly.

#![allow(clippy::unwrap_used, clippy::panic)]

use std::sync::Arc;

use openfea_mesher::nearest::Patch;
use openfea_mesher::part::{Curve, Foot, KernelError, Part, Surface, Triangulation};
use openfea_mesher::remus::RemusSolid;
use openfea_mesher::{
    MeshError, MeshOptions, SurfaceDefect, mesh_quadratic, mesh_solid, mesh_surface,
};
use openfea_tetra::math::Point3;
use remus_math::mat::Mat4;
use remus_operations::blend_ops::fillet_v2;
use remus_operations::boolean::{BooleanOp, boolean};
use remus_operations::primitives::{make_box, make_sphere};
use remus_operations::transform::transform_solid;
use remus_topology::Topology;
use remus_topology::explorer::solid_edges;
use remus_topology::solid::SolidId;

/// Rounding of another machine: up to `1e-15` of every coordinate.
#[derive(Debug, Clone, Copy)]
struct Rounding(u64);

impl Rounding {
    fn of(self, p: Point3) -> Point3 {
        let mut hash = self.0;
        Point3(p.0.map(|x| {
            hash = (hash ^ x.to_bits())
                .wrapping_mul(0x9E37_79B9_7F4A_7C15)
                .rotate_left(29);
            let part = (hash >> 11) as f64 / (1_u64 << 53) as f64;
            if self.0 == 0 {
                x
            } else {
                x + x * (part * 2.0 - 1.0) * 1e-15
            }
        }))
    }
}

/// A part whose kernel rounds differently.
struct Rounded<'a> {
    part: &'a dyn Part,
    rounding: Rounding,
}

#[derive(Debug)]
struct RoundedSurface<'a>(Arc<dyn Surface + 'a>, Rounding);

#[derive(Debug)]
struct RoundedCurve<'a>(Arc<dyn Curve + 'a>, Rounding);

impl Surface for RoundedSurface<'_> {
    fn is_planar(&self) -> bool {
        self.0.is_planar()
    }
    fn is_fitted(&self) -> bool {
        self.0.is_fitted()
    }
    fn project(&self, p: Point3, near: Option<(f64, f64)>) -> Option<Foot> {
        let foot = self.0.project(p, near)?;
        Some(Foot {
            point: self.1.of(foot.point),
            ..foot
        })
    }
    fn between(&self, from: (f64, f64), to: (f64, f64), f: f64) -> Option<Foot> {
        let foot = self.0.between(from, to, f)?;
        Some(Foot {
            point: self.1.of(foot.point),
            ..foot
        })
    }
    fn patch(&self) -> Option<&dyn Patch> {
        self.0.patch()
    }
    fn curvature(&self, uv: (f64, f64)) -> f64 {
        self.0.curvature(uv)
    }
}

impl Curve for RoundedCurve<'_> {
    fn range(&self) -> (f64, f64) {
        self.0.range()
    }
    fn at(&self, t: f64) -> Point3 {
        self.1.of(self.0.at(t))
    }
    fn ends(&self) -> [Point3; 2] {
        self.0.ends().map(|p| self.1.of(p))
    }
    fn knots(&self) -> &[f64] {
        self.0.knots()
    }
    fn pieces(&self) -> usize {
        self.0.pieces()
    }
}

impl Part for Rounded<'_> {
    fn face_count(&self) -> usize {
        self.part.face_count()
    }
    fn surface(&self, face: u32) -> Result<Arc<dyn Surface + '_>, KernelError> {
        let surface = self.part.surface(face)?;
        Ok(Arc::new(RoundedSurface(surface, self.rounding)))
    }
    fn face_edges(&self, face: u32) -> &[u32] {
        self.part.face_edges(face)
    }
    fn curve(&self, edge: u32) -> Result<Arc<dyn Curve + '_>, KernelError> {
        Ok(Arc::new(RoundedCurve(
            self.part.curve(edge)?,
            self.rounding,
        )))
    }
    fn vertices(&self) -> &[Point3] {
        self.part.vertices()
    }
    fn triangulate(&self, chord: f64, turn: f64) -> Result<Triangulation, KernelError> {
        let mut out = self.part.triangulate(chord, turn)?;
        for p in &mut out.positions {
            *p = self.rounding.of(*p);
        }
        Ok(out)
    }
}

fn filleted(topo: &mut Topology) -> SolidId {
    let block = make_box(topo, 30.0, 20.0, 15.0).unwrap();
    let edges = solid_edges(topo, block).unwrap();
    fillet_v2(topo, block, &edges, 3.0).unwrap().solid
}

/// One element that would fold used to ask for elements half as large around
/// it, and whether there is one is up to the last digit.
#[test]
fn the_last_digit_does_not_decide_the_size_of_the_mesh() {
    let mut topo = Topology::new();
    let solid = filleted(&mut topo);
    let part = RemusSolid::new(&topo, solid).unwrap();
    let mut counts = Vec::new();
    let mut straightened = 0;
    let mut folded = 0;
    for seed in 0..12 {
        let part = Rounded {
            part: &part,
            rounding: Rounding(seed),
        };
        let options = MeshOptions::new(12.0);
        folded += usize::from(
            mesh_solid(&part, &options)
                .unwrap()
                .to_quadratic()
                .is_ok_and(|m| !m.straightened.is_empty()),
        );
        let (mesh, ten) = mesh_quadratic(&part, &options).unwrap();
        counts.push(mesh.tets.len());
        straightened += ten.straightened.len();
    }
    counts.sort_unstable();
    // Every one of these meshes has elements that would fold.
    assert!(folded > 8, "{folded}");
    assert!(counts[11] * 100 < counts[0] * 115, "{counts:?}");
    assert!(straightened < 8, "{straightened}");
}

/// Two solids that are given out as one.
struct Pair<'a> {
    parts: [&'a RemusSolid<'a>; 2],
    vertices: Vec<Point3>,
    edges: Vec<Vec<u32>>,
}

impl<'a> Pair<'a> {
    fn new(a: &'a RemusSolid<'a>, b: &'a RemusSolid<'a>) -> Self {
        let first = (0..a.face_count() as u32).map(|f| a.face_edges(f).to_vec());
        let skipped = a.edge_count() as u32;
        let second = (0..b.face_count() as u32)
            .map(|f| b.face_edges(f).iter().map(|e| e + skipped).collect());
        Self {
            parts: [a, b],
            vertices: [a.vertices(), b.vertices()].concat(),
            edges: first.chain(second).collect(),
        }
    }

    fn whose(&self, i: u32, first: usize) -> (&'a RemusSolid<'a>, u32) {
        let first = first as u32;
        if i < first {
            (self.parts[0], i)
        } else {
            (self.parts[1], i - first)
        }
    }
}

impl Part for Pair<'_> {
    fn face_count(&self) -> usize {
        self.edges.len()
    }
    fn surface(&self, face: u32) -> Result<Arc<dyn Surface + '_>, KernelError> {
        let (part, face) = self.whose(face, self.parts[0].face_count());
        part.surface(face)
    }
    fn face_edges(&self, face: u32) -> &[u32] {
        &self.edges[face as usize]
    }
    fn curve(&self, edge: u32) -> Result<Arc<dyn Curve + '_>, KernelError> {
        let (part, edge) = self.whose(edge, self.parts[0].edge_count());
        part.curve(edge)
    }
    fn vertices(&self) -> &[Point3] {
        &self.vertices
    }
    fn triangulate(&self, chord: f64, turn: f64) -> Result<Triangulation, KernelError> {
        let mut out = self.parts[0].triangulate(chord, turn)?;
        let more = self.parts[1].triangulate(chord, turn)?;
        let (nodes, faces) = (
            out.positions.len() as u32,
            self.parts[0].face_count() as u32,
        );
        out.positions.extend(more.positions);
        let moved = more.triangles.iter().map(|t| t.map(|v| v + nodes));
        out.triangles.extend(moved);
        out.faces.extend(more.faces.iter().map(|f| f + faces));
        Ok(out)
    }
}

#[test]
fn a_boundary_that_crosses_itself_is_refused() {
    let mut options = MeshOptions::new(4.0);
    options.separate_lumps = true;
    for (apart, crosses) in [(20.0, false), (6.0, true)] {
        let mut topo = Topology::new();
        let [a, b] = [0, 1].map(|_| make_box(&mut topo, 10.0, 10.0, 10.0).unwrap());
        let by = Mat4::translation(apart, 0.7 * apart, 0.4 * apart);
        transform_solid(&mut topo, b, &by).unwrap();
        let [a, b] = [a, b].map(|s| RemusSolid::new(&topo, s).unwrap());
        let both = Pair::new(&a, &b);
        match mesh_surface(&both, &options) {
            Ok(mesh) => assert!(!crosses && mesh.report.lumps == 2),
            Err(MeshError::BadSurface(SurfaceDefect::SelfIntersection { .. })) => {
                assert!(crosses);
            }
            Err(other) => panic!("{other:?}"),
        }
        assert_eq!(mesh_quadratic(&both, &options).is_err(), crosses);
    }
}

/// The largest elements that a ball can have leave far too much of it out.
#[test]
fn a_mesh_that_misses_the_volume_is_refused() {
    let mut topo = Topology::new();
    let ball = make_sphere(&mut topo, 10.0, 16).unwrap();
    let part = RemusSolid::new(&topo, ball).unwrap();
    let options = MeshOptions::new(1000.0);
    for refused in [
        mesh_surface(&part, &options).err(),
        mesh_solid(&part, &options).err(),
        mesh_quadratic(&part, &options).err(),
    ] {
        assert!(
            matches!(
                refused,
                Some(MeshError::BadSurface(SurfaceDefect::Volume { .. }))
            ),
            "{refused:?}"
        );
    }
}

/// The piece of the ball on the other side of the cut has the same surfaces
/// and the same edge, and is a closed solid as well.
#[test]
fn the_wrong_piece_of_a_face_is_refused() {
    struct Swapped<'a>(RemusSolid<'a>, Triangulation);
    impl Part for Swapped<'_> {
        fn face_count(&self) -> usize {
            self.0.face_count()
        }
        fn surface(&self, face: u32) -> Result<Arc<dyn Surface + '_>, KernelError> {
            self.0.surface(face)
        }
        fn face_edges(&self, face: u32) -> &[u32] {
            self.0.face_edges(face)
        }
        fn curve(&self, edge: u32) -> Result<Arc<dyn Curve + '_>, KernelError> {
            self.0.curve(edge)
        }
        fn vertices(&self) -> &[Point3] {
            self.0.vertices()
        }
        fn triangulate(&self, _: f64, _: f64) -> Result<Triangulation, KernelError> {
            Ok(self.1.clone())
        }
    }
    let mut topo = Topology::new();
    let mut half = |op| {
        let ball = make_sphere(&mut topo, 5.0, 32).unwrap();
        let block = make_box(&mut topo, 20.0, 20.0, 20.0).unwrap();
        transform_solid(&mut topo, block, &Mat4::translation(-10.0, -10.0, 2.0)).unwrap();
        boolean(&mut topo, op, ball, block).unwrap()
    };
    let (cap, rest) = (half(BooleanOp::Intersect), half(BooleanOp::Cut));
    let cap = RemusSolid::new(&topo, cap).unwrap();
    let rest = RemusSolid::new(&topo, rest).unwrap();
    let options = MeshOptions::new(3.0);
    assert!(mesh_solid(&cap, &options).is_ok());
    assert!(mesh_solid(&rest, &options).is_ok());
    let planar = |part: &RemusSolid<'_>| -> Vec<bool> {
        let faces = 0..part.face_count() as u32;
        faces
            .map(|f| part.surface(f).unwrap().is_planar())
            .collect()
    };
    let (own, other) = (planar(&cap), planar(&rest));
    assert_eq!(own.len(), 2);
    let mut wrong = rest.triangulate(0.05, 0.2).unwrap();
    for face in &mut wrong.faces {
        let flat = other[*face as usize];
        *face = own.iter().position(|&p| p == flat).unwrap() as u32;
    }
    let disc = own.iter().position(|&p| p).unwrap() as u32;
    let refusal = mesh_solid(&Swapped(cap, wrong), &options).unwrap_err();
    assert!(
        matches!(refusal, MeshError::InsideOut { face } if face == disc),
        "{refusal}"
    );
}
