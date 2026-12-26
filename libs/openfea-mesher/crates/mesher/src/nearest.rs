//! The closest point of a surface that has no formula for it.
//!
//! The search starts from the parameters of a neighbour, or from the points of
//! a grid that are closer than those around them, and goes down the distance
//! by Levenberg-Marquardt steps. It needs only points and derivatives, so it
//! serves the splines of any kernel.

use openfea_tetra::math::{Point3, Vec3};

use crate::carrier::distance;
use crate::part::Foot;

/// A surface over a rectangle of parameters.
pub trait Patch {
    /// Range of both parameters.
    fn domain(&self) -> [(f64, f64); 2];

    /// Parameters where one piece of the surface ends and the next starts, in
    /// ascending order; with the repeated and the outer ones.
    fn knots(&self) -> [&[f64]; 2];

    /// Highest powers of both parameters within a piece. A knot repeated this
    /// often lets the surface turn sharply there.
    fn degrees(&self) -> [usize; 2];

    /// The control points and their weights, all above zero, by the first
    /// parameter and then the second. They belong to all the knots, with the
    /// repeated and the outer ones.
    fn controls(&self) -> Vec<Vec<(Point3, f64)>>;

    /// The point at these parameters.
    fn at(&self, u: f64, v: f64) -> Point3;

    /// The point and its derivatives by both parameters.
    fn partials(&self, u: f64, v: f64) -> (Point3, Vec3, Vec3);
}

/// Start points for the search on one patch.
#[derive(Debug)]
pub struct Search {
    grid: Grid,
    /// Typical length of `dS/du x dS/dv`.
    stretch: f64,
    /// Whether the two ends of each parameter are the same line.
    closed: [bool; 2],
}

impl Search {
    /// Prepare the search on `patch`.
    #[must_use]
    pub fn new(patch: &impl Patch) -> Self {
        let (grid, stretch) = Grid::new(patch);
        Self {
            grid,
            stretch,
            closed: is_closed(patch),
        }
    }

    /// The closest point of `patch` to `point`.
    ///
    /// It is always the surface at the returned parameters, so an unfinished
    /// search costs a small sideways shift and never leaves the surface.
    #[must_use]
    pub fn foot(
        &self,
        patch: &impl Patch,
        point: Point3,
        near: Option<(f64, f64)>,
    ) -> Option<Foot> {
        let hit = self.closest(patch, point, near)?;
        Some(Foot {
            uv: hit.uv,
            point: hit.at,
            normal: normal(patch, hit.uv, self.stretch),
        })
    }

    /// The place a part `f` of the way from one place to another, with the
    /// parameters going evenly. On a closed surface that is the shorter of
    /// the ways round it.
    #[must_use]
    pub fn between(
        &self,
        patch: &impl Patch,
        from: (f64, f64),
        to: (f64, f64),
        f: f64,
    ) -> Option<Foot> {
        let domain = patch.domain();
        let period = |k: usize| {
            if self.closed[k] {
                domain[k].1 - domain[k].0
            } else {
                0.0
            }
        };
        let wrap = |x: f64, k: usize| {
            let (lo, hi) = domain[k];
            if x < lo {
                (x + period(k)).clamp(lo, hi)
            } else if x > hi {
                (x - period(k)).clamp(lo, hi)
            } else {
                x
            }
        };
        let ways = |a: f64, b: f64, k: usize| {
            let round = if b > a { -period(k) } else { period(k) };
            if self.closed[k] {
                vec![b - a, b - a + round]
            } else {
                vec![b - a]
            }
        };
        let place =
            |(du, dv): (f64, f64), f: f64| (wrap(du * f + from.0, 0), wrap(dv * f + from.1, 1));
        let mut best = (f64::INFINITY, (0.0, 0.0));
        for du in ways(from.0, to.0, 0) {
            for dv in ways(from.1, to.1, 1) {
                let mut length = 0.0;
                let mut last = patch.at(from.0, from.1);
                for i in 1..=8 {
                    let (u, v) = place((du, dv), f64::from(i) / 8.0);
                    let p = patch.at(u, v);
                    length += distance(last, p);
                    last = p;
                }
                if length < best.0 {
                    best = (length, (du, dv));
                }
            }
        }
        let uv = place(best.1, f);
        let point = patch.at(uv.0, uv.1);
        best.0.is_finite().then(|| Foot {
            uv,
            point,
            normal: normal(patch, uv, self.stretch),
        })
    }

    fn closest(
        &self,
        patch: &impl Patch,
        point: Point3,
        near: Option<(f64, f64)>,
    ) -> Option<Descent> {
        let mut best: Option<Descent> = None;
        if let Some(start) = near {
            let from = distance(patch.at(start.0, start.1), point);
            let hit = descend(patch, point, start);
            // From a neighbour, the point is far closer to the surface than
            // to the neighbour. If not, the search went to another part of
            // the surface. If the way to the point still leads along the
            // surface, it stopped early: at a pole, or at the seam of a
            // closed surface that goes on behind it.
            let near = hit.distance <= 0.3 * from + 1e-12 && hit.along <= 1e-6 * from + 1e-12;
            best = Some(hit);
            if near {
                return best;
            }
        }
        keep_better(&mut best, self.grid.search(patch, point));
        best
    }
}

/// Most points of a grid.
const GRID_MOST: usize = 60_000;
/// Most points a search starts from.
const STARTS: usize = 16;

/// Points of a patch spread over its pieces, row after row of `v`.
#[derive(Debug)]
struct Grid {
    us: Vec<f64>,
    vs: Vec<f64>,
    points: Vec<Point3>,
    /// Distance of each point to the furthest one next to it.
    spread: Vec<f64>,
    /// Neighbouring points together, to pass over many at once.
    blocks: Vec<Block>,
}

/// Points along both sides of a block.
const BLOCK: usize = 8;

/// Some of the grid points and a ball around them.
#[derive(Debug)]
struct Block {
    members: Vec<usize>,
    centre: Point3,
    radius: f64,
    /// Largest spread of a member.
    spread: f64,
}

impl Block {
    /// No member is closer to `point` than this.
    fn least(&self, point: Point3) -> f64 {
        // The slack is for rounding.
        distance(self.centre, point) * (1.0 - 1e-12) - self.radius * (1.0 + 1e-12)
    }
}

impl Grid {
    /// The grid, and the mean length of the unnormalized normal.
    fn new(patch: &impl Patch) -> (Self, f64) {
        let ([us, vs], [du, dv]) = (patch.knots(), patch.domain());
        let (us, vs) = (pieces(us, du), pieces(vs, dv));
        // Four points in every piece, or eight if there is only one, unless
        // there are too many pieces.
        let mut per = [&us, &vs].map(|x| if x.len() == 2 { 8 } else { 4 });
        let count = |per: [usize; 2]| ((us.len() - 1) * per[0] + 1) * ((vs.len() - 1) * per[1] + 1);
        while count(per) > GRID_MOST && per != [1, 1] {
            let larger = usize::from(per[1] > per[0]);
            per[larger] /= 2;
        }
        let (us, vs) = (spread_over(&us, per[0]), spread_over(&vs, per[1]));
        let mut points = Vec::with_capacity(us.len() * vs.len());
        let (mut sum, mut seen) = (0.0, 0.0);
        for (i, &u) in us.iter().enumerate() {
            for (j, &v) in vs.iter().enumerate() {
                if i % per[0] == 0 && j % per[1] == 0 {
                    let (p, su, sv) = patch.partials(u, v);
                    let stretch = su.cross(sv).length();
                    sum += if stretch.is_finite() { stretch } else { 0.0 };
                    seen += 1.0;
                    points.push(p);
                } else {
                    points.push(patch.at(u, v));
                }
            }
        }
        let mut grid = Self {
            us,
            vs,
            points,
            spread: Vec::new(),
            blocks: Vec::new(),
        };
        grid.spread = (0..grid.points.len())
            .map(|i| {
                grid.around(i)
                    .map(|j| distance(grid.points[i], grid.points[j]))
                    .fold(0.0, f64::max)
            })
            .collect();
        grid.blocks = grid.in_blocks();
        (grid, sum / seen)
    }

    fn in_blocks(&self) -> Vec<Block> {
        let row = self.vs.len();
        let mut out = Vec::new();
        for u in (0..self.us.len()).step_by(BLOCK) {
            for v in (0..row).step_by(BLOCK) {
                let us = u..(u + BLOCK).min(self.us.len());
                let members: Vec<usize> = us
                    .flat_map(|a| (v..(v + BLOCK).min(row)).map(move |b| a * row + b))
                    .filter(|&i| self.points[i].0.iter().all(|c| c.is_finite()))
                    .collect();
                let Some(&first) = members.first() else {
                    continue;
                };
                let (mut low, mut high) = (self.points[first], self.points[first]);
                for &i in &members {
                    for k in 0..3 {
                        low.0[k] = low.0[k].min(self.points[i].0[k]);
                        high.0[k] = high.0[k].max(self.points[i].0[k]);
                    }
                }
                let centre = low + (high - low) * 0.5;
                let largest =
                    |of: &dyn Fn(usize) -> f64| members.iter().map(|&i| of(i)).fold(0.0, f64::max);
                out.push(Block {
                    centre,
                    radius: largest(&|i| distance(self.points[i], centre)),
                    spread: largest(&|i| self.spread[i]),
                    members,
                });
            }
        }
        out
    }

    /// The parameters of a point.
    fn uv(&self, i: usize) -> (f64, f64) {
        let row = self.vs.len();
        (self.us[i / row], self.vs[i % row])
    }

    /// The up to eight points next to one.
    fn around(&self, i: usize) -> impl Iterator<Item = usize> + '_ {
        let row = self.vs.len();
        let (u, v) = (i / row, i % row);
        let us = u.saturating_sub(1)..=(u + 1).min(self.us.len() - 1);
        us.flat_map(move |a| {
            let vs = v.saturating_sub(1)..=(v + 1).min(row - 1);
            vs.map(move |b| a * row + b)
        })
        .filter(move |&j| j != i)
    }

    /// Search from the closest grid points, and from every other one that no
    /// neighbour beats, as long as the surface around it can be closer than
    /// what was found.
    fn search(&self, patch: &impl Patch, point: Point3) -> Option<Descent> {
        let mut best = None;
        let near = self.closest(patch, point);
        for i in near.into_iter().flatten() {
            keep_better(&mut best, Some(descend(patch, point, self.uv(i))));
        }
        let found = best.as_ref()?.distance;
        // A point on the surface has no closer one.
        if found <= 1e-12 * point.0.iter().fold(1.0, |m: f64, c| m.max(c.abs())) {
            return best;
        }
        let mut starts: Vec<(f64, usize)> = Vec::new();
        let close = |b: &&Block| b.least(point) - b.spread < found;
        for &i in self.blocks.iter().filter(close).flat_map(|b| &b.members) {
            let d = distance(self.points[i], point);
            if d - self.spread[i] < found
                && !near.contains(&Some(i))
                && self.around(i).all(|j| {
                    let other = distance(self.points[j], point);
                    d < other || (d <= other && i < j) || other.is_nan()
                })
            {
                starts.push((d, i));
            }
        }
        starts.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        for (d, i) in starts.into_iter().take(STARTS) {
            if best
                .as_ref()
                .is_none_or(|b| d - self.spread[i] < b.distance)
            {
                keep_better(&mut best, Some(descend(patch, point, self.uv(i))));
            }
        }
        best
    }

    /// The three closest grid points. A pole counts as one of them: from
    /// there the search can only go down one meridian.
    fn closest(&self, patch: &impl Patch, point: Point3) -> [Option<usize>; 3] {
        let mut near = [(f64::INFINITY, 0_usize); 3];
        // With the closest block first, most others can be passed over.
        let mut order: Vec<(f64, usize)> = self
            .blocks
            .iter()
            .enumerate()
            .map(|(k, b)| (b.least(point), k))
            .collect();
        let least = order.iter().copied().min_by(|a, b| a.0.total_cmp(&b.0));
        if let Some((_, k)) = least {
            order.swap(0, k);
        }
        for (least, k) in order {
            if least > 0.0 && least * least > near[2].0 {
                continue;
            }
            for &i in &self.blocks[k].members {
                let d = (self.points[i] - point).length_squared();
                if d < near[2].0 {
                    let known =
                        |&(e, j): &(f64, usize)| e.is_finite() && self.collapsed(patch, i, j);
                    if near.iter().any(known) {
                        continue;
                    }
                    near[2] = (d, i);
                    if near[2].0 < near[1].0 {
                        near.swap(1, 2);
                    }
                    if near[1].0 < near[0].0 {
                        near.swap(0, 1);
                    }
                }
            }
        }
        near.map(|(d, i)| d.is_finite().then_some(i))
    }

    /// Whether two grid points are one and the same place because the surface
    /// is collapsed between them. The two sides of the seam of a closed
    /// surface are one place too, but lead to different parts of it.
    fn collapsed(&self, patch: &impl Patch, a: usize, b: usize) -> bool {
        let ((u, v), (s, t)) = (self.uv(a), self.uv(b));
        let half = patch.at(f64::midpoint(u, s), f64::midpoint(v, t));
        let (a, b) = (self.points[a], self.points[b]);
        let slack = 1e-12 * a.0.iter().fold(1.0, |m: f64, c| m.max(c.abs()));
        distance(a, b) <= slack && distance(a, half) <= slack
    }
}

/// The ends of all pieces of a parameter within its range. Pieces are taken
/// together if there are far too many.
fn pieces(knots: &[f64], (lo, hi): (f64, f64)) -> Vec<f64> {
    let mut ends = vec![lo];
    for &k in knots.iter().filter(|k| **k > lo && **k < hi) {
        if ends.last().is_some_and(|last| k > *last) {
            ends.push(k);
        }
    }
    let stride = ends.len().div_ceil(240);
    let mut ends: Vec<f64> = ends.into_iter().step_by(stride).collect();
    ends.push(hi);
    ends
}

/// `per` parameters in every piece, and the last end.
fn spread_over(ends: &[f64], per: usize) -> Vec<f64> {
    let mut out = Vec::with_capacity((ends.len() - 1) * per + 1);
    for w in ends.windows(2) {
        out.extend((0..per).map(|k| (w[1] - w[0]) * k as f64 / per as f64 + w[0]));
    }
    out.push(ends[ends.len() - 1]);
    out
}

/// Whether a patch meets itself at the ends of each parameter.
pub(crate) fn is_closed(patch: &(impl Patch + ?Sized)) -> [bool; 2] {
    let [(u0, u1), (v0, v1)] = patch.domain();
    let at = |lo: f64, hi: f64, i: i32| (hi - lo) * f64::from(i) / 8.0 + lo;
    let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for i in 0..=8 {
        for j in 0..=8 {
            let p = patch.at(at(u0, u1, i), at(v0, v1, j));
            for k in 0..3 {
                low[k] = low[k].min(p.0[k]);
                high[k] = high[k].max(p.0[k]);
            }
        }
    }
    let slack = 1e-6 * (0..3).map(|k| high[k] - low[k]).fold(0.0, f64::max);
    let meets = |ends: [(f64, f64); 2]| {
        let [a, b] = ends.map(|(u, v)| patch.at(u, v));
        distance(a, b) <= slack
    };
    [
        (0..=8).all(|i| meets([(u0, at(v0, v1, i)), (u1, at(v0, v1, i))])),
        (0..=8).all(|i| meets([(at(u0, u1, i), v0), (at(u0, u1, i), v1)])),
    ]
}

fn keep_better(best: &mut Option<Descent>, other: Option<Descent>) {
    if let Some(o) = other
        && best.as_ref().is_none_or(|b| o.distance < b.distance)
    {
        *best = Some(o);
    }
}

/// Where a descent ended.
struct Descent {
    uv: (f64, f64),
    at: Point3,
    distance: f64,
    /// How much of the distance runs along the surface: nothing at a foot.
    along: f64,
}

/// Levenberg-Marquardt descent of the distance to `point`, held inside the
/// parameter domain. The distance never increases, so it cannot fail.
fn descend(patch: &impl Patch, point: Point3, start: (f64, f64)) -> Descent {
    let [(u0, u1), (v0, v1)] = patch.domain();
    let (mut u, mut v) = (start.0.clamp(u0, u1), start.1.clamp(v0, v1));
    let (mut at, mut su, mut sv) = patch.partials(u, v);
    let mut d2 = (at - point).length_squared();
    let mut damp = 1e-6_f64;
    for _ in 0..40 {
        let r = point - at;
        let (mut a, b, mut c) = (su.dot(su), su.dot(sv), sv.dot(sv));
        let (mut gu, mut gv) = (su.dot(r), sv.dot(r));
        let scale = a.max(c);
        if scale <= 0.0 || !scale.is_finite() {
            break;
        }
        a = damp * a.max(scale * 1e-12) + a;
        c = damp * c.max(scale * 1e-12) + c;
        // A coordinate pushed out of the domain stays on its border.
        let hold_u = (u <= u0 && gu < 0.0) || (u >= u1 && gu > 0.0);
        let hold_v = (v <= v0 && gv < 0.0) || (v >= v1 && gv > 0.0);
        if hold_u {
            gu = 0.0;
        }
        if hold_v {
            gv = 0.0;
        }
        let b = if hold_u || hold_v { 0.0 } else { b };
        let det = a * c - b * b;
        if det <= 0.0 {
            break;
        }
        let nu = ((c * gu - b * gv) / det + u).clamp(u0, u1);
        let nv = ((a * gv - b * gu) / det + v).clamp(v0, v1);
        let (p, pu, pv) = patch.partials(nu, nv);
        let e2 = (p - point).length_squared();
        let moved = (p - at).length_squared();
        if e2 <= d2 {
            let gain = d2 - e2;
            (u, v, at, su, sv, d2) = (nu, nv, p, pu, pv, e2);
            damp = (damp * 0.1).max(1e-12);
            // Moving less than a part in 10^10 of the start distance, or not
            // gaining, is as close as this needs to be.
            if moved <= 1e-20 * (1.0 + d2) || gain <= 1e-14 * d2 {
                break;
            }
        } else {
            damp = (damp * 10.0).max(1e-3);
            if damp > 1e6 {
                break;
            }
        }
    }
    let rest = point - at;
    let across = su.cross(sv).normalize().map_or(0.0, |n| n.dot(rest));
    Descent {
        uv: (u, v),
        at,
        distance: d2.sqrt(),
        along: (d2 - across * across).max(0.0).sqrt(),
    }
}

/// Normal of a patch. Where the surface is collapsed, a pole or a
/// blend that runs out to nothing, the partials carry no direction: read the
/// normal a little further inside. At a tip, where that depends on the side
/// it is read from, there is none.
fn normal(patch: &impl Patch, (u, v): (f64, f64), stretch: f64) -> Option<Vec3> {
    let [(u0, u1), (v0, v1)] = patch.domain();
    for step in [0.0, 1e-3, 1e-2] {
        let nu = (f64::midpoint(u0, u1) - u) * step + u;
        let nv = (f64::midpoint(v0, v1) - v) * step + v;
        let (_, su, sv) = patch.partials(nu, nv);
        let n = su.cross(sv);
        if n.length() > 1e-4 * stretch {
            let n = n.normalize()?;
            return (step <= 0.0 || !is_tip(patch, (u, v), (nu, nv), n)).then_some(n);
        }
    }
    None
}

/// Whether the normals just inside the collapsed side through `at` differ
/// along it. `inside` is one place there, with normal `n`.
fn is_tip(patch: &impl Patch, at: (f64, f64), (nu, nv): (f64, f64), n: Vec3) -> bool {
    let [(u0, u1), (v0, v1)] = patch.domain();
    let (_, su, sv) = patch.partials(at.0, at.1);
    let along_u = su.length() * (u1 - u0) < sv.length() * (v1 - v0);
    (0..8).any(|k| {
        let f = (f64::from(k) + 0.5) / 8.0;
        let (u, v) = if along_u {
            ((u1 - u0) * f + u0, nv)
        } else {
            (nu, (v1 - v0) * f + v0)
        };
        let (_, su, sv) = patch.partials(u, v);
        su.cross(sv).normalize().is_some_and(|m| m.dot(n) < 0.95)
    })
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    /// A ball or a cone around the z axis, whose side at `v = 1` is one point.
    struct Round {
        cone: bool,
    }

    impl Patch for Round {
        fn domain(&self) -> [(f64, f64); 2] {
            [(0.0, std::f64::consts::TAU), (0.0, 1.0)]
        }
        fn knots(&self) -> [&[f64]; 2] {
            [&[], &[]]
        }
        fn degrees(&self) -> [usize; 2] {
            [3, 3]
        }
        fn controls(&self) -> Vec<Vec<(Point3, f64)>> {
            Vec::new()
        }
        fn at(&self, u: f64, v: f64) -> Point3 {
            self.partials(u, v).0
        }
        fn partials(&self, u: f64, v: f64) -> (Point3, Vec3, Vec3) {
            let turn = std::f64::consts::FRAC_PI_2;
            let (r, z, dr, dz) = if self.cone {
                (1.0 - v, 2.0 * v, -1.0, 2.0)
            } else {
                let (s, c) = (v * turn).sin_cos();
                (if v < 1.0 { c } else { 0.0 }, s, -s * turn, c * turn)
            };
            let (s, c) = u.sin_cos();
            (
                Point3::new(r * c, r * s, z),
                Vec3::new(-r * s, r * c, 0.0),
                Vec3::new(dr * c, dr * s, dz),
            )
        }
    }

    /// A wall 6 high along a spiral in pieces. The next turn is 1 away,
    /// which is closer than the next piece.
    struct Spiral {
        knots: Vec<f64>,
        /// Pieces in one turn.
        per_turn: f64,
    }

    impl Spiral {
        fn new(pieces: u32, per_turn: f64) -> Self {
            Self {
                knots: (0..=pieces).map(f64::from).collect(),
                per_turn,
            }
        }
    }

    impl Patch for Spiral {
        fn domain(&self) -> [(f64, f64); 2] {
            [(0.0, self.knots[self.knots.len() - 1]), (0.0, 1.0)]
        }
        fn knots(&self) -> [&[f64]; 2] {
            [&self.knots, &[]]
        }
        fn degrees(&self) -> [usize; 2] {
            [3, 1]
        }
        fn controls(&self) -> Vec<Vec<(Point3, f64)>> {
            Vec::new()
        }
        fn at(&self, u: f64, v: f64) -> Point3 {
            self.partials(u, v).0
        }
        fn partials(&self, u: f64, v: f64) -> (Point3, Vec3, Vec3) {
            let turn = std::f64::consts::TAU / self.per_turn;
            let (r, dr) = (u / self.per_turn + 8.0, 1.0 / self.per_turn);
            let (s, c) = (u * turn).sin_cos();
            (
                Point3::new(r * c, r * s, 6.0 * v),
                Vec3::new(dr * c - r * s * turn, dr * s + r * c * turn, 0.0),
                Vec3::new(0.0, 0.0, 6.0),
            )
        }
    }

    #[test]
    fn a_point_on_a_surface_of_many_pieces_is_found_again() {
        let patch = Spiral::new(48, 16.0);
        let search = Search::new(&patch);
        for i in 0..2000 {
            let u = (f64::from(i) * 0.618_034).fract() * 48.0;
            let p = patch.at(u, (f64::from(i) * 0.414_214).fract());
            for near in [None, Some((u - 16.0, 0.5)), Some((u + 16.0, 0.5))] {
                let foot = search.foot(&patch, p, near).unwrap();
                assert!(distance(foot.point, p) < 1e-6, "{u} {near:?}: {foot:?}");
            }
        }
    }

    /// The grid points closest to a point can all be on the next turn.
    #[test]
    fn a_closer_part_of_the_surface_is_found_between_its_grid_points() {
        let patch = Spiral::new(17, 4.4);
        let search = Search::new(&patch);
        for i in 0..4000 {
            let u = (f64::from(i) * 0.618_034).fract() * 15.0 + 1.0;
            let v = (f64::from(i) * 0.414_214).fract();
            let (p, su, sv) = patch.partials(u, v);
            let off = su.cross(sv).normalize().unwrap() * if i % 2 == 0 { 0.4 } else { -0.4 };
            let foot = search.foot(&patch, p + off, None).unwrap();
            let away = distance(foot.point, p + off);
            assert!(away < 0.4 + 1e-9, "{u} {v}: {away}");
        }
    }

    #[test]
    fn a_pole_has_a_normal_and_a_tip_has_none() {
        for cone in [false, true] {
            let patch = Round { cone };
            let search = Search::new(&patch);
            assert_eq!(search.closed, [true, false]);
            let top = patch.at(0.0, 1.0);
            let foot = search.foot(&patch, top, None).unwrap();
            assert!(distance(foot.point, top) < 1e-6);
            let at_top = normal(&patch, (1.0, 1.0), search.stretch);
            if cone {
                assert_eq!(at_top, None);
            } else {
                assert!(at_top.unwrap().dot(Vec3::new(0.0, 0.0, 1.0)) > 0.999);
            }
            // A little below, both have one.
            assert!(normal(&patch, (1.0, 0.9), search.stretch).is_some());
        }
    }

    #[test]
    fn a_point_near_a_pole_is_found_from_the_pole() {
        let patch = Round { cone: false };
        let search = Search::new(&patch);
        for i in 0..24 {
            let u = f64::from(i) * 0.26;
            for v in [0.9, 0.97, 0.99] {
                let p = patch.at(u, v);
                for near in [None, Some((3.0, 1.0)), Some((0.0, 1.0)), Some((6.2, 0.95))] {
                    let foot = search.foot(&patch, p, near).unwrap();
                    assert!(distance(foot.point, p) < 1e-6, "{u} {v} {near:?}");
                }
            }
        }
    }
}
