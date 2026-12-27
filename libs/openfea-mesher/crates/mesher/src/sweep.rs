//! The mesh of the part from that of the shorter one ([`crate::shorter`]).
//!
//! The pieces go back to where they belong and are filled with tetrahedra.
//! Between two of them the flat section is filled with triangles
//! ([`crate::section`]), and each of these is drawn out into prisms, one per
//! layer, of three tetrahedra each. A side between two prisms is divided the same
//! way for both, and the other way in the next layer, so that the mesh as a whole
//! does not lean.
//!
//! How high the layers are follows from the nodes allowed. A section of `v`
//! nodes and `e` sides that is drawn out in `n` layers adds `(2 n - 1)(v + e)`
//! nodes with ten-node elements, so that is known before any layer is made.

use std::collections::BTreeMap;
use std::sync::Arc;

use openfea_tetra::math::{HashMap, HashSet, Point3, Vec3, orient2d};
use openfea_tetra::{TetraOptions, TetraReport, TriangleSurface, summarize, tetrahedralize};
use smallvec::SmallVec;

use crate::demand::ease;
use crate::prepare::Prepared;
use crate::section::{Flat, Section, fill};
use crate::shorter::{Joint, Line, Shorter};
use crate::straight::across;
use crate::stretch::{LARGEST, Stretching, layers};
use crate::surface::{CurveNodes, SurfaceMesh, SurfaceReport};
use crate::volume::{SolidMesh, most_tets, sicn};
use crate::work::{Side, Sides};
use crate::{MeshError, MeshOptions, SurfaceDefect};

/// Part of the node limit that is used as long as the elements do not have to
/// be longer than [`EASY`]. The rest is for smaller ones where curved elements
/// would fold.
const ROOMY: f64 = 0.6;
/// The same for still longer ones.
const FULL: f64 = 0.9;
/// Up to here longer elements change results by less than they are off anyway.
const EASY: f64 = 4.0;
/// Lengths tried between one and [`LARGEST`].
const LENGTHS: i32 = 48;
/// Longer elements may not have a lower SICN than this, measured on their
/// corners. The app refuses a mesh below 0.05, but measures curved elements,
/// for which it can be lower.
const FLAT: f64 = 0.08;
/// The same if the limit can not be kept otherwise.
const FLATTEST: f64 = 0.06;
/// Distance between the nodes inside a section, as a part of the size wanted
/// there: the usual one, and that with the fewest nodes, if the limit needs it.
/// Round a small radius the size is only as small for the curve.
const APART: [f64; 2] = [0.55, 1.0];

/// A mesh, or how many nodes it needs at least if those are too many.
pub enum Made<'a> {
    /// The checked mesh.
    Mesh(Box<SolidMesh<'a>>),
    /// With the longest elements.
    TooMany {
        /// Those of the ten-node mesh.
        nodes: usize,
        /// Those on the surface of what is left between the longer elements.
        ends: usize,
    },
}

/// A section with its place on both sides of what was taken out.
struct Sweep {
    joint: Joint,
    section: Section,
    leaning: Leaning,
    /// The nodes on the boundary come first; this many.
    outer: usize,
    /// The nodes of the whole part at the section of the first region, and of
    /// the second.
    ends: [Vec<u32>; 2],
    /// The sides of the boundary, with the part to the left seen against the
    /// direction, and the face there.
    sides: Vec<([u32; 2], u32)>,
    /// Direction from the first region to the second.
    way: Vec3,
    length: f64,
    /// Mean length of the sides.
    size: f64,
    /// Sides of the triangles.
    edges: usize,
    /// Largest height of a layer with elements that are not too flat.
    highest: f64,
}

impl Sweep {
    /// Heights of the layers for elements at most `factor` times as long.
    fn layers(&self, factor: f64) -> Vec<f64> {
        let largest = (factor * self.size).min(self.highest);
        layers(self.length, self.size, largest)
    }

    /// Nodes that come in between with ten-node elements.
    fn nodes(&self, factor: f64) -> usize {
        let layers = self.layers(factor).len();
        (2 * layers - 1) * (self.section.places.len() + self.edges)
    }

    /// The lowest SICN of an element with layers this high.
    fn flattest(&self, height: f64) -> f64 {
        let shape = |t: &[u32; 3]| self.leaning.shape(&self.section, *t, height);
        let shapes = self.section.triangles.iter().map(shape);
        shapes.fold(f64::INFINITY, f64::min)
    }
}

/// The way in which the sides between the prisms of a layer are divided: from
/// the first of two corners below to the second one above.
#[derive(Debug, Default)]
struct Leaning(HashSet<(u32, u32)>);

impl Leaning {
    /// The way that makes the best elements.
    ///
    /// In a thin wall most triangles have one long side, and the elements are
    /// best if the way from one end of it to the other leads over the third
    /// corner. All around the middle of the section it does. Where it does not,
    /// single sides are turned.
    fn new(section: &Section, height: f64) -> Self {
        let count = section.places.len() as f64;
        let sum = |k: usize| section.places.iter().map(|p| p[k]).sum::<f64>();
        let middle = [sum(0) / count, sum(1) / count];
        let at = |v: u32| section.places[v as usize];
        let round = |a: u32, b: u32| {
            // The same whichever is named first.
            orient2d(middle, at(a.min(b)), at(a.max(b))) >= 0.0
        };
        let mut around: HashMap<(u32, u32), SmallVec<[usize; 2]>> = HashMap::default();
        let mut leaning = Self::default();
        for (i, t) in section.triangles.iter().enumerate() {
            for k in 0..3 {
                let (a, b) = (t[k].min(t[(k + 1) % 3]), t[k].max(t[(k + 1) % 3]));
                around.entry((a, b)).or_default().push(i);
                let way = if round(a, b) { (a, b) } else { (b, a) };
                leaning.0.insert(way);
            }
        }
        for _ in 0..20 {
            let mut turned = false;
            for t in &section.triangles {
                for k in 0..3 {
                    let (a, b) = (t[k].min(t[(k + 1) % 3]), t[k].max(t[(k + 1) % 3]));
                    let both = &around[&(a, b)];
                    let worst = |leaning: &Self| {
                        let shape =
                            |i: &usize| leaning.shape(section, section.triangles[*i], height);
                        both.iter().map(shape).fold(f64::INFINITY, f64::min)
                    };
                    let before = worst(&leaning);
                    leaning.turn(a, b);
                    if worst(&leaning) > before + 1e-9 {
                        turned = true;
                    } else {
                        leaning.turn(a, b);
                    }
                }
            }
            if !turned {
                break;
            }
        }
        // One round three corners has no first one. The order of the numbers
        // never is.
        if section
            .triangles
            .iter()
            .any(|&t| leaning.first(t).is_none())
        {
            let sides = leaning.0.iter().map(|&(a, b)| (a.min(b), a.max(b)));
            leaning = Self(sides.collect());
        }
        leaning
    }

    fn turn(&mut self, a: u32, b: u32) {
        let (from, to) = if self.0.remove(&(a, b)) {
            (b, a)
        } else {
            self.0.remove(&(b, a));
            (a, b)
        };
        self.0.insert((from, to));
    }

    /// Whether the side leads from `a` to `b`.
    fn leads(&self, a: u32, b: u32) -> bool {
        self.0.contains(&(a, b))
    }

    /// The corner from which both sides lead away.
    fn first(&self, t: [u32; 3]) -> Option<usize> {
        (0..3).find(|&k| self.leads(t[k], t[(k + 1) % 3]) && self.leads(t[k], t[(k + 2) % 3]))
    }

    /// The three tetrahedra of the prism over a triangle, as corners of it
    /// below or above. Turned, every side is divided the other way.
    fn prism(&self, t: [u32; 3], turned: bool) -> [[(u32, bool); 4]; 3] {
        // Upside down it is the same prism with every side the other way, and
        // its elements have the wrong sign.
        let first = self.first(t).unwrap_or(0);
        let [a, b, c] = [t[first], t[(first + 1) % 3], t[(first + 2) % 3]];
        let tets = if self.leads(b, c) {
            [
                [(a, false), (b, false), (c, false), (c, true)],
                [(a, false), (b, false), (c, true), (b, true)],
                [(a, false), (a, true), (b, true), (c, true)],
            ]
        } else {
            [
                [(a, false), (b, false), (c, false), (b, true)],
                [(a, false), (c, false), (c, true), (b, true)],
                [(a, false), (a, true), (b, true), (c, true)],
            ]
        };
        if turned {
            tets.map(|tet| {
                let [p, q, r, s] = tet.map(|(v, top)| (v, !top));
                [p, q, s, r]
            })
        } else {
            tets
        }
    }

    /// The lowest SICN in the prism over a triangle, and nothing good if its
    /// sides lead round and round.
    fn shape(&self, section: &Section, t: [u32; 3], height: f64) -> f64 {
        if self.first(t).is_none() {
            return -1.0;
        }
        let at = |(v, top): (u32, bool)| {
            let [x, y] = section.places[v as usize];
            Point3::new(x, y, if top { height } else { 0.0 })
        };
        let shapes = self.prism(t, false).map(|tet| sicn(tet.map(at)));
        shapes.into_iter().fold(f64::INFINITY, f64::min)
    }
}

/// The nodes of the pieces, back on the whole part.
struct Pieces {
    /// The number of each node of the shorter part in each region it is in.
    number: HashMap<(u32, u32), u32>,
    positions: Vec<Point3>,
    sides: Vec<Sides>,
    triangles: Vec<[u32; 3]>,
    /// By face of the whole part.
    tags: Vec<u32>,
}

fn pieces(part: &Shorter<'_>, short: &SurfaceMesh<'_>) -> Pieces {
    let mut out = Pieces {
        number: HashMap::default(),
        positions: Vec::new(),
        sides: Vec::new(),
        triangles: Vec::with_capacity(short.triangles.len()),
        tags: Vec::with_capacity(short.triangles.len()),
    };
    for (t, &tag) in short.triangles.iter().zip(&short.tags) {
        let side = part.sides[tag as usize];
        let moved = part.regions[side.region as usize].moved;
        out.triangles.push(t.map(|v| {
            *out.number.entry((v, side.region)).or_insert_with(|| {
                let mut faces = Sides::new();
                for on in &short.sides[v as usize] {
                    let tag = part.sides[on.tag as usize].face;
                    if faces.iter().all(|s| s.tag != tag) {
                        faces.push(Side { tag, ..*on });
                    }
                }
                out.positions.push(short.positions[v as usize] - moved);
                out.sides.push(faces);
                out.positions.len() as u32 - 1
            })
        }));
        out.tags.push(side.face);
    }
    out
}

/// Fill the sections.
fn sweeps(
    part: &Shorter<'_>,
    short: &SurfaceMesh<'_>,
    pieces: &Pieces,
    apart: f64,
    flat: f64,
) -> Result<Vec<Sweep>, MeshError> {
    let mut beyond: HashMap<(u32, u32), u32> = HashMap::default();
    for (t, tag) in short.triangles.iter().zip(&short.tags) {
        for k in 0..3 {
            beyond.insert((t[k], t[(k + 1) % 3]), part.sides[*tag as usize].region);
        }
    }
    let mut out = Vec::new();
    for joint in &part.joints {
        let length = joint.gap.length();
        let way = joint.gap * (1.0 / length);
        let [right, up] = across(way);
        let mut nodes: Vec<u32> = Vec::new();
        let mut local: HashMap<u32, u32> = HashMap::default();
        let mut sides = Vec::new();
        let mut first = 0;
        for (i, (t, &tag)) in short.triangles.iter().zip(&short.tags).enumerate() {
            let side = part.sides[tag as usize];
            for k in (0..3).filter(|_| side.region == joint.regions[0]) {
                let (a, b) = (t[k], t[(k + 1) % 3]);
                if beyond.get(&(b, a)) == Some(&joint.regions[1]) {
                    first = i as u32;
                    let ends = [b, a].map(|v| {
                        *local.entry(v).or_insert_with(|| {
                            nodes.push(v);
                            nodes.len() as u32 - 1
                        })
                    });
                    sides.push((ends, side.face));
                }
            }
        }
        // Two walls that touch on the section.
        let failed = MeshError::BadSurface(SurfaceDefect::SelfIntersection {
            count: 1,
            first: [first; 2],
        });
        let Some(&origin) = nodes.first() else {
            return Err(failed);
        };
        let origin = short.positions[origin as usize];
        let places: Vec<Flat> = nodes
            .iter()
            .map(|&v| {
                let p = short.positions[v as usize] - origin;
                [right.dot(p), up.dot(p)]
            })
            .collect();
        let round: Vec<[u32; 2]> = sides.iter().map(|s| s.0).collect();
        let size = |p: Flat| short.size.at(origin + right * p[0] + up * p[1]);
        let Some(section) = fill(&places, &round, size, apart) else {
            return Err(failed);
        };
        let whole = |k: usize| {
            let find = |v: &u32| pieces.number.get(&(*v, joint.regions[k])).copied();
            nodes.iter().map(find).collect::<Option<Vec<u32>>>()
        };
        let (Some(low), Some(high)) = (whole(0), whole(1)) else {
            return Err(failed);
        };
        let lengths = round.iter().map(|[a, b]| {
            let [p, q] = [a, b].map(|v| places[*v as usize]);
            (p[0] - q[0]).hypot(p[1] - q[1])
        });
        let mean = lengths.sum::<f64>() / round.len() as f64;
        let mut sweep = Sweep {
            joint: *joint,
            outer: nodes.len(),
            ends: [low, high],
            sides,
            way,
            length,
            size: mean,
            edges: usize::midpoint(3 * section.triangles.len(), round.len()),
            highest: mean,
            leaning: Leaning::new(&section, 0.5 * LARGEST * mean),
            section,
        };
        sweep.highest = (1..=LENGTHS)
            .map(|i| factor(i) * mean)
            .take_while(|&h| sweep.flattest(h) >= flat)
            .fold(mean, f64::max);
        out.push(sweep);
    }
    Ok(out)
}

/// Lengths from one to the largest.
fn factor(i: i32) -> f64 {
    LARGEST.powf(f64::from(i) / f64::from(LENGTHS))
}

/// The shortest layers that leave the mesh within the limit. `fixed` nodes are
/// there whatever they are.
fn plan(sweeps: &[Sweep], fixed: usize, limit: usize) -> Result<f64, usize> {
    let count = |f: f64| fixed + sweeps.iter().map(|s| s.nodes(f)).sum::<usize>();
    let fits = |f: f64, part: f64| count(f) as f64 <= part * limit as f64;
    let all = || (0..=LENGTHS).map(factor);
    all()
        .filter(|&f| f <= EASY)
        .find(|&f| fits(f, ROOMY))
        .or_else(|| all().filter(|&f| f >= EASY).find(|&f| fits(f, FULL)))
        .or_else(|| fits(LARGEST, 1.0).then_some(LARGEST))
        .ok_or_else(|| count(LARGEST))
}

/// Nodes of a ten-node mesh with `tets` elements, `nodes` corners and a
/// boundary of `outer` corners and `triangles`.
const fn ten_nodes(nodes: usize, tets: usize, outer: usize, triangles: usize) -> usize {
    nodes + (4 * (nodes + tets) + 3 * triangles - 2 * outer) / 4
}

/// The mesh of the whole part, from the surface of the shorter one.
///
/// # Errors
/// Refuses a mesh that fails a check, as everywhere.
pub fn whole<'a>(
    prepared: &Prepared<'a>,
    part: &Shorter<'a>,
    short: SurfaceMesh<'_>,
    options: &MeshOptions,
    across: f64,
) -> Result<Made<'a>, MeshError> {
    let limit = options.max_nodes.unwrap_or(usize::MAX);
    let pieces = pieces(part, &short);
    let flat = (FLATTEST - FLAT) * ease(across) + FLAT;
    // Every triangle outside comes with two nodes, and more inside.
    let ends = 2 * short.triangles.len();
    let mut least = usize::MAX;
    let mut found = None;
    for apart in APART {
        let sweeps = sweeps(part, &short, &pieces, apart, flat)?;
        if let Err(count) = plan(&sweeps, ends, limit) {
            least = least.min(count);
            continue;
        }
        let filled = Filled::new(&pieces, &sweeps, &short, options)?;
        match plan(&sweeps, filled.ten_nodes, limit) {
            Ok(factor) => {
                found = Some((sweeps, filled, factor));
                break;
            }
            Err(count) => least = least.min(count),
        }
    }
    let Some((sweeps, filled, factor)) = found else {
        return Ok(Made::TooMany { nodes: least, ends });
    };
    let mut out = Whole::new(&pieces);
    let mut runs = part.map.runs.clone();
    let mut used = 1.0_f64;
    for sweep in &sweeps {
        let heights = sweep.layers(factor);
        let largest = heights.iter().copied().fold(0.0, f64::max);
        let run = &mut runs[sweep.joint.run];
        run.factor = run.factor.max(largest / sweep.size);
        used = used.max(run.factor);
        out.draw(prepared, sweep, &heights);
    }
    let curves = out.curves(prepared, part, &short, &pieces)?;
    let SolidParts {
        surface,
        positions,
        tets,
    } = out.assemble(
        prepared,
        part,
        short,
        curves,
        &filled,
        pieces.positions.len(),
    );
    let surface = surface.with_middles()?;
    let volume = surface.report.flat_volume;
    let mut fill = filled.report;
    fill.surface_volume = volume;
    fill.volume = volume;
    fill.inside_points = positions.len() - surface.positions.len();
    let shape = |t: &[u32; 4]| sicn(t.map(|v| positions[v as usize]));
    fill.quality = summarize(tets.iter().map(shape).collect());
    let mesh = SolidMesh {
        surface,
        positions,
        tets,
        fill,
        coarsened: None,
        stretched: Some(Stretching {
            factor: used,
            across,
            runs,
            needed_nodes: None,
            max_nodes: limit,
        }),
    };
    Ok(Made::Mesh(Box::new(mesh.checked()?)))
}

/// The pieces filled with tetrahedra.
struct Filled {
    /// Of the pieces, then inside the sections, then inside the pieces.
    positions: Vec<Point3>,
    tets: Vec<[u32; 4]>,
    /// The nodes inside each section, on both sides of it.
    inside: Vec<[Vec<u32>; 2]>,
    report: TetraReport,
    /// Nodes with ten-node elements.
    ten_nodes: usize,
}

impl Filled {
    fn new(
        pieces: &Pieces,
        sweeps: &[Sweep],
        short: &SurfaceMesh<'_>,
        options: &MeshOptions,
    ) -> Result<Self, MeshError> {
        let mut input = TriangleSurface {
            positions: pieces.positions.clone(),
            triangles: pieces.triangles.clone(),
            tags: pieces.tags.clone(),
        };
        let mut inside = Vec::new();
        for sweep in sweeps {
            let [right, up] = across(sweep.way);
            let places = &sweep.section.places;
            let both = [0, 1].map(|end| {
                let origin = pieces.positions[sweep.ends[end][0] as usize];
                let first = input.positions.len() as u32;
                let new = places[sweep.outer..].iter();
                let new = new.map(|p| origin + right * p[0] + up * p[1]);
                input.positions.extend(new);
                let new: Vec<u32> = (first..input.positions.len() as u32).collect();
                let at = |v: u32| {
                    let v = v as usize;
                    let outer = sweep.ends[end].get(v).copied();
                    outer.unwrap_or_else(|| new[v - sweep.outer])
                };
                for &[a, b, c] in &sweep.section.triangles {
                    let t = if end == 0 { [a, b, c] } else { [a, c, b] };
                    input.triangles.push(t.map(at));
                    input.tags.push(u32::MAX);
                }
                new
            });
            inside.push(both);
        }
        let (outer, triangles) = (input.positions.len(), input.triangles.len());
        let wanted = TetraOptions {
            target_size: Some(short.size.max_size()),
            grading: options.growth.min(1.0),
            max_tets: most_tets(options),
            ..TetraOptions::default()
        };
        let made = tetrahedralize(&input, &wanted)?;
        Ok(Self {
            ten_nodes: ten_nodes(made.positions.len(), made.tets.len(), outer, triangles),
            positions: made.positions,
            tets: made.tets,
            inside,
            report: made.report,
        })
    }
}

/// The parts of a [`SolidMesh`] before its checks.
struct SolidParts<'a> {
    surface: SurfaceMesh<'a>,
    positions: Vec<Point3>,
    tets: Vec<[u32; 4]>,
}

/// A node of the whole mesh while it is made: on its boundary, inside it, or
/// one of the pieces, whose number is not known yet.
#[derive(Debug, Clone, Copy)]
enum Node {
    Outer(u32),
    Inner(u32),
    /// The number of a section, the end and the node inside it.
    Section(usize, usize, usize),
}

/// The nodes between two on the boundary of a section, one at each end of it.
struct Column {
    ends: [u32; 2],
    /// With the part of the way there.
    nodes: Vec<(f64, u32)>,
}

/// The mesh of the whole part.
struct Whole {
    /// Nodes on the boundary.
    positions: Vec<Point3>,
    sides: Vec<Sides>,
    triangles: Vec<[u32; 3]>,
    tags: Vec<u32>,
    /// Nodes inside that come with the layers.
    inner: Vec<Point3>,
    tets: Vec<[Node; 4]>,
    columns: Vec<Column>,
    /// Sections drawn out so far.
    drawn: usize,
}

impl Whole {
    fn new(pieces: &Pieces) -> Self {
        Self {
            positions: pieces.positions.clone(),
            sides: pieces.sides.clone(),
            triangles: pieces.triangles.clone(),
            tags: pieces.tags.clone(),
            inner: Vec::new(),
            tets: Vec::new(),
            columns: Vec::new(),
            drawn: 0,
        }
    }

    /// Draw a section out in layers of these heights.
    fn draw(&mut self, prepared: &Prepared<'_>, sweep: &Sweep, heights: &[f64]) {
        let number = self.drawn;
        self.drawn += 1;
        let count = sweep.section.places.len();
        let end = |end: usize| -> Vec<Node> {
            (0..count)
                .map(|v| {
                    let outer = sweep.ends[end].get(v).copied();
                    outer.map_or_else(|| Node::Section(number, end, v - sweep.outer), Node::Outer)
                })
                .collect()
        };
        let mut columns: Vec<Column> = (0..sweep.outer)
            .map(|v| Column {
                ends: [0, 1].map(|end| sweep.ends[end][v]),
                nodes: Vec::with_capacity(heights.len()),
            })
            .collect();
        let [right, up] = across(sweep.way);
        let origin = self.positions[sweep.ends[0][0] as usize];
        let mut below = end(0);
        let mut at = 0.0;
        for (layer, height) in heights.iter().enumerate() {
            at += height;
            let above = if layer + 1 == heights.len() {
                end(1)
            } else {
                let f = at / sweep.length;
                (0..count)
                    .map(|v| {
                        if v >= sweep.outer {
                            let [x, y] = sweep.section.places[v];
                            self.inner
                                .push(origin + right * x + up * y + sweep.way * at);
                            return Node::Inner(self.inner.len() as u32 - 1);
                        }
                        let ends = columns[v].ends.map(|v| self.positions[v as usize]);
                        // The faces are straight here, and so is the way from
                        // one place on them to the other.
                        let p = ends[0] + (ends[1] - ends[0]) * f;
                        let mut sides = self.sides[columns[v].ends[0] as usize].clone();
                        for side in &mut sides {
                            let face = &prepared.faces[side.tag as usize];
                            if let Some(foot) = face.project(p, Some(side.uv)) {
                                (side.uv, side.normal) = (foot.uv, foot.normal);
                            }
                        }
                        self.positions.push(p);
                        self.sides.push(sides);
                        let node = self.positions.len() as u32 - 1;
                        columns[v].nodes.push((f, node));
                        Node::Outer(node)
                    })
                    .collect()
            };
            let turned = layer % 2 == 1;
            let node = |(v, top): (u32, bool)| {
                if top {
                    above[v as usize]
                } else {
                    below[v as usize]
                }
            };
            for t in &sweep.section.triangles {
                self.tets
                    .extend(sweep.leaning.prism(*t, turned).map(|tet| tet.map(node)));
            }
            let outer = |corner| match node(corner) {
                Node::Outer(v) => v,
                Node::Inner(_) | Node::Section(..) => u32::MAX,
            };
            for &([a, b], face) in &sweep.sides {
                let sides = if sweep.leaning.leads(a, b) == turned {
                    [
                        [(a, false), (b, false), (a, true)],
                        [(b, false), (b, true), (a, true)],
                    ]
                } else {
                    [
                        [(a, false), (b, false), (b, true)],
                        [(a, false), (b, true), (a, true)],
                    ]
                };
                self.triangles.extend(sides.map(|t| t.map(outer)));
                self.tags.extend([face; 2]);
            }
            below = above;
        }
        self.columns.extend(columns);
    }

    /// The nodes along the edges of the part, from those along the edges of the
    /// shorter one and between them.
    fn curves<'a>(
        &self,
        prepared: &Prepared<'a>,
        part: &Shorter<'_>,
        short: &SurfaceMesh<'_>,
        pieces: &Pieces,
    ) -> Result<Vec<CurveNodes<'a>>, MeshError> {
        /// An edge of the part and a piece of it between corners.
        type Run = (u32, usize);
        struct Along {
            faces: [u32; 2],
            nodes: Vec<(f64, u32)>,
        }
        let mut all: BTreeMap<Run, Along> = BTreeMap::new();
        // Where edges start and end at a section, by node.
        let mut starts: HashMap<u32, Vec<(Run, f64)>> = HashMap::default();
        for curve in &short.curves {
            let Line::Piece { edge, .. } = part.lines[curve.edge as usize] else {
                continue;
            };
            let [first, second] = curve.faces.map(|f| part.sides[f as usize]);
            let lengths: Vec<f64> = curve.s.iter().map(|&s| curve.carrier.param_at(s)).collect();
            let middle = curve.carrier.param_at(0.5 * curve.carrier.length());
            let of = prepared.pieces(edge);
            let holds = |range: [f64; 2]| {
                middle >= range[0].min(range[1]) && middle <= range[0].max(range[1])
            };
            let Some(piece) = of.iter().position(|p| holds(p.range())) else {
                return Err(MeshError::UnusableEdge { edge });
            };
            let faces = [first.face, second.face];
            let along = all.entry((edge, piece)).or_insert_with(|| Along {
                faces: [faces[0].min(faces[1]), faces[0].max(faces[1])],
                nodes: Vec::new(),
            });
            let last = curve.nodes.len() - 1;
            for (i, (v, t)) in curve.nodes.iter().zip(lengths).enumerate() {
                let Some(&node) = pieces.number.get(&(*v, first.region)) else {
                    return Err(MeshError::UnusableEdge { edge });
                };
                let s = of[piece].length_at(t);
                along.nodes.push((s, node));
                if i == 0 || i == last {
                    starts.entry(node).or_default().push(((edge, piece), s));
                }
            }
        }
        for column in &self.columns {
            let [Some(from), Some(to)] = column.ends.map(|v| starts.get(&v)) else {
                continue;
            };
            for (key, s) in from {
                let end = to.iter().find(|(other, _)| other == key);
                if let (Some((_, t)), Some(along)) = (end, all.get_mut(key)) {
                    let new = column.nodes.iter();
                    along
                        .nodes
                        .extend(new.map(|&(f, node)| ((t - s) * f + s, node)));
                }
            }
        }
        Ok(all
            .into_iter()
            .map(|((edge, piece), mut along)| {
                along.nodes.sort_by(|a, b| a.0.total_cmp(&b.0));
                along.nodes.dedup_by_key(|n| n.1);
                CurveNodes {
                    edge,
                    carrier: prepared.pieces(edge)[piece].clone(),
                    faces: along.faces,
                    nodes: along.nodes.iter().map(|n| n.1).collect(),
                    s: along.nodes.iter().map(|n| n.0).collect(),
                }
            })
            .collect())
    }
    /// The numbers of all nodes, and the triangles face by face.
    fn assemble<'a>(
        self,
        prepared: &Prepared<'a>,
        part: &Shorter<'_>,
        short: SurfaceMesh<'_>,
        curves: Vec<CurveNodes<'a>>,
        filled: &Filled,
        first: usize,
    ) -> SolidParts<'a> {
        let outer = self.positions.len();
        let place = |v: u32| {
            let v = v as usize;
            (if v < first { v } else { v - first + outer }) as u32
        };
        let behind = (outer + filled.positions.len() - first) as u32;
        let number = |node: Node| match node {
            Node::Outer(v) => v,
            Node::Inner(v) => behind + v,
            Node::Section(section, end, v) => place(filled.inside[section][end][v]),
        };
        let mut positions = self.positions.clone();
        positions.extend(&filled.positions[first..]);
        positions.extend(self.inner);
        let mut tets: Vec<[u32; 4]> = filled.tets.iter().map(|t| t.map(place)).collect();
        tets.extend(self.tets.iter().map(|t| t.map(number)));
        let mut order: Vec<u32> = (0..self.triangles.len() as u32).collect();
        order.sort_by_key(|&t| self.tags[t as usize]);
        let surface = SurfaceMesh {
            carriers: prepared.faces.clone(),
            positions: self.positions,
            sides: self.sides,
            triangles: order.iter().map(|&t| self.triangles[t as usize]).collect(),
            tags: order.iter().map(|&t| self.tags[t as usize]).collect(),
            curves,
            middles: HashMap::default(),
            size: short.size.along(Arc::clone(&part.map)),
            report: SurfaceReport {
                exact_volume: short.report.exact_volume,
                ..SurfaceReport::default()
            },
        };
        SolidParts {
            surface,
            positions,
            tets,
        }
    }
}

#[cfg(test)]
mod tests {
    use openfea_tetra::math::orient3d;

    use super::*;

    #[test]
    fn a_prism_is_filled_whichever_way_its_sides_lead() {
        let places = vec![[0.0, 0.0], [1.0, 0.1], [0.3, 0.8]];
        let t = [0, 1, 2];
        let section = Section {
            places: places.clone(),
            triangles: vec![t],
        };
        let mut found = 0;
        for ways in 0..8 {
            let way = |k: u32| {
                let ends = (k, (k + 1) % 3);
                if ways >> k & 1 == 0 {
                    ends
                } else {
                    (ends.1, ends.0)
                }
            };
            let leaning = Leaning((0..3).map(way).collect());
            if leaning.first(t).is_none() {
                continue;
            }
            found += 1;
            for turned in [false, true] {
                let prism = leaning.prism(t, turned);
                let volume = |tet: &[(u32, bool); 4]| {
                    let [a, b, c, d] = tet.map(|(v, top)| {
                        let [x, y] = places[v as usize];
                        Point3::new(x, y, if top { 2.0 } else { 0.0 })
                    });
                    assert!(orient3d(a, b, c, d) > 0.0);
                    (b - a).cross(c - a).dot(d - a) / 6.0
                };
                // Half of 1.0 x 0.8 - 0.3 x 0.1, times the height.
                assert!((prism.iter().map(volume).sum::<f64>() - 0.77).abs() < 1e-12);
                for tet in prism {
                    for (v, _) in tet.iter().filter(|c| !c.1) {
                        for (w, _) in tet.iter().filter(|c| c.1 && c.0 != *v) {
                            assert_ne!(leaning.leads(*v, *w), turned);
                        }
                    }
                }
            }
        }
        assert_eq!(found, 6);
        assert!(Leaning::new(&section, 5.0).first(t).is_some());
    }
}
