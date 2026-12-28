//! Nodes that face each other across a thin wall, in the flat sections where
//! elements are drawn out along a straight piece ([`crate::sweep`]).
//!
//! A wall that bends across the piece has one element through its thickness. If
//! the nodes of its two sides take turns, all sides of the triangles between
//! them lean, and those of an element of second order can not follow the bending
//! without shear: the wall gets stiffer with the square of the length of its
//! elements over its thickness. If the nodes face each other, every second side
//! is square to the wall and turns with it, as a line does in the theory of thin
//! plates. That costs no nodes, and with elements several times longer than the
//! wall is thick it makes the difference (`docs/architecture/mesher.md`).
//!
//! So two straight edges of a section with a wall between them get the same
//! places. The longer one takes over those of the shorter ones across from it,
//! and keeps its own where there is none.

use openfea_tetra::math::{Point3, Vec3};

use crate::carrier::distance;
use crate::demand::Wishes;
use crate::remesh::{place_at, rank};
use crate::stretch::Places;
use crate::work::Work;

/// Two sides of a wall may be this far from parallel, as the cosine of the
/// angle: the flanges of a rolled beam are.
const PARALLEL: f64 = 0.97;
/// A node closer to the end of the longer edge than this part of a step is left
/// out.
const CLOSE: f64 = 0.45;
/// The same if there are to be fewer nodes.
const NEAR: f64 = 0.7;

/// A straight edge of a section.
struct Flat {
    chain: usize,
    from: Point3,
    way: Vec3,
    length: f64,
    /// Out of the part, square to the edge.
    out: Vec3,
    /// Largest distance to the other side of a wall that is thin.
    thin: f64,
}

impl Flat {
    fn new(work: &Work<'_>, wishes: &Wishes, chain: usize) -> Option<Self> {
        let run = &work.chains[chain];
        let [from, to] = run.carrier.ends();
        let length = distance(from, to);
        let is_straight = run.carrier.length() <= length * (1.0 + 1e-9);
        if !(length > 0.0 && is_straight && wishes.is_on_section([from, to])) {
            return None;
        }
        let middle = from + (to - from) * 0.5;
        let normal = |f: u32| work.faces[f as usize].project(middle, None)?.normal;
        let [out, other] = run.faces.map(normal);
        let out = out.filter(|n| other.is_some_and(|m| n.dot(m) > PARALLEL))?;
        Some(Self {
            chain,
            from,
            way: (to - from) * (1.0 / length),
            length,
            out,
            thin: work.field.at(middle),
        })
    }

    /// How far along this edge a place is.
    fn along(&self, p: Point3) -> f64 {
        self.way.dot(p - self.from)
    }

    fn at(&self, s: f64) -> Point3 {
        self.from + self.way * s
    }

    /// Whether the shorter `other` is on the other side of a thin wall.
    fn faces(&self, other: &Self) -> bool {
        if self.out.dot(other.out) > -PARALLEL || self.way.dot(other.way).abs() < PARALLEL {
            return false;
        }
        let middle = other.at(0.5 * other.length);
        let s = self.along(middle);
        let depth = -self.out.dot(middle - self.at(s));
        (0.0..=self.length).contains(&s) && depth > 0.0 && depth <= self.thin.min(other.thin)
    }
}

/// Give edges of the sections that face each other across a thin wall the same
/// places, in the planned arc lengths of the nodes on each chain.
pub fn align(work: &Work<'_>, wishes: &Wishes, plans: &mut [Vec<f64>]) {
    let close = match wishes.places {
        Places::Facing => CLOSE,
        Places::Fewer => NEAR,
        Places::Own => return,
    };
    let mut flats: Vec<Flat> = (0..work.chains.len())
        .filter_map(|c| Flat::new(work, wishes, c))
        .collect();
    // An edge that takes places over has its own by the time a longer one asks.
    flats.sort_by(|a, b| a.length.total_cmp(&b.length).then(b.chain.cmp(&a.chain)));
    for (i, long) in flats.iter().enumerate() {
        let mut places: Vec<f64> = Vec::new();
        for short in flats[..i].iter().filter(|short| long.faces(short)) {
            let taken = &plans[short.chain];
            places.extend(taken.iter().map(|&s| long.along(short.at(s))));
        }
        if !places.is_empty() {
            places.sort_unstable_by(f64::total_cmp);
            let plan = merged(&plans[long.chain], &places, close);
            plans[long.chain] = plan;
        }
    }
}

/// A plan with these places in it, and with those of the old one where they are
/// farther apart than its steps.
fn merged(plan: &[f64], places: &[f64], close: f64) -> Vec<f64> {
    let steps = (plan.len() - 1) as f64;
    let inside = places
        .iter()
        .map(|&place| (rank(plan, place), place))
        .filter(|(rank, _)| *rank >= close && *rank <= steps - close);
    let mut out = vec![plan[0]];
    let mut last = 0.0;
    for (rank, place) in inside.chain([(steps, plan[plan.len() - 1])]) {
        if rank < last + close {
            continue;
        }
        let count = (rank - last).round().max(1.0);
        for k in 1..count as usize {
            out.push(place_at(plan, (rank - last) * k as f64 / count + last));
        }
        out.push(place);
        last = rank;
    }
    // Two edges between the same ends have two steps each, or more.
    if out.len() < plan.len().min(3) {
        plan.to_vec()
    } else {
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_edge_takes_over_places_and_keeps_its_steps_elsewhere() {
        let steps = |n: u32, step: f64| (0..=n).map(|i| f64::from(i) * step).collect::<Vec<_>>();
        // Places at every step, shifted by part of one, on the middle half.
        let plan = merged(&steps(8, 5.0), &[13.0, 18.0, 23.0, 28.0], CLOSE);
        assert_eq!(plan.len(), 9);
        assert!(plan[0].abs() < 1e-12 && (plan[8] - 40.0).abs() < 1e-12);
        for place in [13.0, 18.0, 23.0, 28.0] {
            assert!(plan.iter().any(|&s| (s - place).abs() < 1e-12), "{plan:?}");
        }
        assert!(
            plan.windows(2)
                .all(|s| s[1] - s[0] > 2.0 && s[1] - s[0] < 7.5)
        );
        // A wall of a section with round corners, whose inner side has shorter
        // steps next to them.
        let [outer, inner] = [
            [0.0, 1.96, 5.2, 10.3, 13.54, 15.5],
            [1.23, 3.46, 7.75, 12.04, 14.27, 15.5],
        ];
        assert_eq!(merged(&outer, &inner, CLOSE).len(), 7);
        assert_eq!(merged(&outer, &inner, NEAR), [0.0, 3.46, 7.75, 12.04, 15.5]);
        // Places next to an end are left out, and those beyond it.
        assert_eq!(
            merged(&steps(2, 5.0), &[-3.0, 0.5, 5.0, 9.5, 12.0], CLOSE),
            steps(2, 5.0)
        );
        // An edge that needs two steps has two.
        assert_eq!(merged(&steps(2, 5.0), &[0.5], CLOSE), steps(2, 5.0));
    }
}
