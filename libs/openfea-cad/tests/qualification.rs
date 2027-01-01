//! Meshes every part on the qualification list of the mesher and checks the
//! meshes. The mesher may take the place of Gmsh in the app only while this
//! passes. `docs/architecture/mesher.md` says what is checked and why.
//!
//! ```text
//! pnpm --filter @openfea/mesher test:qualification [NAME ...]
//! ```
//!
//! With names, only these parts are meshed. It prints a table and ends with an
//! error that lists all that is wrong. Nothing here depends on how many nodes a
//! mesh has or where they are: that changes with the last digit of a sine.
//! `qualification_rules.rs` tests the rules themselves.

#![allow(clippy::unwrap_used, clippy::expect_used)]
// `!(a <= b)`, so that what is not a number is a fault too.
#![allow(clippy::neg_cmp_op_on_partial_ord)]

use openfea_cad::mesh::{
    mesh_arena_bodies, mesh_arena_with, mesh_step_bodies, mesh_step_with, BodiesMesh, BodyMesh,
    Fuse, Selection, Share,
};
use openfea_cad::{read_step, Fineness, Limits, Refusal};
use openfea_mesher::{FaceSize, MeshOptions, Outcome as Applied};
use remus_io::arena_io::{deserialize_solids, serialize_solids};
use remus_math::aabb::Aabb3;
use remus_math::bvh::Bvh;
use remus_math::vec::Point3;
use remus_operations::tessellate::{tessellate_solid_grouped_with_tolerance, TriangleMesh};
use remus_topology::Topology;
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::env::VarError;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

/// The app refuses a mesh with an element below this (`meshQualityGate.ts`) ...
const REFUSED_BELOW: f64 = 0.05;
/// ... and warns below this.
const WARNED_BELOW: f64 = 0.2;
/// The most nodes the app takes for any part. For most parts it takes fewer.
const MOST_NODES: usize = 166_666;

/// What a part can stand for. The list has to have a part that is meshed for
/// every one.
const KINDS: [&str; 22] = [
    "plain",
    "hole",
    "fillet",
    "chamfer",
    "loft",
    "sweep",
    "revolve",
    "thin wall",
    "cavity",
    "thread",
    "draft",
    "rib",
    "gear",
    "fine detail",
    "sharp edge",
    "tangent faces",
    "unit",
    "assembly",
    "local size",
    "several bodies",
    "joined bodies",
    "shared walls",
];

/// Furthest a volume may be off, as a part of it. The mesher has the same limit.
const VOLUME: f64 = 0.01;
/// The same for the area of a face, and how far its centre may be off, as a part
/// of the root of its area. That is with the edges that had to stay straight put
/// back in their place on the face, see [`check`].
const AREA: f64 = 0.005;
const CENTRE: f64 = 0.01;
/// The area of no face may be further off than this as it is, with those edges
/// straight.
const MOST_AREA: f64 = 0.15;
/// Faces further off than this are shown.
const SHOWN_AREA: f64 = 0.02;
/// How far a boundary triangle may be off the face whose number it has, as a part
/// of its longest side. On top comes twice the chord of the triangles that stand
/// for the face. A curved triangle meets the face at its nodes and leaves it by a
/// little between them. The largest seen, on threads and at the tip of a cone, is
/// less than half of all this. A triangle of another face has a node further off,
/// unless the faces are this close to each other.
const OFF_FACE: f64 = 0.01;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct List {
    #[allow(dead_code)]
    about: Vec<String>,
    pub parts: Vec<Part>,
}

/// On a face with a size of its own the mean side of the triangles may not be
/// longer than this times that size, and no side longer than the second. The
/// largest seen are 1.08 and 1.42 times the size.
const MEAN_SIDE: f64 = 1.15;
const LONGEST_SIDE: f64 = 1.8;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Part {
    pub name: String,
    pub source: Source,
    /// The name of its file without the ending, if that is not its own. A part can
    /// be on the list again with sizes on faces.
    pub file: Option<String>,
    pub stands_for: Vec<String>,
    /// Element sizes, in the unit of the part.
    pub sizes: BTreeMap<String, f64>,
    pub max_nodes: usize,
    /// Sizes on single faces, by their numbers, at every one of `sizes`.
    #[serde(default)]
    pub face_sizes: Vec<LocalSize>,
    /// Set for a part of several bodies.
    pub bodies: Option<Bodies>,
    /// Volumes of the closed voids inside.
    #[serde(default)]
    pub voids: Vec<f64>,
    /// Set for a part that should be meshed and is not, at all or some of its
    /// sizes. The check fails once it is meshed at one of these.
    pub not_meshed_yet: Option<Open>,
    /// Why no mesher can be expected to mesh the part. It is not tried.
    pub excluded: Option<String>,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub struct LocalSize {
    pub face: u32,
    pub size: f64,
}

/// A part of several bodies: those of its file and of the files after it, in one
/// document.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Bodies {
    #[serde(default)]
    pub with: Vec<String>,
    /// Which of them are joined, as the app says it. Without it each has a mesh of
    /// its own.
    pub fuse: Option<Fuse>,
    /// What is known by hand of bodies that are joined: the volumes of all pieces,
    #[serde(default)]
    pub volumes: Vec<f64>,
    /// and what is left of the faces that are inside others in part or whole. All
    /// other faces have to be as large as before.
    #[serde(default)]
    pub left: Vec<Left>,
    /// Where bodies that have the same nodes touch: the face of each, and how large
    /// that place is. There may be no others.
    #[serde(default)]
    pub share: Vec<Touch>,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub struct Touch {
    pub faces: [u32; 2],
    pub area: f64,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub struct Left {
    pub face: u32,
    pub area: f64,
    /// Unless nothing is left.
    pub center: Option<[f64; 3]>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Open {
    /// The sizes at which it is not meshed, by their names in `sizes`.
    pub sizes: BTreeSet<String>,
    /// A piece of the text of the refusal, without what changes with the size.
    pub refusal: String,
    pub cause: String,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Source {
    #[serde(rename = "OpenFEA fixture")]
    Fixture,
    #[serde(rename = "OpenZCAD")]
    OpenZcad,
}

impl Part {
    /// The name of its file, and of its body in `bodies.json`.
    fn file(&self) -> &str {
        self.file.as_ref().unwrap_or(&self.name)
    }

    /// That and the names of the files whose bodies come after it.
    fn files(&self) -> impl Iterator<Item = &str> {
        let more = self.bodies.iter().flat_map(|bodies| &bodies.with);
        std::iter::once(self.file()).chain(more.map(String::as_str))
    }
}

impl Source {
    fn folder(self) -> PathBuf {
        let libs = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        match self {
            Self::Fixture => libs.join("openfea-mesh-intake/fixtures"),
            Self::OpenZcad => libs.join("openfea-mesher/qualification/bodies"),
        }
    }

    const fn ending(self) -> &'static str {
        match self {
            Self::Fixture => ".step",
            Self::OpenZcad => ".arena.json",
        }
    }
}

impl Part {
    /// The files, one after another.
    pub fn bytes(&self) -> std::io::Result<Vec<Vec<u8>>> {
        let read = |file| {
            let file = format!("{file}{}", self.source.ending());
            std::fs::read(self.source.folder().join(file))
        };
        self.files().map(read).collect()
    }
}

/// `bodies.json`.
#[derive(Deserialize)]
pub struct Body {
    pub name: String,
    pub volume: f64,
    pub faces: Vec<Face>,
}

#[derive(Deserialize, Clone, Copy)]
pub struct Face {
    pub area: f64,
    pub center: [f64; 3],
}

/// What the mesh of a part has to come out as.
pub struct Expected {
    /// The volumes of its pieces.
    pub volumes: Vec<f64>,
    /// How many of the faces each of its bodies has.
    pub counts: Vec<usize>,
    /// A face of which nothing is left has no area.
    pub faces: Vec<Face>,
    pub exact: Exact,
}

/// What is wrong with the list itself.
pub fn faults_of(list: &List, bodies: &[Body]) -> Vec<String> {
    let mut faults = Vec::new();
    let mut listed = BTreeSet::new();
    let mut names = BTreeSet::new();
    let mut covered = BTreeSet::new();
    for part in &list.parts {
        let name = &part.name;
        listed.extend(part.files().map(|file| (part.source, file.to_owned())));
        // Also of two sources: the command line and the reports only have the name.
        if !names.insert(name) {
            faults.push(format!("two parts of the list are called {name}"));
        }
        if part.stands_for.is_empty() {
            faults.push(format!("the list does not say what {name} stands for"));
        }
        for what in &part.stands_for {
            if !KINDS.contains(&&**what) {
                faults.push(format!("{name} stands for \"{what}\", which means nothing"));
            }
        }
        if part.voids.is_empty() == part.stands_for.iter().any(|what| what == "cavity") {
            faults.push(format!(
                "{name}: a cavity needs its volume, and only a cavity"
            ));
        }
        if part.face_sizes.is_empty() == part.stands_for.iter().any(|what| what == "local size") {
            faults.push(format!(
                "{name}: a local size needs its faces, and only a local size"
            ));
        }
        let is = |kind: &str| part.stands_for.iter().any(|what| what == kind);
        let kinds = ["several bodies", "joined bodies", "shared walls"];
        if part.bodies.is_some() != kinds.into_iter().any(is) {
            faults.push(format!(
                "{name}: several bodies need \"bodies\", and only several bodies"
            ));
        }
        if let Some(bodies) = &part.bodies {
            let is_joined = bodies.fuse.is_some();
            if is_joined != is("joined bodies") || is_joined == bodies.volumes.is_empty() {
                faults.push(format!(
                    "{name}: joined bodies need \"fuse\" and volumes, and only joined bodies"
                ));
            }
            if !is_joined && !bodies.left.is_empty() {
                faults.push(format!(
                    "{name}: nothing covers the faces of bodies that are not joined"
                ));
            }
            if bodies.share.is_empty() == is("shared walls") {
                faults.push(format!(
                    "{name}: shared walls need their faces, and only shared walls"
                ));
            }
            for left in &bodies.left {
                if left.area < 0.0 || (left.area > 0.0) != left.center.is_some() {
                    faults.push(format!(
                        "{name}: what is left of face {} needs a centre, and only that",
                        left.face
                    ));
                }
            }
        }
        let general = part.sizes.values().copied().fold(f64::INFINITY, f64::min);
        for size in &part.face_sizes {
            if !(size.size > 0.0 && size.size < general) {
                faults.push(format!(
                    "{name}: the size of face {} is not below all others",
                    size.face
                ));
            }
        }
        for file in part.files().filter(|_| part.source == Source::OpenZcad) {
            if !bodies.iter().any(|body| body.name == file) {
                faults.push(format!("{file} is not in bodies.json"));
            }
        }
        if let Some(why) = &part.excluded {
            if why.trim().is_empty() {
                faults.push(format!("{name} is excluded without a reason"));
            }
            continue;
        }
        if let Some(open) = &part.not_meshed_yet {
            if open.refusal.trim().is_empty() || open.cause.trim().is_empty() {
                faults.push(format!(
                    "{name} is not meshed yet, without the refusal or cause"
                ));
            }
            if open.sizes.is_empty() || !open.sizes.iter().all(|s| part.sizes.contains_key(s)) {
                faults.push(format!(
                    "{name} is not meshed yet, without saying at which of its sizes"
                ));
            }
        } else {
            covered.extend(part.stands_for.iter().map(|what| &**what));
        }
        if !["medium", "fine"]
            .iter()
            .all(|size| part.sizes.contains_key(*size))
        {
            faults.push(format!("{name} needs the sizes \"medium\" and \"fine\""));
        }
        if part.max_nodes == 0 || part.max_nodes > MOST_NODES {
            faults.push(format!("{name}: the app takes at most {MOST_NODES} nodes"));
        }
    }
    for what in KINDS.iter().filter(|what| !covered.contains(**what)) {
        faults.push(format!("no part that is meshed stands for \"{what}\""));
    }
    for source in [Source::Fixture, Source::OpenZcad] {
        let mut found = BTreeSet::new();
        for file in std::fs::read_dir(source.folder()).expect("the folder of the parts") {
            let file = file
                .expect("a file")
                .file_name()
                .into_string()
                .expect("a name");
            if let Some(name) = file.strip_suffix(source.ending()) {
                found.insert((source, name.to_owned()));
            }
        }
        let of_source = listed.iter().filter(|part| part.0 == source).cloned();
        let of_source: BTreeSet<_> = of_source.collect();
        for (_, name) in found.difference(&of_source) {
            faults.push(format!("{name}{} is not on the list", source.ending()));
        }
        for (_, name) in of_source.difference(&found) {
            faults.push(format!(
                "{name}{} is on the list but missing",
                source.ending()
            ));
        }
    }
    faults
}

fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn length(a: [f64; 3]) -> f64 {
    dot(a, a).sqrt()
}

/// Area, area times centre, and volume of the cone to the origin.
#[derive(Clone, Copy, Default)]
struct Sum {
    area: f64,
    moment: [f64; 3],
    volume: f64,
}

impl Sum {
    /// A piece of a surface at `at` whose normal, as long as its area, is
    /// `normal`. With a `sign` of minus one its area is taken away.
    fn add(&mut self, at: [f64; 3], normal: [f64; 3], sign: f64) {
        let area = sign * length(normal);
        self.area += area;
        (0..3).for_each(|i| self.moment[i] += area * at[i]);
        self.volume += dot(at, normal) / 3.0;
    }

    fn centre(&self) -> [f64; 3] {
        self.moment.map(|x| x / self.area)
    }
}

/// Strang and Fix's rule of degree 4 for a triangle: two times three places
/// with their weights.
const RULE: [(f64, f64); 2] = [
    (0.445_948_490_915_965, 0.223_381_589_678_011),
    (0.091_576_213_509_771, 0.109_951_743_655_322),
];

/// Of a boundary triangle with six nodes, as it is curved. With `turns`, a piece
/// that is turned over against the triangle of the corners counts as less than
/// nothing. What lies there is covered by a neighbour too.
fn add_curved(sum: &mut Sum, p: [[f64; 3]; 6], turns: bool) {
    let flat = cross(sub(p[1], p[0]), sub(p[2], p[0]));
    for (a, weight) in RULE {
        for l in [
            [a, a, 1.0 - 2.0 * a],
            [a, 1.0 - 2.0 * a, a],
            [1.0 - 2.0 * a, a, a],
        ] {
            let [x, y, z] = l;
            // The middle nodes are those of the edges 01, 12 and 20.
            let values = [
                x * (2.0 * x - 1.0),
                y * (2.0 * y - 1.0),
                z * (2.0 * z - 1.0),
                4.0 * x * y,
                4.0 * y * z,
                4.0 * z * x,
            ];
            // Along 01 and 02, with x = 1 - y - z.
            let along_y = [
                1.0 - 4.0 * x,
                4.0 * y - 1.0,
                0.0,
                4.0 * (x - y),
                4.0 * z,
                -4.0 * z,
            ];
            let along_z = [
                1.0 - 4.0 * x,
                0.0,
                4.0 * z - 1.0,
                -4.0 * y,
                4.0 * y,
                4.0 * (x - z),
            ];
            let mixed = |by: [f64; 6]| [0, 1, 2].map(|i| (0..6).map(|n| by[n] * p[n][i]).sum());
            let normal = cross(mixed(along_y), mixed(along_z)).map(|c| 0.5 * weight * c);
            let sign = if turns && dot(normal, flat) < 0.0 {
                -1.0
            } else {
                1.0
            };
            sum.add(mixed(values), normal, sign);
        }
    }
}

/// The lowest SICN of an element at its ten nodes, which is where Gmsh and so
/// the app measure it: three over the condition number of the map from the
/// regular tetrahedron, negative where that turns the element inside out.
fn sicn_at_nodes(p: [[f64; 3]; 10]) -> f64 {
    const EDGES: [[usize; 2]; 6] = [[0, 1], [1, 2], [0, 2], [0, 3], [1, 3], [2, 3]];
    let mut lowest = f64::INFINITY;
    for node in 0..10 {
        let mut l = [0.0; 4];
        if node < 4 {
            l[node] = 1.0;
        } else {
            EDGES[node - 4].iter().for_each(|&a| l[a] = 0.5);
        }
        // Derivatives by the four coordinates, then along the edges from corner 0.
        let mut by = [[0.0; 3]; 4];
        for a in 0..4 {
            (0..3).for_each(|i| by[a][i] += (4.0 * l[a] - 1.0) * p[a][i]);
        }
        for (k, [a, b]) in EDGES.into_iter().enumerate() {
            for i in 0..3 {
                by[a][i] += 4.0 * l[b] * p[4 + k][i];
                by[b][i] += 4.0 * l[a] * p[4 + k][i];
            }
        }
        let [u, v, w] = [1, 2, 3].map(|a| sub(by[a], by[0]));
        // Times the inverse of the edges (1, 0, 0), (1/2, r3/2, 0), (1/2, r3/6, r6/3).
        let (r3, r6) = (3.0_f64.sqrt(), 6.0_f64.sqrt());
        let x = u;
        let y = [0, 1, 2].map(|i| (2.0 * v[i] - u[i]) / r3);
        let z = [0, 1, 2].map(|i| (3.0 * w[i] - u[i] - v[i]) / r6);
        let turned = [cross(y, z), cross(z, x), cross(x, y)];
        let size = |m: [[f64; 3]; 3]| m.iter().map(|c| dot(*c, *c)).sum::<f64>().sqrt();
        lowest = lowest.min(3.0 * dot(x, turned[0]) / (size([x, y, z]) * size(turned)));
    }
    lowest
}

/// The faces of a part as the kernel triangulates them, much finer than the
/// mesh. Nothing of it comes from the mesher.
pub struct Exact {
    faces: Vec<ExactFace>,
}

struct ExactFace {
    /// How far the triangles may be off the exact face.
    chord: f64,
    triangles: Vec<[[f64; 3]; 3]>,
    tree: Bvh,
}

impl Exact {
    fn new(positions: &[[f64; 3]], indices: &[u32], offsets: &[u32], chord: f64) -> Self {
        let faces = offsets.windows(2).map(|face| {
            let triangles = indices[face[0] as usize..face[1] as usize].chunks_exact(3);
            let triangles: Vec<_> = triangles
                .map(|t| [0, 1, 2].map(|k| positions[t[k] as usize]))
                .collect();
            let boxes = triangles.iter().enumerate().map(|(i, t)| {
                let corners = t.map(|[x, y, z]| Point3::new(x, y, z));
                (i, Aabb3::from_points(corners))
            });
            ExactFace {
                chord,
                tree: Bvh::build(&boxes.collect::<Vec<_>>()),
                triangles,
            }
        });
        Self {
            faces: faces.collect(),
        }
    }

    /// Distance of a place from a face, up to its edges and not beyond.
    pub fn distance(&self, face: usize, at: [f64; 3]) -> f64 {
        let face = &self.faces[face];
        let to = |i: usize| {
            let off = sub(at, closest(at, face.triangles[i]));
            dot(off, off)
        };
        let [x, y, z] = at;
        face.tree
            .query_closest_with_distance(Point3::new(x, y, z), &to)
            .map_or(f64::INFINITY, |i| to(i).sqrt())
    }
}

/// The closest place of a triangle (Ericson, Real-Time Collision Detection,
/// 2005, 5.1.5).
fn closest(p: [f64; 3], [a, b, c]: [[f64; 3]; 3]) -> [f64; 3] {
    let along = |from: [f64; 3], to: [f64; 3], by: f64| {
        let way = sub(to, from);
        [0, 1, 2].map(|i| from[i] + by * way[i])
    };
    let (ab, ac) = (sub(b, a), sub(c, a));
    let of = |q: [f64; 3]| (dot(ab, sub(p, q)), dot(ac, sub(p, q)));
    let ((d1, d2), (d3, d4), (d5, d6)) = (of(a), of(b), of(c));
    if d1 <= 0.0 && d2 <= 0.0 {
        return a;
    }
    if d3 >= 0.0 && d4 <= d3 {
        return b;
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        return along(a, b, d1 / (d1 - d3));
    }
    if d6 >= 0.0 && d5 <= d6 {
        return c;
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        return along(a, c, d2 / (d2 - d6));
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && d4 >= d3 && d5 >= d6 {
        return along(b, c, (d4 - d3) / ((d4 - d3) + (d5 - d6)));
    }
    let whole = va + vb + vc;
    [0, 1, 2].map(|i| a[i] + ab[i] * vb / whole + ac[i] * vc / whole)
}

/// How closely the reader follows the faces of a fixture. Their areas come from
/// these triangles.
const OF_A_FIXTURE: Fineness = Fineness {
    chord_ratio: 1e-5,
    angle: 0.04,
};
/// The same for a body, whose areas are in `bodies.json`. Remus refuses to make
/// triangles of a third of this chord on the torus.
const OF_A_BODY: Fineness = Fineness {
    chord_ratio: 3e-5,
    angle: 0.12,
};

/// What the STEP reader says of each body of a part.
fn read(bytes: &[u8], is_one: bool) -> Result<Vec<Expected>, String> {
    let limits = Limits {
        bodies: 100,
        faces: 10_000,
        vertices: 10_000_000,
        triangles: 10_000_000,
    };
    let bodies = read_step(bytes, OF_A_FIXTURE, limits).map_err(|refusal| refusal.message)?;
    if (bodies.len() == 1) != is_one {
        return Err(format!("the reader finds {} bodies", bodies.len()));
    }
    Ok(bodies.iter().map(of_a_fixture).collect())
}

fn of_a_fixture(body: &openfea_cad::Body) -> Expected {
    let positions = body.positions.chunks_exact(3);
    let positions: Vec<_> = positions
        .map(|p| [0, 1, 2].map(|i| f64::from(p[i])))
        .collect();
    let chord = OF_A_FIXTURE.chord_ratio * mean_side(&positions);
    let exact = Exact::new(&positions, &body.indices, &body.face_offsets, chord);
    let mut volume = 0.0;
    let faces = exact.faces.iter().map(|face| {
        let mut sum = Sum::default();
        for &[a, b, c] in &face.triangles {
            let centre = [0, 1, 2].map(|i| (a[i] + b[i] + c[i]) / 3.0);
            sum.add(centre, cross(sub(b, a), sub(c, a)).map(|x| x / 2.0), 1.0);
        }
        volume += sum.volume;
        Face {
            area: sum.area,
            center: sum.centre(),
        }
    });
    let faces: Vec<Face> = faces.collect();
    Expected {
        counts: vec![faces.len()],
        faces,
        volumes: vec![volume],
        exact,
    }
}

/// What `bodies.json` says of a body, with its faces from the kernel.
fn read_body(bytes: &[u8], body: &Body) -> Result<Expected, String> {
    let mut topology = Topology::new();
    let solids = deserialize_solids(bytes, &mut topology).map_err(|error| error.to_string())?;
    let [solid] = solids[..] else {
        return Err(format!("the document holds {} bodies", solids.len()));
    };
    let triangulate = |chord| {
        tessellate_solid_grouped_with_tolerance(&topology, solid, chord, OF_A_BODY.angle)
            .map_err(|error| error.to_string())
    };
    let places = |mesh: &TriangleMesh| mesh.positions.iter().map(|p| p.0).collect::<Vec<_>>();
    let chord = OF_A_BODY.chord_ratio * mean_side(&places(&triangulate(1e9)?.0));
    let (mesh, offsets) = triangulate(chord)?;
    Ok(Expected {
        volumes: vec![body.volume],
        counts: vec![body.faces.len()],
        faces: body.faces.clone(),
        exact: Exact::new(&places(&mesh), &mesh.indices, &offsets, chord),
    })
}

fn mean_side(positions: &[[f64; 3]]) -> f64 {
    let ends = |pick: fn(f64, f64) -> f64, from| {
        let far = |far: [f64; 3], p: &[f64; 3]| [0, 1, 2].map(|i| pick(far[i], p[i]));
        positions.iter().fold([from; 3], far)
    };
    let sides = sub(
        ends(f64::max, f64::NEG_INFINITY),
        ends(f64::min, f64::INFINITY),
    );
    sides.iter().sum::<f64>() / 3.0
}

/// The volumes that the separate pieces of the boundary enclose, the largest
/// first. That of a void is negative.
fn shells(made: &BodyMesh) -> Vec<f64> {
    fn root(of: &mut [usize], mut v: usize) -> usize {
        while of[v] != v {
            of[v] = of[of[v]];
            v = of[v];
        }
        v
    }
    let mesh = &made.mesh;
    let mut parent: Vec<usize> = (0..mesh.positions.len()).collect();
    for triangle in &mesh.triangles {
        for v in &triangle[1..] {
            let ends = [triangle[0], *v].map(|v| root(&mut parent, v as usize));
            parent[ends[0]] = ends[1];
        }
    }
    let mut sums: BTreeMap<usize, Sum> = BTreeMap::new();
    for triangle in &mesh.triangles {
        let sum = sums.entry(root(&mut parent, triangle[0] as usize));
        let nodes = triangle.map(|v| mesh.positions[v as usize].0);
        add_curved(sum.or_default(), nodes, false);
    }
    let mut volumes: Vec<f64> = sums.values().map(|sum| sum.volume).collect();
    volumes.sort_by(|a, b| b.total_cmp(a));
    volumes
}

pub struct Row {
    pub nodes: usize,
    pub elements: usize,
    pub quality: f64,
    /// The lowest of the elements with straight edges between their corners.
    pub corners: f64,
    pub straight: usize,
    pub seconds: f64,
    pub furthest: Furthest,
    /// Faces that straight edges make larger or smaller.
    pub off: Vec<String>,
    pub faults: Vec<String>,
}

/// The largest errors of any face, each as a part of what it may be at most.
#[derive(Clone, Copy, Default)]
pub struct Furthest {
    pub area: f64,
    pub centre: f64,
    pub off_face: f64,
    /// Of the area with the straight edges as they are.
    pub area_as_is: f64,
    /// The sides of the triangles on a face with a size of its own.
    pub mean_side: f64,
    pub longest_side: f64,
}

/// What came of a part at one size.
pub enum Outcome {
    /// Its file or what is expected of it can not be read.
    Unreadable(String),
    /// The mesher refuses it.
    Refused(String),
    Meshed(Row),
}

fn is_near(value: f64, expected: f64, by: f64) -> bool {
    (value - expected).abs() <= by * expected.abs()
}

/// Mesh a part at one size through the call that the app would use.
fn run(part: &Part, size: f64, bytes: &[u8], expected: &Expected) -> Outcome {
    let start = Instant::now();
    let made = match &part.bodies {
        None => mesh(part, size, bytes).map(|made| (made, None)),
        Some(_) => mesh_together(part, size, bytes).map(|(made, pieces)| (made, Some(pieces))),
    };
    match made {
        Ok((made, pieces)) => {
            let seconds = start.elapsed().as_secs_f64();
            Outcome::Meshed(Row {
                seconds,
                ..check_pieces(part, &made, pieces.as_ref(), expected)
            })
        }
        Err(refusal) => Outcome::Refused(format!("{} ({})", refusal.message, refusal.code)),
    }
}

/// What a mesh of several bodies says of its pieces.
pub struct Pieces {
    /// The faces that each tag stands for.
    pub faces: Vec<Vec<u32>>,
    pub hidden: Vec<u32>,
    /// The bodies that each piece is made of, and how many triangles it has.
    pub bodies: Vec<(Vec<u32>, usize)>,
    /// Which nodes are said to be the same, if the bodies share any.
    pub shared: Option<Common>,
}

pub struct Common {
    /// For each node of the mesh the number it has for all bodies.
    pub numbers: Vec<u32>,
    pub walls: Vec<Wall>,
}

/// The faces of both bodies on a common wall, and the triangles of each.
pub type Wall = ([Vec<u32>; 2], [Vec<usize>; 2]);

/// Mesh a part of several bodies through the call that the app would use. All
/// pieces are put into one mesh, in which they share no nodes. What they have in
/// common is in `Pieces`.
pub fn mesh_together(part: &Part, size: f64, bytes: &[u8]) -> Result<(BodyMesh, Pieces), Refusal> {
    let (options, sizes) = asked(part, size);
    let selection = Selection {
        only: None,
        fuse: part.bodies.as_ref().and_then(|bodies| bodies.fuse.clone()),
        share: Share::All(
            part.bodies
                .as_ref()
                .is_some_and(|bodies| !bodies.share.is_empty()),
        ),
    };
    let BodiesMesh {
        bodies,
        faces,
        hidden_faces: hidden,
        face_sizes,
        shared,
        ..
    } = match part.source {
        Source::Fixture => mesh_step_bodies(bytes, &options, &sizes, &selection),
        Source::OpenZcad => mesh_arena_bodies(bytes, &options, &sizes, &selection),
    }?;
    let triangles = |mesh: &BodyMesh| mesh.mesh.triangles.len();
    let before = |k: usize| -> usize { bodies[..k].iter().map(|b| triangles(&b.mesh)).sum() };
    let shared = shared.map(|shared| Common {
        numbers: shared.nodes.concat(),
        walls: shared
            .walls
            .into_iter()
            .map(|wall| {
                let own = |side: usize| {
                    let first = before(wall.meshes[side]);
                    let own = wall.triangles[side].iter();
                    own.map(|t| first + *t as usize).collect()
                };
                (
                    [0, 1].map(|side| wall.faces[side].clone()),
                    [own(0), own(1)],
                )
            })
            .collect(),
    });
    let pieces = Pieces {
        faces,
        hidden,
        bodies: bodies
            .iter()
            .map(|piece| (piece.bodies.clone(), triangles(&piece.mesh)))
            .collect(),
        shared,
    };
    let whole = bodies.into_iter().map(|piece| piece.mesh);
    let mut whole = whole
        .reduce(|mut whole, piece| {
            let (all, mut mesh) = (&mut whole.mesh, piece.mesh);
            let start = all.positions.len() as u32;
            let nodes = mesh.tets.iter_mut().flatten();
            let nodes = nodes.chain(mesh.triangles.iter_mut().flatten());
            nodes
                .chain(mesh.straightened.iter_mut().map(|edge| &mut edge.node))
                .for_each(|node| *node += start);
            all.positions.append(&mut mesh.positions);
            all.tets.append(&mut mesh.tets);
            all.triangles.append(&mut mesh.triangles);
            all.tags.append(&mut mesh.tags);
            all.straightened.append(&mut mesh.straightened);
            all.report.min_sicn = all.report.min_sicn.min(mesh.report.min_sicn);
            BodyMesh {
                coarsening: whole.coarsening.or(piece.coarsening),
                stretching: whole.stretching.or(piece.stretching),
                ..whole
            }
        })
        .expect("a mesh of no body");
    whole.face_sizes = face_sizes.into_iter().map(|(sized, _)| sized).collect();
    Ok((whole, pieces))
}

/// What the app would ask for.
fn asked(part: &Part, size: f64) -> (MeshOptions, Vec<FaceSize>) {
    let options = MeshOptions {
        max_nodes: Some(part.max_nodes),
        ..MeshOptions::new(size)
    };
    let own = |size: &LocalSize| FaceSize {
        face: size.face,
        size: size.size,
    };
    (options, part.face_sizes.iter().map(own).collect())
}

pub fn mesh(part: &Part, size: f64, bytes: &[u8]) -> Result<BodyMesh, Refusal> {
    let (options, sizes) = asked(part, size);
    match part.source {
        Source::Fixture => mesh_step_with(bytes, &options, &sizes),
        Source::OpenZcad => mesh_arena_with(bytes, &options, &sizes),
    }
}

/// Hold the boundary of a mesh against the faces of its part: every triangle
/// against the face whose number it has, and all of a face together against its
/// area and centre. Where joined bodies lie flush a triangle is on a face of each.
///
/// The mesher says of an edge that had to stay straight where on the face its
/// middle node belongs. All this is done with these nodes put back there, so such
/// an edge needs no allowance: that the place is on the face is checked like that
/// of every other node, and with it the area has to be right. What the straight
/// edge really cuts off or adds is the difference to the mesh as it is.
fn check_faces(
    made: &BodyMesh,
    pieces: Option<&Pieces>,
    expected: &Expected,
    faults: &mut Vec<String>,
) -> (Furthest, Vec<String>) {
    let mesh = &made.mesh;
    let as_is: Vec<[f64; 3]> = mesh.positions.iter().map(|p| p.0).collect();
    let mut put_back = as_is.clone();
    let mut moved = vec![false; as_is.len()];
    for edge in &mesh.straightened {
        moved[edge.node as usize] = true;
        let node = &mut put_back[edge.node as usize];
        // Or the mesher says of the wrong node that it was moved.
        if !((length(sub(*node, edge.at.0)) - edge.by).abs() <= 1e-9 * edge.length) {
            faults.push(format!(
                "a straight edge at {node:?} is not where it is said to be"
            ));
        }
        *node = edge.at.0;
    }

    let mut furthest = Furthest::default();
    let mut sums = vec![[Sum::default(); 2]; expected.faces.len()];
    let mut strays: BTreeMap<u32, usize> = BTreeMap::new();
    let mut wrong: BTreeMap<u32, (usize, f64, [f64; 3])> = BTreeMap::new();
    let own: Vec<_> = (0..sums.len() as u32).map(|face| vec![face]).collect();
    let names = pieces.map_or(&own, |pieces| &pieces.faces);
    // No face has the last number.
    let nowhere = vec![u32::MAX];
    let on = |tag: u32| names.get(tag as usize).unwrap_or(&nowhere);
    let on_faces = mesh.triangles.iter().zip(&mesh.tags);
    let on_faces = on_faces.flat_map(|(t, &tag)| on(tag).iter().map(move |&face| (t, face)));
    for (triangle, face) in on_faces {
        let Some([back, is]) = sums.get_mut(face as usize) else {
            *strays.entry(face).or_default() += 1;
            continue;
        };
        let nodes = triangle.map(|v| put_back[v as usize]);
        // Only what is put back may turn over. A fold in the mesh itself counts in
        // full.
        let turns = triangle.iter().any(|&v| moved[v as usize]);
        add_curved(back, nodes, turns);
        add_curved(is, triangle.map(|v| as_is[v as usize]), false);
        let [a, b, c, ab, bc, ca] = nodes;
        let sides = [sub(b, a), sub(c, b), sub(a, c)].map(length);
        let chord = expected.exact.faces[face as usize].chord;
        let may = 2.0 * chord + OFF_FACE * sides.into_iter().fold(0.0, f64::max);
        // The nodes alone can all be on the border of another face.
        let middle = [0, 1, 2].map(|i| (4.0 * (ab[i] + bc[i] + ca[i]) - a[i] - b[i] - c[i]) / 9.0);
        let distance = |at: &[f64; 3]| expected.exact.distance(face as usize, *at);
        let places = nodes.iter().chain([&middle]);
        let far = places.map(distance).fold(0.0, f64::max);
        furthest.off_face = furthest.off_face.max(far / may);
        if !(far <= may) {
            let seen = wrong.entry(face).or_insert((0, 0.0, middle));
            seen.0 += 1;
            if far > seen.1 {
                (seen.1, seen.2) = (far, middle);
            }
        }
    }
    for (face, count) in strays {
        faults.push(format!(
            "{count} triangles have the number {face}, which no face has"
        ));
    }
    for (face, (count, far, at)) in wrong {
        faults.push(format!(
            "{count} triangles have the number of face {face} and are not on it, \
             one at {at:?} by {far}"
        ));
    }

    let mut off = Vec::new();
    for (number, ([back, is], face)) in sums.iter().zip(&expected.faces).enumerate() {
        if (is.area == 0.0) != (face.area == 0.0) {
            let what = if is.area == 0.0 { "no" } else { "still" };
            faults.push(format!("face {number} has {what} triangles"));
        }
        if is.area == 0.0 || face.area == 0.0 {
            continue;
        }
        let by = back.area / face.area - 1.0;
        furthest.area = furthest.area.max(by.abs() / AREA);
        if !(by.abs() <= AREA) {
            faults.push(format!(
                "face {number} has area {}, not {}",
                back.area, face.area
            ));
        }
        let (centre, should) = (back.centre(), face.center);
        let by = length(sub(centre, should)) / face.area.sqrt();
        furthest.centre = furthest.centre.max(by / CENTRE);
        if !(by <= CENTRE) {
            faults.push(format!(
                "face {number} is around {centre:?}, not {should:?}"
            ));
        }
        let by = is.area / face.area - 1.0;
        furthest.area_as_is = furthest.area_as_is.max(by.abs() / MOST_AREA);
        if !(by.abs() <= MOST_AREA) {
            faults.push(format!(
                "straight edges make the area of face {number} {}, not {}",
                is.area, face.area
            ));
        } else if by.abs() > SHOWN_AREA {
            off.push(format!("face {number} by {:.1}%", 100.0 * by));
        }
    }
    (furthest, off)
}

/// Hold the boundary triangles against the elements. They have to be the faces
/// that only one element has, each of them once, with the same nodes in the same
/// places and turned outwards. What holds for the shape of the elements then holds
/// for the boundary, so that it can not fold where they do not.
fn check_boundary(made: &BodyMesh, faults: &mut Vec<String>) {
    // Corners, then the middles of the edges 01, 12 and 20, starting with the
    // corner of the lowest number.
    fn turned([a, b, c, ab, bc, ca]: [u32; 6]) -> [u32; 6] {
        if a <= b && a <= c {
            [a, b, c, ab, bc, ca]
        } else if b <= c {
            [b, c, a, bc, ca, ab]
        } else {
            [c, a, b, ca, ab, bc]
        }
    }
    // The faces of an element seen from outside. Its middle nodes are those of the
    // edges 01, 12, 02, 03, 13 and 23.
    const FACES: [[usize; 6]; 4] = [
        [0, 2, 1, 6, 5, 4],
        [0, 1, 3, 4, 8, 7],
        [1, 2, 3, 5, 9, 8],
        [0, 3, 2, 7, 9, 6],
    ];
    let mesh = &made.mesh;
    let faces = mesh
        .tets
        .iter()
        .flat_map(|tet| FACES.map(|f| f.map(|i| tet[i])));
    let mut count: HashMap<[u32; 6], usize> = HashMap::new();
    for face in faces.map(turned) {
        *count.entry(face).or_default() += 1;
    }
    let overlapping = count.values().filter(|&&times| times > 1).count();
    if overlapping > 0 {
        faults.push(format!(
            "{overlapping} faces have more than one element on the same side"
        ));
    }
    let mut outer: HashSet<[u32; 6]> = count.keys().copied().collect();
    outer.retain(|&[a, b, c, ab, bc, ca]| !count.contains_key(&turned([a, c, b, ca, bc, ab])));
    let strays = mesh
        .triangles
        .iter()
        .filter(|t| !outer.remove(&turned(**t)));
    let strays = strays.count();
    if strays > 0 {
        faults.push(format!(
            "{strays} boundary triangles are not outer faces of the elements, or there twice"
        ));
    }
    if !outer.is_empty() {
        faults.push(format!(
            "{} outer faces of the elements have no boundary triangle",
            outer.len()
        ));
    }
}

/// Hold the triangles on faces with a size of their own against that size. The
/// mesher has to say that it applied it, and is not believed how long they are.
fn check_sizes(
    part: &Part,
    made: &BodyMesh,
    pieces: Option<&Pieces>,
    furthest: &mut Furthest,
    faults: &mut Vec<String>,
) {
    let mesh = &made.mesh;
    let is_on = |tag: u32, face: u32| {
        pieces.map_or(tag == face, |pieces| {
            let faces = pieces.faces.get(tag as usize);
            faces.is_some_and(|faces| faces.contains(&face))
        })
    };
    if made.face_sizes.len() != part.face_sizes.len() {
        faults.push(format!(
            "the mesher says something about {} sizes on faces, not {}",
            made.face_sizes.len(),
            part.face_sizes.len()
        ));
    }
    for (LocalSize { face, size }, said) in part.face_sizes.iter().zip(&made.face_sizes) {
        if said.face != *face || !matches!(said.outcome, Applied::Applied { .. }) {
            faults.push(format!("the size of face {face} was not applied: {said:?}"));
        }
        let own = mesh.triangles.iter().zip(&mesh.tags);
        let sides = own
            .filter(|(_, tag)| is_on(**tag, *face))
            .flat_map(|(t, _)| {
                let at = |v: usize| mesh.positions[t[v] as usize].0;
                [(0, 1), (1, 2), (2, 0)].map(|(a, b)| length(sub(at(a), at(b))))
            });
        let (count, sum, longest) = sides.fold((0, 0.0, 0.0_f64), |(count, sum, longest), side| {
            (count + 1, sum + side, longest.max(side))
        });
        let mean = sum / f64::from(count);
        furthest.mean_side = furthest.mean_side.max(mean / size / MEAN_SIDE);
        furthest.longest_side = furthest.longest_side.max(longest / size / LONGEST_SIDE);
        if !(mean <= MEAN_SIDE * size && longest <= LONGEST_SIDE * size) {
            faults.push(format!(
                "the sides of the triangles on face {face} are {mean:.3} long and up to \
                 {longest:.3}, where {size} was asked for"
            ));
        }
    }
}

/// Hold what is said of the pieces against the bodies: each body is in one piece,
/// a piece has only faces of its own bodies, and all faces that are on no triangle
/// are named.
fn check_bodies(made: &BodyMesh, pieces: &Pieces, expected: &Expected, faults: &mut Vec<String>) {
    let mut bodies: Vec<u32> = pieces.bodies.iter().flat_map(|p| p.0.clone()).collect();
    bodies.sort_unstable();
    if !bodies.iter().copied().eq(0..expected.counts.len() as u32) {
        faults.push(format!("the pieces are made of the bodies {bodies:?}"));
    }
    let counts = expected.counts.iter().zip(0..);
    let owner: Vec<u32> = counts
        .flat_map(|(&count, body)| std::iter::repeat_n(body, count))
        .collect();
    let mut tags = made.mesh.tags.iter();
    for (bodies, count) in &pieces.bodies {
        let faces = tags.by_ref().take(*count);
        let faces = faces.flat_map(|&tag| pieces.faces.get(tag as usize).into_iter().flatten());
        let is_own =
            |face: &u32| matches!(owner.get(*face as usize), Some(body) if bodies.contains(body));
        let others = faces.filter(|face| !is_own(face)).count();
        if others > 0 {
            faults.push(format!(
                "{others} triangles of the bodies {bodies:?} are on a face of another body"
            ));
        }
    }
    let gone = expected.faces.iter().zip(0..);
    let gone: Vec<u32> = gone
        .filter(|(face, _)| face.area == 0.0)
        .map(|(_, number)| number)
        .collect();
    if pieces.hidden != gone {
        faults.push(format!(
            "the faces {:?} are said to be inside, not {gone:?}",
            pieces.hidden
        ));
    }
}

/// Hold what the bodies have in common against what is known of it. A number stands
/// for one place and a place has one number, both bodies have the same triangles
/// on each wall, and all of them together are as large as it is.
fn check_shared(part: &Part, made: &BodyMesh, shared: &Common, faults: &mut Vec<String>) {
    let mesh = &made.mesh;
    let mut places: BTreeMap<u32, [f64; 3]> = BTreeMap::new();
    if shared.numbers.len() != mesh.positions.len() {
        faults.push("not every node has a number for all bodies".to_owned());
        return;
    }
    for (number, p) in shared.numbers.iter().zip(&mesh.positions) {
        if *places.entry(*number).or_insert(p.0) != p.0 {
            faults.push(format!("the node {number} is in two places"));
        }
    }
    let mut sorted: Vec<[f64; 3]> = places.into_values().collect();
    sorted.sort_by(|a, b| a[0].total_cmp(&b[0]));
    let size = part.sizes.values().copied().fold(f64::INFINITY, f64::min);
    let near = 1e-4 * size;
    for (k, p) in sorted.iter().enumerate() {
        let beside = sorted[k + 1..].iter().take_while(|q| q[0] - p[0] < near);
        if beside.into_iter().any(|q| length(sub(*p, *q)) < near) {
            faults.push(format!("there are two nodes at {p:?}"));
        }
    }

    let mut places: Vec<[f64; 3]> = mesh.positions.iter().map(|p| p.0).collect();
    for edge in &mesh.straightened {
        places[edge.node as usize] = edge.at.0;
    }
    let known = part.bodies.as_ref().map_or(&[][..], |bodies| &bodies.share);
    let mut missing: Vec<&Touch> = known.iter().collect();
    for (faces, [own, other]) in &shared.walls {
        let set = |t: usize| {
            let mut nodes = mesh.triangles[t].map(|v| shared.numbers[v as usize]);
            nodes.sort_unstable();
            nodes
        };
        let same =
            own.len() == other.len() && own.iter().zip(other).all(|(s, t)| set(*s) == set(*t));
        if !same {
            faults.push(format!(
                "the bodies have other triangles on their faces {faces:?}"
            ));
        }
        let is_it = |touch: &&Touch| faces.iter().zip(touch.faces).all(|(f, t)| *f == [t]);
        let Some(at) = missing.iter().position(is_it) else {
            faults.push(format!("the faces {faces:?} do not touch"));
            continue;
        };
        let touch = missing.remove(at);
        let mut sum = Sum::default();
        for t in own {
            let nodes = mesh.triangles[*t].map(|v| places[v as usize]);
            add_curved(&mut sum, nodes, true);
        }
        if !is_near(sum.area, touch.area, AREA) {
            faults.push(format!(
                "the faces {faces:?} touch on {}, not {}",
                sum.area, touch.area
            ));
        }
    }
    for touch in missing {
        faults.push(format!("the faces {:?} share no nodes", touch.faces));
    }
}

/// Hold a mesh of one body against what its part is.
pub fn check(part: &Part, made: &BodyMesh, expected: &Expected) -> Row {
    check_pieces(part, made, None, expected)
}

/// Hold a mesh against what its part is.
pub fn check_pieces(
    part: &Part,
    made: &BodyMesh,
    pieces: Option<&Pieces>,
    expected: &Expected,
) -> Row {
    let mesh = &made.mesh;
    let at = |v: u32| mesh.positions[v as usize].0;
    let mut faults = Vec::new();

    let shared = pieces.and_then(|pieces| pieces.shared.as_ref());
    let nodes = shared.map_or(mesh.positions.len(), |shared| {
        let numbers: BTreeSet<u32> = shared.numbers.iter().copied().collect();
        numbers.len()
    });
    if nodes > part.max_nodes {
        faults.push(format!(
            "{nodes} nodes where {} are allowed",
            part.max_nodes
        ));
    }
    if let Some(coarser) = &made.coarsening {
        faults.push(format!(
            "the elements are {:.2} times as large as asked for",
            coarser.factor
        ));
    }
    if let Some(longer) = &made.stretching {
        faults.push(format!(
            "the elements are {:.2} times as long as asked for along the part",
            longer.factor
        ));
    }

    // The mesher looks at more places than the app, so its value is the lower one.
    let measured = mesh.tets.iter().map(|tet| sicn_at_nodes(tet.map(at)));
    let measured = measured.fold(f64::INFINITY, f64::min);
    let quality = measured.min(mesh.report.min_sicn);
    if mesh.report.min_sicn > measured + 1e-9 {
        faults.push(format!(
            "the lowest quality is {measured:.4}, and the mesher says {:.4}",
            mesh.report.min_sicn
        ));
    }
    if !(quality >= REFUSED_BELOW) {
        faults.push(format!("lowest quality {quality:.4}, the app refuses it"));
    }

    check_boundary(made, &mut faults);
    let (mut furthest, off) = check_faces(made, pieces, expected, &mut faults);
    if let Some(pieces) = pieces {
        check_bodies(made, pieces, expected, &mut faults);
    }
    if let Some(shared) = shared {
        check_shared(part, made, shared, &mut faults);
    }
    check_sizes(part, made, pieces, &mut furthest, &mut faults);

    let filled: f64 = mesh
        .tets
        .iter()
        .map(|tet| openfea_mesher::quadratic::volume(&tet.map(|v| mesh.positions[v as usize])))
        .sum();
    let volume: f64 = expected.volumes.iter().sum();
    if !is_near(filled, volume, VOLUME) {
        faults.push(format!("the volume is {filled}, not {volume}"));
    }
    let shells = shells(made);
    let corners = mesh.tets.iter().map(|tet| {
        let [a, b, c, d, ..] = tet.map(|v| mesh.positions[v as usize]);
        openfea_mesher::sicn([a, b, c, d])
    });
    let mut voids = part.voids.clone();
    voids.sort_by(f64::total_cmp);
    let mut wanted = expected.volumes.clone();
    wanted.sort_by(|a, b| b.total_cmp(a));
    wanted[0] += voids.iter().sum::<f64>();
    wanted.extend(voids.iter().map(|v| -v));
    if shells.len() != wanted.len()
        || !shells
            .iter()
            .zip(&wanted)
            .all(|(a, b)| is_near(*a, *b, VOLUME))
    {
        faults.push(format!("the boundary encloses {shells:?}, not {wanted:?}"));
    }
    Row {
        nodes,
        elements: mesh.tets.len(),
        quality,
        corners: corners.fold(f64::INFINITY, f64::min),
        straight: mesh.straightened.len(),
        seconds: 0.0,
        furthest,
        off,
        faults,
    }
}

/// A part at one of its sizes.
pub struct Try<'a> {
    pub part: &'a Part,
    pub preset: &'a str,
    pub size: f64,
}

/// All sizes of all parts that are not excluded, or of those named.
pub fn tries<'a>(list: &'a List, only: &[String]) -> Vec<Try<'a>> {
    let parts = list.parts.iter().filter(|part| part.excluded.is_none());
    parts
        .filter(|part| only.is_empty() || only.contains(&part.name))
        .flat_map(|part| {
            part.sizes
                .iter()
                .map(move |(preset, &size)| Try { part, preset, size })
        })
        .collect()
}

/// What `QUALIFICATION_THREADS` says.
pub fn thread_count(text: &str) -> Result<usize, String> {
    match text.trim().parse() {
        Ok(count) if count > 0 => Ok(count),
        _ => Err(format!(
            "QUALIFICATION_THREADS is \"{text}\" and not a number of threads"
        )),
    }
}

/// What is wrong with the outcomes, which have the places of their tries.
pub fn judge(tries: &[Try], outcomes: &BTreeMap<usize, Outcome>) -> Vec<String> {
    let mut faults = Vec::new();
    if tries.is_empty() {
        faults.push("no part was tried".to_owned());
    }
    for (place, Try { part, preset, size }) in tries.iter().enumerate() {
        let name = format!("{} at {size} ({preset})", part.name);
        let open = part.not_meshed_yet.as_ref();
        let open = open.filter(|open| open.sizes.contains(*preset));
        match (outcomes.get(&place), open) {
            (None, _) => faults.push(format!("{name} was not tried")),
            (Some(Outcome::Unreadable(why)), _) => faults.push(format!("{name}: {why}")),
            (Some(Outcome::Refused(why)), Some(open)) if why.contains(&open.refusal) => {}
            (Some(Outcome::Refused(why)), _) => faults.push(format!("{name}: no mesh: {why}")),
            (Some(Outcome::Meshed(row)), open) => {
                faults.extend(row.faults.iter().map(|fault| format!("{name}: {fault}")));
                if open.is_some() {
                    faults.push(format!(
                        "{name} is meshed now, so take \"{preset}\" out of its \"notMeshedYet\""
                    ));
                }
            }
        }
    }
    faults
}

/// `bodies.json` and the list.
pub fn read_lists() -> (List, Vec<Body>) {
    let folder = Source::OpenZcad.folder();
    let text = |path: PathBuf| std::fs::read_to_string(path).expect("a file of the list");
    let list = serde_json::from_str(&text(folder.join("../list.json"))).expect("the list");
    let bodies = serde_json::from_str(&text(folder.join("bodies.json"))).expect("bodies");
    (list, bodies)
}

/// The file of a part and what its mesh has to come out as.
pub fn read_part(part: &Part, bodies: &[Body]) -> Result<(Vec<u8>, Expected), String> {
    let mut files = part
        .bytes()
        .map_err(|error| format!("its file can not be read: {error}"))?;
    let each = match part.source {
        Source::Fixture => read(&files[0], part.bodies.is_none())?,
        Source::OpenZcad => {
            let of = |(file, bytes): (&str, &Vec<u8>)| {
                let body = bodies.iter().find(|body| body.name == file);
                read_body(bytes, body.ok_or("it is not in bodies.json")?)
            };
            part.files()
                .zip(&files)
                .map(of)
                .collect::<Result<_, String>>()?
        }
    };
    let bytes = if files.len() == 1 {
        files.remove(0)
    } else {
        one_document(&files)?
    };
    let expected = together(each, part.bodies.as_ref())?;
    if expected.exact.faces.len() != expected.faces.len() {
        return Err(format!(
            "the kernel has {} faces of it, and {} are expected",
            expected.exact.faces.len(),
            expected.faces.len()
        ));
    }
    Ok((bytes, expected))
}

/// The bodies of several arena documents in one.
fn one_document(files: &[Vec<u8>]) -> Result<Vec<u8>, String> {
    let mut topology = Topology::new();
    let mut solids = Vec::new();
    for bytes in files {
        let own = deserialize_solids(bytes, &mut topology).map_err(|error| error.to_string())?;
        solids.extend(own);
    }
    serialize_solids(&topology, &solids).map_err(|error| error.to_string())
}

/// What is expected of several bodies, of which some may be joined.
fn together(each: Vec<Expected>, bodies: Option<&Bodies>) -> Result<Expected, String> {
    let all = each.into_iter().reduce(|mut all, mut one| {
        all.volumes.append(&mut one.volumes);
        all.counts.append(&mut one.counts);
        all.faces.append(&mut one.faces);
        all.exact.faces.append(&mut one.exact.faces);
        all
    });
    let mut all = all.ok_or("it has no body")?;
    let Some(bodies) = bodies else {
        return Ok(all);
    };
    if bodies.fuse.is_some() {
        all.volumes.clone_from(&bodies.volumes);
    }
    for left in &bodies.left {
        let face = all.faces.get_mut(left.face as usize);
        *face.ok_or_else(|| format!("there is no face {}", left.face))? = Face {
            area: left.area,
            center: left.center.unwrap_or_default(),
        };
    }
    Ok(all)
}

/// Mesh them all, `threads` at the same time.
pub fn run_all(tries: &[Try], bodies: &[Body], threads: usize) -> BTreeMap<usize, Outcome> {
    // The largest files take longest, so they go first. Both sizes of a part
    // share what is expected of it.
    let weight = |part: &Part| {
        let files = part.bytes().unwrap_or_default();
        files.iter().map(Vec::len).sum::<usize>()
    };
    let mut order: Vec<_> = (0..tries.len())
        .map(|i| (weight(tries[i].part), i))
        .collect();
    order.sort_by_key(|&(weight, i)| (std::cmp::Reverse(weight), i));
    type Read = OnceLock<Result<(Vec<u8>, Expected), String>>;
    let key = |part: &Part| (part.source, part.name.clone());
    let read: BTreeMap<_, Read> = tries
        .iter()
        .map(|job| (key(job.part), OnceLock::new()))
        .collect();
    let next = AtomicUsize::new(0);
    let outcomes = Mutex::new(BTreeMap::new());
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| {
                while let Some(&(_, place)) = order.get(next.fetch_add(1, Ordering::Relaxed)) {
                    let Try { part, size, .. } = tries[place];
                    let outcome = match read[&key(part)].get_or_init(|| read_part(part, bodies)) {
                        Ok((bytes, expected)) => run(part, size, bytes, expected),
                        Err(why) => Outcome::Unreadable(why.clone()),
                    };
                    outcomes.lock().unwrap().insert(place, outcome);
                }
            });
        }
    });
    outcomes.into_inner().unwrap()
}

fn main() -> ExitCode {
    let threads = match std::env::var("QUALIFICATION_THREADS") {
        Err(VarError::NotPresent) => {
            Ok(std::thread::available_parallelism().map_or(1, usize::from))
        }
        Err(VarError::NotUnicode(text)) => thread_count(&text.to_string_lossy()),
        Ok(text) => thread_count(&text),
    };
    let threads = match threads {
        Ok(threads) => threads,
        Err(why) => {
            println!("{why}");
            return ExitCode::FAILURE;
        }
    };
    let (list, bodies) = read_lists();
    let mut faults = faults_of(&list, &bodies);
    let only: Vec<String> = std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with("--"))
        .collect();
    for name in only
        .iter()
        .filter(|name| !list.parts.iter().any(|part| part.name == **name))
    {
        faults.push(format!("{name} is not on the list"));
    }
    let tries = tries(&list, &only);
    let start = Instant::now();
    let outcomes = run_all(&tries, &bodies, threads);
    let seconds = start.elapsed().as_secs_f64();
    faults.extend(judge(&tries, &outcomes));

    println!("| Part | Size | Nodes | Elements | Lowest quality | Of the corners | Straight edges | Time, s |");
    println!("| --- | --- | --- | --- | --- | --- | --- | --- |");
    let (mut warned, mut off) = (Vec::new(), Vec::new());
    let mut largest: [(f64, String); 6] = Default::default();
    for (place, outcome) in &outcomes {
        let Outcome::Meshed(row) = outcome else {
            continue;
        };
        let Try { part, preset, size } = &tries[*place];
        let name = format!("{} at {size} ({preset})", part.name);
        println!(
            "| {} | {size} | {} | {} | {:.4} | {:.4} | {} | {:.1} |",
            part.name, row.nodes, row.elements, row.quality, row.corners, row.straight, row.seconds
        );
        if row.quality < WARNED_BELOW {
            warned.push(format!("{name}: {:.4}", row.quality));
        }
        if !row.off.is_empty() {
            off.push(format!("{name}: {}", row.off.join(", ")));
        }
        let Furthest {
            area,
            centre,
            off_face,
            area_as_is,
            mean_side,
            longest_side,
        } = row.furthest;
        let values = [area, centre, off_face, area_as_is, mean_side, longest_side];
        for (most, value) in largest.iter_mut().zip(values) {
            if value > most.0 {
                *most = (value, name.clone());
            }
        }
    }
    println!(
        "\n{} of {} tries gave a mesh or a refusal in {seconds:.0} s.",
        outcomes.len(),
        tries.len()
    );
    for part in &list.parts {
        if let Some(why) = &part.excluded {
            println!("Excluded: {}, because {why}", part.name);
        }
        if let Some(open) = &part.not_meshed_yet {
            let sizes: Vec<&str> = open.sizes.iter().map(|size| &**size).collect();
            println!(
                "Not meshed yet: {} ({}), because {}",
                part.name,
                sizes.join(", "),
                open.cause
            );
        }
    }
    if !warned.is_empty() {
        println!(
            "The app would warn of these, below {WARNED_BELOW}:\n  {}",
            warned.join("\n  ")
        );
    }
    if !off.is_empty() {
        println!(
            "Faces that straight edges make larger or smaller:\n  {}",
            off.join("\n  ")
        );
    }
    println!("The largest errors of a face, as a part of the limit:");
    let what = [
        "area",
        "centre",
        "triangle off its face",
        "area with straight edges",
        "mean side with a size on the face",
        "longest side with a size on the face",
    ];
    for (what, (value, name)) in what.iter().zip(&largest) {
        println!("  {what}: {value:.3}, {name}");
    }
    if faults.is_empty() {
        println!("The list passes.");
        return ExitCode::SUCCESS;
    }
    println!("{} faults:\n  {}", faults.len(), faults.join("\n  "));
    ExitCode::FAILURE
}
