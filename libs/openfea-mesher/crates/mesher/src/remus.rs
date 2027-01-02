//! A part from Remus. This is the only module that knows a geometry kernel.

use std::sync::Arc;

use openfea_tetra::math::{HashMap, Point3, Vec3};
use remus_math::curvature::torus_principal_curvatures;
use remus_math::nurbs::curvature::surface_curvature;
use remus_math::nurbs::surface::NurbsSurface;
use remus_math::surfaces::ConicalSurface;
use remus_math::traits::ParametricSurface;
use remus_math::vec as kernel;
use remus_operations::tessellate::tessellate_solid_grouped_with_tolerance;
use remus_topology::Topology;
use remus_topology::edge::{EdgeCurve, EdgeId};
use remus_topology::explorer::{face_edges, solid_faces, solid_vertices};
use remus_topology::face::{FaceId, FaceSurface};
use remus_topology::solid::SolidId;
use remus_topology::vertex::Vertex;

use crate::nearest::{Patch, Search};
use crate::part::{Curve, Foot, KernelError, Part, Surface, Triangulation};

/// A solid of a Remus topology.
///
/// Face `k` is the one at place `k` of `solid_faces`: the faces of the outer
/// shell in the order of the file, then those of each hollow. Edges are
/// numbered as they first appear on the faces.
#[derive(Debug)]
pub struct RemusSolid<'t> {
    topology: &'t Topology,
    solid: SolidId,
    faces: Vec<FaceId>,
    edges: Vec<EdgeId>,
    face_edges: Vec<Vec<u32>>,
    vertices: Vec<Point3>,
}

impl<'t> RemusSolid<'t> {
    /// Number the faces and edges of `solid`.
    ///
    /// # Errors
    /// The solid, or something it consists of, is not in `topology`.
    pub fn new(topology: &'t Topology, solid: SolidId) -> Result<Self, KernelError> {
        let failed = failed("reading the solid");
        let faces = solid_faces(topology, solid).map_err(&failed)?;
        let mut edges = Vec::new();
        let mut number: HashMap<EdgeId, u32> = HashMap::default();
        let mut of_faces = Vec::with_capacity(faces.len());
        for &face in &faces {
            let mut own = Vec::new();
            for edge in face_edges(topology, face).map_err(&failed)? {
                own.push(*number.entry(edge).or_insert_with(|| {
                    edges.push(edge);
                    edges.len() as u32 - 1
                }));
            }
            of_faces.push(own);
        }
        let vertices = solid_vertices(topology, solid)
            .and_then(|vertices| {
                vertices
                    .into_iter()
                    .map(|vertex| Ok(point(topology.vertex(vertex)?.point())))
                    .collect()
            })
            .map_err(&failed)?;
        Ok(Self {
            topology,
            solid,
            faces,
            edges,
            face_edges: of_faces,
            vertices,
        })
    }

    /// How many edges the solid has.
    #[must_use]
    pub fn edge_count(&self) -> usize {
        self.edges.len()
    }
}

/// Turns an error of Remus into one of the mesher.
fn failed<E: std::fmt::Display>(task: &'static str) -> impl Fn(E) -> KernelError {
    move |error| KernelError {
        task,
        reason: error.to_string(),
    }
}

const fn point(p: kernel::Point3) -> Point3 {
    Point3(p.0)
}

const fn vector(v: kernel::Vec3) -> Vec3 {
    Vec3(v.0)
}

const fn to_kernel(p: Point3) -> kernel::Point3 {
    let [x, y, z] = p.0;
    kernel::Point3::new(x, y, z)
}

impl Part for RemusSolid<'_> {
    fn face_count(&self) -> usize {
        self.faces.len()
    }

    fn surface(&self, face: u32) -> Result<Arc<dyn Surface + '_>, KernelError> {
        let face = self
            .topology
            .face(self.faces[face as usize])
            .map_err(failed("reading a face"))?;
        let surface = face.surface();
        Ok(Arc::new(RemusFace {
            surface,
            reversed: face.is_reversed(),
            search: match surface {
                FaceSurface::Nurbs(nurbs) => Some(Search::new(nurbs)),
                FaceSurface::Plane { .. }
                | FaceSurface::Cylinder(_)
                | FaceSurface::Cone(_)
                | FaceSurface::Sphere(_)
                | FaceSurface::Torus(_) => None,
            },
        }))
    }

    fn face_edges(&self, face: u32) -> &[u32] {
        &self.face_edges[face as usize]
    }

    fn curve(&self, edge: u32) -> Result<Arc<dyn Curve + '_>, KernelError> {
        let failed = failed("reading an edge");
        let edge = self
            .topology
            .edge(self.edges[edge as usize])
            .map_err(&failed)?;
        let place = |vertex| self.topology.vertex(vertex).map(Vertex::point);
        let start = place(edge.start()).map_err(&failed)?;
        let end = place(edge.end()).map_err(&failed)?;
        Ok(Arc::new(RemusEdge {
            curve: edge.curve(),
            start,
            end,
            range: edge
                .strict_domain()
                .unwrap_or_else(|_| edge.domain_with_endpoints(start, end)),
        }))
    }

    fn vertices(&self) -> &[Point3] {
        &self.vertices
    }

    fn triangulate(&self, chord: f64, turn: f64) -> Result<Triangulation, KernelError> {
        let (mesh, offsets) =
            tessellate_solid_grouped_with_tolerance(self.topology, self.solid, chord, turn)
                .map_err(failed("the starting triangulation"))?;
        let mut out = Triangulation {
            positions: mesh.positions.into_iter().map(point).collect(),
            triangles: Vec::with_capacity(mesh.indices.len() / 3),
            faces: Vec::with_capacity(mesh.indices.len() / 3),
        };
        for (face, range) in offsets.windows(2).enumerate() {
            for t in mesh.indices[range[0] as usize..range[1] as usize].chunks_exact(3) {
                out.triangles.push([t[0], t[1], t[2]]);
                out.faces.push(face as u32);
            }
        }
        Ok(out)
    }
}

#[derive(Debug)]
struct RemusFace<'t> {
    surface: &'t FaceSurface,
    /// Whether the normal of the surface points into the solid.
    reversed: bool,
    /// For a spline.
    search: Option<Search>,
}

impl RemusFace<'_> {
    /// The foot with its normal pointing out of the part.
    fn outward(&self, foot: Foot) -> Foot {
        Foot {
            normal: foot.normal.map(|n| if self.reversed { -n } else { n }),
            ..foot
        }
    }
}

impl Surface for RemusFace<'_> {
    fn is_planar(&self) -> bool {
        self.surface.is_planar()
    }

    fn is_fitted(&self) -> bool {
        matches!(self.surface, FaceSurface::Nurbs(_))
    }

    fn project(&self, at: Point3, near: Option<(f64, f64)>) -> Option<Foot> {
        let foot = match self.surface {
            FaceSurface::Plane { normal, d } => {
                let normal = vector(*normal);
                let length = normal.length();
                let unit = normal.normalize()?;
                let off = unit.dot(Vec3(at.0)) - d / length;
                Foot {
                    uv: (0.0, 0.0),
                    point: at - unit * off,
                    normal: Some(unit),
                }
            }
            FaceSurface::Cone(cone) => cone_foot(cone, at),
            FaceSurface::Nurbs(nurbs) => self.search.as_ref()?.foot(nurbs, at, near)?,
            FaceSurface::Cylinder(_) | FaceSurface::Sphere(_) | FaceSurface::Torus(_) => {
                let (u, v) = self.surface.project_point(to_kernel(at))?;
                Foot {
                    uv: (u, v),
                    point: point(self.surface.evaluate(u, v)?),
                    normal: Some(vector(self.surface.normal(u, v))),
                }
            }
        };
        Some(self.outward(foot))
    }

    fn between(&self, from: (f64, f64), to: (f64, f64), f: f64) -> Option<Foot> {
        let FaceSurface::Nurbs(nurbs) = self.surface else {
            return None;
        };
        let foot = self.search.as_ref()?.between(nurbs, from, to, f)?;
        Some(self.outward(foot))
    }

    fn patch(&self) -> Option<&dyn Patch> {
        match self.surface {
            FaceSurface::Nurbs(nurbs) => Some(nurbs),
            FaceSurface::Plane { .. }
            | FaceSurface::Cylinder(_)
            | FaceSurface::Cone(_)
            | FaceSurface::Sphere(_)
            | FaceSurface::Torus(_) => None,
        }
    }

    fn curvature(&self, (u, v): (f64, f64)) -> f64 {
        match self.surface {
            FaceSurface::Plane { .. } => 0.0,
            FaceSurface::Cylinder(c) => 1.0 / c.radius(),
            FaceSurface::Sphere(s) => 1.0 / s.radius(),
            FaceSurface::Cone(c) => c.half_angle().tan() / v.abs().max(f64::MIN_POSITIVE),
            FaceSurface::Torus(t) => {
                torus_principal_curvatures(t.major_radius(), t.minor_radius(), v)
                    .map_or_else(|_| 1.0 / t.minor_radius(), |p| p.k1.abs().max(p.k2.abs()))
            }
            FaceSurface::Nurbs(n) => {
                surface_curvature(n, u, v).map_or(0.0, |c| c.k1.abs().max(c.k2.abs()))
            }
        }
    }
}

impl Patch for NurbsSurface {
    fn domain(&self) -> [(f64, f64); 2] {
        [self.domain_u(), self.domain_v()]
    }

    fn knots(&self) -> [&[f64]; 2] {
        [self.knots_u(), self.knots_v()]
    }

    fn degrees(&self) -> [usize; 2] {
        [self.degree_u(), self.degree_v()]
    }

    fn controls(&self) -> Vec<Vec<(Point3, f64)>> {
        let rows = self.control_points().iter().zip(self.weights());
        rows.map(|(points, weights)| {
            let row = points.iter().zip(weights);
            row.map(|(p, w)| (point(*p), *w)).collect()
        })
        .collect()
    }

    fn at(&self, u: f64, v: f64) -> Point3 {
        point(self.evaluate(u, v))
    }

    fn partials(&self, u: f64, v: f64) -> (Point3, Vec3, Vec3) {
        let (at, du, dv) = self.point_and_partials(u, v);
        (point(at), vector(du), vector(dv))
    }
}

/// Orthogonal foot on a cone, on whichever nappe is closer.
///
/// `ConicalSurface::project_point` keeps the height instead, which is not the
/// closest point and loses all accuracy on a nearly flat cone.
fn cone_foot(cone: &ConicalSurface, at: Point3) -> Foot {
    let to = at - point(cone.apex());
    let height = vector(cone.axis()).dot(to);
    let x = vector(cone.x_axis()).dot(to);
    let y = vector(cone.y_axis()).dot(to);
    let radius = x.hypot(y);
    let (sin, cos) = cone.half_angle().sin_cos();
    let near = radius * cos + height * sin;
    let far = height * sin - radius * cos;
    // Distance from each nappe's generator line in the meridian half-plane.
    let near_off = (radius * -sin + height * cos).abs();
    let far_off = (radius * sin + height * cos).abs();
    let angle = y.atan2(x).rem_euclid(std::f64::consts::TAU);
    let (u, v) = if near > 0.0 && (far >= 0.0 || near_off <= far_off) {
        (angle, near)
    } else if far < 0.0 {
        (
            (angle + std::f64::consts::PI).rem_euclid(std::f64::consts::TAU),
            far,
        )
    } else {
        (angle, 0.0)
    };
    // The kernel's normal is the same all along a generator line, so beyond
    // the apex it points at the axis instead of away from it.
    let out = vector(cone.normal(u, v));
    let out = if v < 0.0 { -out } else { out };
    let scale = to.length().max(1e-300);
    Foot {
        uv: (u, v),
        point: point(cone.evaluate(u, v)),
        normal: (v.abs() > 1e-9 * scale && v.abs() > 1e-9).then_some(out),
    }
}

/// Pieces of a curved edge used to measure it and to start searches from.
const EDGE_PIECES: usize = 128;

#[derive(Debug)]
struct RemusEdge<'t> {
    curve: &'t EdgeCurve,
    start: kernel::Point3,
    end: kernel::Point3,
    range: (f64, f64),
}

impl Curve for RemusEdge<'_> {
    fn range(&self) -> (f64, f64) {
        self.range
    }

    fn at(&self, t: f64) -> Point3 {
        point(self.curve.evaluate_with_endpoints(t, self.start, self.end))
    }

    fn ends(&self) -> [Point3; 2] {
        [point(self.start), point(self.end)]
    }

    fn knots(&self) -> &[f64] {
        match self.curve {
            EdgeCurve::NurbsCurve(c) => c.knots(),
            EdgeCurve::Line
            | EdgeCurve::Circle(_)
            | EdgeCurve::Ellipse(_)
            | EdgeCurve::Hyperbola(_)
            | EdgeCurve::Parabola(_) => &[],
        }
    }

    fn pieces(&self) -> usize {
        match self.curve {
            EdgeCurve::Line => 1,
            EdgeCurve::NurbsCurve(c) => EDGE_PIECES.max(c.control_points().len() * 8),
            EdgeCurve::Circle(_)
            | EdgeCurve::Ellipse(_)
            | EdgeCurve::Hyperbola(_)
            | EdgeCurve::Parabola(_) => EDGE_PIECES,
        }
    }
}

/// Solids for the unit tests of the other modules.
#[cfg(test)]
pub(crate) mod shapes {
    #![allow(clippy::unwrap_used)]
    use super::RemusSolid;
    use remus_io::arena_io::deserialize_solids;
    use remus_math::mat::Mat4;
    use remus_operations::OperationsError;
    use remus_operations::blend_ops::fillet_v2;
    use remus_operations::boolean::{BooleanOp, boolean};
    use remus_operations::primitives::{
        make_box, make_cone, make_cylinder, make_sphere, make_torus,
    };
    use remus_operations::transform::transform_solid;
    use remus_topology::Topology;
    use remus_topology::explorer::solid_edges;
    use remus_topology::solid::SolidId;

    pub struct Shape(Topology, SolidId);

    impl Shape {
        fn made(make: impl FnOnce(&mut Topology) -> Result<SolidId, OperationsError>) -> Self {
            let mut topology = Topology::new();
            let solid = make(&mut topology).unwrap();
            Self(topology, solid)
        }

        pub fn part(&self) -> RemusSolid<'_> {
            RemusSolid::new(&self.0, self.1).unwrap()
        }

        fn to(mut self, to: &Mat4) -> Self {
            transform_solid(&mut self.0, self.1, to).unwrap();
            self
        }

        pub fn moved(self, [x, y, z]: [f64; 3]) -> Self {
            self.to(&Mat4::translation(x, y, z))
        }

        /// With its z axis along x.
        pub fn turned(self) -> Self {
            self.to(&Mat4::rotation_y(std::f64::consts::FRAC_PI_2))
        }

        /// What is left of it without a box of 200 x 200 x 100 mm from this height on.
        fn without(mut self, from: f64) -> Self {
            let t = &mut self.0;
            let tool = make_box(t, 200.0, 200.0, 100.0).unwrap();
            transform_solid(t, tool, &Mat4::translation(-100.0, -100.0, from)).unwrap();
            self.1 = boolean(t, BooleanOp::Cut, self.1, tool).unwrap();
            self
        }

        /// What of it is above this height, and what is below.
        pub fn above(self, z: f64) -> Self {
            self.without(z - 100.0)
        }

        pub fn below(self, z: f64) -> Self {
            self.without(z)
        }

        /// The same one, moved and turned.
        pub fn elsewhere(mut self) -> Self {
            let to = Mat4::translation(300.0, -70.0, 9.0) * Mat4::rotation_z(0.7);
            transform_solid(&mut self.0, self.1, &(to * Mat4::rotation_y(1.1))).unwrap();
            self
        }
    }

    /// A body of OpenZCAD on the qualification list.
    pub fn of_the_list(name: &str) -> Shape {
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../qualification/bodies");
        let bytes = std::fs::read(format!("{folder}/{name}.arena.json")).unwrap();
        Shape::made(|t| Ok(deserialize_solids(&bytes, t).unwrap()[0]))
    }

    pub fn block([x, y, z]: [f64; 3]) -> Shape {
        Shape::made(|t| make_box(t, x, y, z))
    }

    pub fn cylinder(radius: f64, height: f64) -> Shape {
        Shape::made(|t| make_cylinder(t, radius, height))
    }

    pub fn cone(bottom: f64, top: f64, height: f64) -> Shape {
        Shape::made(|t| make_cone(t, bottom, top, height))
    }

    pub fn sphere(radius: f64, segments: usize) -> Shape {
        Shape::made(|t| make_sphere(t, radius, segments))
    }

    pub fn torus(large: f64, small: f64) -> Shape {
        Shape::made(|t| make_torus(t, large, small, 16))
    }

    /// 20 by 16 by 4 with a bore of radius 4 in the middle.
    pub fn bored_plate() -> Shape {
        Shape::made(|t| {
            let plate = make_box(t, 20.0, 16.0, 4.0)?;
            let tool = make_cylinder(t, 4.0, 8.0)?;
            transform_solid(t, tool, &Mat4::translation(9.0, 8.0, -2.0))?;
            boolean(t, BooleanOp::Cut, plate, tool)
        })
    }

    /// A block whose edges at the bottom are round.
    pub fn foot([x, y, z]: [f64; 3], radius: f64) -> Shape {
        Shape::made(|t| {
            let solid = make_box(t, x, y, z)?;
            let mut below = solid_edges(t, solid).unwrap();
            below.retain(|&edge| {
                let edge = t.edge(edge).unwrap();
                let ends = [edge.start(), edge.end()].map(|v| t.vertex(v).unwrap().point());
                ends.iter().all(|p| p.z().abs() < 1e-9)
            });
            Ok(fillet_v2(t, solid, &below, radius).unwrap().solid)
        })
    }

    /// A pin of 8 with this radius up to 2, which then goes to another one.
    pub fn tapered(radius: f64, end: f64) -> Shape {
        Shape::made(|t| {
            let straight = make_cylinder(t, radius, 2.0)?;
            let rest = make_cone(t, radius, end, 6.0)?;
            transform_solid(t, rest, &Mat4::translation(0.0, 0.0, 2.0))?;
            boolean(t, BooleanOp::Fuse, straight, rest)
        })
    }

    /// Round about the z axis, and from the middle of its length.
    fn upright(t: &mut Topology, radius: f64, length: f64) -> Result<SolidId, OperationsError> {
        let solid = make_cylinder(t, radius, length)?;
        transform_solid(t, solid, &Mat4::translation(0.0, 0.0, -0.5 * length))?;
        Ok(solid)
    }

    /// The same with a square section whose corners are round.
    fn round_box(
        t: &mut Topology,
        side: f64,
        radius: f64,
        length: f64,
    ) -> Result<SolidId, OperationsError> {
        let solid = make_box(t, side, side, length)?;
        let mut along = solid_edges(t, solid).unwrap();
        along.retain(|&edge| {
            let edge = t.edge(edge).unwrap();
            let [a, b] = [edge.start(), edge.end()].map(|v| t.vertex(v).unwrap().point());
            (a.z() - b.z()).abs() > 1.0
        });
        let round = fillet_v2(t, solid, &along, radius).unwrap().solid;
        let half = -0.5 * side;
        transform_solid(t, round, &Mat4::translation(half, half, -0.5 * length))?;
        Ok(round)
    }

    /// `outside` without `inside` and without a strip of this width on one side.
    fn open(
        t: &mut Topology,
        [outside, inside]: [SolidId; 2],
        strip: f64,
        length: f64,
    ) -> Result<SolidId, OperationsError> {
        let ring = boolean(t, BooleanOp::Cut, outside, inside)?;
        let tool = make_box(t, 30.0, strip, length + 200.0)?;
        let place = Mat4::translation(10.0, -0.5 * strip, -0.5 * length - 100.0);
        transform_solid(t, tool, &place)?;
        boolean(t, BooleanOp::Cut, ring, tool)
    }

    /// A square tube of 40 x 40 x 2 with radii of 3 outside and 1 inside, and
    /// what is left of it without a strip of one side.
    pub fn channel(strip: f64, length: f64) -> Shape {
        Shape::made(|t| {
            let outside = round_box(t, 40.0, 3.0, length)?;
            let inside = round_box(t, 36.0, 1.0, length + 100.0)?;
            open(t, [outside, inside], strip, length)
        })
    }

    /// A tube of 40 x 2 with a slit of 2.
    pub fn slit_tube(length: f64) -> Shape {
        Shape::made(|t| {
            let outside = upright(t, 20.0, length)?;
            let inside = upright(t, 18.0, length + 100.0)?;
            open(t, [outside, inside], 2.0, length)
        })
    }
}
