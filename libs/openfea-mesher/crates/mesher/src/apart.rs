//! That parts are apart wherever they do not share nodes.
//!
//! This looks at the finished surfaces and knows nothing of how the common walls
//! were found. Every triangle of one part is held against those of the others near
//! it. Triangles with common nodes may not cross. All others have to keep a distance
//! on the exact faces: a curved triangle is quartered, with its new corners on the
//! face or its edges, until what it is off the face is small against the distance. A
//! flat face has such triangles too, along its curved edges.
//!
//! Where two faces come as close as what counts as touching and have no common wall
//! the parts touch along a line or at a point. That is fine as long as neither goes
//! into the other there: no place of one face may be further behind the other than
//! that. It is looked for in the same way, with smaller and smaller triangles.
//!
//! What is inside another part without touching it is told by the winding number, the
//! solid angle that the surface fills around a place (Jacobson, Kavan and
//! Sorkine-Hornung, "Robust inside-outside segmentation using generalized winding
//! numbers", 2013).

use openfea_tetra::math::{HashMap, Point3, Vec3};
use smallvec::SmallVec;

use crate::MeshError;
use crate::carrier::{EdgeCarrier, FaceCarrier, distance};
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
const KNOWN: f64 = 0.02;
/// Most pairs of triangles that are held against each other for two parts.
const MOST: usize = 20_000_000;
/// The same once two are too close. After that only the distance gets more exact.
const MORE: usize = 200_000;
/// Places where two parts are too close that are looked at to tell why.
const LOOKED_AT: usize = 24;
/// Most pairs of triangles that are looked at to tell that two parts that touch along
/// a line are not in each other.
const MOST_BEHIND: usize = 2_000_000;
/// How far behind a face is looked for the other one, in times what counts as touching.
/// One that goes in further than this is there at this depth too.
const DEEP: f64 = 4.0;
/// How exact that has to be, in parts of what counts as touching.
const EXACT: f64 = 0.05;
/// From this depth on it is looked for, in the same parts. What is as deep as what
/// counts as touching is found for certain then, and some of what is a little less deep.
const FROM: f64 = 1.0 - 2.0 * EXACT;
/// What is nearer to a corner than this, in times what counts as touching, is not
/// looked at: the faces beyond are not known there.
const RIM: f64 = 40.0;
/// Faces that lie on each other over more than this part of the square of the largest
/// side of the smaller part do not touch along a line. A roller as wide as that side
/// has 0.006 of it within reach of a plate.
const WIDE: f64 = 0.03;
/// Two faces go on into each other where the sine of the angle between them is less.
const SMOOTH: f64 = 1e-3;
/// Nodes among which one far from the other part is looked for.
const TRIED: usize = 64;

/// A side of a triangle on an edge of the part: where it begins and ends there.
type OnEdge<'s, 'a> = Option<(&'s EdgeCarrier<'a>, [f64; 2])>;

/// The corners of a flat piece.
type Places = SmallVec<[Point3; 12]>;

/// A triangle with its corners on a face.
#[derive(Clone, Copy)]
struct Facet<'s, 'a> {
    at: [Point3; 3],
    face: &'s FaceCarrier<'a>,
    near: Option<(f64, f64)>,
    off: f64,
    /// The feet of the middles of its sides.
    middles: [Point3; 3],
    /// That of its own middle.
    center: Point3,
    edges: [OnEdge<'s, 'a>; 3],
    /// The face beyond each of those on an edge.
    beyond: [Option<&'s FaceCarrier<'a>>; 3],
    /// Which corners other faces have too.
    rim: [bool; 3],
}

impl<'s, 'a> Facet<'s, 'a> {
    fn new(
        at: [Point3; 3],
        face: &'s FaceCarrier<'a>,
        near: Option<(f64, f64)>,
        edges: [OnEdge<'s, 'a>; 3],
        beyond: [Option<&'s FaceCarrier<'a>>; 3],
        rim: [bool; 3],
    ) -> Self {
        let [a, b, c] = at;
        let middles = [(a, b), (b, c), (c, a)].map(|(p, q)| p + (q - p) * 0.5);
        let mut out = Self {
            at,
            face,
            near,
            off: 0.0,
            middles,
            center: a + ((b - a) + (c - a)) * (1.0 / 3.0),
            edges,
            beyond,
            rim,
        };
        let foot = |p: Point3| {
            let foot = || face.project(p, near).map_or(p, |foot| foot.point);
            if face.is_planar() { p } else { foot() }
        };
        let center = foot(out.center);
        out.off = distance(center, out.center);
        out.center = center;
        for (p, edge) in out.middles.iter_mut().zip(&edges) {
            let there =
                edge.map_or_else(|| foot(*p), |(edge, [from, to])| edge.at(0.5 * (from + to)));
            out.off = out.off.max(distance(there, *p));
            *p = there;
        }
        out.off *= BULGE;
        out
    }

    /// Whether all of it is further than `enough` from the face of another one. How
    /// far its corners and middles are from there tells that much sooner than smaller
    /// triangles do where two faces run beside each other, as a pin and its hole.
    fn stays_off(&self, other: &Self, enough: f64) -> bool {
        let to = |p: Point3| {
            let foot = other.face.project(p, other.near);
            foot.map_or(f64::NAN, |foot| distance(foot.point, p))
        };
        let (corners, center) = (self.at.map(to), to(self.center));
        let middles = self.middles.map(to);
        let all = || corners.iter().chain(&middles).chain([&center]);
        if !all().all(|d| d.is_finite()) {
            return false;
        }
        let mut off = (center - corners.iter().sum::<f64>() / 3.0).abs();
        for (k, d) in middles.iter().enumerate() {
            off = off.max((d - 0.5 * (corners[k] + corners[(k + 1) % 3])).abs());
        }
        all().all(|d| d - BULGE * off > enough)
    }

    /// One of its places on the exact face that is inside another part.
    fn inside(
        &self,
        surface: &SurfaceMesh<'_>,
        facets: &[Facet<'_, '_>],
        least: f64,
    ) -> Option<Point3> {
        let all = self.at.iter().chain(&self.middles).chain([&self.center]);
        let mut all = all.copied();
        all.find(|p| winding(surface, *p) > 0.5 && is_clear(facets, *p, least))
    }

    fn quarters(&self) -> [Self; 4] {
        let ([a, b, c], [x, y, z]) = (self.at, self.middles);
        let half = |k: usize, second: bool| {
            self.edges[k].map(|(edge, [from, to])| {
                let middle = 0.5 * (from + to);
                let half = if second { [middle, to] } else { [from, middle] };
                (edge, half)
            })
        };
        let (own, on) = (self.rim, self.beyond.map(|face| face.is_some()));
        [
            (
                [a, x, z],
                [half(0, false), None, half(2, true)],
                [own[0], on[0], on[2]],
            ),
            (
                [x, b, y],
                [half(0, true), half(1, false), None],
                [on[0], own[1], on[1]],
            ),
            (
                [z, y, c],
                [None, half(1, true), half(2, false)],
                [on[2], on[1], own[2]],
            ),
            ([x, y, z], [None; 3], on),
        ]
        .map(|(at, edges, rim)| {
            let beyond = [0, 1, 2].map(|k| edges[k].and(self.beyond[k]));
            Self::new(at, self.face, self.near, edges, beyond, rim)
        })
    }
}

/// Two faces that touch along a line or at a point, and no more than that.
#[derive(Debug, Clone, Copy)]
pub struct Line {
    /// In ascending order.
    pub parts: [usize; 2],
    /// The face of each, as the surfaces number them.
    pub faces: [u32; 2],
    pub at: Point3,
}

/// What of a triangle is between two depths behind another one and over it, each side
/// of which is moved outwards by `slack`. At an edge where the part is less than half a
/// space it also has to be behind the face beyond by the first depth. Otherwise it
/// could be beside the part, or as good as on it. With a `rim` the surroundings of
/// corners that other faces have too are left out as far as that.
fn behind(
    s: [Point3; 3],
    t: &Facet<'_, '_>,
    depths: [f64; 2],
    slack: f64,
    rim: Option<f64>,
) -> Places {
    let left: Places = s.into_iter().collect();
    let at = t.at;
    let Some(n) = (at[1] - at[0]).cross(at[2] - at[0]).normalize() else {
        return Places::new();
    };
    let inwards = |k: usize| n.cross(at[(k + 1) % 3] - at[k]).normalize();
    let mut left = clipped(&left, n * -1.0, at[0], -depths[0]);
    left = clipped(&left, n, at[0], depths[1]);
    for k in 0..3 {
        let Some(m) = inwards(k) else {
            return Places::new();
        };
        left = clipped(&left, m, at[k], slack);
    }
    for k in 0..3 {
        let Some(beyond) = t.beyond[k].filter(|_| !left.is_empty()) else {
            continue;
        };
        let foot = beyond.project(t.middles[k], None);
        if let (Some(out), Some(m)) = (foot.and_then(|foot| foot.normal), inwards(k))
            && out.dot(m) < -SMOOTH
        {
            left = clipped(&left, out * -1.0, t.middles[k], -depths[0]);
        }
    }
    if let Some(rim) = rim {
        let middle = at[0] + ((at[1] - at[0]) + (at[2] - at[0])) * (1.0 / 3.0);
        for k in (0..3).filter(|k| t.rim[*k]) {
            if let Some(m) = (middle - at[k]).normalize() {
                left = clipped(&left, m, at[k], -rim);
            }
        }
    }
    left
}

/// The part of a flat piece whose places are further than `-more` along `m` from `from`.
fn clipped(piece: &Places, m: Vec3, from: Point3, more: f64) -> Places {
    let off = |p: Point3| (p - from).dot(m) + more;
    let mut kept = Places::new();
    for (k, &p) in piece.iter().enumerate() {
        let q = piece[(k + 1) % piece.len()];
        let (d, e) = (off(p), off(q));
        if d >= 0.0 {
            kept.push(p);
        }
        if (d > 0.0 && e < 0.0) || (d < 0.0 && e > 0.0) {
            kept.push(p + (q - p) * (d / (d - e)));
        }
    }
    kept
}

/// A place of `s` that is behind `t` by more than what counts as touching, or by as
/// good as that ([`FROM`]).
///
/// # Errors
/// There is too much to look at.
fn sunk(
    s: &Facet<'_, '_>,
    t: &Facet<'_, '_>,
    touching: f64,
    left: &mut usize,
) -> Result<Option<Point3>, ()> {
    let mut open = vec![(*s, *t)];
    while let Some((s, t)) = open.pop() {
        *left = left.checked_sub(1).ok_or(())?;
        let off = s.off + t.off;
        let depths = [FROM * touching, DEEP * touching];
        let possible = [depths[0] - off, depths[1] + off];
        if behind(s.at, &t, possible, off, None).is_empty() {
            continue;
        }
        let more = off + EXACT * touching;
        let certain = [depths[0] + more, depths[1] - more];
        let certain = behind(s.at, &t, certain, -more, Some(RIM * touching));
        if !certain.is_empty() {
            let first = certain[0];
            let sum = certain.iter().map(|p| *p - first);
            let sum = sum.fold(Vec3::new(0.0, 0.0, 0.0), |a, b| a + b);
            return Ok(Some(first + sum * (1.0 / certain.len() as f64)));
        }
        if off <= EXACT * touching {
            continue;
        }
        if s.off >= t.off {
            open.extend(s.quarters().map(|s| (s, t)));
        } else {
            open.extend(t.quarters().map(|t| (s, t)));
        }
    }
    Ok(None)
}

/// How much of `s` lies on `t`, if all of it does.
fn lies_on(s: &Facet<'_, '_>, t: &Facet<'_, '_>, touching: f64) -> f64 {
    let is_on = |p: &Point3| {
        let foot = t.face.project(*p, t.near);
        foot.is_some_and(|foot| distance(foot.point, *p) <= 2.0 * touching)
    };
    let all = || s.at.iter().chain(&s.middles).chain([&s.center]);
    if away(s.center, t.at) > s.off + t.off + 2.0 * touching || !all().all(is_on) {
        return 0.0;
    }
    0.5 * (s.at[1] - s.at[0]).cross(s.at[2] - s.at[0]).length()
}

/// The same for either on the other one, where both parts are on the same side: there
/// is material of both behind it.
fn on_one_side(s: &Facet<'_, '_>, t: &Facet<'_, '_>, touching: f64) -> f64 {
    let normal = |t: &Facet<'_, '_>| t.face.project(s.center, t.near).and_then(|on| on.normal);
    match (normal(s), normal(t)) {
        (Some(m), Some(n)) if m.dot(n) > 0.5 => {
            lies_on(s, t, touching).max(lies_on(t, s, touching))
        }
        _ => 0.0,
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
#[inline(never)]
pub fn distance_of(s: [Point3; 3], t: [Point3; 3]) -> f64 {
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
    s: &Facet<'_, '_>,
    t: &Facet<'_, '_>,
    enough: f64,
    left: &mut usize,
) -> Option<(f64, Point3)> {
    let mut open = vec![(*s, *t)];
    let mut best: Option<(f64, Point3)> = None;
    while let Some((s, t)) = open.pop() {
        if *left == 0 {
            break;
        }
        *left -= 1;
        let d = distance_of(s.at, t.at);
        if d - s.off - t.off > best.map_or(enough, |(least, _)| least.min(enough)) {
            continue;
        }
        if s.off + t.off <= KNOWN * enough {
            if d <= best.map_or(enough, |(least, _)| least) {
                let [a, b, c] = if s.off < t.off { t.at } else { s.at };
                best = Some((d, a + ((b - a) + (c - a)) * (1.0 / 3.0)));
            }
            if d <= 0.0 {
                break;
            }
        } else if !s.stays_off(&t, enough) && !t.stays_off(&s, enough) {
            if s.off >= t.off {
                open.extend(s.quarters().map(|s| (s, t)));
            } else {
                open.extend(t.quarters().map(|t| (s, t)));
            }
        }
    }
    best
}

/// How often a surface goes round a place: one inside, zero outside.
#[inline(never)]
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
/// share nodes, or that overlap, and say which faces touch along a line or at a point.
/// `ids` has the number of each node for all parts. Parts of different groups may be
/// anywhere.
pub fn check(
    parts: &[Prepared<'_>],
    groups: &[u32],
    surfaces: &[SurfaceMesh<'_>],
    ids: &[Vec<u32>],
    positions: &[Point3],
) -> Result<Vec<Line>, Fault> {
    let mut lines = Vec::new();
    let facets: Vec<Vec<Facet<'_, '_>>> = surfaces.iter().map(facets).collect();
    let boxes = |k: usize| {
        let own = facets[k].iter().map(|f| grown(box_around(f.at), f.off));
        own.collect::<Vec<_>>()
    };
    let boxes: Vec<_> = (0..parts.len()).map(boxes).collect();
    let trees: Vec<BoxTree> = boxes.iter().map(|all| BoxTree::new(all.clone())).collect();
    for b in 1..parts.len() {
        for a in (0..b).filter(|a| groups[*a] == groups[b]) {
            let least = apart(&parts[a], &parts[b]);
            if !grown(trees[a].bounds(), least).intersects(trees[b].bounds()) {
                continue;
            }
            let fault = |defect: WallDefect| (vec![a, b], MeshError::from(defect));
            let global = |k: usize, t: usize| surfaces[k].triangles[t].map(|v| ids[k][v as usize]);
            let mut left = MOST;
            let mut close: Vec<(f64, Point3, [usize; 2])> = Vec::new();
            // The least distance of each two faces.
            let mut best: HashMap<[u32; 2], (f64, Point3)> = HashMap::default();
            let touching = touching(&parts[a], &parts[b]);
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
                            let (s, t) = (&facets[a][i], &facets[b][j]);
                            let is_flat = s.off <= 0.0 && t.off <= 0.0;
                            // Curved ones can leave each other at a small angle, and
                            // then only these flat ones cross.
                            let inside = || {
                                s.inside(&surfaces[b], &facets[b], least)
                                    .or_else(|| t.inside(&surfaces[a], &facets[a], least))
                            };
                            let at = if is_flat { Some(s.at[0]) } else { inside() };
                            if let Some(at) = at {
                                return Err(fault(WallDefect::Overlap { at }));
                            }
                        }
                        continue;
                    }
                    let faces = [surfaces[a].tags[i], surfaces[b].tags[j]];
                    let before = best.get(&faces).map_or(least, |best| best.0);
                    if before <= touching && close.len() >= LOOKED_AT {
                        continue;
                    }
                    let enough = before.max(touching);
                    let found = nearest(&facets[a][i], &facets[b][j], enough, &mut left);
                    if let Some((d, at)) = found {
                        // Those as close as the closest one so far.
                        if d < before {
                            best.insert(faces, (d, at));
                        }
                        close.push((d, at, [i, j]));
                        left = left.min(MORE);
                    }
                    if left == 0 && close.is_empty() {
                        let at = positions[own[0] as usize];
                        return Err(fault(WallDefect::Unclear { at }));
                    }
                }
            }
            close.sort_by(|x, y| x.0.total_cmp(&y.0).then(x.2.cmp(&y.2)));
            if let Some(&(_, at, _)) = close.first() {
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
                let gap = best.values().filter(|best| best.0 > touching);
                let gap = gap.copied().min_by(|x, y| x.0.total_cmp(&y.0));
                if let Some((distance, at)) = gap {
                    return Err(fault(WallDefect::Gap {
                        at,
                        distance,
                        touching,
                        apart: least,
                    }));
                }
                // All triangles of those faces that are close.
                let mut pairs = Vec::new();
                for (i, bounds) in boxes[a].iter().enumerate() {
                    let own = global(a, i);
                    let mut near = Vec::new();
                    let reach = DEEP * touching;
                    trees[b].visit(grown(*bounds, reach), |j| near.push(j as usize));
                    near.sort_unstable();
                    near.retain(|&j| {
                        best.contains_key(&[surfaces[a].tags[i], surfaces[b].tags[j]])
                            && !global(b, j).iter().any(|v| own.contains(v))
                    });
                    pairs.extend(near.into_iter().map(|j| (&facets[a][i], &facets[b][j])));
                }
                let extent = parts[a].extent().min(parts[b].extent());
                let wide = WIDE * extent * extent;
                // Such as the same part twice, if its faces are round.
                let unsure = || {
                    let mut on = 0.0;
                    let both = pairs.iter().find(|(s, t)| {
                        on += on_one_side(s, t, touching);
                        on > wide
                    });
                    fault(
                        both.map_or(WallDefect::Line { at }, |(s, _)| WallDefect::Overlap {
                            at: s.center,
                        }),
                    )
                };
                if left == 0 {
                    return Err(unsure());
                }
                let mut left = MOST_BEHIND;
                let mut on = 0.0;
                for &(s, t) in &pairs {
                    for (s, t) in [(s, t), (t, s)] {
                        match sunk(s, t, touching, &mut left) {
                            Ok(None) => {}
                            Ok(Some(at)) => return Err(fault(WallDefect::Overlap { at })),
                            Err(()) => return Err(unsure()),
                        }
                    }
                    on += lies_on(s, t, touching).max(lies_on(t, s, touching));
                }
                if on > wide {
                    return Err(unsure());
                }
                let mut all: Vec<_> = best.into_iter().collect();
                all.sort_unstable_by_key(|(faces, _)| *faces);
                lines.extend(all.into_iter().map(|(faces, (_, at))| Line {
                    parts: [a, b],
                    faces,
                    at,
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
    Ok(lines)
}

fn facets<'s, 'a>(surface: &'s SurfaceMesh<'a>) -> Vec<Facet<'s, 'a>> {
    let mut on_edges: HashMap<[u32; 2], OnEdge<'s, 'a>> = HashMap::default();
    for curve in &surface.curves {
        for (v, s) in curve.nodes.windows(2).zip(curve.s.windows(2)) {
            on_edges.insert([v[0], v[1]], Some((&curve.carrier, [s[0], s[1]])));
            on_edges.insert([v[1], v[0]], Some((&curve.carrier, [s[1], s[0]])));
        }
    }
    let mut beyond: HashMap<[u32; 2], &'s FaceCarrier<'a>> = HashMap::default();
    for (t, &tag) in surface.triangles.iter().zip(&surface.tags) {
        for side in [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]] {
            if on_edges.contains_key(&side) {
                beyond.insert([side[1], side[0]], &surface.carriers[tag as usize]);
            }
        }
    }
    let all = surface.triangles.iter().zip(&surface.tags);
    all.map(|(t, &tag)| {
        let side = surface.sides[t[0] as usize]
            .iter()
            .find(|side| side.tag == tag);
        let at = t.map(|v| surface.positions[v as usize]);
        let face = &surface.carriers[tag as usize];
        let edges = [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]];
        let beyond = edges.map(|side| beyond.get(&side).copied());
        let rim = t.map(|v| surface.sides[v as usize].len() > 1);
        let edges = edges.map(|side| on_edges.get(&side).copied().flatten());
        Facet::new(at, face, side.map(|side| side.uv), edges, beyond, rim)
    })
    .collect()
}

/// Whether a place is further from a surface than it may be off its triangles.
#[inline(never)]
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
