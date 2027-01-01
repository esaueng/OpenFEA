//! The part without most of its straight pieces.
//!
//! What is left of it is several stiff pieces, each moved as a whole to close
//! the gaps. Where two of them meet there is a flat section, and the faces and
//! edges that run through it are divided there. So a face of the part can be
//! several faces here, each with the exact surface of the part, only moved. The
//! rest of the mesher sees a part like any other, whose edges at a section get
//! nodes of their own.

use std::collections::BTreeMap;
use std::sync::Arc;

use openfea_tetra::math::{HashMap, Point3, Vec3};
use smallvec::SmallVec;

use crate::MeshError;
use crate::carrier::{FaceCarrier, distance};
use crate::part::{Curve, Foot, KernelError, Part, Surface, Triangulation};
use crate::prepare::Prepared;
use crate::stretch::{Cut, Map, Step};

/// Triangles of the kernel from which on it is asked for fewer.
const MANY: usize = 20_000;
/// Turn between two of those, in radians: thirteen around a circle.
const WIDE_TURN: f64 = 0.5;
/// How often the crossing of an edge with a plane is halved.
const HALVINGS: usize = 60;
/// Places along an edge that is no line, to find where it enters and leaves a
/// straight piece.
const PLACES: usize = 64;

/// A stiff piece of the part.
#[derive(Debug, Clone, Copy)]
pub struct Region {
    /// How far it has moved.
    pub moved: Vec3,
}

/// A face here: the part of a face of the whole part in one region.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Side {
    /// The number of the face in the whole part.
    pub face: u32,
    /// The number of the region.
    pub region: u32,
}

/// Two regions that meet at a section.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Joint {
    /// The one before the section first.
    pub regions: [u32; 2],
    /// Which straight piece of the map this is in.
    pub run: usize,
    /// From a place on the section of the first region to that of the second,
    /// on the whole part.
    pub gap: Vec3,
}

/// An edge here.
#[derive(Debug, Clone)]
pub enum Line {
    /// From one parameter to another of an edge of the whole part.
    Piece {
        /// The number of that edge.
        edge: u32,
        /// The parameters.
        range: (f64, f64),
        /// How far it has moved.
        moved: Vec3,
    },
    /// Where a face runs through a section.
    Section {
        /// The number of the face in the whole part.
        face: u32,
        /// Places on it, from one end to the other.
        points: Arc<[Point3]>,
        /// How far the face has moved in the first of the two regions.
        moved: Vec3,
    },
}

/// The stiff pieces, by the number of sections before them in each step.
#[derive(Debug)]
struct Regions {
    all: Vec<Region>,
    /// From the region known before a step, the step and the sections passed
    /// in it.
    next: BTreeMap<(u32, usize, usize), u32>,
}

impl Regions {
    fn step(&mut self, before: u32, number: usize, step: &Step, passed: usize) -> u32 {
        let all = &mut self.all;
        *self
            .next
            .entry((before, number, passed))
            .or_insert_with(|| {
                let shift = passed.checked_sub(1).map_or(0.0, |i| step.cuts[i].shift());
                let moved = all[before as usize].moved + step.way * shift;
                all.push(Region { moved });
                all.len() as u32 - 1
            })
    }
}

/// The part without what the map takes out.
pub struct Shorter<'p> {
    part: &'p dyn Part,
    pub(crate) map: Arc<Map>,
    whole: Vec<FaceCarrier<'p>>,
    next: BTreeMap<(u32, usize, usize), u32>,
    /// The regions.
    pub regions: Vec<Region>,
    /// The faces here.
    pub sides: Vec<Side>,
    /// The sections.
    pub joints: Vec<Joint>,
    /// The edges here.
    pub lines: Vec<Line>,
    /// The edges of each face here.
    edges: Vec<Vec<u32>>,
    vertices: Vec<Point3>,
    /// Where edges of the part run through sections.
    corners: Vec<Point3>,
    /// The first triangulation.
    pub(crate) start: Triangulation,
}

/// The points of an edge of a section, each of them once.
///
/// # Errors
/// If there is only one, which makes no edge.
fn line(mut points: Vec<Point3>) -> Result<Arc<[Point3]>, KernelError> {
    points.dedup();
    if points.len() < 2 {
        return Err(unclear("an edge of a section has no length"));
    }
    Ok(points.into())
}

/// The part is not what it seemed to be.
fn unclear(reason: &str) -> KernelError {
    KernelError {
        task: "taking out straight pieces",
        reason: reason.into(),
    }
}

impl<'p> Shorter<'p> {
    /// Take out what `map` says.
    ///
    /// # Errors
    /// The kernel can not give an edge again, or a straight piece is none.
    pub(crate) fn new(prepared: &Prepared<'p>, map: &Arc<Map>) -> Result<Self, MeshError> {
        let mut regions = Regions {
            all: vec![Region {
                moved: Vec3([0.0; 3]),
            }],
            next: BTreeMap::new(),
        };
        // The edges between two faces.
        let mut owners: HashMap<u32, SmallVec<[u32; 2]>> = HashMap::default();
        for face in 0..prepared.part.face_count() as u32 {
            for &edge in prepared.part.face_edges(face) {
                let list = owners.entry(edge).or_default();
                if !list.contains(&face) {
                    list.push(face);
                }
            }
        }
        let mut numbers: Vec<u32> = prepared.edges.keys().copied().collect();
        numbers.sort_unstable();
        let (mut lines, mut beside) = (Vec::new(), Vec::new());
        let mut corners = Vec::new();
        for edge in numbers {
            let curve = prepared.part.curve(edge)?;
            for piece in divide(curve.as_ref(), map, &mut regions)? {
                let moved = regions.all[piece.region as usize].moved;
                corners.extend(piece.cut.iter().flatten().map(|&t| curve.at(t) + moved));
                lines.push(Line::Piece {
                    edge,
                    range: piece.range,
                    moved,
                });
                let sides = owners[&edge].iter().map(|&face| Side {
                    face,
                    region: piece.region,
                });
                beside.push(sides.collect::<SmallVec<[Side; 2]>>());
            }
        }
        let mut start = prepared.start.clone();
        let mut inside = vec![0; start.triangles.len()];
        for (number, step) in map.steps.iter().enumerate() {
            draw(&mut start, &mut inside, step, |before, passed| {
                Some(regions.step(before, number, step, passed))
            })?;
        }
        let mut out = Self {
            part: prepared.part,
            map: Arc::clone(map),
            whole: prepared.faces.clone(),
            next: regions.next,
            regions: regions.all,
            sides: Vec::new(),
            joints: Vec::new(),
            lines,
            edges: Vec::new(),
            vertices: Vec::new(),
            corners,
            start: Triangulation {
                positions: Vec::new(),
                triangles: Vec::new(),
                faces: Vec::new(),
            },
        };
        out.settle(&mut start, &inside)?;
        out.sections(&start, &inside, &mut beside)?;
        for (face, region) in start.faces.iter().zip(&inside) {
            let side = Side {
                face: *face,
                region: *region,
            };
            out.sides.push(side);
        }
        out.sides.sort_unstable();
        out.sides.dedup();
        out.edges = vec![Vec::new(); out.sides.len()];
        for (edge, sides) in beside.iter().enumerate() {
            for side in sides {
                let i = out.side(*side)?;
                out.edges[i as usize].push(edge as u32);
            }
        }
        for &p in prepared.part.vertices() {
            out.vertices.extend(out.place(p));
        }
        out.vertices.extend(&out.corners);
        out.tag(&mut start, &inside)?;
        out.start = start;
        Ok(out)
    }

    fn side(&self, side: Side) -> Result<u32, KernelError> {
        let found = self.sides.binary_search(&side);
        found
            .map(|i| i as u32)
            .map_err(|_| unclear("a face has another piece"))
    }

    /// The place here of one on the part, unless it was taken out.
    fn place(&self, p: Point3) -> Option<Point3> {
        let (mut at, mut region) = (p, 0);
        for (number, step) in self.map.steps.iter().enumerate() {
            let along = step.way.dot(Vec3(at.0));
            if step.cuts.iter().any(|c| along > c.from && along < c.to) {
                return None;
            }
            region = *self.next.get(&(region, number, step.passed(at)))?;
            at = p + self.regions[region as usize].moved;
        }
        Some(at)
    }

    /// Give the triangles the numbers of the faces here.
    fn tag(&self, all: &mut Triangulation, inside: &[u32]) -> Result<(), KernelError> {
        for (face, &region) in all.faces.iter_mut().zip(inside) {
            *face = self.side(Side {
                face: *face,
                region,
            })?;
        }
        Ok(())
    }

    /// Move the nodes on the sections to the exact faces and edges.
    fn settle(&self, all: &mut Triangulation, inside: &[u32]) -> Result<(), KernelError> {
        let mut first = vec![u32::MAX; all.positions.len()];
        let mut shared: BTreeMap<u32, SmallVec<[u32; 2]>> = BTreeMap::new();
        for (t, &region) in all.triangles.iter().zip(inside) {
            for &v in t {
                let known = &mut first[v as usize];
                if *known == u32::MAX {
                    *known = region;
                } else if *known != region {
                    shared.entry(v).or_default();
                }
            }
        }
        for (t, &face) in all.triangles.iter().zip(&all.faces) {
            for v in t {
                if let Some(faces) = shared.get_mut(v)
                    && !faces.contains(&face)
                {
                    faces.push(face);
                }
            }
        }
        for (v, faces) in shared {
            let p = &mut all.positions[v as usize];
            if let [face] = faces[..] {
                let moved = self.regions[first[v as usize] as usize].moved;
                let foot = self.whole[face as usize]
                    .project(*p - moved, None)
                    .ok_or_else(|| unclear("a face has no place near a section"))?;
                *p = foot.point + moved;
            } else {
                let away = |q: &Point3| distance(*q, *p);
                let nearest = self
                    .corners
                    .iter()
                    .min_by(|a, b| away(a).total_cmp(&away(b)))
                    .ok_or_else(|| unclear("two faces meet at a section without an edge"))?;
                *p = *nearest;
            }
        }
        Ok(())
    }

    /// Find the sections and the edges along them.
    fn sections(
        &mut self,
        start: &Triangulation,
        inside: &[u32],
        beside: &mut Vec<SmallVec<[Side; 2]>>,
    ) -> Result<(), KernelError> {
        let mut across: HashMap<(u32, u32), u32> = HashMap::default();
        for (t, tri) in start.triangles.iter().enumerate() {
            for k in 0..3 {
                across.insert((tri[k], tri[(k + 1) % 3]), t as u32);
            }
        }
        // The nodes that follow each other on a section, seen from the first
        // of its regions.
        let mut runs: BTreeMap<(usize, u32), BTreeMap<u32, u32>> = BTreeMap::new();
        for (t, tri) in start.triangles.iter().enumerate() {
            for k in 0..3 {
                let (a, b) = (tri[k], tri[(k + 1) % 3]);
                let Some(&other) = across.get(&(b, a)) else {
                    continue;
                };
                let regions = [inside[t], inside[other as usize]];
                if regions[0] == regions[1] {
                    continue;
                }
                let face = start.faces[t];
                if start.faces[other as usize] != face {
                    return Err(unclear("an edge runs along a section"));
                }
                let known = self.joints.iter().position(|j| j.regions == regions);
                let joint = if let Some(i) = known {
                    i
                } else if let Some((run, gap)) = self.joint(regions) {
                    self.joints.push(Joint { regions, run, gap });
                    self.joints.len() - 1
                } else {
                    continue;
                };
                runs.entry((joint, face)).or_default().insert(a, b);
            }
        }
        for ((joint, face), mut next) in runs {
            let regions = self.joints[joint].regions;
            let ends: Vec<u32> = next.values().copied().collect();
            let mut firsts: Vec<u32> = next.keys().filter(|v| !ends.contains(v)).copied().collect();
            while let Some(first) = firsts.pop().or_else(|| next.keys().next().copied()) {
                let mut nodes = vec![first];
                let mut at = first;
                while let Some(to) = next.remove(&at) {
                    nodes.push(to);
                    at = to;
                }
                let place = |v: &u32| start.positions[*v as usize];
                if self.whole[face as usize].is_planar() {
                    nodes.drain(1..nodes.len() - 1);
                }
                let points = line(nodes.iter().map(place).collect())?;
                // Those along a closed one are measured from here.
                self.corners.extend(points.first());
                beside.push(
                    regions
                        .map(|region| Side { face, region })
                        .into_iter()
                        .collect(),
                );
                self.lines.push(Line::Section {
                    face,
                    points,
                    moved: self.regions[regions[0] as usize].moved,
                });
            }
        }
        Ok(())
    }

    /// The straight piece between two regions, if the first is before it.
    fn joint(&self, [low, high]: [u32; 2]) -> Option<(usize, Vec3)> {
        // They have the same number of sections before them in all steps but
        // one.
        let trail = |region: u32| {
            let mut out = Vec::new();
            let mut at = region;
            while let Some((&(before, _, passed), _)) = self.next.iter().find(|(_, r)| **r == at) {
                out.push(passed);
                at = before;
            }
            out.reverse();
            out
        };
        let (low_trail, high_trail) = (trail(low), trail(high));
        let number = (0..low_trail.len()).find(|&i| low_trail[i] != high_trail[i])?;
        if low_trail[number] + 1 != high_trail[number] {
            return None;
        }
        let steps = &self.map.steps;
        let run = steps[..number].iter().map(|s| s.cuts.len()).sum::<usize>() + low_trail[number];
        let gap = self.regions[low as usize].moved - self.regions[high as usize].moved;
        Some((run, gap))
    }
}

/// A piece of an edge that is not taken out.
struct Piece {
    range: (f64, f64),
    /// The parameters of its ends that are on a section.
    cut: [Option<f64>; 2],
    region: u32,
}

/// Take the straight pieces out of an edge.
fn divide(curve: &dyn Curve, map: &Map, regions: &mut Regions) -> Result<Vec<Piece>, KernelError> {
    let mut pieces = vec![Piece {
        range: curve.range(),
        cut: [None; 2],
        region: 0,
    }];
    let count = if curve.pieces() > 1 { PLACES } else { 1 };
    for (number, step) in map.steps.iter().enumerate() {
        let mut next = Vec::new();
        for piece in pieces {
            let moved = regions.all[piece.region as usize].moved;
            let along = |t: f64| step.way.dot(Vec3((curve.at(t) + moved).0));
            let mut open = vec![piece];
            for cut in &step.cuts {
                // Before, in or behind what is taken out. The ends of what is
                // left are on its planes.
                let slack = 1e-9 * (cut.to - cut.from);
                let state = |x: f64| i8::from(x > cut.from + slack) + i8::from(x >= cut.to - slack);
                let mut left = Vec::new();
                for piece in open {
                    let (from, to) = piece.range;
                    let place = |i: usize| (to - from) * i as f64 / count as f64 + from;
                    let mut start = (state(along(from)) != 1).then_some((from, piece.cut[0]));
                    let cross = |mut a: f64, mut b: f64, plane: f64| {
                        let up = along(a) < plane;
                        for _ in 0..HALVINGS {
                            let half = f64::midpoint(a, b);
                            if (along(half) < plane) == up {
                                a = half;
                            } else {
                                b = half;
                            }
                        }
                        f64::midpoint(a, b)
                    };
                    for i in 1..=count {
                        let (s, t) = (place(i - 1), place(i));
                        let states = [state(along(s)), state(along(t))];
                        if states[0] == states[1] {
                            continue;
                        }
                        let plane = |state: i8| if state == 0 { cut.from } else { cut.to };
                        if states[0] != 1 {
                            let end = cross(s, t, plane(states[0]));
                            let Some((begin, first)) = start.take() else {
                                return Err(unclear("an edge turns back in a straight piece"));
                            };
                            left.push(Piece {
                                range: (begin, end),
                                cut: [first, Some(end)],
                                region: piece.region,
                            });
                        }
                        if states[1] != 1 {
                            let begin = cross(s, t, plane(states[1]));
                            start = Some((begin, Some(begin)));
                        }
                    }
                    if let Some((begin, first)) = start {
                        left.push(Piece {
                            range: (begin, to),
                            cut: [first, piece.cut[1]],
                            region: piece.region,
                        });
                    }
                }
                open = left;
            }
            for piece in open {
                let middle = f64::midpoint(piece.range.0, piece.range.1);
                let passed = step.passed(curve.at(middle) + moved);
                next.push(Piece {
                    region: regions.step(piece.region, number, step, passed),
                    ..piece
                });
            }
        }
        pieces = next;
    }
    Ok(pieces)
}

/// Divide the triangles at the planes of a step, find the region of each and
/// draw them together.
fn draw(
    all: &mut Triangulation,
    inside: &mut Vec<u32>,
    step: &Step,
    mut region: impl FnMut(u32, usize) -> Option<u32>,
) -> Result<(), KernelError> {
    for plane in step.cuts.iter().flat_map(Cut::planes) {
        cut(all, inside, step.way, plane);
    }
    for (t, inside) in all.triangles.iter().zip(inside) {
        let [a, b, c] = t.map(|v| all.positions[v as usize]);
        let middle = a + ((b - a) + (c - a)) * (1.0 / 3.0);
        *inside = region(*inside, step.passed(middle))
            .ok_or_else(|| unclear("the triangulation has another piece"))?;
    }
    for p in &mut all.positions {
        *p = step.squeeze(*p);
    }
    Ok(())
}

impl Part for Shorter<'_> {
    fn face_count(&self) -> usize {
        self.sides.len()
    }

    fn surface(&self, face: u32) -> Result<Arc<dyn Surface + '_>, KernelError> {
        let side = self.sides[face as usize];
        Ok(Arc::new(MovedSurface {
            surface: self.whole[side.face as usize].surface(),
            moved: self.regions[side.region as usize].moved,
        }))
    }

    fn face_edges(&self, face: u32) -> &[u32] {
        &self.edges[face as usize]
    }

    fn curve(&self, edge: u32) -> Result<Arc<dyn Curve + '_>, KernelError> {
        Ok(match &self.lines[edge as usize] {
            Line::Piece { edge, range, moved } => Arc::new(MovedCurve {
                curve: self.part.curve(*edge)?,
                range: *range,
                moved: *moved,
            }),
            Line::Section {
                face,
                points,
                moved,
            } => Arc::new(SectionCurve {
                face: self.whole[*face as usize].clone(),
                points: Arc::clone(points),
                moved: *moved,
            }),
        })
    }

    fn vertices(&self) -> &[Point3] {
        &self.vertices
    }

    fn triangulate(&self, chord: f64, turn: f64) -> Result<Triangulation, KernelError> {
        let mut out = self.part.triangulate(chord, turn)?;
        // A round face with a hole can come as needles by the hundred
        // thousand, each of which would be cut many times.
        if out.triangles.len() > MANY && turn < WIDE_TURN {
            let fewer = self.part.triangulate(chord, WIDE_TURN)?;
            if fewer.triangles.len() < out.triangles.len() {
                out = fewer;
            }
        }
        let mut inside = vec![0; out.triangles.len()];
        for (number, step) in self.map.steps.iter().enumerate() {
            draw(&mut out, &mut inside, step, |before, passed| {
                self.next.get(&(before, number, passed)).copied()
            })?;
        }
        self.settle(&mut out, &inside)?;
        self.tag(&mut out, &inside)?;
        Ok(out)
    }
}

/// Divide the triangles that reach through a plane, so that none does.
fn cut(all: &mut Triangulation, inside: &mut Vec<u32>, way: Vec3, at: f64) {
    let off: Vec<f64> = all
        .positions
        .iter()
        .map(|p| {
            let off = way.dot(Vec3(p.0)) - at;
            // A corner this close is on the plane.
            if off.abs() <= 1e-9 * (1.0 + at.abs()) {
                0.0
            } else {
                off
            }
        })
        .collect();
    let mut made: HashMap<(u32, u32), u32> = HashMap::default();
    for i in 0..all.triangles.len() {
        let t = all.triangles[i];
        let side = t.map(|v| off[v as usize]);
        let reaches = side.iter().any(|&x| x < 0.0) && side.iter().any(|&x| x > 0.0);
        if !reaches {
            continue;
        }
        // The corner alone on its side, or between one on each side.
        let k = (0..3)
            .find(|&k| {
                let [a, b, c] = [side[k], side[(k + 1) % 3], side[(k + 2) % 3]];
                (a < 0.0 && b >= 0.0 && c >= 0.0) || (a > 0.0 && b <= 0.0 && c <= 0.0)
            })
            .unwrap_or(0);
        let [a, b, c] = [t[k], t[(k + 1) % 3], t[(k + 2) % 3]];
        let positions = &mut all.positions;
        let mut on = |x: u32| {
            let f = off[a as usize] / (off[a as usize] - off[x as usize]);
            if off[x as usize] == 0.0 {
                return x;
            }
            *made.entry((a.min(x), a.max(x))).or_insert_with(|| {
                let (p, q) = (positions[a as usize], positions[x as usize]);
                positions.push(p + (q - p) * f);
                positions.len() as u32 - 1
            })
        };
        let (p, q) = (on(b), on(c));
        let mut pieces = vec![[a, p, q]];
        match (p == b, q == c) {
            (true, _) => pieces.push([b, c, q]),
            (_, true) => pieces.push([p, b, c]),
            _ => {
                let at = |v: u32| all.positions[v as usize];
                if distance(at(p), at(c)) <= distance(at(b), at(q)) {
                    pieces.extend([[p, b, c], [p, c, q]]);
                } else {
                    pieces.extend([[p, b, q], [b, c, q]]);
                }
            }
        }
        all.triangles[i] = pieces[0];
        for &piece in &pieces[1..] {
            all.triangles.push(piece);
            all.faces.push(all.faces[i]);
            inside.push(inside[i]);
        }
    }
}

/// A face of the part, moved.
#[derive(Debug)]
struct MovedSurface<'a> {
    surface: Arc<dyn Surface + 'a>,
    moved: Vec3,
}

impl MovedSurface<'_> {
    fn here(&self, foot: Foot) -> Foot {
        Foot {
            point: foot.point + self.moved,
            ..foot
        }
    }
}

impl Surface for MovedSurface<'_> {
    fn is_planar(&self) -> bool {
        self.surface.is_planar()
    }

    fn is_fitted(&self) -> bool {
        self.surface.is_fitted()
    }

    fn project(&self, point: Point3, near: Option<(f64, f64)>) -> Option<Foot> {
        let foot = self.surface.project(point - self.moved, near)?;
        Some(self.here(foot))
    }

    fn between(&self, from: (f64, f64), to: (f64, f64), f: f64) -> Option<Foot> {
        let foot = self.surface.between(from, to, f)?;
        Some(self.here(foot))
    }

    /// The pieces were looked at before, on the part itself.
    fn patch(&self) -> Option<&dyn crate::nearest::Patch> {
        None
    }

    fn curvature(&self, at: (f64, f64)) -> f64 {
        self.surface.curvature(at)
    }
}

/// A piece of an edge of the part, moved.
#[derive(Debug)]
pub(crate) struct MovedCurve<'a> {
    pub curve: Arc<dyn Curve + 'a>,
    pub range: (f64, f64),
    pub moved: Vec3,
}

impl Curve for MovedCurve<'_> {
    fn range(&self) -> (f64, f64) {
        self.range
    }

    fn at(&self, t: f64) -> Point3 {
        self.curve.at(t) + self.moved
    }

    fn ends(&self) -> [Point3; 2] {
        [self.at(self.range.0), self.at(self.range.1)]
    }

    fn knots(&self) -> &[f64] {
        self.curve.knots()
    }

    fn pieces(&self) -> usize {
        self.curve.pieces()
    }
}

/// Where a face runs through a section. The normals of the face are square to
/// the straight piece there, so the closest place on it is in the section too.
#[derive(Debug)]
struct SectionCurve<'a> {
    face: FaceCarrier<'a>,
    /// The parameter is the number of a point and the part of the way to the
    /// next.
    points: Arc<[Point3]>,
    moved: Vec3,
}

impl Curve for SectionCurve<'_> {
    fn range(&self) -> (f64, f64) {
        (0.0, self.pieces() as f64)
    }

    fn at(&self, t: f64) -> Point3 {
        let i = (t.max(0.0) as usize).min(self.points.len() - 2);
        let f = t - i as f64;
        let (p, q) = (self.points[i], self.points[i + 1]);
        let flat = p + (q - p) * f;
        // The points are on the face.
        if self.face.is_planar() || f <= 0.0 || f >= 1.0 {
            return if f >= 1.0 { q } else { flat };
        }
        let foot = self.face.project(flat - self.moved, None);
        foot.map_or(flat, |foot| foot.point + self.moved)
    }

    fn ends(&self) -> [Point3; 2] {
        [self.points[0], self.points[self.points.len() - 1]]
    }

    fn knots(&self) -> &[f64] {
        &[]
    }

    fn pieces(&self) -> usize {
        self.points.len() - 1
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::remus::shapes;
    use crate::surface::shell_volumes;

    #[test]
    fn a_single_point_is_no_edge_of_a_section() {
        let [a, b] = [0.0, 1.0].map(|x| Point3::new(x, 2.0, 3.0));
        assert_eq!(line(vec![a, a, b, b, a]).unwrap().len(), 3);
        assert!(line(vec![a]).is_err() && line(vec![a, a, a]).is_err());
    }

    #[test]
    fn a_cut_triangulation_is_the_same_solid() {
        let shape = shapes::torus(8.0, 2.0);
        let mut all = shape.part().triangulate(0.5, 0.5).unwrap();
        let count = all.triangles.len();
        let mut inside = vec![0; count];
        let volume =
            |t: &Triangulation| -> f64 { shell_volumes(&t.positions, &t.triangles).iter().sum() };
        let before = volume(&all);
        let way = Vec3::new(1.0, 2.0, 2.0) * (1.0 / 3.0);
        for at in [-3.0, 0.0, 0.1, 4.0] {
            cut(&mut all, &mut inside, way, at);
            assert!(all.triangles.iter().all(|t| {
                let off = t.map(|v| way.dot(Vec3(all.positions[v as usize].0)) - at);
                off.iter().all(|x| *x < 1e-6) || off.iter().all(|x| *x > -1e-6)
            }));
        }
        assert!(all.triangles.len() > count);
        assert_eq!(all.triangles.len(), all.faces.len());
        assert_eq!(all.triangles.len(), inside.len());
        assert!((volume(&all) / before - 1.0).abs() < 1e-12);
        // Every side is still there once each way.
        let mut sides: HashMap<(u32, u32), i32> = HashMap::default();
        for [a, b, c] in &all.triangles {
            for (p, q) in [(a, b), (b, c), (c, a)] {
                *sides.entry((*p.min(q), *p.max(q))).or_insert(0) += if p < q { 1 } else { -1 };
            }
        }
        assert!(sides.values().all(|n| *n == 0));
    }
}
