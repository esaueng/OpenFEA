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
}

impl Search {
    /// Prepare the search on `patch`.
    #[must_use]
    pub fn new(patch: &impl Patch) -> Self {
        let (grid, stretch) = start_grid(patch);
        Self { grid, stretch }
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
            // to the neighbour. If not, the search stopped on a border or
            // went to another part of the surface.
            let near = hit.distance <= 0.3 * from + 1e-12;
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

fn keep_better(best: &mut Option<Descent>, other: Option<Descent>) {
    if let Some(o) = other
        && best.as_ref().is_none_or(|b| o.distance < b.distance)
    {
        *best = Some(o);
    }
}

/// Search from the closest start points.
fn search(patch: &impl Patch, grid: &[GridPoint], point: Point3) -> Option<Descent> {
    let mut near = [(f64::INFINITY, 0_usize); 3];
    for (i, (_, p)) in grid.iter().enumerate() {
        let d = (*p - point).length_squared();
        if d < near[2].0 {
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
    Descent {
        uv: (u, v),
        at,
        distance: d2.sqrt(),
    }
}

/// Normal of a patch. Where the surface is collapsed, a pole or a
/// blend that runs out to nothing, the partials carry no direction: read the
/// normal a little further inside.
fn normal(patch: &impl Patch, (u, v): (f64, f64), stretch: f64) -> Option<Vec3> {
    let [(u0, u1), (v0, v1)] = patch.domain();
    for step in [0.0, 1e-3, 1e-2] {
        let nu = (f64::midpoint(u0, u1) - u) * step + u;
        let nv = (f64::midpoint(v0, v1) - v) * step + v;
        let (_, su, sv) = patch.partials(nu, nv);
        let n = su.cross(sv);
        if n.length() > 1e-4 * stretch {
            return n.normalize();
        }
    }
    None
}
