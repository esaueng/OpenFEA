//! What happens when the kernel answers a little differently, or wrongly.

#![allow(clippy::unwrap_used, clippy::panic)]

use std::sync::Arc;

use openfea_mesher::part::{Curve, Foot, KernelError, Part, Surface, Triangulation};
use openfea_mesher::remus::RemusSolid;
use openfea_mesher::{MeshError, MeshOptions, mesh_quadratic, mesh_solid};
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
