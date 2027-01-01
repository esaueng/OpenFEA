//! The finished surface mesh and its checks.

use std::sync::Arc;

use openfea_tetra::math::{HashMap, HashSet};
use openfea_tetra::math::{Point3, Vec3};

use crate::carrier::{EdgeCarrier, FaceCarrier, Place, distance};
use crate::crossing::crossing_pairs;
use crate::demand::Wishes;
use crate::local::Local;
use crate::part::Part;
use crate::prepare::Prepared;
use crate::remesh::{Held, remesh, remesh_held};
use crate::seed::{Seed, seed_solid, split_node};
use crate::size::{SizeDemand, SizeField};
use crate::work::{Kind, Sides, Work, settle_point, shape};
use crate::{MeshError, MeshOptions, SurfaceDefect};

/// Relative disagreement with the exact volume that the surface with curved
/// edges may have. Flat triangles are further off by design.
pub(crate) const VOLUME_TOL: f64 = 0.01;

/// How far a node may be from the exact surface of one of its faces, as a
/// part of the element size there. Faces and edges of imported parts meet
/// within a tolerance; an edge further away than this is not on its face.
const OFF_SURFACE_TOL: f64 = 0.01;

/// How far along the face a middle node may be from its place, as a part of
/// the length of its edge.
pub(crate) const ASIDE_TOL: f64 = 0.1;

/// Mesh edges along one edge of the solid.
#[derive(Debug, Clone)]
pub struct CurveNodes<'a> {
    /// The number of the exact edge. An edge with corners has several runs.
    pub edge: u32,
    /// Its geometry.
    pub carrier: EdgeCarrier<'a>,
    /// The faces on both sides, by number.
    pub faces: [u32; 2],
    /// Nodes from one end to the other.
    pub nodes: Vec<u32>,
    /// Arc length of each node.
    pub s: Vec<f64>,
}

/// A closed triangle mesh of a solid's boundary on exact geometry.
#[derive(Debug)]
pub struct SurfaceMesh<'a> {
    /// The exact surface of each face, in the order of the part.
    pub carriers: Vec<FaceCarrier<'a>>,
    /// Node positions.
    pub positions: Vec<Point3>,
    /// The faces each node lies on, with its parameters and normal there.
    pub sides: Vec<Sides>,
    /// Triangles, counter-clockwise seen from outside.
    pub triangles: Vec<[u32; 3]>,
    /// Number of the face of each triangle.
    pub tags: Vec<u32>,
    /// Nodes along the edges between faces.
    pub curves: Vec<CurveNodes<'a>>,
    /// Middle node of every mesh edge, on the exact edge or face it belongs
    /// to, keyed by the edge's nodes in ascending order.
    pub middles: HashMap<(u32, u32), Point3>,
    /// The size field the mesh was made for, usable inside the solid as well.
    pub size: SizeField,
    /// What the checks measured.
    pub report: SurfaceReport,
}

/// Measurements taken by the checks.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct SurfaceReport {
    /// Volume of the solid, measured on its exact faces.
    pub exact_volume: f64,
    /// Volume enclosed by the flat triangles.
    pub flat_volume: f64,
    /// Volume enclosed by the triangles with curved edges.
    pub curved_volume: f64,
    /// Largest distance of a node from the exact surface of any of its faces.
    pub off_surface: f64,
    /// Worst triangle shape, 1 for equilateral.
    pub min_shape: f64,
    /// Number of separate closed surfaces: one per lump and one per void.
    pub shells: usize,
    /// Separate pieces of material. More than one only when the options allow
    /// it.
    pub lumps: usize,
}

/// Mesh the boundary of `part`.
///
/// # Errors
/// Refuses instead of returning a mesh that fails a check: see [`MeshError`].
pub fn mesh_surface<'a>(
    part: &'a dyn Part,
    options: &MeshOptions,
) -> Result<SurfaceMesh<'a>, MeshError> {
    options.validate()?;
    let prepared = Prepared::new(part)?;
    let options = prepared.within_part(options);
    mesh_surface_with(&prepared, &options, None, &[], usize::MAX)
}

/// [`mesh_surface`] with sizes on single faces and further size demands, for a solid mesh of at most
/// `most_tets` tetrahedra.
pub(crate) fn mesh_surface_with<'a>(
    prepared: &Prepared<'a>,
    options: &MeshOptions,
    local: Option<Arc<Local>>,
    extra: &[SizeDemand],
    most_tets: usize,
) -> Result<SurfaceMesh<'a>, MeshError> {
    let seed = start(prepared, options, most_tets)?;
    let exact = prepared.volume(&seed)?;
    prepared.within_filling(options, most_tets)?;
    let work = remesh(seed, &Wishes::new(*options).with(local), extra)?;
    settled(work, exact).with_middles()
}

/// The edited mesh of a part with the places of the nodes on some edges given. They
/// are not moved there, and nothing is checked yet.
pub(crate) fn held_work<'a>(
    prepared: &Prepared<'a>,
    options: &MeshOptions,
    local: Option<Arc<Local>>,
    extra: &[SizeDemand],
    most_tets: usize,
    held: Held<'_>,
) -> Result<Work<'a>, MeshError> {
    let seed = start(prepared, options, most_tets)?;
    remesh_held(seed, &Wishes::new(*options).with(local), extra, held)
}

/// The mesh of a shorter part, not checked yet, with the volume of the whole
/// one.
pub(crate) fn mesh_shorter<'b>(
    prepared: &Prepared<'_>,
    shorter: &Prepared<'b>,
    wishes: &Wishes,
    extra: &[SizeDemand],
    most_tets: usize,
) -> Result<SurfaceMesh<'b>, MeshError> {
    let largest = MeshOptions {
        max_size: wishes.max_size(),
        ..wishes.options
    };
    let seed = start(shorter, &largest, most_tets)?;
    let exact = prepared.known_volume().map_or_else(
        || prepared.volume(&seed_solid(prepared, wishes.options.max_size)?),
        Ok,
    )?;
    Ok(settled(remesh(seed, wishes, extra)?, exact))
}

/// The starting triangulation, unless the sizes are far too small for the part.
fn start<'a>(
    prepared: &Prepared<'a>,
    options: &MeshOptions,
    most_tets: usize,
) -> Result<Seed<'a>, MeshError> {
    prepared.within_reach(options)?;
    prepared.within_filling(options, most_tets)?;
    let seed = seed_solid(prepared, options.max_size)?;
    let lumps = count_lumps(&shell_volumes(&seed.positions, &seed.triangles));
    if lumps > 1 && !options.separate_lumps {
        return Err(MeshError::SeparateLumps { count: lumps });
    }
    Ok(seed)
}

/// The edited mesh with its last moves, compacted. It has no middle nodes yet
/// and is not checked.
pub(crate) fn settled(mut work: Work<'_>, exact: f64) -> SurfaceMesh<'_> {
    for v in 0..work.pos.len() {
        if matches!(work.kind[v], Kind::Fixed | Kind::Curve { .. }) {
            work.settle(v as u32);
        }
    }
    let mut new_id = vec![u32::MAX; work.pos.len()];
    let mut positions = Vec::new();
    let mut sides = Vec::new();
    let mut triangles = Vec::with_capacity(work.live());
    let mut tags = Vec::with_capacity(work.live());
    // Order the triangles by face, so that a face is one contiguous run.
    let mut order: Vec<Vec<u32>> = vec![Vec::new(); work.faces.len()];
    for t in 0..work.tris.len() {
        if work.is_live(t) {
            order[work.tags[t] as usize].push(t as u32);
        }
    }
    for t in order.into_iter().flatten() {
        let tri = work.tris[t as usize].map(|v| {
            let slot = &mut new_id[v as usize];
            if *slot == u32::MAX {
                *slot = positions.len() as u32;
                positions.push(work.pos[v as usize]);
                sides.push(work.sides[v as usize].clone());
            }
            *slot
        });
        triangles.push(tri);
        tags.push(work.tags[t as usize]);
    }
    debug_assert!(
        work.kind
            .iter()
            .zip(&new_id)
            .all(|(k, &i)| { (*k == Kind::Dead) == (i == u32::MAX) })
    );
    let curves = work
        .chains
        .into_iter()
        .map(|c| CurveNodes {
            edge: c.edge,
            carrier: c.carrier,
            faces: c.faces,
            nodes: c.nodes.iter().map(|&v| new_id[v as usize]).collect(),
            s: c.s,
        })
        .collect();
    SurfaceMesh {
        carriers: work.faces,
        positions,
        sides,
        triangles,
        tags,
        curves,
        middles: HashMap::default(),
        size: work.field,
        report: SurfaceReport {
            exact_volume: exact,
            ..SurfaceReport::default()
        },
    }
}

impl SurfaceMesh<'_> {
    /// The checked mesh with its middle nodes.
    pub(crate) fn with_middles(mut self) -> Result<Self, MeshError> {
        self.middles = self.middle_nodes();
        self.checked()
    }

    pub(crate) fn middle_nodes(&self) -> HashMap<(u32, u32), Point3> {
        let mut out = HashMap::default();
        for curve in &self.curves {
            for i in 1..curve.nodes.len() {
                let (a, b) = (curve.nodes[i - 1], curve.nodes[i]);
                let mid = curve.carrier.halfway([curve.s[i - 1], curve.s[i]]);
                let tags = curve.faces.map(|f| {
                    let foot = self.carriers[f as usize].project(mid, None);
                    (f, foot.map_or((0.0, 0.0), |f| f.uv))
                });
                let limit = 1e-3 * (curve.s[i] - curve.s[i - 1]);
                let mid = settle_point(&self.carriers, &tags, mid, limit);
                out.insert((a.min(b), a.max(b)), mid);
            }
        }
        for (tri, &tag) in self.triangles.iter().zip(&self.tags) {
            for k in 0..3 {
                let (a, b) = (tri[k], tri[(k + 1) % 3]);
                let key = (a.min(b), a.max(b));
                if out.contains_key(&key) {
                    continue;
                }
                let place = |v: u32| {
                    let on = self.sides[v as usize].iter().find(|s| s.tag == tag);
                    Place {
                        at: self.positions[v as usize],
                        uv: on.map_or((0.0, 0.0), |s| s.uv),
                        normal: on.and_then(|s| s.normal),
                    }
                };
                let ends = [place(key.0), place(key.1)];
                out.insert(key, self.carriers[tag as usize].between(ends).at);
            }
        }
        out
    }

    /// The mesh itself if it passes its check. The only way out of this
    /// module, except to `shared`, which changes it and then asks for this.
    pub(crate) fn checked(mut self) -> Result<Self, MeshError> {
        #[cfg(test)]
        crate::surface::tests::CHECKS.with(|c| c.borrow_mut()[0] += 1);
        self.check().map_err(MeshError::BadSurface)?;
        Ok(self)
    }

    /// Check the mesh and fill in the report.
    ///
    /// # Errors
    /// Returns the first defect found.
    pub fn check(&mut self) -> Result<(), SurfaceDefect> {
        let nodes = self.positions.len();
        // Every edge shared by exactly two triangles that run it both ways.
        let mut directed: HashSet<(u32, u32)> = HashSet::default();
        let mut open = 0;
        for t in &self.triangles {
            for k in 0..3 {
                open += usize::from(!directed.insert((t[k], t[(k + 1) % 3])));
            }
        }
        open += directed
            .iter()
            .filter(|&&(a, b)| !directed.contains(&(b, a)))
            .count();
        if open > 0 {
            return Err(SurfaceDefect::OpenEdges { count: open });
        }
        if let Some(node) = split_node(nodes, &self.triangles) {
            return Err(SurfaceDefect::SplitNode { node });
        }
        let mut used = vec![false; nodes];
        let mut places: HashSet<[u64; 3]> = HashSet::default();
        for &v in self.triangles.iter().flatten() {
            used[v as usize] = true;
        }
        let stray = used.iter().filter(|u| !**u).count()
            + self
                .positions
                .iter()
                .filter(|p| !places.insert(p.0.map(|c| (c + 0.0).to_bits())))
                .count();
        if stray > 0 {
            return Err(SurfaceDefect::StrayNodes { count: stray });
        }
        let mut seen = vec![false; self.carriers.len()];
        for &tag in &self.tags {
            seen[tag as usize] = true;
        }
        if let Some(face) = seen.iter().position(|s| !s) {
            return Err(SurfaceDefect::EmptyFace { face: face as u32 });
        }

        self.report.off_surface = 0.0;
        for (node, (&p, sides)) in self.positions.iter().zip(&self.sides).enumerate() {
            for side in sides {
                let away = self.carriers[side.tag as usize]
                    .project(p, Some(side.uv))
                    .map_or(f64::INFINITY, |f| distance(f.point, p));
                if away > OFF_SURFACE_TOL * self.size.at(p) {
                    return Err(SurfaceDefect::OffSurface {
                        node: node as u32,
                        face: side.tag,
                        distance: away,
                    });
                }
                self.report.off_surface = self.report.off_surface.max(away);
            }
        }
        // Every triangle's corners must list its face, or the loop above
        // would not have seen them.
        self.report.min_shape = f64::INFINITY;
        let mut furthest = self.report.off_surface;
        for (i, (t, &tag)) in self.triangles.iter().zip(&self.tags).enumerate() {
            let on = t.map(|v| self.sides[v as usize].iter().find(|s| s.tag == tag));
            if let Some(k) = on.iter().position(Option::is_none) {
                return Err(SurfaceDefect::OffSurface {
                    node: t[k],
                    face: tag,
                    distance: f64::INFINITY,
                });
            }
            let [a, b, c] = t.map(|v| self.positions[v as usize]);
            let q = shape(a, b, c);
            self.report.min_shape = self.report.min_shape.min(q);
            let normal = (b - a).cross(c - a);
            let middle = a + ((b - a) + (c - a)) * (1.0 / 3.0);
            let exact = self.carriers[tag as usize]
                .project(middle, on[0].map(|s| s.uv))
                .and_then(|f| f.normal);
            if q <= 0.0 || exact.is_some_and(|n| normal.dot(n) <= 0.0) {
                return Err(SurfaceDefect::Orientation {
                    triangle: i as u32,
                    face: tag,
                });
            }
            for k in 0..3 {
                let off = self.check_middle([t[k], t[(k + 1) % 3]], tag, normal, None)?;
                furthest = furthest.max(off);
            }
        }
        self.report.off_surface = furthest;
        let crossings = crossing_pairs(&self.positions, &self.triangles, 1000);
        if let Some(&first) = crossings.first() {
            return Err(SurfaceDefect::SelfIntersection {
                count: crossings.len(),
                first,
            });
        }

        let shells = shell_volumes(&self.positions, &self.triangles);
        self.report.shells = shells.len();
        self.report.lumps = count_lumps(&shells);
        let origin = self.positions[0];
        self.report.flat_volume = self
            .triangles
            .iter()
            .map(|t| {
                let [a, b, c] = t.map(|v| self.positions[v as usize] - origin);
                a.dot(b.cross(c)) / 6.0
            })
            .sum();
        let middles = &self.middles;
        self.report.curved_volume = self
            .triangles
            .iter()
            .map(|t| {
                let p = t.map(|v| self.positions[v as usize] - origin);
                let m = [0, 1, 2].map(|k| {
                    let (a, b) = (t[k], t[(k + 1) % 3]);
                    middles
                        .get(&(a.min(b), a.max(b)))
                        .map_or(Vec3::new(0.0, 0.0, 0.0), |&m| m - origin)
                });
                curved_cone_volume(p, m)
            })
            .sum();
        let exact = self.report.exact_volume;
        let enclosed = self.report.curved_volume;
        if same_volume(enclosed, exact) && self.report.flat_volume > 0.0 {
            Ok(())
        } else {
            Err(SurfaceDefect::Volume { enclosed, exact })
        }
    }
}

impl SurfaceMesh<'_> {
    /// Check the middle node of an edge of a triangle on face `tag`, whose
    /// flat normal is `out`: on the face, on the right side of it, and about
    /// halfway. The point halfway along the straight edge has its foot there,
    /// so the way between them is square to the face, or at least to the
    /// mesh edge where two faces meet. Returns the distance from the face.
    ///
    /// The node is `middle`, or else the one that this mesh has.
    pub(crate) fn check_middle(
        &self,
        ends: [u32; 2],
        tag: u32,
        out: Vec3,
        middle: Option<Point3>,
    ) -> Result<f64, SurfaceDefect> {
        let [a, b] = ends.map(|v| self.positions[v as usize]);
        let key = (ends[0].min(ends[1]), ends[0].max(ends[1]));
        let failed = |off: f64, aside: f64| SurfaceDefect::MiddleNode {
            ends,
            face: tag,
            off,
            aside,
        };
        let Some(middle) = middle.or_else(|| self.middles.get(&key).copied()) else {
            return Err(failed(f64::INFINITY, 0.0));
        };
        // Looked for from everywhere, as a search can end too early or on
        // another part of the face. Only a place that faces out here counts.
        let from = ends.map(|v| {
            let sides = &self.sides[v as usize];
            sides.iter().find(|s| s.tag == tag).map(|s| s.uv)
        });
        let foot = [from[0], from[1], None]
            .into_iter()
            .filter_map(|near| self.carriers[tag as usize].project(middle, near))
            .filter(|foot| foot.normal.is_none_or(|n| n.dot(out) > 0.0))
            .map(|foot| (distance(foot.point, middle), foot.normal))
            .reduce(|a, b| if b.0 < a.0 { b } else { a });
        let (off, normal) = foot.unwrap_or((f64::INFINITY, None));
        let along = b - a;
        let length = along.length();
        let away = middle - (a + along * 0.5);
        let shared = |v: u32| self.sides[v as usize].len() > 1;
        let aside = match normal {
            Some(n) if !(shared(ends[0]) && shared(ends[1])) => {
                (away - n * n.dot(away)).length() / length
            }
            _ => away.dot(along).abs() / (length * length),
        };
        // Not the other way round: nothing that is not a number may pass.
        if off <= OFF_SURFACE_TOL * self.size.at(middle) && aside <= ASIDE_TOL {
            Ok(off)
        } else {
            Err(failed(off, aside))
        }
    }
}

fn count_lumps(shells: &[f64]) -> usize {
    shells.iter().filter(|v| **v > 0.0).count()
}

/// Whether a mesh has the volume of the solid. False for anything that is not
/// a number.
pub(crate) fn same_volume(found: f64, exact: f64) -> bool {
    exact.is_finite() && (found - exact).abs() <= VOLUME_TOL * exact.abs()
}

/// Signed volume of every separate closed surface, in the order of their
/// first nodes: positive around a lump of material, negative around a void.
pub(crate) fn shell_volumes(positions: &[Point3], triangles: &[[u32; 3]]) -> Vec<f64> {
    let mut parent: Vec<u32> = (0..positions.len() as u32).collect();
    for t in triangles {
        for k in 1..3 {
            let (a, b) = (root(&mut parent, t[0]), root(&mut parent, t[k]));
            parent[a.max(b) as usize] = a.min(b);
        }
    }
    let mut volume = vec![0.0; positions.len()];
    for t in triangles {
        // From a point of the shell itself, to lose as few digits as possible.
        let shell = root(&mut parent, t[0]) as usize;
        let [a, b, c] = t.map(|v| positions[v as usize] - positions[shell]);
        volume[shell] += a.dot(b.cross(c)) / 6.0;
    }
    (0..positions.len())
        .filter(|&v| parent[v] as usize == v)
        .map(|v| volume[v])
        .collect()
}

/// Representative of `v` in a union-find forest.
pub(crate) fn root(parent: &mut [u32], mut v: u32) -> u32 {
    while parent[v as usize] != v {
        parent[v as usize] = parent[parent[v as usize] as usize];
        v = parent[v as usize];
    }
    v
}

/// Signed volume between the origin and a six-node triangle: corners `p`,
/// middle nodes `m` of the edges 01, 12 and 20.
///
/// The integrand is a polynomial of degree four in the triangle, so the
/// six-point rule of degree four (Dunavant 1985) is exact.
#[must_use]
pub fn curved_cone_volume(p: [Vec3; 3], m: [Vec3; 3]) -> f64 {
    const RULE: [(f64, f64); 2] = [
        (0.445_948_490_915_965, 0.223_381_589_678_011),
        (0.091_576_213_509_771, 0.109_951_743_655_322),
    ];
    let mut sum = 0.0;
    for (a, w) in RULE {
        let b = 2.0_f64 * -a + 1.0;
        for [l0, l1, l2] in [[b, a, a], [a, b, a], [a, a, b]] {
            let shape = [
                l0 * (2.0 * l0 - 1.0),
                l1 * (2.0 * l1 - 1.0),
                l2 * (2.0 * l2 - 1.0),
                4.0 * l0 * l1,
                4.0 * l1 * l2,
                4.0 * l2 * l0,
            ];
            // Derivatives along the first and second barycentric directions,
            // l1 and l2 with l0 = 1 - l1 - l2.
            let d1 = [
                1.0 - 4.0 * l0,
                4.0 * l1 - 1.0,
                0.0,
                4.0 * (l0 - l1),
                4.0 * l2,
                -4.0 * l2,
            ];
            let d2 = [
                1.0 - 4.0 * l0,
                0.0,
                4.0 * l2 - 1.0,
                -4.0 * l1,
                4.0 * l1,
                4.0 * (l0 - l2),
            ];
            let nodes = [p[0], p[1], p[2], m[0], m[1], m[2]];
            let mix = |c: &[f64; 6]| {
                nodes
                    .iter()
                    .zip(c)
                    .fold(Vec3::new(0.0, 0.0, 0.0), |s, (&n, &c)| s + n * c)
            };
            sum += w * mix(&shape).dot(mix(&d1).cross(mix(&d2)));
        }
    }
    sum / 6.0
}

#[cfg(test)]
pub(crate) mod tests {
    #![allow(clippy::unwrap_used)]

    use std::cell::RefCell;

    use super::{mesh_surface, same_volume};
    use crate::quadratic::Straightened;
    use crate::remus::shapes;
    use crate::{MeshError, MeshOptions, SurfaceDefect, VolumeDefect, mesh_quadratic, mesh_solid};

    thread_local! {
        /// How many surface, solid and ten-node meshes were checked.
        pub(crate) static CHECKS: RefCell<[usize; 3]> = const { RefCell::new([0; 3]) };
    }

    #[test]
    fn no_mesh_leaves_without_its_check() {
        let shape = shapes::bored_plate();
        let part = shape.part();
        let options = MeshOptions::new(6.0);
        let checks = || CHECKS.with(|c| c.replace([0; 3]));
        checks();
        mesh_surface(&part, &options).unwrap();
        assert_eq!(checks(), [1, 0, 0]);
        let mesh = mesh_solid(&part, &options).unwrap();
        assert_eq!(checks(), [1, 1, 0]);
        mesh.to_quadratic().unwrap();
        assert_eq!(checks(), [0, 0, 1]);
        mesh_quadratic(&part, &options).unwrap();
        assert_eq!(checks(), [1, 1, 1]);
    }

    /// What makes a mesh hands it out through these, so a damaged one can
    /// not leave.
    #[test]
    fn a_damaged_mesh_does_not_pass() {
        let shape = shapes::bored_plate();
        let part = shape.part();
        let options = MeshOptions::new(4.0);
        let mut mesh = mesh_surface(&part, &options).unwrap();
        mesh.triangles.pop();
        mesh.tags.pop();
        assert!(matches!(
            mesh.checked().err(),
            Some(MeshError::BadSurface(SurfaceDefect::OpenEdges { .. }))
        ));

        let solid = || mesh_solid(&part, &options).unwrap();
        let mut mesh = solid();
        mesh.tets.pop();
        assert!(matches!(
            mesh.checked().err(),
            Some(MeshError::BadVolume(VolumeDefect::Boundary { .. }))
        ));

        let ten = solid().to_quadratic().unwrap();
        let mut bad = ten.clone();
        bad.tets.pop();
        assert!(matches!(
            bad.checked().err(),
            Some(MeshError::BadVolume(VolumeDefect::Volume { .. }))
        ));
        let exact = solid().surface.report.exact_volume;
        assert!(ten.clone().exact(exact).is_ok());
        // An edge far off the surface, and one side reaching through another.
        let node = ten.triangles[0][3];
        for (by, refused) in [(0.149, false), (0.151, true)] {
            let mut bad = ten.clone();
            bad.straightened.push(Straightened {
                node,
                faces: [0, 0],
                at: ten.positions[node as usize],
                by: by * 4.0,
                length: 4.0,
            });
            let found = bad.exact(exact).err();
            let told = matches!(
                found,
                Some(MeshError::BadVolume(VolumeDefect::TooStraight { .. }))
            );
            assert_eq!((told, found.is_some()), (refused, refused), "{by}");
        }
        let mut bad = ten.clone();
        let [a, b, c, ..] = ten.triangles[0].map(|v| ten.positions[v as usize]);
        let up = (b - a).cross(c - a).normalize().unwrap();
        bad.positions[node as usize] = bad.positions[node as usize] - up * 40.0;
        assert!(matches!(
            bad.exact(exact).err(),
            Some(MeshError::BadVolume(VolumeDefect::Crossing { .. }))
        ));
        for wrong in [exact * 1.02, exact * 0.98, f64::NAN] {
            assert!(matches!(
                ten.clone().exact(wrong).err(),
                Some(MeshError::BadVolume(VolumeDefect::Inexact { .. }))
            ));
        }
    }

    #[test]
    fn a_volume_that_is_not_a_number_is_never_the_right_one() {
        assert!(same_volume(1.0099, 1.0) && same_volume(-1.0099, -1.0));
        assert!(!same_volume(1.0101, 1.0) && !same_volume(-1.0, 1.0));
        let strange = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY];
        for x in strange {
            assert!(!same_volume(x, 1.0) && !same_volume(1.0, x) && !same_volume(x, x));
        }
    }
}
