//! Where a part is straight.
//!
//! A piece of the part between two planes square to a direction is straight if
//! every face and every edge in it runs along that direction: a length of
//! pipe, a bar, a rod. Its faces then have normals square to the direction and
//! its edges are lines. Both are looked at on the first triangulation and at
//! places in between; that nothing was missed is not proven. A wrong answer
//! could only cost quality, because every node is put on the exact faces and
//! every mesh is checked on them.

use openfea_tetra::math::{Point3, Vec3};

use crate::part::{Foot, Triangulation};
use crate::prepare::Prepared;
use crate::stretch::{Map, Mark, Run, Step};
use crate::surface::root;

/// Largest angle between a straight piece and its faces and edges, in radians.
const STRAIGHT: f64 = 1e-3;
/// A straight piece is used from this many times its width on.
const SLENDER: f64 = 6.0;
/// Growth of the stretch from one layer of a straight piece to the next.
const LAYER: f64 = 1.3;
/// Elements this many times larger than the part is wide are not reckoned
/// with, however large the size asked for.
const WIDEST: f64 = 3.0;
/// Most directions looked at from round faces, and as many from edges.
const WAYS: usize = 24;

/// What is needed to look for straight pieces of a part.
#[derive(Debug)]
pub struct Straights {
    /// The place on the face of each corner of each triangle of the first
    /// triangulation.
    feet: Vec<[Option<Foot>; 3]>,
    /// Points along the edges between two faces, straight in between.
    edges: Vec<Vec<Point3>>,
    /// Directions in which something may be straight.
    ways: Vec<Vec3>,
}

/// Part of a direction in which every face and edge is straight.
struct Gap {
    ends: [f64; 2],
    /// Width of the widest thing in it.
    width: f64,
    /// A point in the middle of that.
    middle: Point3,
}

impl Straights {
    pub fn new(prepared: &Prepared<'_>) -> Self {
        let start = &prepared.start;
        let feet: Vec<[Option<Foot>; 3]> = start
            .triangles
            .iter()
            .zip(&start.faces)
            .map(|(t, &face)| {
                let face = &prepared.faces[face as usize];
                t.map(|v| face.project(start.positions[v as usize], None))
            })
            .collect();
        let mut numbers: Vec<_> = prepared.edges.keys().copied().collect();
        numbers.sort_unstable();
        let edges: Vec<Vec<Point3>> = numbers
            .into_iter()
            .flat_map(|edge| prepared.pieces(edge))
            .map(|piece| piece.samples().to_vec())
            .collect();
        let ways = ways(start, &feet, &edges);
        Self { feet, edges, ways }
    }

    /// The map that draws the straight pieces together, by up to `stretch` in
    /// the middle of a long one, for elements of `size`. `None` if there are
    /// no such pieces.
    ///
    /// Next to the ends of a piece nothing changes over a length of its width.
    /// From there on the stretch grows by one per width.
    pub fn map(&self, prepared: &Prepared<'_>, stretch: f64, size: f64) -> Option<Map> {
        let mut map = Map::default();
        let mut positions = prepared.start.positions.clone();
        let mut edges = self.edges.clone();
        for &way in &self.ways {
            // A step moves what is beyond a piece as a whole, so the later
            // directions stay as they are.
            let mut marks: Vec<Mark> = Vec::new();
            let mut shift = 0.0;
            for gap in self.gaps(prepared, &map, &positions, &edges, way) {
                let [from, to] = gap.ends;
                let margin = size.clamp(gap.width, WIDEST * gap.width);
                let layers = layers(to - from, margin, stretch);
                let Some(&(_, peak)) = layers.iter().max_by(|a, b| a.1.total_cmp(&b.1)) else {
                    continue;
                };
                let centre = way.dot(Vec3(gap.middle.0));
                let on = |along: f64| map.lengthen(gap.middle + way * (along - centre));
                map.runs.push(Run {
                    ends: [layers[0].0, layers[layers.len() - 1].0].map(|along| on(from + along)),
                    factor: peak,
                });
                for (at, factor) in layers {
                    let long = from + at;
                    marks.push(Mark {
                        long,
                        short: marks
                            .last()
                            .map_or(long + shift, |m| (long - m.long) / m.factor + m.short),
                        factor,
                    });
                }
                shift = marks.last().map_or(0.0, |m| m.short - m.long);
            }
            if marks.is_empty() {
                continue;
            }
            let step = Step { way, marks };
            for p in positions.iter_mut().chain(edges.iter_mut().flatten()) {
                *p = step.shorten(*p);
            }
            map.steps.push(step);
        }
        (!map.steps.is_empty()).then_some(map)
    }

    /// The straight pieces along `way` that are long enough, in order.
    fn gaps(
        &self,
        prepared: &Prepared<'_>,
        map: &Map,
        positions: &[Point3],
        edges: &[Vec<Point3>],
        way: Vec3,
    ) -> Vec<Gap> {
        let along = |p: Point3| way.dot(Vec3(p.0));
        let runs_along = |foot: &Option<Foot>| {
            let normal = foot.as_ref().and_then(|f| f.normal);
            normal.is_some_and(|n| n.dot(way).abs() <= STRAIGHT)
        };
        // What is not straight, from one end to the other.
        let mut other: Vec<[f64; 2]> = Vec::new();
        for (t, feet) in prepared.start.triangles.iter().zip(&self.feet) {
            if !feet.iter().all(runs_along) {
                other.push(range(t.map(|v| along(positions[v as usize]))));
            }
        }
        for points in edges {
            for w in points.windows(2) {
                let step = w[1] - w[0];
                if step.cross(way).length() > STRAIGHT * step.length() {
                    other.push(range([along(w[0]), along(w[1])]));
                }
            }
        }
        other.sort_unstable_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
        let mut out = Vec::new();
        let mut end = f64::INFINITY;
        for [lo, hi] in other {
            if lo > end {
                out.extend(self.gap(prepared, map, positions, way, [end, lo]));
            }
            end = if end.is_finite() { end.max(hi) } else { hi };
        }
        out
    }

    /// The piece between two planes, if it is straight and long.
    fn gap(
        &self,
        prepared: &Prepared<'_>,
        map: &Map,
        positions: &[Point3],
        way: Vec3,
        [from, to]: [f64; 2],
    ) -> Option<Gap> {
        let length = to - from;
        let across = across(way);
        // Boxes around everything in between that hangs together there.
        let mut parent: Vec<u32> = (0..positions.len() as u32).collect();
        let mut inside: Vec<(u32, [Point3; 2])> = Vec::new();
        let start = &prepared.start;
        for ((t, &face), feet) in start.triangles.iter().zip(&start.faces).zip(&self.feet) {
            let ends = range(t.map(|v| way.dot(Vec3(positions[v as usize].0))));
            if ends[1] <= from + 1e-9 * length || ends[0] >= to - 1e-9 * length {
                continue;
            }
            let face = &prepared.faces[face as usize];
            for k in 0..3 {
                let (a, b) = (t[k], t[(k + 1) % 3]);
                let [p, q] = [a, b].map(|v| positions[v as usize]);
                let Some([p, q]) = between(p, q, way, [from, to]) else {
                    continue;
                };
                let (x, y) = (root(&mut parent, a), root(&mut parent, b));
                parent[x.max(y) as usize] = x.min(y);
                inside.push((a, [p, q]));
                if face.is_planar() {
                    continue;
                }
                let near = feet[k].map(|f| f.uv);
                for f in [0.2, 0.4, 0.6, 0.8] {
                    let at = map.lengthen(p + (q - p) * f);
                    let normal = face.project(at, near).and_then(|foot| foot.normal);
                    if normal.is_none_or(|n| n.dot(way).abs() > STRAIGHT) {
                        return None;
                    }
                }
            }
        }
        let mut boxes: Vec<(u32, [[f64; 2]; 2])> = Vec::new();
        inside.sort_by_key(|(v, _)| root(&mut parent, *v));
        for (v, ends) in &inside {
            let piece = root(&mut parent, *v);
            if boxes.last().is_none_or(|b| b.0 != piece) {
                boxes.push((piece, [[f64::INFINITY, f64::NEG_INFINITY]; 2]));
            }
            if let Some((_, sides)) = boxes.last_mut() {
                for (side, axis) in sides.iter_mut().zip(across) {
                    for p in ends {
                        let x = axis.dot(Vec3(p.0));
                        *side = [side[0].min(x), side[1].max(x)];
                    }
                }
            }
        }
        let wide =
            |sides: &[[f64; 2]; 2]| (sides[0][1] - sides[0][0]).max(sides[1][1] - sides[1][0]);
        let (_, widest) = boxes
            .iter()
            .max_by(|a, b| wide(&a.1).total_cmp(&wide(&b.1)))?;
        let width = wide(widest);
        let centre = |k: usize| across[k] * f64::midpoint(widest[k][0], widest[k][1]);
        (width > 0.0 && length >= SLENDER * width).then(|| Gap {
            ends: [from, to],
            width,
            middle: Point3((way * f64::midpoint(from, to) + centre(0) + centre(1)).0),
        })
    }
}

/// Places in a straight piece where the stretch changes, from its start, and
/// the stretch from there on. The last one is where it ends.
fn layers(length: f64, margin: f64, stretch: f64) -> Vec<(f64, f64)> {
    let mut up: Vec<(f64, f64)> = Vec::new();
    let count = (stretch.ln() / LAYER.ln()).round().max(1.0) as i32;
    for i in 1..=count {
        let factor = if i == count { stretch } else { LAYER.powi(i) };
        let at = margin * factor;
        if at >= 0.5 * length {
            break;
        }
        up.push((at, factor));
    }
    let mut out = up.clone();
    for i in (0..up.len()).rev() {
        let before = if i > 0 { up[i - 1].1 } else { 1.0 };
        out.push((length - up[i].0, before));
    }
    out
}

fn range<const N: usize>(all: [f64; N]) -> [f64; 2] {
    all.iter()
        .fold([f64::INFINITY, f64::NEG_INFINITY], |[lo, hi], x| {
            [lo.min(*x), hi.max(*x)]
        })
}

/// The part of a line between two planes square to `way`.
fn between(p: Point3, q: Point3, way: Vec3, [from, to]: [f64; 2]) -> Option<[Point3; 2]> {
    let [a, b] = [p, q].map(|p| way.dot(Vec3(p.0)));
    if a.max(b) <= from || a.min(b) >= to {
        return None;
    }
    let at = |x: f64| {
        let f = if (b - a).abs() > 0.0 {
            ((x - a) / (b - a)).clamp(0.0, 1.0)
        } else {
            0.0
        };
        p + (q - p) * f
    };
    Some([a, b].map(|x| at(x.clamp(from, to))))
}

/// Two directions square to `way` and to each other.
fn across(way: Vec3) -> [Vec3; 2] {
    let least = (0..3)
        .min_by(|&a, &b| way.0[a].abs().total_cmp(&way.0[b].abs()))
        .unwrap_or(0);
    let mut axis = [0.0; 3];
    axis[least] = 1.0;
    let first = way.cross(Vec3(axis));
    let first = first * (1.0 / first.length());
    [first, way.cross(first)]
}

/// Directions in which long parts of the solid may run, the likeliest first:
/// those that round faces keep between two corners of a long triangle, and
/// those of the long straight edges.
fn ways(start: &Triangulation, feet: &[[Option<Foot>; 3]], edges: &[Vec<Point3>]) -> Vec<Vec3> {
    let mut round: Vec<(f64, Vec3)> = Vec::new();
    for (t, feet) in start.triangles.iter().zip(feet) {
        let p = t.map(|v| start.positions[v as usize]);
        let normals = feet.map(|f| f.and_then(|f| f.normal));
        let turned = [(0, 1), (1, 2), (2, 0)]
            .into_iter()
            .filter_map(|(i, j)| Some(normals[i]?.cross(normals[j]?)))
            .max_by(|a, b| a.length().total_cmp(&b.length()));
        let Some(way) = turned
            .filter(|c| c.length() > 0.02)
            .and_then(Vec3::normalize)
        else {
            continue;
        };
        let [lo, hi] = range(p.map(|p| way.dot(Vec3(p.0))));
        let area = 0.5 * (p[1] - p[0]).cross(p[2] - p[0]).length();
        // Longer than it is wide.
        if (hi - lo).powi(2) > 2.0 * area {
            round.push((area, way));
        }
    }
    let mut lines: Vec<(f64, Vec3)> = Vec::new();
    for points in edges {
        let (Some(first), Some(last)) = (points.first(), points.last()) else {
            continue;
        };
        let chord = *last - *first;
        let straight =
            |p: &Point3| (*p - *first).cross(chord).length() <= STRAIGHT * chord.dot(chord);
        if let Some(way) = chord.normalize()
            && points.iter().all(straight)
        {
            lines.push((chord.length(), way));
        }
    }
    let mut out: Vec<Vec3> = Vec::new();
    for list in [round, lines] {
        out.extend(heaviest(list));
    }
    let mut kept: Vec<Vec3> = Vec::new();
    for way in out {
        if kept.iter().all(|k| k.cross(way).length() > STRAIGHT) {
            kept.push(way);
        }
    }
    kept
}

/// The directions with the largest sums of weights, without a sign.
fn heaviest(mut list: Vec<(f64, Vec3)>) -> Vec<Vec3> {
    list.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut sums: Vec<(f64, Vec3)> = Vec::new();
    for (weight, way) in list {
        let known = sums
            .iter()
            .position(|(_, known)| known.cross(way).length() <= STRAIGHT);
        if let Some(i) = known {
            sums[i].0 += weight;
        } else if sums.len() < 20 * WAYS {
            // Around a bend every triangle has a direction of its own.
            sums.push((weight, way));
        }
    }
    sums.sort_by(|a, b| b.0.total_cmp(&a.0));
    sums.truncate(WAYS);
    sums.into_iter().map(|(_, way)| way).collect()
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::remus::shapes;

    #[test]
    fn the_stretch_grows_by_one_per_width_and_falls_again() {
        for (length, stretch) in [(100.0, 4.0), (100.0, 1.05), (7.0, 4.0), (2.5, 4.0)] {
            let all = layers(length, 1.0, stretch);
            assert!(all.windows(2).all(|w| w[0].0 < w[1].0), "{all:?}");
            let mut before = 1.0;
            for (at, factor) in &all {
                let ratio: f64 = factor / before;
                assert!(ratio.max(1.0 / ratio) <= LAYER.powf(1.5) + 1e-12);
                let from_the_end = at.min(length - at);
                assert!(factor.max(before) <= from_the_end + 1e-9);
                before = *factor;
            }
            assert!(all.iter().all(|(_, f)| *f <= stretch));
            assert!(all.last().is_none_or(|(_, f)| *f <= 1.0));
            assert_eq!(all.is_empty(), length < 2.0 * LAYER);
        }
    }

    #[test]
    fn round_and_short_parts_have_no_straight_piece() {
        for shape in [shapes::torus(8.0, 2.0), shapes::sphere(5.0, 16)] {
            let part = shape.part();
            let prepared = Prepared::new(&part).unwrap();
            assert!(prepared.map(4.0, 1.0).is_none());
            assert!((prepared.kept(4.0, 1.0) - 1.0).abs() < 1e-12);
        }
    }
}
