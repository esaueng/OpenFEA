//! The closest point of a surface that has no formula for it.
//!
//! The search starts from a grid of points, or from the parameters of a
//! neighbour, and goes down the distance by Levenberg-Marquardt steps. It
//! needs only points and derivatives, so it serves the splines of any kernel.

use openfea_tetra::math::{Point3, Vec3};

use crate::carrier::distance;
use crate::part::Foot;

/// A surface over a rectangle of parameters.
pub trait Patch {
    /// Range of both parameters.
    fn domain(&self) -> [(f64, f64); 2];

    /// Parameters where one piece of the surface ends and the next starts, in
    /// ascending order; repeated and outer ones do no harm.
    fn knots(&self) -> [&[f64]; 2];

    /// The point at these parameters.
    fn at(&self, u: f64, v: f64) -> Point3;

    /// The point and its derivatives by both parameters.
    fn partials(&self, u: f64, v: f64) -> (Point3, Vec3, Vec3);
}

/// Start points for the search on one patch.
#[derive(Debug)]
pub struct Search {
    grid: Vec<GridPoint>,
    /// Typical length of `dS/du x dS/dv`.
    stretch: f64,
    /// Whether the two ends of each parameter are the same line.
    closed: [bool; 2],
}

impl Search {
    /// Prepare the search on `patch`.
    #[must_use]
    pub fn new(patch: &impl Patch) -> Self {
        let (grid, stretch) = start_grid(patch);
        let closed = is_closed(patch, &grid);
        Self {
            grid,
            stretch,
            closed,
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
        keep_better(&mut best, search(patch, &self.grid, point));
        best
    }
}

/// Parameters and the surface point there.
type GridPoint = ((f64, f64), Point3);

/// Most start points per direction.
const GRID_MAX: usize = 48;

/// Points of a patch spread over its pieces, and the mean length of its
/// unnormalized normal.
fn start_grid(patch: &impl Patch) -> (Vec<GridPoint>, f64) {
    let marks = |knots: &[f64], (lo, hi): (f64, f64)| {
        let mut spans: Vec<f64> = knots
            .iter()
            .copied()
            .filter(|k| *k >= lo && *k <= hi)
            .collect();
        spans.dedup();
        let count = spans.len().saturating_sub(1).max(1);
        let per = (GRID_MAX / count).clamp(1, 4);
        let per = if count == 1 { 8 } else { per };
        let stride = count.div_ceil(GRID_MAX);
        let mut out = Vec::new();
        for i in (0..count).step_by(stride) {
            let a = spans.get(i).copied().unwrap_or(lo);
            let b = spans.get((i + stride).min(count)).copied().unwrap_or(hi);
            for k in 0..per {
                out.push((b - a) * k as f64 / per as f64 + a);
            }
        }
        out.push(hi);
        out
    };
    let ([us, vs], [du, dv]) = (patch.knots(), patch.domain());
    let (us, vs) = (marks(us, du), marks(vs, dv));
    let mut grid = Vec::with_capacity(us.len() * vs.len());
    let mut sum = 0.0;
    for &u in &us {
        for &v in &vs {
            let (p, su, sv) = patch.partials(u, v);
            if p.0.iter().all(|c| c.is_finite()) {
                grid.push(((u, v), p));
                let stretch = su.cross(sv).length();
                sum += if stretch.is_finite() { stretch } else { 0.0 };
            }
        }
    }
    let mean = sum / grid.len().max(1) as f64;
    (grid, mean)
}

/// Whether a patch meets itself at the ends of each parameter.
fn is_closed(patch: &impl Patch, grid: &[GridPoint]) -> [bool; 2] {
    let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for (_, p) in grid {
        for k in 0..3 {
            low[k] = low[k].min(p.0[k]);
            high[k] = high[k].max(p.0[k]);
        }
    }
    let slack = 1e-6 * (0..3).map(|k| high[k] - low[k]).fold(0.0, f64::max);
    let [(u0, u1), (v0, v1)] = patch.domain();
    let meets = |ends: [(f64, f64); 2]| {
        distance(
            patch.at(ends[0].0, ends[0].1),
            patch.at(ends[1].0, ends[1].1),
        ) <= slack
    };
    let at = |lo: f64, hi: f64, i: i32| (hi - lo) * f64::from(i) / 8.0 + lo;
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

/// Whether two grid points are one and the same place because the surface is
/// collapsed between them. The two sides of the seam of a closed surface are
/// one place too, but lead to different parts of it.
fn collapsed(patch: &impl Patch, a: &GridPoint, b: &GridPoint) -> bool {
    let ((u, v), (s, t)) = (a.0, b.0);
    let half = patch.at(f64::midpoint(u, s), f64::midpoint(v, t));
    let slack = 1e-12 * a.1.0.iter().fold(1.0, |m: f64, c| m.max(c.abs()));
    distance(a.1, b.1) <= slack && distance(a.1, half) <= slack
}

/// Search from the closest start points. A pole counts as one of them: from
/// there the search can only go down one meridian.
fn search(patch: &impl Patch, grid: &[GridPoint], point: Point3) -> Option<Descent> {
    let mut near = [(f64::INFINITY, 0_usize); 3];
    for (i, (_, p)) in grid.iter().enumerate() {
        let d = (*p - point).length_squared();
        if d < near[2].0 {
            let known =
                |&(e, j): &(f64, usize)| e.is_finite() && collapsed(patch, &grid[i], &grid[j]);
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
    let mut best = None;
    for (d, i) in near {
        if d.is_finite() {
            keep_better(&mut best, Some(descend(patch, point, grid[i].0)));
        }
    }
    best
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
