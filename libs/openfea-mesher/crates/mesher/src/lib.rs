//! # openfea-mesher
//!
//! Finite-element meshes from exact solids: a sized triangle mesh of the
//! boundary with every node on the exact faces and edges, filled with
//! tetrahedra of four or ten nodes. One solid at a time, or several that share
//! the nodes allowed ([`mesh_several_with`]).
//!
//! [`mesh_solid`] either returns a mesh that passed every check or a
//! [`MeshError`]; it never returns a doubtful mesh. The result depends only
//! on the input.
//!
//! ## Stages
//!
//! 1. `seed`: the geometry kernel's closed triangulation, tagged by face, with every
//!    run of triangle edges between two faces tied to its exact edge.
//! 2. `demand` and `size`: how small the elements must be, from the curvature
//!    of edges and faces, thin walls, narrow strips and short edges, spread
//!    out as a field with limited growth, and from the sizes asked for on single
//!    faces (`local`).
//! 3. `remesh` and `work`: local operations turn the triangulation into one of
//!    the wanted size. Edges of the solid are divided first; then face edges
//!    are split, merged, swapped and smoothed, with every new position
//!    projected onto the exact surface (`carrier`).
//! 4. `surface`: checks. Closed, manifold, no crossing triangles (`crossing`),
//!    oriented like the exact faces, on the surface, right volume.
//! 5. `volume`: `openfea-tetra` fills the surface without touching it; the
//!    result is checked again here.
//! 6. `quadratic`: middle nodes on the exact surface. Those of the edges beside
//!    them move along (`follow`), and inside nodes make room for them where that
//!    is not enough (`unfold`). There is a proof for every element that it does
//!    not fold, and the result has the lowest quality of the curved elements.
//! 7. `attempt`: the stages again where the mesh has more nodes than the caller
//!    allows, or with smaller elements around those that would fold. Too many
//!    nodes are first saved along the straight pieces of the part (`straight`,
//!    [`stretch`]): these are taken out (`shorter`), and in the finished mesh a
//!    flat section (`section`) is drawn out in their place (`sweep`, `layer`).
//!    Where that makes the piece too stiff in `twist`, elements round curves
//!    get shorter again (`truer`). If all that is not enough all elements get
//!    larger. The result says what was changed.
//!
//! A solid of several separate lumps is refused unless
//! [`MeshOptions::separate_lumps`] is set: a support on one of them does not
//! hold the others.
//!
//! Working on the triangulation instead of in the parameter plane of each face
//! means that seams, periodic faces and trimming curves need no special
//! treatment: the kernel has already solved them, and neighbouring faces share
//! their nodes from the start. The same holds for the poles of analytic
//! surfaces. Where a spline shrinks to a point, the search for the closest
//! place has to know it (`nearest`), and the kernel must triangulate it well.
//!
//! `docs/architecture/mesher.md` has the measured accuracy and the limits.
//!
//! The methods come from the papers named in each module. No code of another
//! mesher was used.
//!
//! ```
//! use openfea_mesher::remus::RemusSolid;
//! use openfea_mesher::{MeshOptions, mesh_solid};
//! use remus_operations::primitives::make_cylinder;
//! use remus_topology::Topology;
//!
//! let mut topo = Topology::new();
//! let solid = make_cylinder(&mut topo, 5.0, 20.0)?;
//! let part = RemusSolid::new(&topo, solid)?;
//! let mesh = mesh_solid(&part, &MeshOptions::new(4.0))?;
//! let quadratic = mesh.to_quadratic()?;
//! assert_eq!(quadratic.tets.len(), mesh.tets.len());
//! assert_eq!(quadratic.tags.len(), mesh.surface.triangles.len());
//! # Ok::<(), Box<dyn std::error::Error>>(())
//! ```

mod apart;
pub mod attempt;
mod bend;
pub mod carrier;
mod clash;
pub mod crease;
pub mod crossing;
mod cut;
pub mod demand;
mod elements;
pub mod error;
mod follow;
mod layer;
mod local;
pub mod measure;
pub mod nearest;
mod opposite;
pub mod options;
pub mod part;
pub mod prepare;
pub mod quadratic;
pub mod remesh;
pub mod remus;
mod section;
pub mod seed;
mod several;
mod shared;
mod shorter;
pub mod size;
mod straight;
pub mod stretch;
pub mod surface;
mod sweep;
mod touch;
pub mod tree;
mod truer;
mod twist;
pub mod unfold;
pub mod volume;
pub mod work;

pub use attempt::{Coarsening, mesh_quadratic, mesh_quadratic_with, mesh_solid, mesh_solid_with};
pub use error::*;
pub use local::{FaceSize, Outcome, SizedFace, Unused, validate as check_face_sizes};
pub use openfea_tetra::math::{Point3, Vec3};
pub use options::MeshOptions;
pub use quadratic::{QuadraticMesh, QuadraticReport, Straightened, curved_sicn};
pub use several::{Meshes, mesh_several_with};
pub use shared::{Line, SharedMesh, SharedPart, Wall, mesh_shared_with, mesh_shared_within};
pub use stretch::Stretching;
pub use surface::{SurfaceMesh, SurfaceReport, mesh_surface};
pub use touch::too_far;
pub use volume::{SolidMesh, sicn};
