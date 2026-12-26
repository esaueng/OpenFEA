//! What the mesher asks of a part. A geometry kernel answers through these
//! traits; [`crate::remus`] is the one there is.
//!
//! Faces and edges are numbered from zero, always in the same order for the
//! same part. The numbers of the faces come back with the finished mesh.

use std::fmt::Debug;
use std::sync::Arc;

use openfea_tetra::math::{Point3, Vec3};

use crate::nearest::Patch;

/// A single solid with exact faces and edges.
pub trait Part {
    /// How many faces bound the part.
    fn face_count(&self) -> usize;

    /// The exact surface of a face.
    ///
    /// # Errors
    /// The kernel can not give it.
    fn surface(&self, face: u32) -> Result<Arc<dyn Surface + '_>, KernelError>;

    /// The edges of a face. An edge between two faces is listed for both
    /// under the same number.
    fn face_edges(&self, face: u32) -> &[u32];

    /// The exact curve of an edge.
    ///
    /// # Errors
    /// The kernel can not give it.
    fn curve(&self, edge: u32) -> Result<Arc<dyn Curve + '_>, KernelError>;

    /// The places where edges end.
    fn vertices(&self) -> &[Point3];

    /// A closed triangulation to start from, at most `chord` away from the
    /// faces and with at most `turn` radians between neighbours.
    ///
    /// # Errors
    /// The kernel can not make one.
    fn triangulate(&self, chord: f64, turn: f64) -> Result<Triangulation, KernelError>;
}

/// The surface that a face is a part of.
pub trait Surface: Debug + Send + Sync {
    /// Whether it is a plane, where every straight mesh edge is exact.
    fn is_planar(&self) -> bool;

    /// Whether it may be a fit to another surface, as splines often are.
    fn is_fitted(&self) -> bool;

    /// The closest point, or `None` where there is no answer. `near` holds
    /// the parameters of a nearby point if one is known.
    fn project(&self, point: Point3, near: Option<(f64, f64)>) -> Option<Foot>;

    /// A place a part `f` of the way along the surface from one place to
    /// another, given with their parameters, the shorter way round if the
    /// surface is closed. Only asked of a fitted surface, where `None` can
    /// make a tight bend look like a sharp edge and have the part refused.
    fn between(&self, from: (f64, f64), to: (f64, f64), f: f64) -> Option<Foot>;

    /// The pieces of a fitted surface, to look for sharp edges between them.
    fn patch(&self) -> Option<&dyn Patch>;

    /// Largest normal curvature at these parameters, without a sign.
    fn curvature(&self, at: (f64, f64)) -> f64;
}

/// The closest point of a surface.
#[derive(Debug, Clone, Copy)]
pub struct Foot {
    /// Parameters of the surface; zeros where it needs none.
    pub uv: (f64, f64),
    /// The point on the surface.
    pub point: Point3,
    /// Unit normal that points out of the part. `None` where the surface has
    /// none, as at the tip of a cone.
    pub normal: Option<Vec3>,
}

/// The curve of an edge, with a parameter that runs from one end to the other.
pub trait Curve: Debug + Send + Sync {
    /// The parameters of the two ends.
    fn range(&self) -> (f64, f64);

    /// The point at a parameter.
    fn at(&self, t: f64) -> Point3;

    /// The places of the two ends.
    fn ends(&self) -> [Point3; 2];

    /// Parameters where one piece of a spline ends and the next starts, in
    /// ascending order; repeated and outer ones do no harm. Empty for a curve
    /// without pieces. The curve may turn sharply there.
    fn knots(&self) -> &[f64];

    /// Straight pieces of equal parameter length that follow the curve well
    /// enough to measure it: one for a line.
    fn pieces(&self) -> usize;
}

/// Triangles on the faces of a part, closed all around it.
#[derive(Debug, Clone, PartialEq)]
pub struct Triangulation {
    /// Corners; neighbouring faces share them.
    pub positions: Vec<Point3>,
    /// Triangles, counter-clockwise seen from outside, face after face.
    pub triangles: Vec<[u32; 3]>,
    /// The face of each triangle.
    pub faces: Vec<u32>,
}

/// The geometry kernel could not answer.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{task} failed: {reason}")]
pub struct KernelError {
    /// What the mesher asked for.
    pub task: &'static str,
    /// What the kernel said.
    pub reason: String,
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    /// Another kernel can take the place of Remus only as long as this holds.
    #[test]
    fn only_one_module_names_the_kernel() {
        let mut others = 0;
        for file in std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/src")).unwrap() {
            let path = file.unwrap().path();
            let text = std::fs::read_to_string(&path).unwrap();
            // Without the comments, where a doctest builds a part.
            let names = text
                .lines()
                .filter(|line| !line.trim_start().starts_with("//"))
                .any(|line| line.contains(concat!("remus", "_")));
            assert_eq!(names, path.ends_with("remus.rs"), "{}", path.display());
            others += usize::from(!names);
        }
        assert!(others > 10);
    }
}
