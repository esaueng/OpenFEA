//! Typed refusals.

use openfea_tetra::math::Point3;

/// Why a mesh could not be made.
///
/// Every variant is a refusal: the mesher returns one of these instead of a
/// mesh it could not verify.
#[derive(Debug, thiserror::Error)]
pub enum MeshError {
    /// A sizing option is not usable.
    #[error("mesh option {name} is {value}: {reason}")]
    InvalidOption {
        /// Option name.
        name: &'static str,
        /// The rejected value.
        value: f64,
        /// What the option needs to be.
        reason: &'static str,
    },

    /// The geometry kernel could not answer.
    #[error(transparent)]
    Kernel(#[from] crate::part::KernelError),

    /// The starting triangulation has free or overlapping edges, so the
    /// boundary of the solid is not known.
    #[error("the starting triangulation is not closed: {open_edges} unmatched edges")]
    OpenBoundary {
        /// Directed edges without exactly one opposite partner.
        open_edges: usize,
    },

    /// Two sheets of the boundary touch at a point or along an edge.
    #[error("the boundary touches itself at ({}, {}, {})", at.0[0], at.0[1], at.0[2])]
    NonManifold {
        /// One touching place.
        at: Point3,
    },

    /// The solid is several separate lumps of material. A load on one of them
    /// does not reach the others, so an analysis must hold each by itself.
    #[error(
        "the solid is {count} separate lumps of material that do not touch; \
         mesh them as solids of their own, or allow separate lumps"
    )]
    SeparateLumps {
        /// How many lumps.
        count: usize,
    },

    /// A mesh edge between two faces could not be matched to an exact edge.
    #[error(
        "no exact edge found between faces {} and {}: nearest is {distance:e} away",
        faces[0],
        faces[1]
    )]
    UnmatchedEdge {
        /// The two face indices.
        faces: [u32; 2],
        /// Distance to the closest candidate, infinite without candidates.
        distance: f64,
    },

    /// The volume to judge the mesh by could not be measured well enough.
    #[error(
        "the volume of the solid is uncertain: {coarse} measured in large pieces, \
         {fine} in small ones"
    )]
    UnsureVolume {
        /// From the triangles of the starting triangulation.
        coarse: f64,
        /// With each of them cut into four.
        fine: f64,
    },

    /// A face has a sharp edge inside it, which the mesh would cut off.
    #[error(
        "face {face} has a sharp edge inside it: it turns by {angle:.0} degrees \
         at ({}, {}, {}); split the face there",
        at.0[0], at.0[1], at.0[2]
    )]
    SharpInside {
        /// The face index.
        face: u32,
        /// A place on the edge.
        at: Point3,
        /// Turn of the surface there, in degrees.
        angle: f64,
    },

    /// An edge of the solid jumps or has places that are not numbers.
    #[error("edge {edge} is not a curve that can be followed")]
    UnusableEdge {
        /// The edge number.
        edge: u32,
    },

    /// A point could not be placed on its exact surface.
    #[error("face {face}: a point could not be placed on the exact surface")]
    Projection {
        /// The face index.
        face: u32,
    },

    /// The starting triangulation of a face shows its inner side.
    #[error("face {face}: the starting triangulation runs the wrong way round")]
    InsideOut {
        /// The face index.
        face: u32,
    },

    /// The size field asks for more triangles than the caller allows.
    #[error("the requested sizes need more than {limit} triangles")]
    TooManyTriangles {
        /// The limit that was hit.
        limit: usize,
    },

    /// The sizes asked for need more nodes than the caller allows, and no
    /// larger ones led to a usable mesh within the limit: the meshes had too
    /// many nodes as well, up to elements too large for the solid, or `last`
    /// says what was wrong with them.
    #[error(
        "no element size was found that needs at most {limit} nodes{}",
        last.as_ref().map_or_else(String::new, ToString::to_string)
    )]
    TooManyNodes {
        /// The limit.
        limit: usize,
        /// The last mesh that failed for another reason, if one did.
        last: Option<LastTry>,
    },

    /// The part has straight pieces, and has too many nodes even with elements
    /// as long as they may be along these. Only given in [`LastTry`].
    #[error("the longest elements allowed along its straight pieces still need {nodes} nodes")]
    TooLong {
        /// The fewest needed, or fewer.
        nodes: usize,
    },

    /// The surface mesh failed its own checks.
    #[error("the surface mesh is not usable: {0}")]
    BadSurface(SurfaceDefect),

    /// The inside could not be filled with tetrahedra.
    #[error("the inside could not be filled: {0}")]
    Fill(#[from] openfea_tetra::TetraError),

    /// The solid mesh failed its own checks.
    #[error("the solid mesh is not usable: {0}")]
    BadVolume(VolumeDefect),

    /// Two parts can not share the nodes where they touch.
    #[error(transparent)]
    Wall(#[from] WallDefect),
}

/// Why parts can not share the nodes where they touch.
#[derive(Debug, Clone, Copy, PartialEq, thiserror::Error)]
pub enum WallDefect {
    /// There is material of both in one place.
    #[error("they overlap at ({}, {}, {})", at.0[0], at.0[1], at.0[2])]
    Overlap {
        /// Such a place.
        at: Point3,
    },
    /// They are too far apart to touch and too close to be apart.
    #[error(
        "they are {distance:.2e} apart at ({}, {}, {}): up to {touching:.2e} they \
         would count as touching, and from {apart:.2e} on as apart",
        at.0[0], at.0[1], at.0[2]
    )]
    Gap {
        /// A place where they are as close as that.
        at: Point3,
        /// The distance.
        distance: f64,
        /// Up to this they touch.
        touching: f64,
        /// From this on they are apart.
        apart: f64,
    },
    /// They touch, but not on one surface, and it is not certain that it is only along
    /// a line or at a point.
    #[error(
        "they touch at ({}, {}, {}), but their faces there do not fit each other \
         closely enough for a common wall",
        at.0[0], at.0[1], at.0[2]
    )]
    Line {
        /// A place there.
        at: Point3,
    },
    /// Edges of two parts are so close to each other, or cross at such a small
    /// angle, that it is not known where a common wall ends.
    #[error(
        "their edges run too close to each other at ({}, {}, {}) to tell where the \
         common wall ends",
        at.0[0], at.0[1], at.0[2]
    )]
    Unclear {
        /// A place there.
        at: Point3,
    },
    /// They are apart, and their elements would not be.
    #[error(
        "their elements would overlap at ({}, {}, {}), where they are {gap:.2e} apart: \
         the elements are too coarse for that gap",
        at.0[0], at.0[1], at.0[2]
    )]
    Coarse {
        /// A place there.
        at: Point3,
        /// The distance of their faces.
        gap: f64,
    },
    /// Rounding of their coordinates is about as large as the distance at which they
    /// would count as touching.
    #[error(
        "too far from the origin to tell what touches: places are only known to \
         {rounding:.2e} there"
    )]
    Far {
        /// How exact their places are.
        rounding: f64,
    },
    /// The nodes of a common wall did not come out the same for both.
    #[error(
        "the nodes of their common wall at ({}, {}, {}) are not the same for both",
        at.0[0], at.0[1], at.0[2]
    )]
    Uneven {
        /// A place on it.
        at: Point3,
    },
}

/// A mesh with larger or longer elements than asked for that was not usable.
#[derive(Debug, thiserror::Error)]
#[error("; {}, {fault}", if *factor > 1.0 {
    format!("with elements {factor:.3} times as large as asked for")
} else {
    "at the size asked for".to_owned()
})]
pub struct LastTry {
    /// How much larger its elements were; one if they were only longer.
    pub factor: f64,
    /// What was wrong with it.
    pub fault: Box<MeshError>,
}

/// What is wrong with a solid mesh.
#[derive(Debug, Clone, Copy, PartialEq, thiserror::Error)]
pub enum VolumeDefect {
    /// A node has a coordinate that is not a finite number.
    #[error("node {node} has no place")]
    NotANumber {
        /// The node index.
        node: u32,
    },
    /// A tetrahedron is flat or turned inside out.
    #[error("tetrahedron {tet} is flat or turned")]
    Orientation {
        /// The tetrahedron index.
        tet: u32,
    },
    /// A tetrahedron next to longer elements is so flat that the app would
    /// refuse the mesh.
    #[error("tetrahedron {tet} is nearly flat, with a SICN of {sicn}")]
    Flat {
        /// The tetrahedron index.
        tet: u32,
        /// Its shape: 1 for equal sides, 0 if it is flat.
        sicn: f64,
    },
    /// The free faces of the tetrahedra are not the surface mesh.
    #[error("{count} faces of tetrahedra do not match the surface")]
    Boundary {
        /// How many faces differ.
        count: usize,
    },
    /// A surface node was moved.
    #[error("the surface nodes were moved")]
    MovedBoundary,
    /// Nodes that no tetrahedron uses, or two nodes in one place.
    #[error("{count} nodes are unused or duplicated")]
    StrayNodes {
        /// How many.
        count: usize,
    },
    /// The tetrahedra do not add up to the volume inside the surface.
    #[error("the tetrahedra fill {filled}, the surface encloses {enclosed}")]
    Volume {
        /// Sum of the tetrahedra.
        filled: f64,
        /// Volume inside the surface.
        enclosed: f64,
    },
    /// The curved elements miss the solid's volume, because too many of them
    /// had to stay straight.
    #[error("the curved elements fill {filled}, the exact solid {exact}")]
    Inexact {
        /// Sum of the elements.
        filled: f64,
        /// Exact volume.
        exact: f64,
    },
    /// An edge had to stay so far off the surface that the mesh no longer
    /// has its shape.
    #[error(
        "the edge near ({}, {}, {}) would have to stay straight {by} off the surface, \
         at a length of {length}",
        at.0[0],
        at.0[1],
        at.0[2]
    )]
    TooStraight {
        /// Where its middle would be on the surface.
        at: Point3,
        /// Distance from there to the edge.
        by: f64,
        /// Length of the edge.
        length: f64,
    },
    /// Curved boundary triangles cross.
    #[error("{count} pairs of curved triangles cross, first {} and {}", first[0], first[1])]
    Crossing {
        /// Number of crossing pairs.
        count: usize,
        /// The first pair, in index order.
        first: [u32; 2],
    },
    /// The mesh is not in as many pieces as the solid has lumps.
    #[error("the mesh is in {count} pieces")]
    Pieces {
        /// How many.
        count: usize,
    },
}

/// What is wrong with a surface mesh.
#[derive(Debug, Clone, Copy, PartialEq, thiserror::Error)]
pub enum SurfaceDefect {
    /// An edge is not shared by exactly two opposite triangles.
    #[error("{count} edges are not shared by exactly two triangles")]
    OpenEdges {
        /// How many directed edges have no unique partner.
        count: usize,
    },
    /// The triangles around a node do not form one fan.
    #[error("node {node} joins separate triangle fans")]
    SplitNode {
        /// The node index.
        node: u32,
    },
    /// Triangles cross or overlap.
    #[error("{count} pairs of triangles cross, first {} and {}", first[0], first[1])]
    SelfIntersection {
        /// Number of crossing pairs.
        count: usize,
        /// The first pair, in index order.
        first: [u32; 2],
    },
    /// A triangle has no area or faces the wrong way.
    #[error("triangle {triangle} on face {face} is flat or faces inward")]
    Orientation {
        /// The triangle index.
        triangle: u32,
        /// Its face index.
        face: u32,
    },
    /// A node is away from the exact surface of a face it belongs to.
    #[error("node {node} is {distance:e} away from face {face}")]
    OffSurface {
        /// The node index.
        node: u32,
        /// The face index.
        face: u32,
        /// How far away it is.
        distance: f64,
    },
    /// The middle node of a mesh edge is not on the face between the nodes at
    /// its ends.
    #[error(
        "the middle node between nodes {} and {} is {off} away from face {face} \
         and {aside} edge lengths from its place",
        ends[0],
        ends[1]
    )]
    MiddleNode {
        /// The nodes at the ends of the edge.
        ends: [u32; 2],
        /// The face index.
        face: u32,
        /// Distance from the exact face, infinite on the wrong side of it.
        off: f64,
        /// Distance along the face from the place halfway between the ends,
        /// as a part of the length of the edge.
        aside: f64,
    },
    /// The enclosed volume disagrees with the exact solid.
    #[error("the curved surface encloses {enclosed}, the exact solid {exact}")]
    Volume {
        /// Volume enclosed by the surface with curved edges.
        enclosed: f64,
        /// Exact volume.
        exact: f64,
    },
    /// A face of the solid has no triangles.
    #[error("face {face} has no triangles")]
    EmptyFace {
        /// The face index.
        face: u32,
    },
    /// Nodes that no triangle uses, or two nodes in one place.
    #[error("{count} nodes are unused or duplicated")]
    StrayNodes {
        /// How many.
        count: usize,
    },
}
