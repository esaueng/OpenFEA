//! The remeshing loop: split long edges, merge short ones, swap diagonals and
//! smooth, always on the exact geometry.
//!
//! The loop is the isotropic remeshing of Botsch and Kobbelt ("A remeshing
//! approach to multiresolution modeling", SGP 2004) with lengths measured in
//! the size field, swaps that improve the worse triangle instead of node
//! valence, and smoothing towards equilateral triangles. Edges of the solid
//! are divided first: each gets a planned number of equal steps in the size
//! field, and the surface follows.

use std::cmp::Ordering;
use std::collections::BinaryHeap;

use openfea_tetra::math::{HashSet, Point3};

use crate::carrier::{EdgeCarrier, distance};
use crate::demand::{FINEST, Wishes, edge_demands, face_demands, strip_demands, wall_demands};
use crate::opposite::align;
use crate::seed::{Chain, Seed};
use crate::size::{SizeDemand, SizeField};
use crate::work::{Kind, LONG, SHORT, Work};
use crate::{MeshError, MeshOptions};

/// How often the size field is measured on the current mesh and the mesh
/// adapted to it.
const ROUNDS: usize = 4;
/// Quality a merge may leave behind when it was better before.
const MERGE_FLOOR: f64 = 0.4;

/// Turn a starting triangulation into a sized surface mesh. `extra` demands
/// hold besides those the solid makes.
///
/// # Errors
/// Refuses when a node cannot be placed on its surface or the sizes ask for
/// too many triangles.
pub fn remesh<'a>(
    seed: Seed<'a>,
    wishes: &Wishes,
    extra: &[SizeDemand],
) -> Result<Work<'a>, MeshError> {
    remesh_held(seed, wishes, extra, &|_| None)
}

/// The places of the nodes on a chain, if they are not free.
pub(crate) type Held<'h> = &'h dyn Fn(&Chain<'_>) -> Option<Vec<f64>>;

/// [`remesh`] with the arc lengths of the nodes on some edges given.
pub(crate) fn remesh_held<'a>(
    seed: Seed<'a>,
    wishes: &Wishes,
    extra: &[SizeDemand],
    held: Held<'_>,
) -> Result<Work<'a>, MeshError> {
    within_limits(seed.triangles.len(), seed.triangles.len(), MOST)?;
    let mut fixed_demands = extra.to_vec();
    for chain in &seed.chains {
        fixed_demands.extend(edge_demands(&chain.carrier, wishes));
    }
    let field = wishes.field(fixed_demands.clone());
    let mut work = Work::new(seed, field)?;

    let mut measured: Vec<SizeDemand> = Vec::new();
    for round in 0..ROUNDS {
        face_demands(&work, wishes, &mut measured);
        if round > 0 {
            wall_demands(&work, wishes, &mut measured);
            strip_demands(&work, wishes, &mut measured);
        }
        let mut demands = fixed_demands.clone();
        demands.extend_from_slice(&measured);
        let base = wishes.field(demands.clone());
        short_edge_demands(&work, &base, wishes, &mut demands);
        let field = wishes.field(demands);
        measured = field.demands().to_vec();
        measured.retain(|d| !redundant(&field, d));
        work.set_field(field);
        let last = round + 1 == ROUNDS;
        let passes = if last { 8 } else { 4 };
        adapt(&mut work, wishes, passes, held)?;
        if last {
            polish(&mut work);
        }
    }
    Ok(work)
}

/// A demand that the rest of the field already covers with room to spare.
fn redundant(field: &SizeField, d: &SizeDemand) -> bool {
    field.at(d.at) < 0.98 * d.size
}

/// Edges of the solid shorter than the field around them need elements of
/// their own length.
fn short_edge_demands(
    work: &Work<'_>,
    field: &SizeField,
    wishes: &Wishes,
    out: &mut Vec<SizeDemand>,
) {
    for chain in &work.chains {
        let length = chain.carrier.length();
        let closed = chain.nodes[0] == chain.nodes[chain.nodes.len() - 1];
        let steps = least_steps(closed, &chain.carrier, wishes);
        let size = (length / steps as f64).max(FINEST * wishes.options.min_size);
        let mid = chain.carrier.at(0.5 * length);
        if size < field.at(mid) {
            for f in [0.0, 0.5, 1.0] {
                out.push(SizeDemand {
                    at: chain.carrier.at(f * length),
                    size,
                    reach: 0.5 * size,
                });
            }
        }
    }
}

/// Fewest mesh edges that still follow an edge of the solid.
fn least_steps(closed: bool, carrier: &EdgeCarrier<'_>, wishes: &Wishes) -> usize {
    // Nowhere more than at the ends of an edge along a section.
    let [a, b] = carrier.ends().map(|p| wishes.turn(p));
    let bend = (carrier.turning() / a.min(b) - 1e-6).ceil().max(1.0) as usize;
    if closed { bend.max(3) } else { bend }
}

/// Most triangles, live and deleted, that a mesh is made with. Their numbers
/// and those of the nodes have 32 bits.
const MOST: usize = 1 << 30;

/// Refuse to go beyond `limit` live triangles, or beyond [`MOST`] altogether.
const fn within_limits(live: usize, made: usize, limit: usize) -> Result<(), MeshError> {
    if live > limit {
        Err(MeshError::TooManyTriangles { limit })
    } else if made > MOST {
        Err(MeshError::TooManyTriangles { limit: MOST })
    } else {
        Ok(())
    }
}

/// Planned arc lengths of the nodes on one chain, at most `limit`.
#[allow(clippy::while_float)] // Both sides grow to a known end.
fn plan(work: &Work<'_>, c: usize, twin: bool, wishes: &Wishes) -> Result<Vec<f64>, MeshError> {
    let limit = wishes.options.max_triangles;
    let chain = &work.chains[c];
    let carrier = &chain.carrier;
    let length = carrier.length();
    let closed = chain.nodes[0] == chain.nodes[chain.nodes.len() - 1];
    // Cumulative number of wanted elements along the edge.
    let mut table = vec![(0.0_f64, 0.0_f64)];
    let (mut s, mut count) = (0.0_f64, 0.0_f64);
    let mut h = work.field.at(carrier.at(0.0));
    while s < length {
        let step = (0.25 * h).min(length - s).max(length * 1e-6);
        let next = (s + step).min(length);
        let h1 = work.field.at(carrier.at(next));
        count += (next - s) / (0.5 * (h + h1));
        // A step has a triangle of its own on each side. Compared as it is,
        // for no integer may be large enough.
        if count > limit.min(MOST) as f64 {
            return Err(MeshError::TooManyTriangles { limit });
        }
        table.push((next, count));
        s = next;
        h = h1;
    }
    let least = least_steps(closed, carrier, wishes).max(if twin { 2 } else { 1 });
    let steps = ((count - 0.1).ceil().max(1.0) as usize).max(least);
    let mut out = Vec::with_capacity(steps + 1);
    out.push(0.0);
    let mut i = 1;
    for k in 1..steps {
        let goal = count * k as f64 / steps as f64;
        while i + 1 < table.len() && table[i].1 < goal {
            i += 1;
        }
        let ((s0, c0), (s1, c1)) = (table[i - 1], table[i]);
        let f = if c1 > c0 {
            (goal - c0) / (c1 - c0)
        } else {
            0.5
        };
        out.push((s1 - s0) * f.clamp(0.0, 1.0) + s0);
    }
    out.push(length);
    Ok(out)
}

/// A lower bound for the triangles that cover the surface with the sizes in
/// force, or `limit` once it is reached.
///
/// Each present triangle is halved across its longest side until the size
/// changes little within it. Then its area takes at least as many as fit into
/// it at the largest size there.
fn least_triangles(work: &Work<'_>, limit: f64) -> f64 {
    let field = &work.field;
    let mut stack: Vec<[Point3; 3]> = Vec::new();
    let mut count = 0.0;
    for t in (0..work.tris.len()).filter(|&t| work.is_live(t)) {
        stack.push(work.tris[t].map(|v| work.pos[v as usize]));
        while let Some([a, b, c]) = stack.pop() {
            let centre = a + ((b - a) + (c - a)) * (1.0 / 3.0);
            let radius = [a, b, c].map(|p| distance(p, centre));
            let growth = field.growth() * radius.into_iter().fold(0.0, f64::max);
            let size = field.at(centre);
            let area = 0.5 * (b - a).cross(c - a).length();
            // However small the size in the middle, this ends: a piece that
            // counts for less than a tenth of a triangle stays whole.
            let largest = 0.25 * 3.0_f64.sqrt() * (LONG * size).powi(2);
            if growth > size && area > 0.1 * largest {
                let sides = [distance(a, b), distance(b, c), distance(c, a)];
                let [a, b, c] = if sides[1] > sides[0].max(sides[2]) {
                    [b, c, a]
                } else if sides[2] > sides[0] {
                    [c, a, b]
                } else {
                    [a, b, c]
                };
                let half = a + (b - a) * 0.5;
                stack.extend([[a, half, c], [half, b, c]]);
                continue;
            }
            count += area / (0.25 * 3.0_f64.sqrt() * (LONG * (size + growth)).powi(2));
            if count >= limit {
                return limit;
            }
        }
    }
    count
}

/// A mesh that has grown to this many times the triangles allowed in one pass does
/// not get back below them: the passes after it take away a tenth at most.
const TOO_FAR: f64 = 1.25;

/// One adaptation of the mesh to the field in force.
fn adapt(
    work: &mut Work<'_>,
    wishes: &Wishes,
    passes: usize,
    held: Held<'_>,
) -> Result<(), MeshError> {
    let options = &wishes.options;
    let mut ends: Vec<[u32; 2]> = work
        .chains
        .iter()
        .map(|c| {
            let (a, b) = (c.nodes[0], c.nodes[c.nodes.len() - 1]);
            [a.min(b), a.max(b)]
        })
        .collect();
    let pairs = ends.clone();
    ends.sort_unstable();
    let mut plans: Vec<Vec<f64>> = (0..work.chains.len())
        .map(|c| {
            let at = ends.partition_point(|e| *e < pairs[c]);
            let twin = ends.get(at + 1) == Some(&pairs[c]);
            plan(work, c, twin, wishes)
        })
        .collect::<Result<_, _>>()?;
    align(work, wishes, &mut plans);
    for (chain, plan) in work.chains.iter().zip(&mut plans) {
        if let Some(given) = held(chain) {
            *plan = given;
        }
    }
    let limit = options.max_triangles as f64;
    if least_triangles(work, limit) >= limit {
        return Err(MeshError::TooManyTriangles {
            limit: options.max_triangles,
        });
    }
    // Every step has two triangles beside it, and no triangle has more than
    // three of them.
    let steps: usize = plans.iter().map(|p| p.len() - 1).sum();
    within_limits(steps / 3 * 2, work.tris.len(), options.max_triangles)?;

    // A start of many needles is another matter: they get fewer in every pass.
    let grows = work.live() <= options.max_triangles;
    let most = if grows {
        limit * TOO_FAR
    } else {
        f64::INFINITY
    };
    for pass in 0..passes {
        for (c, plan) in plans.iter().enumerate() {
            fit_chain(work, c, plan);
        }
        flips(work);
        split_long(work, options)?;
        merge_short(work);
        flips(work);
        if work.live() as f64 > most {
            return Err(MeshError::TooManyTriangles {
                limit: options.max_triangles,
            });
        }
        for _ in 0..if pass + 1 == passes { 4 } else { 2 } {
            for (c, plan) in plans.iter().enumerate() {
                slide_chain(work, c, plan);
            }
            smooth(work);
            flips(work);
        }
    }
    within_limits(work.live(), work.tris.len(), options.max_triangles)
}

/// A piece of a chain and the number of planned steps it covers.
struct Load {
    steps: f64,
    s: [f64; 2],
    nodes: [u32; 2],
}

impl Load {
    fn new(plan: &[f64], s: [f64; 2], nodes: [u32; 2]) -> Self {
        Self {
            steps: rank(plan, s[1]) - rank(plan, s[0]),
            s,
            nodes,
        }
    }
}

impl Ord for Load {
    fn cmp(&self, other: &Self) -> Ordering {
        let steps = self.steps.total_cmp(&other.steps);
        steps.then(other.s[0].total_cmp(&self.s[0]))
    }
}

impl PartialOrd for Load {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for Load {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other).is_eq()
    }
}

impl Eq for Load {}

/// A piece of a chain with more planned steps than this is split even if the
/// chain has enough nodes. One is merged elsewhere then: where the others are
/// closer together than planned, two pieces have fewer steps than this.
const WIDEST: f64 = 2.0;
/// A planned place closer to the end of a piece than this many steps is no
/// place to split it.
const BESIDE: f64 = 0.35;

/// Where to split the piece of a chain between two arc lengths, as a part of
/// it: at the planned place next to its middle. A node made anywhere else
/// would have to move there, and drag the faces along.
fn planned(plan: &[f64], [s, e]: [f64; 2]) -> f64 {
    let (from, to) = (rank(plan, s), rank(plan, e));
    let k = f64::midpoint(from, to).round();
    if k - from < BESIDE || to - k < BESIDE {
        return 0.5;
    }
    ((plan[k as usize] - s) / (e - s)).clamp(0.1, 0.9)
}

/// Bring the number of nodes on a chain to the plan.
fn fit_chain(work: &mut Work<'_>, c: usize, plan: &[f64]) {
    let length = work.chains[c].carrier.length();
    if length > 0.0 {
        // Split where the plan has the most nodes too many for the mesh, the
        // first such place on the chain if there are several.
        let run = &work.chains[c];
        let mut open: BinaryHeap<Load> = run
            .s
            .windows(2)
            .zip(run.nodes.windows(2))
            .map(|(s, n)| Load::new(plan, [s[0], s[1]], [n[0], n[1]]))
            .collect();
        while let Some(top) = open.pop().filter(|l| l.steps > 0.0) {
            if work.chains[c].nodes.len() >= plan.len() && top.steps <= WIDEST {
                break;
            }
            let ([s, e], [a, b]) = (top.s, top.nodes);
            let f = planned(plan, top.s);
            // There may be no room for a node here yet. The next pass tries
            // again.
            let Some(m) = work.split_at(a, b, f) else {
                continue;
            };
            let middle = (e - s) * f + s;
            open.push(Load::new(plan, [s, middle], [a, m]));
            open.push(Load::new(plan, [middle, e], [m, b]));
        }
    }
    let mut barred = 0;
    while work.chains[c].nodes.len() > plan.len() {
        // Merge the nodes whose neighbours are closest together in the plan. One
        // node too many does less harm than a piece as long as those that are
        // split above. Between two curved edges that meet at a few degrees, as in
        // a thread, the nodes next to the tip can not be merged. The one that was
        // just made in a long piece then went again, and the piece stayed.
        let run = &work.chains[c];
        let mut order: Vec<(f64, f64)> = run
            .s
            .windows(3)
            .map(|s| (rank(plan, s[2]) - rank(plan, s[0]), s[1]))
            .filter(|gap| gap.0 <= WIDEST)
            .collect();
        order.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.total_cmp(&b.1)));
        // A merge brings its neighbours further apart. They wait for the next
        // round.
        let mut changed: HashSet<u32> = HashSet::default();
        for (_, s) in order {
            let run = &work.chains[c];
            if run.nodes.len() <= plan.len() {
                break;
            }
            let i = run.s.partition_point(|x| *x < s);
            let (before, v, after) = (run.nodes[i - 1], run.nodes[i], run.nodes[i + 1]);
            if changed.contains(&v) {
                continue;
            }
            let (near, far) = if s - run.s[i - 1] <= run.s[i + 1] - s {
                (before, after)
            } else {
                (after, before)
            };
            if work.merge_into(v, near, MERGE_FLOOR) || work.merge_into(v, far, MERGE_FLOOR) {
                changed.extend([before, after]);
            }
        }
        if changed.is_empty() {
            // Swaps can free a node whose triangles were all flat.
            barred += 1;
            if barred > 2 || flips(work) == 0 {
                break;
            }
        }
    }
}

/// Arc length after `r` steps of the plan, linear between planned nodes.
pub(crate) fn place_at(plan: &[f64], r: f64) -> f64 {
    let k = (r.floor() as usize).min(plan.len() - 2);
    (plan[k + 1] - plan[k]) * (r - k as f64) + plan[k]
}

/// Position of arc length `s` in plan steps, linear between planned nodes.
pub(crate) fn rank(plan: &[f64], s: f64) -> f64 {
    let i = plan.partition_point(|&x| x <= s).clamp(1, plan.len() - 1);
    let (a, b) = (plan[i - 1], plan[i]);
    let f = if b > a { (s - a) / (b - a) } else { 0.0 };
    (i - 1) as f64 + f
}

/// Move the nodes of a chain to their planned places.
fn slide_chain(work: &mut Work<'_>, c: usize, plan: &[f64]) {
    let n = work.chains[c].nodes.len();
    let steps = (plan.len() - 1) as f64;
    for i in 1..n - 1 {
        let goal = if n == plan.len() {
            plan[i]
        } else {
            // Not yet the planned number: spread them evenly over the plan.
            place_at(plan, i as f64 * steps / (n - 1) as f64)
        };
        work.slide(c as u32, i, goal);
    }
}

/// Most rounds of splitting in one pass. Each halves some of the longest
/// edges, and a start with edges a thousand times too long takes about 20.
const SPLITS: usize = 60;
/// How often in one pass the short edges are merged to make room for more
/// triangles. A thin ring starts with triangles so narrow that splitting them
/// makes several times more than it needs in the end.
const CLEARINGS: usize = 3;

/// Whether an edge is a side of a triangle with a longer piece of an edge of
/// the solid. It waits until that is split: before, splitting it would only
/// make another one like it.
fn is_beside_longer(work: &Work<'_>, (length, a, b): (f64, u32, u32)) -> bool {
    let sides = |t: u32| {
        let [p, q, r] = work.tris[t as usize];
        [(p, q), (q, r), (r, p)]
    };
    work.edge_tris(a, b).is_some_and(|(s, t)| {
        let mut sides = [s, t].into_iter().flat_map(sides);
        sides.any(|(p, q)| work.chain_of(p, q).is_some() && work.metric(p, q) > length)
    })
}

fn split_long(work: &mut Work<'_>, options: &MeshOptions) -> Result<(), MeshError> {
    // Triangles that are too small, from the start or made here, are merged
    // only afterwards, or when there are too many. So the limit is for those
    // added, and the finished mesh is judged by itself.
    let room = work.live().saturating_add(options.max_triangles);
    let mut clearings = CLEARINGS;
    let mut next_side = false;
    for _ in 0..SPLITS {
        let mut long: Vec<(f64, u32, u32)> = work
            .edges()
            .into_iter()
            .filter(|&(a, b)| work.chain_of(a, b).is_none())
            .map(|(a, b)| (work.metric(a, b), a, b))
            .filter(|e| e.0 > LONG)
            .collect();
        // Only the longest side of a triangle is split (Rivara, 1984). A
        // narrow one has two long sides, and splitting both makes three of it
        // that are half as long, so their number would grow much faster than
        // the length falls.
        //
        // A new node on the longest side can turn a triangle over. Then the
        // triangle waits, and only if no longest side is left to split the
        // next one has its turn.
        long.sort_unstable_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
        // Triangles with a longer side that was split, or that waits for its
        // other triangle.
        let mut done_with: HashSet<u32> = HashSet::default();
        let mut done = 0;
        for &(length, a, b) in &long {
            let Some((s, t)) = work.edge_tris(a, b) else {
                continue;
            };
            if done_with.contains(&s)
                || done_with.contains(&t)
                || is_beside_longer(work, (length, a, b))
            {
                done_with.extend([s, t]);
                continue;
            }
            let new = work.tris.len() as u32;
            if work.split(a, b).is_some() {
                done_with.extend([s, t, new, new + 1]);
                done += 1;
            } else if !next_side {
                done_with.extend([s, t]);
            }
            if within_limits(work.live(), work.tris.len(), room).is_err() {
                break;
            }
        }
        if within_limits(work.live(), work.tris.len(), room).is_err() {
            flips(work);
            merge_short(work);
            if clearings == 0 || within_limits(work.live(), work.tris.len(), room).is_err() {
                return Err(MeshError::TooManyTriangles {
                    limit: options.max_triangles,
                });
            }
            clearings -= 1;
        }
        if done == 0 && next_side {
            break;
        }
        next_side = done == 0;
        flips(work);
    }
    Ok(())
}

fn merge_short(work: &mut Work<'_>) {
    for _ in 0..6 {
        let mut short: Vec<(f64, u32, u32)> = work
            .edges()
            .into_iter()
            .filter(|&(a, b)| work.chain_of(a, b).is_none())
            .map(|(a, b)| (work.metric(a, b), a, b))
            .filter(|e| e.0 < SHORT)
            .collect();
        short.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
        let mut done = 0;
        for &(_, a, b) in &short {
            if work.kind[a as usize] != Kind::Dead
                && work.kind[b as usize] != Kind::Dead
                && work.metric(a, b) < SHORT
                && work.collapse(a, b, MERGE_FLOOR)
            {
                done += 1;
            }
        }
        if done == 0 {
            break;
        }
    }
}

/// Swap diagonals until none improves. Returns how many were swapped.
fn flips(work: &mut Work<'_>) -> usize {
    let mut total = 0;
    for _ in 0..30 {
        let edges = work.take_changed();
        let mut done = 0;
        for (a, b) in edges {
            if work.chain_of(a, b).is_none() && work.flip(a, b) {
                done += 1;
            }
        }
        total += done;
        if done == 0 {
            break;
        }
    }
    total
}

fn smooth(work: &mut Work<'_>) -> f64 {
    let mut moved = 0.0_f64;
    for v in 0..work.pos.len() {
        if work.kind[v] == Kind::Face && work.take_restless(v) {
            moved = moved.max(work.smooth_face(v as u32));
        }
    }
    moved
}

/// Work on the worst triangles only: merge or split around them, then swap
/// and smooth.
fn polish(work: &mut Work<'_>) {
    for _ in 0..6 {
        let mut bad: Vec<(f64, u32)> = (0..work.tris.len())
            .filter(|&t| work.is_live(t))
            .map(|t| (work.quality(t as u32), t as u32))
            .filter(|q| q.0 < 0.6)
            .collect();
        bad.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        for &(_, t) in &bad {
            if !work.is_live(t as usize) || work.quality(t) >= 0.6 {
                continue;
            }
            let tri = work.tris[t as usize];
            for k in 0..3 {
                let (a, b) = (tri[k], tri[(k + 1) % 3]);
                if work.chain_of(a, b).is_none() && work.improve_by_merge(a, b) {
                    break;
                }
            }
        }
        flips(work);
        for _ in 0..3 {
            smooth(work);
        }
        flips(work);
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::prepare::Prepared;
    use crate::remus::shapes;
    use crate::seed::seed_solid;

    /// A cube 60 wide under a field, before anything is split.
    fn refused_untouched(field: SizeField, limit: usize) -> bool {
        let shape = shapes::block([60.0; 3]);
        let part = shape.part();
        let seed = seed_solid(&Prepared::new(&part).unwrap(), 20.0).unwrap();
        let mut work = Work::new(seed, field).unwrap();
        let mut options = MeshOptions::new(20.0);
        options.max_triangles = limit;
        let before = work.tris.len();
        let refused = matches!(
            adapt(&mut work, &Wishes::new(options), 1, &|_| None),
            Err(MeshError::TooManyTriangles { .. })
        );
        assert!(!refused || work.tris.len() == before, "{}", work.tris.len());
        refused
    }

    #[test]
    fn too_many_triangles_are_foreseen_from_the_area() {
        // No edge is longer than 1.41 times the size, here 1.
        let least = 6.0 * 3600.0 / (0.25 * 3.0_f64.sqrt() * 2.0);
        let field = || SizeField::new(1.0, 1e-9, Vec::new());
        assert!(refused_untouched(field(), (least * 0.99) as usize));
        assert!(!refused_untouched(field(), 400_000));
        // Small sizes in the middle of the triangles count too.
        let small = SizeDemand {
            at: Point3::new(20.0, 40.0, 60.0),
            size: 0.01,
            reach: 5.0,
        };
        let field = SizeField::new(20.0, 0.7, vec![small]);
        assert!(refused_untouched(field, 200_000));
    }

    #[test]
    fn too_many_steps_are_foreseen_along_edges() {
        let along = |size: f64, edges: &[(usize, [f64; 3])]| {
            let mut out = Vec::new();
            for &(axis, start) in edges {
                for i in 0..=(60.0 / size) as usize {
                    let mut at = start;
                    at[axis] = size * i as f64;
                    out.push(SizeDemand {
                        at: Point3(at),
                        size,
                        reach: size,
                    });
                }
            }
            // The sizes grow so fast that the faces hardly count.
            SizeField::new(20.0, 50.0, out)
        };
        // 600 steps on one edge.
        let one = [(0, [0.0; 3])];
        assert!(refused_untouched(along(0.1, &one), 500));
        assert!(!refused_untouched(along(0.1, &one), 50_000));
        // 200 on each of the twelve, which need 1600 triangles.
        let mut all = Vec::new();
        for axis in 0..3 {
            for (p, q) in [(0.0, 0.0), (0.0, 60.0), (60.0, 0.0), (60.0, 60.0)] {
                let mut start = [0.0; 3];
                start[(axis + 1) % 3] = p;
                start[(axis + 2) % 3] = q;
                all.push((axis, start));
            }
        }
        assert!(refused_untouched(along(0.3, &all), 1_500));
        assert!(!refused_untouched(along(0.3, &all), 50_000));
    }

    /// The faces of this thread end in tips of a few degrees between two curved
    /// edges. The nodes crowded there can not be merged, so a chain with enough
    /// nodes lost those just made in its long pieces, and these stayed.
    #[test]
    fn long_pieces_of_a_crowded_chain_stay_divided() {
        let shape = shapes::of_the_list("tapped-block");
        let part = shape.part();
        let wishes = Wishes::new(MeshOptions::new(1.45));
        let seed = seed_solid(&Prepared::new(&part).unwrap(), 1.45).unwrap();
        let mut work = remesh(seed, &wishes, &[]).unwrap();
        let mut long = 0;
        for c in 0..work.chains.len() {
            let plan = plan(&work, c, false, &wishes).unwrap();
            fit_chain(&mut work, c, &plan);
            let steps = |s: &[f64]| rank(&plan, s[1]) - rank(&plan, s[0]);
            let pieces = work.chains[c].s.windows(2);
            long += pieces.filter(|s| steps(s) > WIDEST + 1e-9).count();
        }
        // Where a triangle would turn over there is no room for a node.
        assert!(long <= 3, "{long}");
    }

    #[test]
    fn numbers_never_run_out_of_bits() {
        let refused = |live, made, limit| match within_limits(live, made, limit) {
            Err(MeshError::TooManyTriangles { limit }) => Some(limit),
            _ => None,
        };
        assert_eq!(refused(7, 9, 7), None);
        assert_eq!(refused(8, 9, 7), Some(7));
        assert_eq!(refused(7, MOST, usize::MAX), None);
        assert_eq!(refused(7, MOST + 1, usize::MAX), Some(MOST));
        // A split makes two triangles and a node after the check.
        assert!(u32::try_from(MOST + 2).is_ok_and(|n| n < u32::MAX));
    }
}
