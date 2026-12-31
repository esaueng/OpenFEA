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

#![allow(clippy::unwrap_used, clippy::expect_used)]

use openfea_cad::mesh::{mesh_arena, mesh_step, BodyMesh};
use openfea_cad::{read_step, Fineness, Limits};
use openfea_mesher::MeshOptions;
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

/// The app refuses a mesh with an element below this (`meshQualityGate.ts`) ...
const REFUSED_BELOW: f64 = 0.05;
/// ... and warns below this.
const WARNED_BELOW: f64 = 0.2;
/// The most nodes the app takes for any part. For most parts it takes fewer.
const MOST_NODES: usize = 166_666;

/// What a part can stand for. The list has to have a part that is meshed for
/// every one.
const KINDS: [&str; 18] = [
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
];

/// Furthest a volume may be off, as a part of it. The mesher has the same limit.
const VOLUME: f64 = 0.01;
/// The same for the area of a face, and how far its centre may be off, as a part
/// of the root of its area. That is without what edges that had to stay straight
/// cut off or add, which is worked out from what the mesher says of them.
const AREA: f64 = 0.005;
const CENTRE: f64 = 0.01;
/// No face may be further off than this, whatever the mesher says.
const MOST_AREA: f64 = 0.15;
/// Faces further off than this are shown.
const SHOWN_AREA: f64 = 0.02;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct List {
    #[allow(dead_code)]
    about: Vec<String>,
    parts: Vec<Part>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Part {
    name: String,
    source: Source,
    stands_for: Vec<String>,
    /// Element sizes, in the unit of the part.
    sizes: BTreeMap<String, f64>,
    max_nodes: usize,
    /// Volumes of the closed voids inside.
    #[serde(default)]
    voids: Vec<f64>,
    /// Set for a part that should be meshed and is not. The check fails once it is.
    not_meshed_yet: Option<Open>,
    /// Why no mesher can be expected to mesh the part. It is not tried.
    excluded: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Open {
    /// A piece of the text of the refusal, without what changes with the size.
    refusal: String,
    cause: String,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Source {
    #[serde(rename = "OpenFEA fixture")]
    Fixture,
    #[serde(rename = "OpenZCAD")]
    OpenZcad,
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
    fn bytes(&self) -> std::io::Result<Vec<u8>> {
        let file = format!("{}{}", self.name, self.source.ending());
        std::fs::read(self.source.folder().join(file))
    }
}

/// `bodies.json`.
#[derive(Deserialize)]
struct Body {
    name: String,
    volume: f64,
    faces: Vec<Face>,
}

#[derive(Deserialize, Clone, Copy)]
struct Face {
    area: f64,
    center: [f64; 3],
}

/// What the mesh of a part has to come out as.
struct Expected {
    volume: f64,
    faces: Vec<Face>,
}

/// What is wrong with the list itself.
fn faults_of(list: &List, bodies: &[Body]) -> Vec<String> {
    let mut faults = Vec::new();
    let mut listed = BTreeSet::new();
    let mut covered = BTreeSet::new();
    for part in &list.parts {
        let name = &part.name;
        if !listed.insert((part.source, name.clone())) {
            faults.push(format!("{name} is on the list twice"));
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
        if part.source == Source::OpenZcad && !bodies.iter().any(|body| body.name == *name) {
            faults.push(format!("{name} is not in bodies.json"));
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
    /// A piece of a surface at `at` whose normal, as long as its area, is `normal`.
    fn add(&mut self, at: [f64; 3], normal: [f64; 3]) {
        let area = length(normal);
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

/// Of a boundary triangle with six nodes, as it is curved.
fn add_curved(sum: &mut Sum, p: [[f64; 3]; 6]) {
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
            let normal = cross(mixed(along_y), mixed(along_z));
            sum.add(mixed(values), normal.map(|c| 0.5 * weight * c));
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

/// What the STEP reader says of a part.
fn read(bytes: &[u8]) -> Result<Expected, String> {
    let fineness = Fineness {
        chord_ratio: 1e-5,
        angle: 0.04,
    };
    let limits = Limits {
        bodies: 1,
        faces: 10_000,
        vertices: 10_000_000,
        triangles: 10_000_000,
    };
    let bodies = read_step(bytes, fineness, limits).map_err(|refusal| refusal.message)?;
    let [body] = &bodies[..] else {
        return Err(format!("the reader finds {} bodies", bodies.len()));
    };
    let mut volume = 0.0;
    let faces = body.face_offsets.windows(2).map(|face| {
        let mut sum = Sum::default();
        for triangle in body.indices[face[0] as usize..face[1] as usize].chunks_exact(3) {
            let [a, b, c] = [0, 1, 2].map(|k| {
                let at = 3 * triangle[k] as usize;
                [0, 1, 2].map(|i| f64::from(body.positions[at + i]))
            });
            let centre = [0, 1, 2].map(|i| (a[i] + b[i] + c[i]) / 3.0);
            sum.add(centre, cross(sub(b, a), sub(c, a)).map(|x| x / 2.0));
        }
        volume += sum.volume;
        Face {
            area: sum.area,
            center: sum.centre(),
        }
    });
    Ok(Expected {
        faces: faces.collect(),
        volume,
    })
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
        add_curved(sum.or_default(), nodes);
    }
    let mut volumes: Vec<f64> = sums.values().map(|sum| sum.volume).collect();
    volumes.sort_by(|a, b| b.total_cmp(a));
    volumes
}

struct Row {
    nodes: usize,
    elements: usize,
    quality: f64,
    /// The lowest of the elements with straight edges between their corners.
    corners: f64,
    straight: usize,
    seconds: f64,
    /// Faces that are not as large as they should be.
    off: Vec<String>,
    faults: Vec<String>,
}

fn is_near(value: f64, expected: f64, by: f64) -> bool {
    (value - expected).abs() <= by * expected.abs()
}

/// Mesh a part at one size through the call that the app would use.
fn run(part: &Part, size: f64, bytes: &[u8], expected: &Expected) -> Row {
    let options = MeshOptions {
        max_nodes: Some(part.max_nodes),
        ..MeshOptions::new(size)
    };
    let start = Instant::now();
    let made = match part.source {
        Source::Fixture => mesh_step(bytes, &options),
        Source::OpenZcad => mesh_arena(bytes, &options),
    };
    let seconds = start.elapsed().as_secs_f64();
    let made = match made {
        Ok(made) => made,
        Err(refusal) => {
            return Row {
                nodes: 0,
                elements: 0,
                quality: 0.0,
                corners: 0.0,
                straight: 0,
                seconds,
                off: Vec::new(),
                faults: vec![format!("no mesh: {} ({})", refusal.message, refusal.code)],
            }
        }
    };
    let mesh = &made.mesh;
    let at = |v: u32| mesh.positions[v as usize].0;
    let mut faults = Vec::new();

    let nodes = mesh.positions.len();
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
    // Not `<`, so that what is not a number is a fault too.
    if !(quality >= REFUSED_BELOW) {
        faults.push(format!("lowest quality {quality:.4}, the app refuses it"));
    }

    let mut sums = vec![Sum::default(); expected.faces.len()];
    let mut strays = BTreeSet::new();
    for (triangle, &face) in mesh.triangles.iter().zip(&mesh.tags) {
        match sums.get_mut(face as usize) {
            Some(sum) => add_curved(sum, triangle.map(at)),
            None => _ = strays.insert(face),
        }
    }
    for face in strays {
        faults.push(format!("the part has no face {face}"));
    }
    // Between a straight edge and its arc is an area of two thirds of its length
    // times its height. Each of the two triangles beside it can be larger or
    // smaller by that, also where both are on one face.
    let mut missed = vec![(0.0, 0.0); expected.faces.len()];
    for edge in &mesh.straightened {
        let area = edge.by * edge.length * 2.0 / 3.0;
        for face in edge.faces.map(|face| face as usize) {
            if let (Some(missed), Some(whole)) = (missed.get_mut(face), expected.faces.get(face)) {
                missed.0 += area;
                missed.1 += area * length(sub(edge.at.0, whole.center));
            }
        }
    }
    let mut off = Vec::new();
    for (number, ((sum, face), missed)) in sums.iter().zip(&expected.faces).zip(missed).enumerate()
    {
        if sum.area == 0.0 {
            faults.push(format!("face {number} has no triangles"));
            continue;
        }
        let by = sum.area / face.area - 1.0;
        if !(by.abs() <= (AREA + missed.0 / face.area).min(MOST_AREA)) {
            faults.push(format!(
                "face {number} has area {}, not {}",
                sum.area, face.area
            ));
        } else if by.abs() > SHOWN_AREA {
            off.push(format!("face {number} by {:.1}%", 100.0 * by));
        }
        let (is, should) = (sum.centre(), face.center);
        if !(length(sub(is, should)) <= CENTRE * face.area.sqrt() + missed.1 / face.area) {
            faults.push(format!("face {number} is around {is:?}, not {should:?}"));
        }
    }

    let filled: f64 = mesh
        .tets
        .iter()
        .map(|tet| openfea_mesher::quadratic::volume(&tet.map(|v| mesh.positions[v as usize])))
        .sum();
    if !is_near(filled, expected.volume, VOLUME) {
        faults.push(format!("the volume is {filled}, not {}", expected.volume));
    }
    let shells = shells(&made);
    let corners = mesh.tets.iter().map(|tet| {
        let [a, b, c, d, ..] = tet.map(|v| mesh.positions[v as usize]);
        openfea_mesher::sicn([a, b, c, d])
    });
    let mut voids = part.voids.clone();
    voids.sort_by(f64::total_cmp);
    let outside = expected.volume + voids.iter().sum::<f64>();
    let wanted: Vec<f64> = std::iter::once(outside)
        .chain(voids.iter().map(|v| -v))
        .collect();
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
        seconds,
        off,
        faults,
    }
}

fn main() -> ExitCode {
    let folder = Source::OpenZcad.folder();
    let text = |path: PathBuf| std::fs::read_to_string(path).expect("a file of the list");
    let list: List = serde_json::from_str(&text(folder.join("../list.json"))).expect("the list");
    let bodies: Vec<Body> =
        serde_json::from_str(&text(folder.join("bodies.json"))).expect("bodies");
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
    let mut work: Vec<(usize, &Part, &String, f64, Vec<u8>)> = Vec::new();
    for part in list.parts.iter().filter(|part| part.excluded.is_none()) {
        if !only.is_empty() && !only.contains(&part.name) {
            continue;
        }
        // One that is missing is a fault already.
        let Ok(bytes) = part.bytes() else { continue };
        for (preset, &size) in &part.sizes {
            work.push((work.len(), part, preset, size, bytes.clone()));
        }
    }
    // The largest files take longest, so they go first.
    work.sort_by_key(|job| std::cmp::Reverse(job.4.len()));
    let threads = std::env::var("QUALIFICATION_THREADS")
        .ok()
        .and_then(|n| n.parse().ok());
    let threads =
        threads.unwrap_or_else(|| std::thread::available_parallelism().map_or(1, usize::from));
    let next = AtomicUsize::new(0);
    let rows = Mutex::new(BTreeMap::new());
    let start = Instant::now();
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| {
                while let Some((place, part, preset, size, bytes)) =
                    work.get(next.fetch_add(1, Ordering::Relaxed))
                {
                    let expected = match part.source {
                        Source::Fixture => read(bytes),
                        Source::OpenZcad => bodies
                            .iter()
                            .find(|body| body.name == part.name)
                            .map(|body| Expected {
                                volume: body.volume,
                                faces: body.faces.clone(),
                            })
                            .ok_or_else(|| "it is not in bodies.json".to_owned()),
                    };
                    let row = expected.map(|expected| run(part, *size, bytes, &expected));
                    rows.lock()
                        .unwrap()
                        .insert(*place, (part, preset, *size, row));
                }
            });
        }
    });

    println!("| Part | Size | Nodes | Elements | Lowest quality | Of the corners | Straight edges | Time, s |");
    println!("| --- | --- | --- | --- | --- | --- | --- | --- |");
    let rows = rows.into_inner().unwrap();
    let count = rows.len();
    let (mut warned, mut off) = (Vec::new(), Vec::new());
    let mut still_open = BTreeSet::new();
    for (part, preset, size, row) in rows.into_values() {
        let name = format!("{} at {size} ({preset})", part.name);
        let row = match row {
            Err(why) => {
                faults.push(format!("{name}: {why}"));
                continue;
            }
            Ok(row) => row,
        };
        if row.nodes > 0 {
            println!(
                "| {} | {size} | {} | {} | {:.4} | {:.4} | {} | {:.1} |",
                part.name,
                row.nodes,
                row.elements,
                row.quality,
                row.corners,
                row.straight,
                row.seconds
            );
        }
        if let Some(open) = part
            .not_meshed_yet
            .as_ref()
            .filter(|_| !row.faults.is_empty())
        {
            still_open.insert(&part.name);
            if row.faults.iter().all(|fault| fault.contains(&open.refusal)) {
                continue;
            }
        }
        faults.extend(row.faults.iter().map(|fault| format!("{name}: {fault}")));
        if row.nodes > 0 && row.quality < WARNED_BELOW {
            warned.push(format!("{name}: {:.4}", row.quality));
        }
        if !row.off.is_empty() {
            off.push(format!("{name}: {}", row.off.join(", ")));
        }
    }
    println!("\n{count} tries in {:.0} s.", start.elapsed().as_secs_f64());
    for part in &list.parts {
        if let Some(why) = &part.excluded {
            println!("Excluded: {}, because {why}", part.name);
        }
        let Some(open) = &part.not_meshed_yet else {
            continue;
        };
        if still_open.contains(&part.name) {
            println!("Not meshed yet: {}, because {}", part.name, open.cause);
        } else if only.is_empty() || only.contains(&part.name) {
            faults.push(format!(
                "{} is meshed now, so take \"notMeshedYet\" off the list",
                part.name
            ));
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
    if faults.is_empty() {
        println!("The list passes.");
        return ExitCode::SUCCESS;
    }
    println!("{} faults:\n  {}", faults.len(), faults.join("\n  "));
    ExitCode::FAILURE
}
