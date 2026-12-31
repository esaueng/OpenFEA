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

use std::cell::OnceCell;
use std::collections::BTreeMap;
use std::sync::Arc;

use openfea_tetra::math::{HashMap, HashSet, Point3, Vec3};
use openfea_tetra::{TetraOptions, TetraReport, TriangleSurface, summarize};

use crate::bend;
use crate::demand::ease;
use crate::elements::{Layer, Sheet};
use crate::layer::{Corner, Leaning};
use crate::local::Local;
use crate::prepare::Prepared;
use crate::section::{Flat, Section, Wall, fill, folded};
use crate::shorter::{Joint, Line, Shorter};
use crate::straight::across;
use crate::stretch::{LARGEST, Longer, Stretching, layers};
use crate::surface::{CurveNodes, SurfaceMesh, SurfaceReport};
use crate::twist;
use crate::volume::{self, SolidMesh, most_tets, sicn};
use crate::work::{Side, Sides};
use crate::{MeshError, MeshOptions, SurfaceDefect};

/// Part of the node limit that is used as long as the elements do not have to
/// be longer than [`EASY`]. The rest is for smaller ones where curved elements
/// would fold.
const ROOMY: f64 = 0.6;
/// The same for still longer ones.
const FULL: f64 = 0.9;
/// The same where the stiffness in twist needs all it can get.
const TRUEST: f64 = 0.97;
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

/// How much better the shape of an element in a divided layer has to be than the
/// lowest allowed, because those beside it are divided otherwise.
const SURE: f64 = 1.2;
/// Numbers of elements along a layer that are tried where the outline of a
/// section is round.
const DIVIDED: [u32; 6] = [1, 2, 3, 4, 6, 8];
/// How much stiffer in twist than its section a piece may be before they are
/// tried, and how much with them if the nodes allow it.
pub const TWISTED: f64 = 0.03;
pub const TRUE: f64 = 0.02;

/// A section with less than this part of its second moment of area as torsion
/// constant is open. A flat hollow one of 100 x 20 mm has a fifth.
const OPEN: f64 = 0.1;

/// Into how many elements a layer is divided.
#[derive(Clone, Copy)]
struct Number {
    /// Where the outline is round.
    round: u32,
    /// Whether it is divided at small triangles as well, whose elements are too
    /// flat otherwise. That takes nodes from the round ones, so it comes last.
    slim: bool,
}

impl Number {
    const ONE: Self = Self {
        round: 1,
        slim: false,
    };
}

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
    edges: Vec<[u32; 2]>,
    /// Middles of the sides of the boundary that are curved.
    middles: HashMap<[u32; 2], Flat>,
    /// How far each node is from a curved side at most, by the largest distance
    /// between such a side and its chord in a triangle at the node.
    bulges: Vec<f64>,
    /// Longest element at each node that is not too flat for the triangles there.
    slim: Vec<f64>,
    /// Longest element along the column of each node.
    reach: Vec<f64>,
    /// Largest height of a layer with elements that are not too flat.
    highest: f64,
    /// The torsion constant of the section.
    constant: OnceCell<f64>,
}

impl Sweep {
    /// The largest height of a layer for elements at most `factor` times as long.
    fn height(&self, factor: f64) -> f64 {
        (factor * self.size).min(self.highest)
    }

    /// Heights of the layers for elements at most `factor` times as long.
    fn layers(&self, factor: f64) -> Vec<f64> {
        layers(self.length, self.size, self.height(factor))
    }

    /// Elements along the column of each node in a layer.
    fn counts(&self, height: f64) -> Vec<u32> {
        let count = |reach: &f64| (height / reach - 1e-9).ceil().max(1.0) as u32;
        let mut counts: Vec<u32> = self.reach.iter().map(count).collect();
        // Not more than twice as many as beside them.
        let mut changed = counts.iter().any(|&c| c > 2);
        while changed {
            changed = false;
            for [a, b] in &self.edges {
                for (a, b) in [(*a as usize, *b as usize), (*b as usize, *a as usize)] {
                    let least = counts[a].div_ceil(2);
                    if counts[b] < least {
                        counts[b] = least;
                        changed = true;
                    }
                }
            }
        }
        counts
    }

    /// Nodes that come in between with ten-node elements.
    fn nodes(&self, factor: f64) -> usize {
        let layers = self.layers(factor);
        let mut known: Vec<(f64, usize)> = Vec::new();
        let mut all = 0;
        for height in layers {
            let same = known.iter().find(|(h, _)| h.total_cmp(&height).is_eq());
            let count = same.map_or_else(
                || {
                    // Each element along a column adds a corner and a middle
                    // node to it, and a side to the face on every side of it.
                    let counts = self.counts(height);
                    let columns: u32 = counts.iter().sum();
                    let sides = self.edges.iter().flatten();
                    let sides: u32 = sides.map(|&v| counts[v as usize]).sum();
                    (2 * columns + sides) as usize
                },
                |(_, count)| *count,
            );
            known.push((height, count));
            all += count;
        }
        all - self.section.places.len() - self.edges.len()
    }

    /// The lowest SICN of an element with layers this high.
    fn flattest(&self, height: f64) -> f64 {
        let counts = self.counts(height);
        let shape = |t: &[u32; 3]| {
            let counts = t.map(|v| counts[v as usize]);
            self.leaning.shape(&self.section, *t, counts, height)
        };
        let shapes = self.section.triangles.iter().map(shape);
        shapes.fold(f64::INFINITY, f64::min)
    }

    /// Divide layers of this height into so many elements where the outline is
    /// farthest from the sides of the triangles, and in proportion to that
    /// elsewhere, or into as many as it takes at small triangles.
    fn divide(&mut self, height: f64, number: Number) {
        let most = self.bulges.iter().copied().fold(0.0, f64::max);
        let reach = |(bulge, slim): (&f64, &f64)| {
            let round = if number.round > 1 && *bulge > 0.0 {
                height * most / (bulge * f64::from(number.round))
            } else {
                f64::INFINITY
            };
            if number.slim { round.min(*slim) } else { round }
        };
        self.reach = self.bulges.iter().zip(&self.slim).map(reach).collect();
    }

    /// Find the longest elements at each node that are not flatter than this.
    fn slim(&mut self, flat: f64) {
        for t in &self.section.triangles {
            let heights = (-LENGTHS..=LENGTHS).rev().map(|i| factor(i) * self.size);
            let shape = |height: f64| self.leaning.shape(&self.section, *t, [1; 3], height);
            let height = heights.into_iter().find(|&h| shape(h) >= SURE * flat);
            for &v in t {
                let slim = &mut self.slim[v as usize];
                *slim = slim.min(height.unwrap_or(f64::INFINITY));
            }
        }
    }

    /// Set the largest height for elements that are not flatter than this.
    fn limit(&mut self, flat: f64, number: Number) {
        let mut highest = self.size;
        for i in 1..=LENGTHS {
            let height = factor(i) * self.size;
            self.divide(height, number);
            if self.flattest(height) < flat {
                break;
            }
            highest = height;
        }
        self.highest = highest;
    }

    /// How much stiffer in twist than the section the highest layers are.
    fn stiffer(&self, factor: f64) -> f64 {
        let (layer, ..) = self.highest_layer(factor, &self.section.triangles);
        twist::of_layer(&layer) / self.constant() - 1.0
    }

    /// The sides of the section on its boundary, with the section to their left.
    fn boundary(&self) -> Vec<[u32; 2]> {
        self.sides.iter().map(|s| s.0).collect()
    }

    /// How much stiffer the walls are in the highest layers than in the section,
    /// where they bend across the piece.
    fn stiffer_across(&self, factor: f64, walls: &[Wall]) -> f64 {
        let hollows = self.section.hollows(&self.boundary());
        let parts = self.section.parts();
        let stiffer = parts.iter().map(|triangles| {
            let (layer, over, of) = self.highest_layer(factor, triangles);
            let sheet = Sheet::new(&self.section.places, triangles, &self.middles);
            bend::stiffer(&layer, [&over, &of], &sheet, walls, &hollows)
        });
        stiffer.fold(0.0, f64::max)
    }

    /// One of the highest layers over some triangles of the section, and the
    /// triangle each of its elements stands on and the corner of the section each
    /// of its corners is on.
    fn highest_layer(&self, factor: f64, triangles: &[[u32; 3]]) -> (Layer, Vec<u32>, Vec<u32>) {
        let height = self.height(factor);
        let counts = self.counts(height);
        let places = &self.section.places;
        let mut number: HashMap<Corner, u32> = HashMap::default();
        let mut corners: Vec<(Corner, Point3)> = Vec::new();
        let mut tets = Vec::new();
        let mut over = Vec::new();
        for (i, t) in triangles.iter().enumerate() {
            let steps = t.map(|v| counts[v as usize]);
            for tet in self.leaning.prism(*t, steps, false) {
                over.push(i as u32);
                tets.push(tet.map(|corner| {
                    *number.entry(corner).or_insert_with(|| {
                        let (v, up) = corner;
                        let [x, y] = places[v as usize];
                        let z = height * f64::from(up) / f64::from(counts[v as usize]);
                        corners.push((corner, Point3::new(x, y, z)));
                        corners.len() as u32 - 1
                    })
                }));
            }
        }
        let middle = |ends: [u32; 2]| {
            let [((v, _), p), ((w, _), q)] = ends.map(|c| corners[c as usize]);
            let [x, y] = *self.middles.get(&[v.min(w), v.max(w)])?;
            Some(Point3::new(x, y, f64::midpoint(p.0[2], q.0[2])))
        };
        let at: Vec<Point3> = corners.iter().map(|c| c.1).collect();
        let of = corners.iter().map(|c| c.0.0).collect();
        (Layer::new(&at, &tets, height, middle), over, of)
    }

    /// The torsion constant of the section.
    fn constant(&self) -> f64 {
        let Section { places, triangles } = &self.section;
        *self
            .constant
            .get_or_init(|| twist::constant(places, triangles, &self.middles))
    }

    /// Whether the section has hardly any stiffness in twist of its own: next to
    /// none beside its second moment of area about its middle, which a pipe has
    /// in full.
    fn is_open(&self) -> bool {
        let Section { places, triangles } = &self.section;
        // Twice the area, and what the corners and the middle of each triangle
        // give for the moments, from the first corner.
        let mut sums = [0.0; 4];
        for t in triangles {
            let [a, b, c] = t.map(|v| [0, 1].map(|k| places[v as usize][k] - places[0][k]));
            let double = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
            let sum = [0, 1].map(|k| a[k] + b[k] + c[k]);
            let square: f64 = [a, b, c, sum].iter().flatten().map(|x| x * x).sum();
            let parts = [1.0, sum[0] / 3.0, sum[1] / 3.0, square / 12.0];
            for (all, part) in sums.iter_mut().zip(parts) {
                *all += double.abs() * part;
            }
        }
        let [area, x, y, square] = sums;
        let moment = 0.5 * (square - (x * x + y * y) / area);
        self.constant() < OPEN * moment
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
    prepared: &Prepared<'_>,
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
        let mut edges: HashSet<[u32; 2]> = HashSet::default();
        for [a, b, c] in &section.triangles {
            edges.extend([[a, b], [b, c], [c, a]].map(|[a, b]| [*a.min(b), *a.max(b)]));
        }
        // In the plane of the section on the first piece.
        let mut middles: HashMap<[u32; 2], Flat> = HashMap::default();
        let mut bulges: HashMap<[u32; 2], f64> = HashMap::default();
        let ends = |v: u32| pieces.positions[low[v as usize] as usize];
        for ([a, b], face) in &sides {
            let middle = ends(*a) + (ends(*b) - ends(*a)) * 0.5;
            let side = pieces.sides[low[*a as usize] as usize]
                .iter()
                .find(|s| s.tag == *face);
            let foot = prepared.faces[*face as usize].project(middle, side.map(|s| s.uv));
            let Some(away) = foot.map(|foot| foot.point - middle) else {
                continue;
            };
            let [p, q] = [a, b].map(|v| places[*v as usize]);
            let [x, y] = [right.dot(away), up.dot(away)];
            let bulge = x.hypot(y);
            if bulge > 1e-6 * (p[0] - q[0]).hypot(p[1] - q[1]) {
                let key = [*a.min(b), *a.max(b)];
                let middle = [f64::midpoint(p[0], q[0]) + x, f64::midpoint(p[1], q[1]) + y];
                middles.insert(key, middle);
                bulges.insert(key, bulge);
            }
        }
        // The mesh gets another node where one would fold a triangle.
        for t in &section.triangles {
            for side in folded(&section.places, t, &middles) {
                middles.remove(&side);
            }
        }
        let mut near = vec![0.0_f64; section.places.len()];
        for t in &section.triangles {
            let bulge = (0..3).filter_map(|k| {
                let [a, b] = [t[k], t[(k + 1) % 3]];
                bulges.get(&[a.min(b), a.max(b)])
            });
            let bulge = bulge.copied().fold(0.0, f64::max);
            for v in t {
                near[*v as usize] = near[*v as usize].max(bulge);
            }
        }
        let mut sweep = Sweep {
            joint: *joint,
            outer: nodes.len(),
            ends: [low, high],
            sides,
            way,
            length,
            size: mean,
            edges: edges.into_iter().collect(),
            middles,
            bulges: near,
            slim: vec![f64::INFINITY; section.places.len()],
            reach: vec![f64::INFINITY; section.places.len()],
            highest: mean,
            constant: OnceCell::new(),
            leaning: Leaning::new(&section, 0.5 * LARGEST * mean),
            section,
        };
        sweep.slim(flat);
        sweep.limit(flat, Number::ONE);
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

/// The same with the layers divided where the outline of a section is round, so
/// that they are no stiffer in twist than has to be. That is known only if
/// `fixed` is.
fn plan_true(
    sweeps: &mut [Sweep],
    fixed: usize,
    limit: usize,
    flat: f64,
    is_known: bool,
) -> Result<f64, usize> {
    let mut least = usize::MAX;
    // Stiffness, number and factor.
    let mut best: Option<(f64, Number, f64)> = None;
    let set = |sweeps: &mut [Sweep], number: Number, factor: f64| {
        for sweep in sweeps {
            sweep.divide(sweep.height(factor), number);
        }
    };
    let numbers = [false, true].map(|slim| DIVIDED.map(|round| Number { round, slim }));
    for number in numbers.into_iter().flatten() {
        if number.slim && best.is_some_and(|best| best.0 <= TWISTED) {
            break;
        }
        for sweep in &mut *sweeps {
            sweep.limit(flat, number);
        }
        let [mut found, mut spare] = [None; 2];
        for factor in (0..=LENGTHS).map(factor) {
            set(sweeps, number, factor);
            let count = fixed + sweeps.iter().map(|s| s.nodes(factor)).sum::<usize>();
            if count as f64 <= TRUEST * limit as f64 {
                found = Some(factor);
                break;
            }
            // The last resort is to use them all.
            if count <= limit {
                spare = spare.or(Some(factor));
            }
            least = least.min(count);
        }
        let Some(factor) = found.or(spare) else {
            continue;
        };
        if !is_known {
            return Ok(factor);
        }
        let stiffer = sweeps.iter().map(|s| s.stiffer(factor));
        let stiffer = stiffer.fold(f64::NEG_INFINITY, f64::max);
        if best.is_none_or(|best| stiffer < best.0) {
            best = Some((stiffer, number, factor));
        }
        if stiffer <= TRUE {
            break;
        }
    }
    let Some((_, number, factor)) = best else {
        return Err(least);
    };
    for sweep in &mut *sweeps {
        sweep.limit(flat, number);
    }
    set(sweeps, number, factor);
    Ok(factor)
}

/// Nodes of a ten-node mesh with `tets` elements, `nodes` corners and a
/// boundary of `outer` corners and `triangles`.
const fn ten_nodes(nodes: usize, tets: usize, outer: usize, triangles: usize) -> usize {
    nodes + (4 * (nodes + tets) + 3 * triangles - 2 * outer) / 4
}

/// The mesh of the whole part, from the surface of the shorter one. `local` are
/// the sizes on single faces of the whole one.
///
/// # Errors
/// Refuses a mesh that fails a check, as everywhere.
pub fn whole<'a>(
    prepared: &Prepared<'a>,
    part: &Shorter<'a>,
    short: SurfaceMesh<'_>,
    options: &MeshOptions,
    local: Option<&Local>,
    longer: Longer,
) -> Result<Made<'a>, MeshError> {
    let limit = options.max_nodes.unwrap_or(usize::MAX);
    let pieces = pieces(part, &short);
    let flat = (FLATTEST - FLAT) * ease(longer.across) + FLAT;
    // Every triangle outside comes with two nodes, and more inside.
    let ends = 2 * short.triangles.len();
    let mut least = usize::MAX;
    let mut found = None;
    let mut before: Vec<Section> = Vec::new();
    for apart in APART {
        let mut sweeps = sweeps(prepared, part, &short, &pieces, apart, flat)?;
        let sections = || sweeps.iter().map(|s| &s.section);
        if sections().eq(&before) {
            // No node inside a section could be spared.
            break;
        }
        before = sections().cloned().collect();
        let plan = |sweeps: &mut [Sweep], fixed: usize, is_known: bool| {
            if longer.bulge.is_some() {
                plan_true(sweeps, fixed, limit, flat, is_known)
            } else {
                plan(sweeps, fixed, limit)
            }
        };
        if let Err(count) = plan(&mut sweeps, ends, false) {
            least = least.min(count);
            continue;
        }
        let filled = Filled::new(&pieces, &sweeps, &short, options, local)?;
        prepared.count(0, filled.tets.len());
        match plan(&mut sweeps, filled.ten_nodes, true) {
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
    let mut twist = f64::NEG_INFINITY;
    let mut open = false;
    let mut walls = 0.0_f64;
    let mut panel = 0.0_f64;
    let bulges = sweeps.iter().flat_map(|s| &s.bulges);
    let bulge = bulges.copied().fold(0.0, f64::max);
    for sweep in &sweeps {
        let heights = sweep.layers(factor);
        let largest = heights.iter().copied().fold(0.0, f64::max);
        let run = &mut runs[sweep.joint.run];
        run.factor = run.factor.max(largest / sweep.size);
        used = used.max(run.factor);
        let stiffer = sweep.stiffer(factor);
        if stiffer > twist {
            twist = stiffer;
            open = sweep.is_open();
        }
        let flat = sweep.section.walls(&sweep.boundary());
        walls = walls.max(sweep.stiffer_across(factor, &flat));
        let widest = flat.iter().map(|wall| wall.width).fold(0.0, f64::max);
        if widest > 0.0 {
            panel = panel.max(largest / widest);
        }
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
            across: longer.across,
            twist,
            walls,
            panel,
            runs,
            needed_nodes: None,
            max_nodes: limit,
            bulge,
            open,
        }),
        sized_faces: Vec::new(),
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
        local: Option<&Local>,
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
        let made = volume::fill(&input, &wanted, local)?;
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
            let counts = sweep.counts(*height);
            let mut node = |v: usize, at: f64| {
                if v >= sweep.outer {
                    let [x, y] = sweep.section.places[v];
                    self.inner
                        .push(origin + right * x + up * y + sweep.way * at);
                    return Node::Inner(self.inner.len() as u32 - 1);
                }
                let f = at / sweep.length;
                let ends = columns[v].ends.map(|v| self.positions[v as usize]);
                // The faces are straight here, and so is the way from one place
                // on them to the other.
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
            };
            // The nodes of each column between the two sides of the layer.
            let between: Vec<Vec<Node>> = (0..count)
                .map(|v| {
                    let step = height / f64::from(counts[v]);
                    let new = (1..counts[v]).map(|i| node(v, step.mul_add(f64::from(i), at)));
                    new.collect()
                })
                .collect();
            at += height;
            let above = if layer + 1 == heights.len() {
                end(1)
            } else {
                (0..count).map(|v| node(v, at)).collect()
            };
            let turned = layer % 2 == 1;
            let node = |(v, up): Corner| {
                let v = v as usize;
                if up == 0 {
                    below[v]
                } else if up == counts[v] {
                    above[v]
                } else {
                    between[v][up as usize - 1]
                }
            };
            for t in &sweep.section.triangles {
                let steps = t.map(|v| counts[v as usize]);
                let tets = sweep.leaning.prism(*t, steps, turned);
                self.tets.extend(tets.into_iter().map(|tet| tet.map(node)));
            }
            let outer = |corner| match node(corner) {
                Node::Outer(v) => v,
                Node::Inner(_) | Node::Section(..) => u32::MAX,
            };
            for &(side, face) in &sweep.sides {
                let steps = side.map(|v| counts[v as usize]);
                let wall = sweep.leaning.wall(side, steps, turned);
                self.tags.extend(wall.iter().map(|_| face));
                self.triangles
                    .extend(wall.into_iter().map(|t| t.map(outer)));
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
