//! Sharp edges inside one face.
//!
//! A spline can have a kink where two of its pieces meet, or where its two
//! ends close a loop. Such an edge is no edge between two faces, so nothing
//! would hold a node on it and the mesh would cut it off. The files that have
//! one are refused.
//!
//! For every line between two pieces the control points tell where the surface
//! turns sharply. It is refused if the face lies on both sides of
//! such a place. That is known from the parameters of a triangulation of the
//! face and from the exact edges around it, so it does not depend on the size
//! of the elements.
//!
//! Beside such a line the surface leaves it towards the first row of Bézier
//! points that is somewhere else. With the direction of the line itself that
//! gives the normal on either side, as a polynomial along the line. The
//! polynomials of both sides are bounded by their own Bézier points, and where
//! that does not decide whether the surface turns, the line is halved (Farin,
//! Curves and Surfaces for CAGD). So no bend is missed between two samples,
//! and no derivative is read where it is nothing but rounding. The Bézier
//! points of a piece are the values of its polar form at the ends of the piece
//! (Ramshaw, 1989).
//!
//! A surface can also have a kink within a piece, where it stands still. That
//! is looked for in the way the normal turns between neighbouring triangles.
//! Halving the way between them again and again halves the turn as well on a
//! smooth face, however tight its bend, but not at a kink. The way goes along
//! the surface: straight across, the two walls of a slot would look like the
//! sides of a blade.

use openfea_tetra::math::{HashMap, Point3, Vec3};

use crate::MeshError;
use crate::carrier::{EdgeCarrier, FaceCarrier, LARGEST_KINK, Place, distance};
use crate::nearest::{Patch, is_closed};
use crate::part::{Part, Triangulation};

/// How often the way between two triangles is halved.
const HALVINGS: usize = 20;
/// How far a face has to reach on both sides of a line, as a part of the
/// largest side of the part. An edge of the part may be this far from the
/// line and still be meant to run along it.
const REACH: f64 = 1e-4;
/// How often a line is halved within one piece at the most. Halving normally
/// ends with the length of a part, but with weights that differ strongly
/// nearly all the length may lie within a tiny range of the parameter.
const LINE_HALVINGS: usize = 60;
/// Below this part of the largest side of the part, places are one.
const SMALLEST: f64 = 1e-6;
/// The sine of the angle at which a surface leaves a line along the line.
const ALONG: f64 = 1e-6;

fn turn(a: &Place, b: &Place) -> f64 {
    match (a.normal, b.normal) {
        (Some(a), Some(b)) => angle(a, b),
        _ => 0.0,
    }
}

/// Refuse a part with a sharp edge inside a face. `extent` is the largest
/// side of the part.
///
/// # Errors
/// [`MeshError::SharpInside`] with the face and a place on the edge.
pub(crate) fn refuse_creases(
    part: &dyn Part,
    faces: &[FaceCarrier<'_>],
    edges: &HashMap<u32, Vec<EdgeCarrier<'_>>>,
    start: &Triangulation,
    extent: f64,
) -> Result<(), MeshError> {
    for (tag, face) in faces.iter().enumerate() {
        let tag = tag as u32;
        let Some(patch) = face.patch() else {
            continue;
        };
        let rims = part.face_edges(tag).iter();
        let region = Region {
            face,
            patch,
            net: Net::new(patch, extent),
            closed: is_closed(patch),
            tag,
            start,
            rims: rims.filter_map(|e| edges.get(e)).flatten().collect(),
            reach: REACH * extent,
        };
        if let Some((at, turned)) = region.kink() {
            return Err(sharp(tag, at, turned));
        }
    }
    turns_of_the_normal(faces, start)
}

fn sharp(face: u32, at: Point3, angle: f64) -> MeshError {
    MeshError::SharpInside {
        face,
        at,
        angle: angle.to_degrees(),
    }
}

/// A line on a patch where one parameter does not change, and where it is
/// sharp.
struct Line {
    joint: Joint,
    /// The parameter that does not change on it.
    axis: usize,
    /// Its value, on both sides of the line. The two differ at the seam of a
    /// closed surface.
    at: [f64; 2],
    /// Ranges of the other parameter.
    sharp: Vec<[f64; 2]>,
}

impl Line {
    fn is_seam(&self) -> bool {
        self.at[0] > self.at[1]
    }

    fn uv(&self, across: f64, along: f64) -> (f64, f64) {
        if self.axis == 0 {
            (across, along)
        } else {
            (along, across)
        }
    }
}

/// One face over its patch.
struct Region<'r, 'a> {
    face: &'r FaceCarrier<'a>,
    patch: &'r dyn Patch,
    net: Net<'r>,
    /// Whether the two ends of each parameter are the same line.
    closed: [bool; 2],
    tag: u32,
    start: &'r Triangulation,
    rims: Vec<&'r EdgeCarrier<'a>>,
    reach: f64,
}

impl Region<'_, '_> {
    /// A place where the face turns sharply, and by how much.
    fn kink(&self) -> Option<(Point3, f64)> {
        let lines: Vec<Line> = self
            .net
            .joints(self.closed)
            .into_iter()
            .map(|joint| Line {
                axis: joint.axis,
                at: self.net.at(&joint),
                sharp: self.net.sharp(&joint, self.reach),
                joint,
            })
            .filter(|line| !line.sharp.is_empty())
            .collect();
        if lines.is_empty() {
            return None;
        }
        let triangles = self.triangles();
        lines.iter().find_map(|line| {
            self.inside(line, &triangles)
                .or_else(|| self.across_rims(line))
        })
    }

    /// Whether two places are the same, as far as edges are ever exact.
    fn is_at(&self, uv: [f64; 2], p: Point3) -> bool {
        distance(self.patch.at(uv[0], uv[1]), p) <= self.reach
    }

    /// The triangles of the face in the plane of the parameters. Beyond a
    /// seam they go on outside the range.
    fn triangles(&self) -> Vec<[[f64; 2]; 3]> {
        let domain = self.patch.domain();
        let period = self.periods();
        let corners = self.start.triangles.iter().zip(&self.start.faces);
        corners
            .filter(|(_, face)| **face == self.tag)
            .filter_map(|(t, _)| {
                let at = t.map(|v| self.start.positions[v as usize]);
                let mut uv = [[0.0; 2]; 3];
                for k in 0..3 {
                    let foot = self.face.project(at[k], None)?;
                    uv[k] = [foot.uv.0, foot.uv.1];
                }
                for axis in 0..2 {
                    // At a pole the parameter around it can be anything.
                    let old = uv;
                    for k in 0..3 {
                        let mean = f64::midpoint(old[(k + 1) % 3][axis], old[(k + 2) % 3][axis]);
                        let mut moved = old[k];
                        moved[axis] = mean;
                        if self.is_at(moved, at[k]) {
                            uv[k][axis] = mean;
                        }
                    }
                    let top = uv.iter().map(|p| p[axis]).fold(domain[axis].0, f64::max);
                    for p in &mut uv {
                        if period[axis] > 0.0 && top - p[axis] > 0.5 * period[axis] {
                            p[axis] += period[axis];
                        }
                    }
                }
                Some(uv)
            })
            .collect()
    }

    fn periods(&self) -> [f64; 2] {
        let domain = self.patch.domain();
        [0, 1].map(|k| {
            if self.closed[k] {
                domain[k].1 - domain[k].0
            } else {
                0.0
            }
        })
    }

    /// Parameters that are clearly beside the line, but no further off than
    /// an edge may be from where it is meant to be.
    fn beside(&self, line: &Line, side: usize, along: f64) -> (f64, f64) {
        let on = |x: f64| {
            let (u, v) = line.uv(x, along);
            self.patch.at(u, v)
        };
        let from = on(line.at[side]);
        let mut at = line.at[side];
        for [near, far] in self.net.ends(&line.joint, side) {
            let is_close = |f: f64| distance(on((far - near) * f + near), from) <= self.reach;
            let (mut close, mut beyond) = (0.0, 0.25);
            if is_close(beyond) {
                close = beyond;
            } else {
                for _ in 0..50 {
                    let middle = f64::midpoint(close, beyond);
                    if is_close(middle) {
                        close = middle;
                    } else {
                        beyond = middle;
                    }
                }
            }
            at = (far - near) * close + near;
            // A piece as small as a point is part of the line.
            if distance(on(at), from) > 0.25 * self.reach || !is_close(1.0) {
                break;
            }
        }
        line.uv(at, along)
    }

    /// A kink on the line with triangles of the face on both sides of it.
    fn inside(&self, line: &Line, triangles: &[[[f64; 2]; 3]]) -> Option<(Point3, f64)> {
        let (a, b) = (line.axis, 1 - line.axis);
        let period = self.periods();
        let near = [0, 1]
            .into_iter()
            .filter_map(|side| self.net.ends(&line.joint, side).next())
            .map(|[from, to]| 0.25 * (to - from).abs())
            .fold(0.0, f64::max);
        let is_near = |x: f64, t: &[[f64; 2]; 3]| {
            t.iter().any(|p| p[a] >= x - near) && t.iter().any(|p| p[a] <= x + near)
        };
        let covered = |(u, v): (f64, f64)| {
            let mut places = vec![[u, v]];
            for axis in 0..2 {
                for k in 0..places.len() {
                    if period[axis] > 0.0 {
                        let mut p = places[k];
                        p[axis] += period[axis];
                        places.push(p);
                    }
                }
            }
            triangles
                .iter()
                .any(|t| places.iter().any(|p| holds(t, *p)))
        };
        for t in triangles {
            if !line.at.iter().any(|&x| is_near(x, t)) {
                continue;
            }
            let lo = t.iter().map(|p| p[b]).fold(f64::INFINITY, f64::min);
            let hi = t.iter().map(|p| p[b]).fold(f64::NEG_INFINITY, f64::max);
            let turns = line.sharp.iter().flat_map(|r| [(r, 0.0), (r, period[b])]);
            for ([from, to], turn) in turns {
                // The part of the triangle where the line is sharp.
                let (from, to) = ((lo - turn).max(*from), (hi - turn).min(*to));
                if from > to {
                    continue;
                }
                for k in 0..5 {
                    let along = (to - from) * (f64::from(k) + 0.5) / 5.0 + from;
                    let turned = self.net.turn(&line.joint, along);
                    if turned > LARGEST_KINK
                        && [0, 1]
                            .into_iter()
                            .all(|side| covered(self.beside(line, side, along)))
                    {
                        let (u, v) = line.uv(line.at[0], along);
                        return Some((self.patch.at(u, v), turned));
                    }
                }
            }
        }
        None
    }

    /// A kink where an edge of the face runs from one side of the line to the
    /// other. Between two nodes on a round edge the triangles leave out a
    /// little of the face.
    fn across_rims(&self, line: &Line) -> Option<(Point3, f64)> {
        let (a, b) = (line.axis, 1 - line.axis);
        let period = self.periods();
        if line.is_seam() {
            return None;
        }
        for rim in &self.rims {
            let mut last: Option<([f64; 2], f64)> = None;
            for &p in rim.samples() {
                let near = last.map(|(uv, _)| (uv[0], uv[1]));
                let foot = self.face.project(p, near)?;
                let uv = [foot.uv.0, foot.uv.1];
                // How far beside the line, and on which side.
                let side = |x: f64| {
                    let mut on = uv;
                    on[a] = x;
                    let away = distance(self.patch.at(on[0], on[1]), foot.point);
                    if uv[a] < x { -away } else { away }
                };
                let off = side(line.at[0]);
                if off.abs() <= self.reach {
                    continue;
                }
                if let Some((before, off_before)) = last
                    && off * off_before < 0.0
                    && (period[a] <= 0.0 || (uv[a] - before[a]).abs() <= 0.5 * period[a])
                {
                    let f = off_before.abs() / (off_before.abs() + off.abs());
                    let along = (uv[b] - before[b]) * f + before[b];
                    let turned = self.net.turn(&line.joint, along);
                    if turned > LARGEST_KINK {
                        let (u, v) = line.uv(line.at[0], along);
                        return Some((self.patch.at(u, v), turned));
                    }
                }
                last = Some((uv, off));
            }
        }
        None
    }
}

/// Whether a triangle has a point inside it or on its border.
fn holds(t: &[[f64; 2]; 3], p: [f64; 2]) -> bool {
    let turn = |k: usize| {
        let (a, b) = (t[k], t[(k + 1) % 3]);
        (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
    };
    let s = [turn(0), turn(1), turn(2)];
    let area = (s[0] + s[1] + s[2]).abs();
    let slack = 1e-9 * area;
    area > 0.0 && (s.iter().all(|x| *x >= -slack) || s.iter().all(|x| *x <= slack))
}

/// Refuse a fitted face whose normal jumps between two triangles.
fn turns_of_the_normal(faces: &[FaceCarrier<'_>], start: &Triangulation) -> Result<(), MeshError> {
    let mut centres: Vec<Option<Place>> = Vec::with_capacity(start.triangles.len());
    let mut sides: HashMap<(u32, u32), usize> = HashMap::default();
    for (i, (t, &tag)) in start.triangles.iter().zip(&start.faces).enumerate() {
        let face = &faces[tag as usize];
        if !face.is_fitted() {
            centres.push(None);
            continue;
        }
        let [a, b, c] = t.map(|v| start.positions[v as usize]);
        let sum: Vec3 = (b - a) + (c - a);
        let centre = face.project(a + sum * (1.0 / 3.0), None).map(|foot| Place {
            at: foot.point,
            uv: foot.uv,
            normal: foot.normal,
        });
        centres.push(centre);
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            let Some(other) = sides.insert((a.min(b), a.max(b)), i) else {
                continue;
            };
            if start.faces[other] != tag {
                continue;
            }
            let (Some(mut p), Some(mut q)) = (centres[i], centres[other]) else {
                continue;
            };
            let mut halvings = 0;
            let mut angle = turn(&p, &q);
            while angle > LARGEST_KINK && halvings < HALVINGS {
                let Some(half) = face.along(p, q, 0.5) else {
                    break;
                };
                let (before, after) = (turn(&p, &half), turn(&half, &q));
                if before > after {
                    (q, angle) = (half, before);
                } else {
                    (p, angle) = (half, after);
                }
                halvings += 1;
            }
            if angle > LARGEST_KINK {
                return Err(sharp(tag, p.at, angle));
            }
        }
    }
    Ok(())
}

/// A point times its weight, and the weight.
type Weighted = [f64; 4];
/// Bézier points along a line: those of the line itself, then the rows beside
/// it, each further away.
type Rows = Vec<Vec<Weighted>>;

/// The control points of a spline around a place in the middle of them.
struct Net<'a> {
    knots: [&'a [f64]; 2],
    degrees: [usize; 2],
    /// By the first parameter, then the second.
    points: Vec<Vec<Weighted>>,
    /// Pieces of both parameters: the knot where one starts, and its ends.
    pieces: [Vec<Piece>; 2],
    /// Below this two places are one.
    tiny: f64,
}

#[derive(Clone, Copy)]
struct Piece {
    knot: usize,
    ends: [f64; 2],
}

/// Two pieces that meet at a line, and all beyond them.
#[derive(Clone, Copy)]
struct Joint {
    /// Which parameter is the same all along the line.
    axis: usize,
    /// The first piece on either side.
    pieces: [usize; 2],
    /// Whether the knots there let the surface turn wherever it wants.
    is_full: bool,
}

/// The rows on both sides over a part of the line.
struct Cell {
    ends: [f64; 2],
    sides: [Rows; 2],
}

impl<'a> Net<'a> {
    /// `extent` is the largest side of the part.
    fn new(patch: &'a dyn Patch, extent: f64) -> Self {
        let (knots, degrees) = (patch.knots(), patch.degrees());
        let controls = patch.controls();
        let all = || controls.iter().flatten();
        let origin = controls[0][0].0;
        let heaviest = all().map(|c| c.1).fold(0.0, f64::max);
        let furthest = all().flat_map(|c| c.0.0).fold(0.0, |m, c| c.abs().max(m));
        let points = controls
            .iter()
            .map(|row| {
                row.iter()
                    .map(|&(p, w)| {
                        let (d, w) = (p - origin, w / heaviest);
                        [d.0[0] * w, d.0[1] * w, d.0[2] * w, w]
                    })
                    .collect()
            })
            .collect();
        let pieces = [0, 1].map(|axis| {
            let (all, degree) = (knots[axis], degrees[axis]);
            (degree..all.len() - degree - 1)
                .filter(|&i| all[i] < all[i + 1])
                .map(|i| Piece {
                    knot: i,
                    ends: [all[i], all[i + 1]],
                })
                .collect()
        });
        Self {
            knots,
            degrees,
            points,
            pieces,
            // Smaller than anything a mesh could follow, and far above the
            // rounding of coordinates.
            tiny: SMALLEST * extent + 1e-12 * furthest,
        }
    }

    /// All lines between two pieces, and with `closed` those where the ends of
    /// a parameter meet.
    fn joints(&self, closed: [bool; 2]) -> Vec<Joint> {
        let mut out = Vec::new();
        for (axis, &is_closed) in closed.iter().enumerate() {
            let count = self.pieces[axis].len();
            for i in 1..count {
                let at = self.pieces[axis][i].ends[0];
                let same = |k: &&f64| k.to_bits() == at.to_bits();
                let repeats = self.knots[axis].iter().filter(same).count();
                out.push(Joint {
                    axis,
                    pieces: [i - 1, i],
                    is_full: repeats >= self.degrees[axis],
                });
            }
            if is_closed {
                out.push(Joint {
                    axis,
                    pieces: [count - 1, 0],
                    is_full: true,
                });
            }
        }
        out
    }

    /// Where the pieces of a joint end at the line: the same parameter on both
    /// sides, or both ends of its range.
    fn at(&self, joint: &Joint) -> [f64; 2] {
        let [a, b] = joint.pieces;
        [
            self.pieces[joint.axis][a].ends[1],
            self.pieces[joint.axis][b].ends[0],
        ]
    }

    /// The pieces on one side of a joint, outwards from it.
    fn outwards(&self, joint: &Joint, side: usize) -> impl Iterator<Item = Piece> + '_ {
        let (all, first) = (&self.pieces[joint.axis], joint.pieces[side]);
        (0..all.len()).map_while(move |i| {
            let i = if side == 0 {
                first.checked_sub(i)
            } else {
                Some(first + i)
            };
            all.get(i?).copied()
        })
    }

    /// The ends of the pieces on one side of a joint: the closer one first.
    fn ends(&self, joint: &Joint, side: usize) -> impl Iterator<Item = [f64; 2]> + '_ {
        self.outwards(joint, side).map(move |p| {
            let [a, b] = p.ends;
            if side == 0 { [b, a] } else { [a, b] }
        })
    }

    /// The parts of a joint where the surface turns too sharply, as ranges of
    /// the other parameter.
    fn sharp(&self, joint: &Joint, reach: f64) -> Vec<[f64; 2]> {
        let mut out: Vec<[f64; 2]> = Vec::new();
        let rows = [0, 1].map(|side| self.rows(joint, side, 1));
        for i in 0..self.pieces[1 - joint.axis].len() {
            // With fewer knots both sides leave the line the same way, unless
            // the surface stands still there or a piece is too small to see.
            let moves = |rows: &Rows| {
                let rows = self.over(joint, rows, i);
                let apart = distances(&rows[0], &rows[1]);
                apart.into_iter().all(|d| d > self.tiny)
            };
            if !joint.is_full && rows.iter().all(|r| r.first().is_some_and(&moves)) {
                continue;
            }
            let Some(cell) = self.cell(joint, i, &rows) else {
                continue;
            };
            let mut stack = vec![(cell, 0)];
            while let Some((cell, halvings)) = stack.pop() {
                // Also ends if the length is no number.
                let is_long = cell.length() > reach;
                match cell.verdict(self.tiny, halvings == LINE_HALVINGS || !is_long) {
                    Some(false) => {}
                    Some(true) => match out.last_mut() {
                        Some(last) if last[1].to_bits() == cell.ends[0].to_bits() => {
                            last[1] = cell.ends[1];
                        }
                        _ => out.push(cell.ends),
                    },
                    None => {
                        let [a, b] = cell.halves();
                        stack.extend([(b, halvings + 1), (a, halvings + 1)]);
                    }
                }
            }
        }
        out
    }

    /// Turn of the surface across a joint at one place.
    fn turn(&self, joint: &Joint, along: f64) -> f64 {
        let pieces = &self.pieces[1 - joint.axis];
        let i = pieces.partition_point(|p| p.ends[1] < along);
        let i = i.min(pieces.len() - 1);
        let rows = [0, 1].map(|side| self.rows(joint, side, 1));
        let normals = self
            .cell(joint, i, &rows)
            .and_then(|cell| cell.normals(self.tiny));
        let [a, b] = pieces[i].ends;
        let f = ((along - a) / (b - a)).clamp(0.0, 1.0);
        normals.map_or(0.0, |[a, b]| angle(value(&a, f), value(&b, f)))
    }

    /// The rows of the first `count` pieces on one side, still splines along
    /// the line.
    fn rows(&self, joint: &Joint, side: usize, count: usize) -> Vec<Rows> {
        self.outwards(joint, side)
            .take(count)
            .map(|p| self.rows_of(joint.axis, side, p))
            .collect()
    }

    fn rows_of(&self, axis: usize, side: usize, piece: Piece) -> Rows {
        let degree = self.degrees[axis];
        let [near, far] = if side == 0 {
            [piece.ends[1], piece.ends[0]]
        } else {
            piece.ends
        };
        let across = if axis == 0 {
            self.points[0].len()
        } else {
            self.points.len()
        };
        let first = piece.knot - degree;
        (0..=degree)
            .map(|k| {
                (0..across)
                    .map(|j| {
                        let column = (first..=piece.knot).map(|i| {
                            if axis == 0 {
                                self.points[i][j]
                            } else {
                                self.points[j][i]
                            }
                        });
                        let turned = |r: usize| if r < k { far } else { near };
                        blossom(self.knots[axis], piece.knot, column.collect(), turned)
                    })
                    .collect()
            })
            .collect()
    }

    /// The Bézier points of rows over one piece of the other parameter.
    fn over(&self, joint: &Joint, rows: &Rows, i: usize) -> Rows {
        let other = 1 - joint.axis;
        let (degree, piece) = (self.degrees[other], self.pieces[other][i]);
        rows.iter()
            .map(|row| {
                let part = &row[piece.knot - degree..=piece.knot];
                (0..=degree)
                    .map(|k| {
                        let to = |r: usize| piece.ends[usize::from(r < k)];
                        blossom(self.knots[other], piece.knot, part.to_vec(), to)
                    })
                    .collect()
            })
            .collect()
    }

    /// Both sides of a joint over one piece of the other parameter. A piece
    /// that is no larger than a point there belongs to the line, and the next
    /// one counts. None if there is nothing beside the line.
    fn cell(&self, joint: &Joint, i: usize, first: &[Vec<Rows>; 2]) -> Option<Cell> {
        let side = |side: usize| {
            let known = first[side].iter().cloned();
            let more = self
                .outwards(joint, side)
                .skip(first[side].len())
                .map(|p| self.rows_of(joint.axis, side, p));
            let mut all = known.chain(more).map(|rows| self.over(joint, &rows, i));
            all.find(|rows| {
                let mut beside = rows[1..].iter().flat_map(|r| distances(&rows[0], r));
                beside.any(|d| d > self.tiny)
            })
        };
        Some(Cell {
            ends: self.pieces[1 - joint.axis][i].ends,
            sides: [side(0)?, side(1)?],
        })
    }
}

impl Cell {
    /// Upper bound for the length of the line.
    fn length(&self) -> f64 {
        let line = &self.sides[0][0];
        line.windows(2)
            .map(|w| (place(&w[1]) - place(&w[0])).length())
            .sum()
    }

    /// Whether the surface turns too sharply all along the line, or nowhere,
    /// or neither is known. With `last` it has to be decided.
    fn verdict(&self, tiny: f64, last: bool) -> Option<bool> {
        let Some([a, b]) = self.normals(tiny) else {
            return Some(false);
        };
        let sample = || {
            [0.0, 0.5, 1.0]
                .into_iter()
                .any(|f| angle(value(&a, f), value(&b, f)) > LARGEST_KINK)
        };
        let ((Some(p), wide_p), (Some(q), wide_q)) = (cone(&a), cone(&b)) else {
            return last.then(sample);
        };
        let (between, spread) = (angle(p, q), wide_p + wide_q);
        if between - spread > LARGEST_KINK {
            return Some(true);
        }
        if between + spread <= LARGEST_KINK {
            return Some(false);
        }
        if between + spread < std::f64::consts::FRAC_PI_2 {
            // The cross product of the normals, over the least they can be.
            let least = |n: &[Vec3], axis: Vec3| {
                n.iter().map(|c| c.dot(axis)).fold(f64::INFINITY, f64::min)
            };
            let most = times(&a, &b, |a, b| (a.cross(b), 0.0))
                .iter()
                .map(|c| c.length())
                .fold(0.0, f64::max);
            if most <= LARGEST_KINK.sin() * least(&a, p) * least(&b, q) {
                return Some(false);
            }
        }
        last.then(sample)
    }

    /// The normals on both sides, both turned the same way.
    fn normals(&self, tiny: f64) -> Option<[Vec<Vec3>; 2]> {
        let [mut a, b] = [normal(&self.sides[0], tiny)?, normal(&self.sides[1], tiny)?];
        for n in &mut a {
            *n = -*n;
        }
        Some([a, b])
    }

    fn halves(&self) -> [Self; 2] {
        let [a, b] = self.ends;
        let middle = f64::midpoint(a, b);
        let [mut low, mut high] = [[a, middle], [middle, b]].map(|ends| Self {
            ends,
            sides: [Vec::new(), Vec::new()],
        });
        for (side, rows) in self.sides.iter().enumerate() {
            for row in rows {
                let (first, second) = split(row);
                low.sides[side].push(first);
                high.sides[side].push(second);
            }
        }
        [low, high]
    }
}

/// A normal of the surface beside a line, times something positive: which way
/// it leaves the line, times which way the line runs. None if there is none.
fn normal(rows: &Rows, tiny: f64) -> Option<Vec<Vec3>> {
    let line = &rows[0];
    let beside = rows[1..]
        .iter()
        .find(|r| distances(line, r).into_iter().any(|d| d > tiny))?;
    // From one place to another, times both weights. Less than `tiny` times
    // both weights is no way at all.
    let from_to = |p: Weighted, q: Weighted| {
        let way = Vec3([0, 1, 2].map(|k| q[k] * p[3] - p[k] * q[3]));
        (way, tiny * p[3] * q[3])
    };
    let across = |a: Vec3, b: Vec3| (a.cross(b), ALONG * a.length() * b.length());
    let away = times(line, beside, from_to);
    let is_point = line
        .iter()
        .all(|p| (place(p) - place(&line[0])).length() <= tiny);
    let out = if is_point {
        // Around a pole the surface runs across the way it leaves it.
        change(&away, across)
    } else {
        times(&away, &change(line, from_to), across)
    };
    out.iter().any(|n| n.length() > 0.0).then_some(out)
}

/// An axis, and how far the vectors lean away from it. All they can be mixed
/// to lies within that, if it is less than a right angle.
fn cone(all: &[Vec3]) -> (Option<Vec3>, f64) {
    let units: Vec<Vec3> = all.iter().filter_map(|v| v.normalize()).collect();
    let sum = units
        .iter()
        .fold(Vec3::new(0.0, 0.0, 0.0), |sum, u| sum + *u);
    let Some(axis) = sum.normalize() else {
        return (None, 0.0);
    };
    let widest = units.iter().map(|u| angle(axis, *u)).fold(0.0, f64::max);
    if widest < std::f64::consts::FRAC_PI_2 {
        (Some(axis), widest)
    } else {
        (None, 0.0)
    }
}

fn angle(a: Vec3, b: Vec3) -> f64 {
    a.cross(b).length().atan2(a.dot(b))
}

/// Where a weighted point is.
fn place(p: &Weighted) -> Point3 {
    Point3::new(p[0] / p[3], p[1] / p[3], p[2] / p[3])
}

fn distances(a: &[Weighted], b: &[Weighted]) -> Vec<f64> {
    a.iter()
        .zip(b)
        .map(|(a, b)| (place(b) - place(a)).length())
        .collect()
}

/// The product of two polynomials in Bézier form. `product` also gives how much
/// of each product may be nothing but rounding. A Bézier point of the result
/// that is no larger than the sum of that is zero. The products count there as
/// they do in the point, so weights that are small along a part of the line
/// are only compared with each other.
fn times<A: Copy, B: Copy>(a: &[A], b: &[B], product: impl Fn(A, B) -> (Vec3, f64)) -> Vec<Vec3> {
    let (n, m) = (a.len() - 1, b.len() - 1);
    let (over_a, over_b, over) = (choices(n), choices(m), choices(n + m));
    let mut out = vec![(Vec3::new(0.0, 0.0, 0.0), 0.0); n + m + 1];
    for (i, &p) in a.iter().enumerate() {
        for (j, &q) in b.iter().enumerate() {
            let share = over_a[i] * over_b[j] / over[i + j];
            add(&mut out[i + j], product(p, q), share);
        }
    }
    out.into_iter().map(larger_than_rounding).collect()
}

/// The product of a polynomial in Bézier form with its derivative, if swapping
/// two points only changes the sign of their product. Each pair of points
/// counts once and with a positive share. See [`times`].
fn change<A: Copy>(points: &[A], product: impl Fn(A, A) -> (Vec3, f64)) -> Vec<Vec3> {
    let n = points.len() - 1;
    let (over_one, over) = (choices(n), choices(2 * n - 2));
    let mut out = vec![(Vec3::new(0.0, 0.0, 0.0), 0.0); 2 * n - 1];
    for (j, &q) in points.iter().enumerate() {
        for (i, &p) in points[..j].iter().enumerate() {
            let share = over_one[i] * over_one[j] * (j - i) as f64 / over[i + j - 1];
            add(&mut out[i + j - 1], product(p, q), share);
        }
    }
    out.into_iter().map(larger_than_rounding).collect()
}

fn add(sum: &mut (Vec3, f64), (value, rounding): (Vec3, f64), share: f64) {
    sum.0 += value * share;
    sum.1 += rounding * share;
}

fn larger_than_rounding((sum, rounding): (Vec3, f64)) -> Vec3 {
    if sum.length() > rounding {
        sum
    } else {
        Vec3::new(0.0, 0.0, 0.0)
    }
}

/// The binomial coefficients of `n`.
fn choices(n: usize) -> Vec<f64> {
    let mut out = vec![1.0];
    for k in 0..n {
        out.push(out[k] * (n - k) as f64 / (k + 1) as f64);
    }
    out
}

/// The value of a polynomial in Bézier form.
fn value(points: &[Vec3], f: f64) -> Vec3 {
    let mut at = points.to_vec();
    while at.len() > 1 {
        at = at.windows(2).map(|w| w[0] * (1.0 - f) + w[1] * f).collect();
    }
    at[0]
}

/// The Bézier points of both halves.
fn split(row: &[Weighted]) -> (Vec<Weighted>, Vec<Weighted>) {
    let (mut low, mut high) = (Vec::new(), Vec::new());
    let mut at = row.to_vec();
    loop {
        low.push(at[0]);
        high.push(at[at.len() - 1]);
        if at.len() == 1 {
            break;
        }
        at = at
            .windows(2)
            .map(|w| [0, 1, 2, 3].map(|k| f64::midpoint(w[0][k], w[1][k])))
            .collect();
    }
    high.reverse();
    (low, high)
}

/// The polar form of a piece of a spline at `to(0), to(1), ...`, one for each
/// degree. `points` are the control points of the piece that starts at `knot`.
fn blossom(
    knots: &[f64],
    knot: usize,
    mut points: Vec<Weighted>,
    to: impl Fn(usize) -> f64,
) -> Weighted {
    let degree = points.len() - 1;
    for r in 1..=degree {
        for j in (r..=degree).rev() {
            let (lo, hi) = (knots[knot + j - degree], knots[knot + 1 + j - r]);
            let f = (to(r - 1) - lo) / (hi - lo);
            points[j] = [0, 1, 2, 3].map(|k| points[j - 1][k] * (1.0 - f) + points[j][k] * f);
        }
    }
    points[degree]
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    fn weighted(at: [f64; 3], weight: f64) -> Weighted {
        let [x, y, z] = at.map(|c| c * weight);
        [x, y, z, weight]
    }

    #[test]
    fn a_change_is_the_product_with_the_derivative() {
        let points = [
            Vec3::new(1.0, 0.5, -2.0),
            Vec3::new(3.0, 7.0, 0.1),
            Vec3::new(-4.0, 2.0, 9.0),
            Vec3::new(0.3, -6.0, 5.0),
        ];
        let slopes: Vec<Vec3> = points.windows(2).map(|w| (w[1] - w[0]) * 3.0).collect();
        let out = change(&points, |a, b| (a.cross(b), 0.0));
        assert_eq!(out.len(), 5);
        for f in [0.0, 0.2, 0.7, 1.0] {
            let expected = value(&points, f).cross(value(&slopes, f));
            assert!((value(&out, f) - expected).length() < 1e-12, "{f}");
        }
        // Small points are only compared with small ones.
        let light = [1.0, 1e-4, 1e-8, 1e-12];
        let points: Vec<Vec3> = points.iter().zip(light).map(|(&p, w)| p * w).collect();
        let out = change(&points, |a, b| (a.cross(b), 1e-3 * a.length() * b.length()));
        assert!(out.iter().all(|n| n.length() > 0.0));
    }

    /// Beside a line whose points are in part the same but for rounding, and
    /// around a pole, a flat surface has one normal.
    #[test]
    fn rounding_has_no_normal() {
        let line = [
            [0.0, 0.0, 0.0],
            [3e-13, -2e-13, 5e-13],
            [40.0, 0.0, 0.0],
            [40.0, 0.0, 2e-13],
        ];
        let beside = [
            [1e-13, 1e-13, -4e-13],
            [0.0, 3e-13, 2e-13],
            [40.0, 9.0, 0.0],
            [70.0, -2e-13, 1e-13],
        ];
        let pole = [
            [0.0, 0.0, 0.0],
            [1e-13, 0.0, 3e-13],
            [0.0, 2e-13, -1e-13],
            [0.0, 0.0, 1e-13],
        ];
        let around = [
            [20.0, 0.0, 0.0],
            [20.0, 8.0, 0.0],
            [12.0, 16.0, 0.0],
            [0.0, 20.0, 0.0],
        ];
        for weights in [[1.0; 4], [1.0, 1e-3, 1e-9, 1e-9], [1e-9, 1e-9, 1e-3, 1.0]] {
            let row = |at: &[[f64; 3]; 4]| {
                let both = at.iter().zip(weights);
                both.map(|(&p, w)| weighted(p, w)).collect::<Vec<_>>()
            };
            for (first, second) in [(line, beside), (pole, around)] {
                let normal = normal(&vec![row(&first), row(&second)], 1e-5).unwrap();
                let out: Vec<f64> = normal
                    .iter()
                    .filter_map(|n| n.normalize())
                    .map(|n| n.0[2])
                    .collect();
                assert!(!out.is_empty());
                let one_way = |way: f64| out.iter().all(|z| z * way > 0.999_999);
                assert!(one_way(1.0) || one_way(-1.0), "{weights:?}: {out:?}");
            }
        }
    }
}
