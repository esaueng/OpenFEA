//! That parts are apart wherever they do not share nodes.
//!
//! This looks at the finished surfaces and knows nothing of how the common walls
//! were found. Every triangle of one part is held against those of the others near
//! it. Triangles with common nodes may not cross. All others have to keep a distance
//! on the exact faces: a curved triangle is quartered, with its new corners on the
//! face, until what it is off the face is small against the distance.
//!
//! What is inside another part without touching it is told by the winding number, the
//! solid angle that the surface fills around a place (Jacobson, Kavan and
//! Sorkine-Hornung, "Robust inside-outside segmentation using generalized winding
//! numbers", 2013).

use openfea_tetra::math::Point3;

use crate::MeshError;
use crate::carrier::{FaceCarrier, distance};
use crate::crossing::{cross, flat_cross};
use crate::error::WallDefect;
use crate::local::away;
use crate::prepare::Prepared;
use crate::surface::SurfaceMesh;
use crate::touch::{Fault, apart, grown, touching};
use crate::tree::{BoxTree, box_around};

/// A curved triangle is not further off its face than this times what its middle and
/// those of its sides are.
const BULGE: f64 = 1.5;
/// A distance is known when the triangles are off their faces by less than this part
/// of the least one that is allowed.
const KNOWN: f64 = 0.2;
/// Most pairs of triangles that are held against each other for two parts.
const MOST: usize = 20_000_000;
/// Places where two parts are too close that are looked at to tell why.
const LOOKED_AT: usize = 24;
/// Nodes among which one far from the other part is looked for.
const TRIED: usize = 64;

/// A triangle with its corners on a face.
#[derive(Clone, Copy)]
struct Facet<'s, 'a> {
    at: [Point3; 3],
    face: &'s FaceCarrier<'a>,
    near: Option<(f64, f64)>,
    off: f64,
    /// The feet of the middles of its sides.
    middles: [Point3; 3],
}

impl<'s, 'a> Facet<'s, 'a> {
    fn new(at: [Point3; 3], face: &'s FaceCarrier<'a>, near: Option<(f64, f64)>) -> Self {
        let [a, b, c] = at;
        let middles = [(a, b), (b, c), (c, a)].map(|(p, q)| p + (q - p) * 0.5);
        let mut out = Self {
            at,
            face,
            near,
            off: 0.0,
            middles,
        };
        if !face.is_planar() {
            let middle = a + ((b - a) + (c - a)) * (1.0 / 3.0);
            let foot = |p: Point3| face.project(p, near).map_or(p, |foot| foot.point);
            out.off = distance(foot(middle), middle);
            for p in &mut out.middles {
                let there = foot(*p);
                out.off = out.off.max(distance(there, *p));
                *p = there;
            }
            out.off *= BULGE;
        }
        out
    }

    fn quarters(&self) -> [Self; 4] {
        let ([a, b, c], [x, y, z]) = (self.at, self.middles);
        [[a, x, z], [x, b, y], [z, y, c], [x, y, z]].map(|at| Self::new(at, self.face, self.near))
    }
}

/// Distance between two segments.
fn between([p, q]: [Point3; 2], [r, s]: [Point3; 2]) -> f64 {
    let (u, v, w) = (q - p, s - r, p - r);
    let (a, b, c) = (u.dot(u), u.dot(v), v.dot(v));
    let (d, e) = (u.dot(w), v.dot(w));
    let square = a * c - b * b;
    // Parallel ones are nearest at an end of one, which the corners show.
    let f = if square > 1e-12 * a * c {
        ((b * e - c * d) / square).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let g = if c > 0.0 {
        ((b * f + e) / c).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let f = if a > 0.0 {
        ((b * g - d) / a).clamp(0.0, 1.0)
    } else {
        0.0
    };
    distance(p + u * f, r + v * g)
}

/// Distance between two triangles.
fn distance_of(s: [Point3; 3], t: [Point3; 3]) -> f64 {
    if flat_cross(s, t) {
        return 0.0;
    }
    let side = |t: &[Point3; 3], k: usize| [t[k], t[(k + 1) % 3]];
    let mut least = f64::INFINITY;
    for k in 0..3 {
        least = least.min(away(s[k], t)).min(away(t[k], s));
        for l in 0..3 {
            least = least.min(between(side(&s, k), side(&t, l)));
        }
    }
    least
}

/// The least distance between two triangles as they are on their faces, if it is not
/// more than `enough`, and where. `left` is how much may still be looked at.
fn nearest(
    s: Facet<'_, '_>,
    t: Facet<'_, '_>,
    enough: f64,
    left: &mut usize,
) -> Option<(f64, Point3)> {
    let mut open = vec![(s, t)];
    let mut best: Option<(f64, Point3)> = None;
    while let Some((s, t)) = open.pop() {
        *left = left.saturating_sub(1);
        let d = distance_of(s.at, t.at);
        if d - s.off - t.off > best.map_or(enough, |(least, _)| least.min(enough)) {
            continue;
        }
        if s.off + t.off <= KNOWN * enough || *left == 0 {
            if best.is_none_or(|(least, _)| d < least) {
                let [a, b, c] = if s.off < t.off { t.at } else { s.at };
                best = Some((d, a + ((b - a) + (c - a)) * (1.0 / 3.0)));
            }
            if d <= 0.0 {
                break;
            }
        } else if s.off >= t.off {
            open.extend(s.quarters().map(|s| (s, t)));
        } else {
            open.extend(t.quarters().map(|t| (s, t)));
        }
    }
    best
}

/// How often a surface goes round a place: one inside, zero outside.
fn winding(surface: &SurfaceMesh<'_>, p: Point3) -> f64 {
    let angle = |t: &[u32; 3]| {
        let [a, b, c] = t.map(|v| surface.positions[v as usize] - p);
        let (x, y, z) = (a.length(), b.length(), c.length());
        let over = a.dot(b.cross(c));
        let under = a.dot(b).mul_add(z, x * y * z) + b.dot(c) * x + c.dot(a) * y;
        2.0 * over.atan2(under)
    };
    surface.triangles.iter().map(angle).sum::<f64>() / (4.0 * std::f64::consts::PI)
}

/// Refuse parts that are closer to each other than they may be where they do not
/// share nodes, or that overlap. `ids` has the number of each node for all parts.
pub fn check(
    parts: &[Prepared<'_>],
    surfaces: &[SurfaceMesh<'_>],
    ids: &[Vec<u32>],
    positions: &[Point3],
) -> Result<(), Fault> {
    let facets: Vec<Vec<Facet<'_, '_>>> = surfaces.iter().map(facets).collect();
    let boxes = |k: usize| {
        let own = facets[k].iter().map(|f| grown(box_around(f.at), f.off));
        own.collect::<Vec<_>>()
    };
    let boxes: Vec<_> = (0..parts.len()).map(boxes).collect();
    let trees: Vec<BoxTree> = boxes.iter().map(|all| BoxTree::new(all.clone())).collect();
    for b in 1..parts.len() {
        for a in 0..b {
            let least = apart(&parts[a], &parts[b]);
            if !grown(trees[a].bounds(), least).intersects(trees[b].bounds()) {
                continue;
            }
            let fault = |defect: WallDefect| (vec![a, b], MeshError::from(defect));
            let global = |k: usize, t: usize| surfaces[k].triangles[t].map(|v| ids[k][v as usize]);
            let mut left = MOST;
            let mut close: Vec<(f64, Point3, [usize; 2])> = Vec::new();
            let mut best = least;
            for (i, bounds) in boxes[a].iter().enumerate() {
                let own = global(a, i);
                let mut near = Vec::new();
                trees[b].visit(grown(*bounds, least), |j| near.push(j as usize));
                near.sort_unstable();
                for j in near {
                    let other = global(b, j);
                    let shared = own.iter().filter(|v| other.contains(v)).count();
                    if shared == 3 {
                        continue;
                    }
                    if shared > 0 {
                        if cross(positions, own, other) {
                            return Err(fault(WallDefect::Overlap {
                                at: positions[own[0] as usize],
                            }));
                        }
                        continue;
                    }
                    let found = nearest(facets[a][i], facets[b][j], best, &mut left);
                    if let Some((d, at)) = found {
                        // Those as close as the closest one so far.
                        best = best.min(d.max(0.1 * least));
                        close.push((d, at, [i, j]));
                    }
                    if left == 0 {
                        let at = positions[own[0] as usize];
                        return Err(fault(WallDefect::Unclear { at }));
                    }
                }
            }
            close.sort_by(|x, y| x.0.total_cmp(&y.0).then(x.2.cmp(&y.2)));
            if let Some(&(d, at, _)) = close.first() {
                for (_, _, [i, j]) in close.iter().take(LOOKED_AT) {
                    for (k, other, t) in [(a, b, *i), (b, a, *j)] {
                        for v in surfaces[k].triangles[t] {
                            let p = surfaces[k].positions[v as usize];
                            if !ids[other].contains(&ids[k][v as usize])
                                && winding(&surfaces[other], p) > 0.5
                                && is_clear(&facets[other], p, least)
                            {
                                return Err(fault(WallDefect::Overlap { at: p }));
                            }
                        }
                    }
                }
                let touching = touching(&parts[a], &parts[b]);
                return Err(fault(if d <= touching {
                    WallDefect::Line { at }
                } else {
                    WallDefect::Gap {
                        at,
                        distance: d,
                        touching,
                        apart: least,
                    }
                }));
            }
            for (k, other) in [(a, b), (b, a)] {
                if let Some(p) = far_node(surfaces, ids, k, other)
                    && winding(&surfaces[other], p) > 0.5
                {
                    return Err(fault(WallDefect::Overlap { at: p }));
                }
            }
        }
    }
    Ok(())
}

fn facets<'s, 'a>(surface: &'s SurfaceMesh<'a>) -> Vec<Facet<'s, 'a>> {
    let all = surface.triangles.iter().zip(&surface.tags);
    all.map(|(t, &tag)| {
        let side = surface.sides[t[0] as usize]
            .iter()
            .find(|side| side.tag == tag);
        let at = t.map(|v| surface.positions[v as usize]);
        let face = &surface.carriers[tag as usize];
        Facet::new(at, face, side.map(|side| side.uv))
    })
    .collect()
}

/// Whether a place is further from a surface than it may be off its triangles.
fn is_clear(facets: &[Facet<'_, '_>], p: Point3, least: f64) -> bool {
    facets.iter().all(|f| away(p, f.at) > least + f.off)
}

/// A node of a part that is far from another one.
fn far_node(
    surfaces: &[SurfaceMesh<'_>],
    ids: &[Vec<u32>],
    part: usize,
    other: usize,
) -> Option<Point3> {
    let own = surfaces[part].positions.iter().zip(&ids[part]);
    let own: Vec<Point3> = own
        .filter(|(_, id)| !ids[other].contains(id))
        .map(|(p, _)| *p)
        .collect();
    let off = |p: Point3| {
        let all = surfaces[other].positions.iter().map(|q| distance(p, *q));
        all.fold(f64::INFINITY, f64::min)
    };
    let some = own.iter().step_by(own.len().div_ceil(TRIED).max(1));
    some.map(|p| (off(*p), *p))
        .max_by(|a, b| a.0.total_cmp(&b.0))
        .map(|found| found.1)
}
