//! Room for curved edges: inside nodes moved or added where an element would
//! fold, or be squeezed to a poor shape.
//!
//! A tetrahedron folds when one of its other sides leaves the curved surface
//! at a shallower angle than the curved edge beside it. Another place
//! for the inside node next to it cures that, and where an element has no
//! inside node, a new one inside it or on an inside edge gives it one. The
//! place is found by a pattern search (Hooke and Jeeves, "Direct search
//! solution of numerical and statistical problems", 1961) on the measures that
//! also decide whether an element is usable.
//!
//! This touches a handful of elements. The alternative, smaller elements on
//! the surface, multiplies them, and whether a mesh has one folding element
//! or none is up to the last digit of its coordinates.

use openfea_tetra::math::{HashSet, Point3, Vec3};

use crate::carrier::distance;
use crate::follow::{Bends, Edge, edge};
use crate::quadratic::{FLATTEST, Shape, TET_EDGES};
use crate::volume::{SolidMesh, sicn};

/// Shape that the elements around a moved node keep, unless they were worse
/// before.
const MIN_SICN: f64 = 0.25;
/// The same where that is not enough and several nodes are moved together.
const LEAST_SICN: f64 = 0.1;
/// Shape to which curved edges may squeeze an element, see [`Shape::lack`].
const SQUEEZED: f64 = 0.1;
/// Steps of the search for a better place.
const STEPS: usize = 60;
/// Most rounds of moving several nodes together.
const ROUNDS: usize = 6;
/// Fewer if a round leaves more than this part of what the elements lacked.
const SLOW: f64 = 0.9;
/// How often the step is halved before the search ends.
const HALVINGS: usize = 5;
/// After this many elements for which nothing helped, less than one in
/// [`WORTHWHILE`] cured is no use. A mesh much too coarse for a thin tube has
/// ten thousand of them and needs smaller elements.
const FAILURES: usize = 1000;
const WORTHWHILE: usize = 20;

/// How good the elements around a node are: what they lack, and the worst of
/// them.
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd)]
struct Worth {
    /// Zero, or minus the sum of what is missing.
    lack: f64,
    worst: f64,
}

impl Worth {
    /// Less than any other.
    const NONE: Self = Self {
        lack: f64::NEG_INFINITY,
        worst: f64::NEG_INFINITY,
    };

    /// Of elements that lack this much and have these shapes. Every one can only
    /// make it less, so it ends with the first that brings it down to `than`.
    fn of(all: impl Iterator<Item = (f64, Shape)>, than: Self) -> Self {
        let mut out = Self {
            lack: 0.0,
            worst: f64::INFINITY,
        };
        for (lack, shape) in all {
            out.lack -= lack;
            out.worst = out.worst.min(shape.jacobian).min(shape.curved);
            if out <= than {
                break;
            }
        }
        out
    }
}

/// A new node and the elements it takes the place of.
struct Insertion {
    worth: Worth,
    at: Point3,
    old: Vec<u32>,
    new: Vec<[u32; 4]>,
}

struct Elements<'m> {
    positions: &'m mut Vec<Point3>,
    tets: &'m mut Vec<[u32; 4]>,
    /// The edges that are not straight.
    bends: Bends,
    /// All boundary edges.
    outer: HashSet<Edge>,
    /// Elements around each node.
    star: Vec<Vec<u32>>,
    /// The nodes before this one are on the surface and stay.
    fixed: u32,
    /// What [`Shape::lack`] is asked for.
    goal: f64,
    /// Whether several nodes may be moved together.
    together: bool,
    /// Whether there was no room for a new node.
    cramped: bool,
}

const fn is_no_use(repairs: usize, failures: usize) -> bool {
    failures >= FAILURES && repairs * WORTHWHILE < failures
}

/// Sides of an element, counter-clockwise seen from inside.
const fn sides([a, b, c, d]: [u32; 4]) -> [[u32; 3]; 4] {
    [[a, b, c], [a, d, b], [b, d, c], [a, c, d]]
}

impl SolidMesh<'_> {
    /// Move and add inside nodes until no ten-node element would fold or be
    /// squeezed, as far as that is possible with at most `limit` nodes in the
    /// ten-node mesh. The edges that are not straight, and whether more might
    /// have been possible with more nodes.
    pub(crate) fn unfold(&mut self, limit: usize) -> (Bends, bool) {
        let bends = self.bends();
        if bends.given.is_empty() {
            return (bends, false);
        }
        let mut hopeless = HashSet::default();
        let (bends, cramped) = self.unfold_to(FLATTEST, bends, limit, None, &mut hopeless);
        // Longer elements have a poor shape anyway.
        if self.stretched.is_some() {
            return (bends, cramped);
        }
        let without = Some(&hopeless);
        let (bends, _) = self.unfold_to(SQUEEZED, bends, limit, without, &mut HashSet::default());
        (bends, cramped)
    }

    /// The same with this goal for [`Shape::lack`], `without` some elements. Those
    /// for which nothing helped are added to `failed`.
    fn unfold_to(
        &mut self,
        goal: f64,
        bends: Bends,
        limit: usize,
        without: Option<&HashSet<[u32; 4]>>,
        failed: &mut HashSet<[u32; 4]>,
    ) -> (Bends, bool) {
        let mut room = limit.saturating_sub(self.ten_node_count());
        let before = self.positions.len();
        let mut work = Elements {
            fixed: self.surface.positions.len() as u32,
            goal,
            together: self.stretched.is_some(),
            cramped: false,
            star: vec![Vec::new(); self.positions.len()],
            outer: self.surface.middles.keys().copied().collect(),
            positions: &mut self.positions,
            tets: &mut self.tets,
            bends,
        };
        for (t, tet) in work.tets.iter().enumerate() {
            for v in tet {
                work.star[*v as usize].push(t as u32);
            }
        }
        let mut queue: Vec<u32> = (0..work.tets.len() as u32)
            .rev()
            .filter(|&t| work.folds(work.tets[t as usize]))
            .collect();
        // Every repair leaves fewer folding elements than it found, so there
        // are no more of them than there are such elements now.
        let most = queue.len();
        let (mut repairs, mut failures) = (0, 0);
        while let Some(t) = queue.pop().filter(|_| repairs < most) {
            let tet = work.tets[t as usize];
            if without.is_some_and(|all| all.contains(&tet)) || !work.folds(tet) {
                continue;
            }
            if let Some(near) = work.repair(t, &mut room) {
                repairs += 1;
                queue.extend(
                    near.iter()
                        .rev()
                        .filter(|&&t| work.folds(work.tets[t as usize])),
                );
            } else {
                failures += 1;
                failed.insert(tet);
                if is_no_use(repairs, failures) {
                    break;
                }
            }
        }
        let (bends, cramped) = (work.bends, work.cramped);
        if repairs > 0 {
            self.fill.inside_points += self.positions.len() - before;
            self.fill.quality = openfea_tetra::summarize(
                (0..self.tets.len())
                    .map(|t| sicn(self.corners(t)))
                    .collect(),
            );
        }
        (bends, cramped)
    }
}

impl Elements<'_> {
    /// The shape of an element with node `moved` at `to`. Middle nodes stay as far
    /// off the straight edges as they are.
    fn measure(&self, t: [u32; 4], moved: u32, to: Point3) -> Shape {
        let corners = t.map(|v| {
            if v == moved {
                to
            } else {
                self.positions[v as usize]
            }
        });
        Shape::bent(corners, |i, j| self.bends.of(edge(t[i], t[j])))
    }

    /// The shape of an element as it is.
    fn now(&self, t: [u32; 4]) -> Shape {
        self.measure(t, t[0], self.positions[t[0] as usize])
    }

    /// Whether an element folds or is squeezed.
    fn folds(&self, t: [u32; 4]) -> bool {
        self.now(t).lack(self.goal) > 0.0
    }

    /// The best place for node `v` of `tets` near `from`, with no shape below
    /// `least` if possible.
    fn search(&self, tets: &[[u32; 4]], v: u32, from: Point3, least: f64) -> (Worth, Point3) {
        let mut reach = 0.0;
        let mut count = 0.0;
        for &x in tets.iter().flatten().filter(|&&x| x != v) {
            reach += distance(self.positions[x as usize], from);
            count += 1.0;
        }
        let axes = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]].map(Vec3);
        searched(from, 0.25 * reach / count, axes, |to, than| {
            let all = tets.iter().map(|&t| {
                let shape = self.measure(t, v, to);
                let lack = shape.lack(self.goal) + (least - shape.corners).max(0.0);
                (lack, shape)
            });
            Worth::of(all, than)
        })
    }

    /// The shape to keep around `tets`, at most `least`, and how many of them fold.
    fn state(&self, tets: &[[u32; 4]], least: f64) -> (f64, usize) {
        let mut shape = least;
        let mut folded = 0;
        for &t in tets {
            let now = self.now(t);
            shape = shape.min(now.corners);
            folded += usize::from(now.lack(self.goal) > 0.0);
        }
        (shape, folded)
    }

    /// Whether node `v` at `to` leaves fewer than `folded` of `tets` folding
    /// and no shape below `shape`.
    fn helps(&self, tets: &[[u32; 4]], v: u32, to: Point3, shape: f64, folded: usize) -> bool {
        let mut left = 0;
        for &t in tets {
            let now = self.measure(t, v, to);
            if now.corners < shape {
                return false;
            }
            left += usize::from(now.lack(self.goal) > 0.0);
        }
        left < folded
    }

    /// Try to cure element `tet` by moving the middle nodes of its edges that only
    /// follow the surface, one after another and again. Returns the elements that
    /// changed.
    fn repair_middles(&mut self, tet: [u32; 4]) -> Option<Vec<u32>> {
        // With the elements around each edge.
        let mut edges: Vec<(Edge, Vec<u32>)> = Vec::new();
        for [a, b] in TET_EDGES.map(|e| e.map(|i| tet[i])) {
            let key = edge(a, b);
            if !self.outer.contains(&key) || self.bends.flat.contains_key(&key) {
                let around = self.star[a as usize].iter().copied();
                let around = around.filter(|&t| self.tets[t as usize].contains(&b));
                edges.push((key, around.collect()));
            }
        }
        let mut near: Vec<u32> = edges.iter().flat_map(|e| &e.1).copied().collect();
        near.sort_unstable();
        near.dedup();
        let lacks = |work: &Self| {
            let all = near.iter().map(|&t| work.now(work.tets[t as usize]));
            let all = all.map(|shape| shape.lack(work.goal));
            all.fold((0, 0.0), |(count, sum), lack| {
                (count + usize::from(lack > 0.0), sum + lack)
            })
        };
        let before = lacks(self);
        let mut last = before.1;
        let nought = Vec3::new(0.0, 0.0, 0.0);
        let old: Vec<Option<Vec3>> = edges
            .iter()
            .map(|(key, _)| self.bends.following.get(key).copied())
            .collect();
        for _ in 0..ROUNDS {
            for (key, around) in &edges {
                let ends = [key.0, key.1].map(|v| self.positions[v as usize]);
                let middle = ends[0] + (ends[1] - ends[0]) * 0.5;
                let from = middle + self.bends.of(*key).unwrap_or(nought);
                let mut axes = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]].map(Vec3);
                if let Some(normal) = self.bends.flat.get(key) {
                    axes = axes.map(|axis| axis - *normal * normal.dot(axis));
                }
                let length = distance(ends[0], ends[1]);
                let step = 0.1 * length;
                let (_, to) = searched(from, step, axes, |to, than| {
                    let by = self.bends.held(*key, to - middle, length);
                    let all = around.iter().map(|&t| {
                        let t = self.tets[t as usize];
                        let corners = t.map(|v| self.positions[v as usize]);
                        let shape = Shape::bent(corners, |i, j| {
                            let side = edge(t[i], t[j]);
                            if side == *key {
                                Some(by)
                            } else {
                                self.bends.of(side)
                            }
                        });
                        (shape.lack(self.goal), shape)
                    });
                    Worth::of(all, than)
                });
                let by = self.bends.held(*key, to - middle, length);
                self.bends.following.insert(*key, by);
            }
            let after = lacks(self);
            if after.0 < before.0 && after.1 < before.1 {
                return Some(near);
            }
            // It comes to rest above what is needed. A section that is drawn out
            // has the same element in every layer, so that is worth all rounds.
            if !self.together && after.1 > SLOW * last {
                break;
            }
            last = after.1;
        }
        for ((key, _), old) in edges.iter().zip(old) {
            match old {
                Some(by) => self.bends.following.insert(*key, by),
                None => self.bends.following.remove(key),
            };
        }
        None
    }

    /// Try to cure element `t`. Returns the elements that changed.
    fn repair(&mut self, t: u32, room: &mut usize) -> Option<Vec<u32>> {
        let tet = self.tets[t as usize];
        if let Some(near) = self.repair_middles(tet) {
            return Some(near);
        }
        for v in tet {
            if v < self.fixed {
                continue;
            }
            let star = self.star[v as usize].clone();
            let tets: Vec<[u32; 4]> = star.iter().map(|&t| self.tets[t as usize]).collect();
            let (shape, folded) = self.state(&tets, MIN_SICN);
            let (_, to) = self.search(&tets, v, self.positions[v as usize], shape);
            if self.helps(&tets, v, to, shape, folded) {
                self.positions[v as usize] = to;
                return Some(star);
            }
        }
        // A new node: in the element, or on one of its inside edges.
        let mut cavities = vec![vec![t]];
        for [a, b] in TET_EDGES {
            let (a, b) = (tet[a], tet[b]);
            if !self.outer.contains(&edge(a, b)) {
                let around = self.star[a as usize].iter().copied();
                cavities.push(
                    around
                        .filter(|&t| self.tets[t as usize].contains(&b))
                        .collect(),
                );
            }
        }
        let v = self.positions.len() as u32;
        let mut best: Option<Insertion> = None;
        for cavity in cavities {
            let old: Vec<[u32; 4]> = cavity.iter().map(|&t| self.tets[t as usize]).collect();
            let new = refilled(&old, v);
            // One node, and one per new edge: by Euler's formula for the
            // ball that the cavity is, the node adds as many edges as it
            // adds elements, and one.
            if 2 + new.len() - old.len() > *room {
                self.cramped = true;
                continue;
            }
            let (shape, folded) = self.state(&old, MIN_SICN);
            let start = self.centre(&old, tet, cavity.len() == 1);
            let (worth, at) = self.search(&new, v, start, shape);
            if self.helps(&new, v, at, shape, folded)
                && best.as_ref().is_none_or(|b| worth > b.worth)
            {
                best = Some(Insertion {
                    worth,
                    at,
                    old: cavity,
                    new,
                });
            }
        }
        let Some(Insertion { at, old, new, .. }) = best else {
            let shapes: &[f64] = if self.together {
                &[MIN_SICN, LEAST_SICN]
            } else {
                &[]
            };
            return shapes.iter().find_map(|&q| self.repair_together(tet, q));
        };
        *room -= 2 + new.len() - old.len();
        self.positions.push(at);
        self.star.push(Vec::new());
        Some(self.replace(&old, &new))
    }

    /// Try to cure element `tet` by moving all inside nodes of the elements
    /// around its curved edges, one after another and again. Next to a small
    /// radius with one element around it no single one is enough. Returns the
    /// elements that changed.
    fn repair_together(&mut self, tet: [u32; 4], least: f64) -> Option<Vec<u32>> {
        let sorted = |mut all: Vec<u32>| {
            all.sort_unstable();
            all.dedup();
            all
        };
        let mut nodes = tet.to_vec();
        for [a, b] in TET_EDGES.map(|e| e.map(|i| tet[i])) {
            if self.bends.given.contains_key(&edge(a, b)) {
                let around = self.star[a as usize].iter();
                let around = around.map(|&t| self.tets[t as usize]);
                nodes.extend(around.filter(|t| t.contains(&b)).flatten());
            }
        }
        nodes.retain(|&v| v >= self.fixed);
        let nodes = sorted(nodes);
        let stars = nodes.iter().flat_map(|&v| &self.star[v as usize]);
        let near = sorted(stars.copied().collect());
        let tets: Vec<[u32; 4]> = near.iter().map(|&t| self.tets[t as usize]).collect();
        let (shape, folded) = self.state(&tets, least);
        let before: Vec<Point3> = nodes.iter().map(|&v| self.positions[v as usize]).collect();
        for _ in 0..ROUNDS {
            for &v in &nodes {
                let star = self.star[v as usize].iter();
                let tets: Vec<[u32; 4]> = star.map(|&t| self.tets[t as usize]).collect();
                let from = self.positions[v as usize];
                self.positions[v as usize] = self.search(&tets, v, from, shape).1;
            }
            let v = nodes.first()?;
            if self.helps(&tets, *v, self.positions[*v as usize], shape, folded) {
                return Some(near);
            }
        }
        for (&v, p) in nodes.iter().zip(before) {
            self.positions[v as usize] = p;
        }
        None
    }

    /// Where the search for a new node starts.
    fn centre(&self, old: &[[u32; 4]], tet: [u32; 4], inside: bool) -> Point3 {
        // The nodes all old elements share: four, or the two of an edge.
        let shared = tet
            .into_iter()
            .filter(|v| inside || old.iter().all(|t| t.contains(v)));
        let origin = self.positions[tet[0] as usize];
        let mut sum = Vec3::new(0.0, 0.0, 0.0);
        let mut count = 0.0;
        for v in shared {
            sum += self.positions[v as usize] - origin;
            count += 1.0;
        }
        origin + sum * (1.0 / count)
    }

    /// Put `new` in the place of the elements `old`, of which there are
    /// fewer.
    fn replace(&mut self, old: &[u32], new: &[[u32; 4]]) -> Vec<u32> {
        for &t in old {
            for v in self.tets[t as usize] {
                self.star[v as usize].retain(|&x| x != t);
            }
        }
        let mut out = old.to_vec();
        out.extend((self.tets.len() as u32..).take(new.len() - old.len()));
        self.tets
            .resize(self.tets.len() + new.len() - old.len(), [0; 4]);
        for (&t, &tet) in out.iter().zip(new) {
            self.tets[t as usize] = tet;
            for v in tet {
                self.star[v as usize].push(t);
            }
        }
        out
    }
}

/// The best place near `from` along these axes, with steps of `step` at first.
/// `worth` may be wrong about places that are not better than the second argument.
fn searched(
    from: Point3,
    mut step: f64,
    axes: [Vec3; 3],
    worth: impl Fn(Point3, Worth) -> Worth,
) -> (Worth, Point3) {
    let mut at = from;
    let mut best = worth(at, Worth::NONE);
    let mut halvings = 0;
    for _ in 0..STEPS {
        let mut next = None;
        for axis in axes {
            for by in [axis * step, axis * -step] {
                let p = at + by;
                let than = next.map_or(best, |(w, _)| w);
                let worth = worth(p, than);
                if worth > than {
                    next = Some((worth, p));
                }
            }
        }
        if let Some((worth, p)) = next {
            (best, at) = (worth, p);
        } else if halvings == HALVINGS {
            break;
        } else {
            halvings += 1;
            step *= 0.5;
        }
    }
    (best, at)
}

/// The outer sides of `old` joined to node `v`.
fn refilled(old: &[[u32; 4]], v: u32) -> Vec<[u32; 4]> {
    let all: Vec<[u32; 3]> = old.iter().flat_map(|t| sides(*t)).collect();
    let same = |a: &[u32; 3], b: &[u32; 3]| a.iter().all(|x| b.contains(x));
    all.iter()
        .filter(|a| all.iter().filter(|b| same(a, b)).count() == 1)
        .map(|&[a, b, c]| [a, b, c, v])
        .collect()
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::part::Part;
    use crate::remus::shapes;
    use crate::{MeshOptions, mesh_solid};

    fn worst(mesh: &SolidMesh<'_>) -> f64 {
        (0..mesh.tets.len())
            .map(|t| sicn(mesh.corners(t)))
            .fold(1.0, f64::min)
    }

    /// Returns the straightened edges before and after.
    fn unfolded(part: &dyn Part, size: f64, room: usize) -> (usize, usize) {
        let mut mesh = mesh_solid(part, &MeshOptions::new(size)).unwrap();
        let before = mesh
            .curve(&mesh.bends())
            .map_or(99, |m| m.straightened.len());
        let (nodes, tets, shape) = (mesh.positions.len(), mesh.tets.len(), worst(&mesh));
        let boundary = mesh.surface.positions.clone();
        let limit = mesh.ten_node_count() + room;
        let (bends, _) = mesh.unfold(limit);
        // The same solid as before, by the checks made for any mesh.
        mesh.check().unwrap();
        assert_eq!(mesh.positions[..boundary.len()], boundary);
        assert!(worst(&mesh) >= shape.min(MIN_SICN));
        assert!(mesh.ten_node_count() <= limit);
        assert!((mesh.fill.quality.min - worst(&mesh)).abs() < 1e-12);
        let ten = mesh.curve(&bends).unwrap();
        assert_eq!(ten.positions.len(), mesh.ten_node_count());
        if room == 0 {
            assert_eq!((mesh.positions.len(), mesh.tets.len()), (nodes, tets));
        }
        (before, ten.straightened.len())
    }

    #[test]
    fn folding_elements_get_room_and_nothing_else_changes() {
        let (mut before, mut after) = (0, 0);
        for size in [3.0, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0] {
            for shape in [shapes::torus(8.0, 2.0), shapes::sphere(5.0, 16)] {
                let part = shape.part();
                let (a, b) = unfolded(&part, size, usize::MAX / 2);
                before += a;
                after += b;
                let (a, b) = unfolded(&part, size, 0);
                assert!(b <= a);
            }
        }
        assert!(before > 5 && after == 0, "{before} {after}");
    }

    #[test]
    fn only_many_failures_beside_few_repairs_end_the_work() {
        assert!(!is_no_use(0, 999) && is_no_use(0, 1000) && is_no_use(49, 1000));
        assert!(!is_no_use(50, 1000) && !is_no_use(1669, 1292));
    }

    #[test]
    fn cavities_are_refilled_around_a_new_node() {
        assert_eq!(
            refilled(&[[0, 1, 2, 3]], 9),
            [[0, 1, 2, 9], [0, 3, 1, 9], [1, 3, 2, 9], [0, 2, 3, 9]]
        );
        // Three around the edge 0-1.
        let ring = [[0, 1, 2, 3], [0, 1, 3, 4], [0, 1, 4, 2]];
        let new = refilled(&ring, 9);
        assert_eq!(new.len(), 6);
        assert!(new.iter().all(|t| !(t.contains(&0) && t.contains(&1))));
    }
}
