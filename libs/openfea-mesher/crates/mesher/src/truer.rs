//! Longer elements that leave a straight piece about as stiff in twist as its
//! section is (`crate::twist`).
//!
//! What it costs is the square of the length of an element round a curve times
//! the distance between its side and the curve. So these elements get shorter
//! sides, and the layers are divided there. The nodes for that come from the
//! flat walls, which twist as they should whatever the length of their elements
//! is, and from the ends, which are kept as short as they can be.

use crate::MeshOptions;
use crate::attempt::{CLOSE, Coarsening, FULL, LATE, attempt};
use crate::prepare::Prepared;
use crate::stretch::{Ends, Longer, Places};
use crate::sweep::{Made, TRUE, TWISTED};
use crate::volume::SolidMesh;

/// How much larger the elements across flat walls may get, step by step.
const WIDER: [f64; 4] = [1.0, 1.5, 2.5, 4.0];
/// How fast they may get larger away from a curve. Elements in a thin wall are
/// three times as long as it is thick, or more, so next to them small ones cost
/// nodes and make none better.
pub const GROWTH: f64 = 2.0;
/// Dividing the layers halves the length of the elements round a curve, or
/// more, so that their sides do not have to be as close to it as they had to be
/// without.
const DIVIDED: f64 = 1.6;
/// Other distances from the curve that are tried last, with the widest elements
/// that fitted; and those if none did.
const OTHERS: [f64; 2] = [0.7, 1.4];
const FARTHER: [f64; 2] = [1.5, 2.2];

/// How much larger the elements get everywhere, step by step, as long as the
/// stiffness is off by more than this. What that leaves at the ends goes to the
/// layers.
const LARGER: [f64; 4] = [1.5, 2.25, 3.4, 5.0];
const LOOSE: f64 = 0.05;
/// Larger elements have to leave less than this part of the error.
const WORTH: f64 = 0.8;
/// No more of these after this much work, so that a mesh that is refused in the
/// end does not take much longer than one that never fitted.
const LAST: usize = 2_500_000;
/// How much too stiff the walls may be across the piece for each part by which
/// the piece is in twist. That is felt as a whole and under every load beside the
/// middle, the walls only where something presses on them.
const WALLS: f64 = 5.0;

/// Wider elements that leave more than this part of the error are not followed
/// by still wider ones.
const IDLE: f64 = 0.98;

/// A mesh and how its elements were made longer.
pub type Found<'a> = (SolidMesh<'a>, Longer);

/// What was tried.
struct Tries<'a, 'p> {
    prepared: &'p Prepared<'a>,
    options: &'p MeshOptions,
    /// How much larger the elements are everywhere.
    factor: f64,
    /// How much too stiff the best mesh is ([`worst`]).
    least: f64,
    best: Option<Found<'a>>,
    /// A better one is less stiff than this part of that.
    less: f64,
    /// The fewest nodes of those with too many, and their elements.
    fewest: Option<(usize, Longer)>,
    /// How the nodes are on the sides of a wall: as in the first mesh.
    places: Places,
}

impl<'a> Tries<'a, '_> {
    /// How much too stiff such a mesh is, and how far its sides should have been
    /// from the curves, or nothing if it needs too many nodes.
    fn look(&mut self, across: f64, bulge: f64) -> Option<(f64, f64)> {
        let mut longer = Longer {
            across,
            ends: Ends::SHORTEST,
            bulge: Some(bulge),
            places: self.places,
        };
        let (mut mesh, longer) = loop {
            let options = self.options.coarser(self.factor);
            match attempt(self.prepared, &options, &[], Some(longer)) {
                Ok(Made::Mesh(mesh)) => break (mesh, longer),
                Ok(Made::TooMany { nodes, ends }) => {
                    if self.fewest.is_none_or(|(fewest, _)| nodes < fewest) {
                        self.fewest = Some((nodes, longer));
                    }
                    // Without any mesh yet it is worth another try.
                    let limit = options.max_nodes.map_or(f64::INFINITY, |n| n as f64);
                    let is_close = (nodes as f64) < CLOSE * limit && (ends as f64) < FULL * limit;
                    if longer.places != Places::Facing || !is_close || self.least.is_finite() {
                        return None;
                    }
                    longer.places = Places::Fewer;
                }
                Err(_) => return None,
            }
        };
        let (twist, bulge) = closer(&mesh)?;
        let worst = worst(&mesh);
        if worst < self.less * self.least {
            self.least = worst;
            mesh.coarsened = Coarsening::of(self.options, self.factor, None);
            self.best = Some((*mesh, longer));
        }
        Some((twist, bulge))
    }

    /// Try one after the other until one is good enough.
    fn all(&mut self, first: Option<&Found<'a>>) {
        let known = first.and_then(|(mesh, _)| closer(mesh));
        let mut bulge = known.map(|k| k.1);
        let from = first.map_or(WIDER[2], |(_, longer)| longer.across);
        let mut good = None;
        // With little time left, only what helps most is tried.
        let late = self.prepared.work() >= LATE && self.least > LOOSE && first.is_some();
        for across in WIDER.into_iter().filter(|&w| w >= from && !late) {
            let made = self.look(across, bulge.unwrap_or(f64::INFINITY));
            if let Some((twist, closer)) = made {
                if self.least <= TWISTED {
                    return;
                }
                bulge = bulge.or(Some(closer));
                // Where all of the outline is round there are no flat walls.
                if good.is_some_and(|(least, _)| twist > IDLE * least) {
                    break;
                }
                good = Some((twist, across));
            }
        }
        let Some(bulge) = bulge else { return };
        let (across, others) = good.map_or((WIDER[3], FARTHER), |(_, across)| (across, OTHERS));
        for &other in others.iter().skip(usize::from(late)) {
            self.look(across, bulge * other);
            if self.least <= TWISTED {
                return;
            }
        }
        let factor = self.factor;
        self.less = WORTH;
        for larger in LARGER {
            if self.least <= LOOSE || self.prepared.work() >= LAST {
                break;
            }
            self.factor = factor * larger;
            for bulge in [bulge, bulge * OTHERS[1]] {
                self.look(across, bulge);
            }
        }
    }
}

/// How much too stiff a mesh is in twist, or in proportion to that across the
/// piece if that is worse.
pub fn worst(mesh: &SolidMesh<'_>) -> f64 {
    let made = mesh.stretched.as_ref();
    made.map_or(f64::INFINITY, |made| made.twist.max(made.walls / WALLS))
}

/// How much too stiff a mesh is in twist, and how far its sides should have been
/// from the curves, from how far they are.
fn closer(mesh: &SolidMesh<'_>) -> Option<(f64, f64)> {
    let made = mesh.stretched.as_ref()?;
    let part = DIVIDED * (TRUE / made.twist.max(TRUE)).sqrt();
    Some((made.twist, made.bulge * part.min(1.0)))
}

/// The mesh that is least too stiff in twist, if any with these elements is
/// better than `first`.
///
/// Without a first one the nodes were too many, and only the fewest are tried.
///
/// # Errors
/// The fewest nodes that were too many, and the elements that needed them, if
/// there is no better mesh.
pub fn truer<'a>(
    prepared: &Prepared<'a>,
    options: &MeshOptions,
    first: Option<&Found<'a>>,
) -> Result<Found<'a>, Option<(usize, Longer)>> {
    let mut tries = Tries {
        prepared,
        options,
        factor: first.map_or(1.0, |(mesh, _)| mesh.coarsened.map_or(1.0, |c| c.factor)),
        least: first.map_or(f64::INFINITY, |(mesh, _)| worst(mesh)),
        best: None,
        less: 1.0,
        fewest: None,
        places: match first {
            Some((_, longer)) if longer.places == Places::Own => Places::Own,
            _ => Places::Facing,
        },
    };
    tries.all(first);
    let fewest = tries.fewest;
    if first.is_none()
        && tries.best.is_none()
        && let (Some((nodes, longer)), Some(limit)) = (fewest, options.max_nodes)
        && (nodes as f64) < CLOSE * limit as f64
    {
        // Without nodes that face each other they may be few enough. If not, it
        // is as if this had not been tried.
        let before = prepared.work();
        tries.places = Places::Own;
        tries.look(longer.across, f64::INFINITY);
        if let Some(found) = tries.best.take() {
            tries.all(Some(&found));
            tries.best = tries.best.or(Some(found));
        } else {
            prepared.forget(before);
        }
    }
    tries.best.ok_or(fewest)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use std::f64::consts::PI;

    use openfea_tetra::math::{HashMap, HashSet, Point3};

    use super::*;
    use crate::elements::Layer;
    use crate::quadratic::TET_EDGES;
    use crate::remus::shapes;
    use crate::{QuadraticMesh, mesh_quadratic, mesh_solid, twist};

    /// The torsion constant of the finished mesh at half its length: that of
    /// the elements between two planes with all columns on them.
    fn measured(ten: &QuadraticMesh) -> f64 {
        let at = |v: u32| ten.positions[v as usize];
        let level = |v: u32| (at(v).0[2] * 1e3).round() as i64;
        let corners: HashSet<u32> = ten.tets.iter().flat_map(|t| t[..4].to_vec()).collect();
        let mut count: HashMap<i64, usize> = HashMap::default();
        for &v in &corners {
            *count.entry(level(v)).or_default() += 1;
        }
        let near = |z: &i64| z.abs() < 200_000;
        let most = count
            .iter()
            .filter(|c| near(c.0))
            .map(|c| *c.1)
            .max()
            .unwrap();
        let full = count.iter().filter(|c| near(c.0) && *c.1 == most);
        let mut planes: Vec<i64> = full.map(|c| *c.0).collect();
        planes.sort_unstable();
        let [low, high] = [planes[planes.len() / 2], planes[planes.len() / 2 + 1]];
        let [start, end] = [low, high].map(|plane| {
            let on = corners.iter().find(|v| level(**v) == plane);
            at(*on.unwrap()).0[2]
        });
        let mut number: HashMap<u32, u32> = HashMap::default();
        let mut places = Vec::new();
        let mut tets = Vec::new();
        let mut middles: HashMap<[u32; 2], Point3> = HashMap::default();
        let down = |v: u32| {
            let [x, y, z] = at(v).0;
            Point3::new(x, y, z - start)
        };
        for t in &ten.tets {
            if t[..4].iter().any(|&v| !(low..=high).contains(&level(v))) {
                continue;
            }
            let own = [0, 1, 2, 3].map(|k| {
                *number.entry(t[k]).or_insert_with(|| {
                    places.push(down(t[k]));
                    places.len() as u32 - 1
                })
            });
            tets.push(own);
            for (k, [i, j]) in TET_EDGES.into_iter().enumerate() {
                let [a, b] = [own[i], own[j]];
                middles.insert([a.min(b), a.max(b)], down(t[4 + k]));
            }
        }
        let middle = |side| middles.get(&side).copied();
        twist::of_layer(&Layer::new(&places, &tets, end - start, middle))
    }

    /// The first tries make a lipped channel 41% too stiff, a channel 9% and a
    /// slit tube 17%.
    #[test]
    fn open_sections_are_not_too_stiff_in_twist() {
        let lipped = shapes::channel(16.0, 3000.0);
        let plain = shapes::channel(50.0, 3000.0);
        let slit = shapes::slit_tube(2000.0);
        // Without the strip, from the corners' middles.
        let [ring, tube] = [2.0 * PI * 2.0, 2.0 * PI * 19.0];
        for (shape, long) in [
            (lipped, 4.0 * 34.0 + ring - 16.0),
            (plain, 34.0 + 2.0 * 27.0 + 0.5 * ring),
            (slit, tube - 2.0),
        ] {
            // A strip of this length and 2 mm, as in every handbook.
            let constant = 8.0 / 3.0 * (long - 0.63 * 2.0);
            let part = shape.part();
            let mut options = MeshOptions::new(8.0);
            options.max_nodes = Some(60_000);
            let (mesh, ten) = mesh_quadratic(&part, &options).unwrap();
            assert!(ten.positions.len() <= 60_000);
            let made = mesh.stretched.as_ref().unwrap();
            let off = measured(&ten) / constant - 1.0;
            assert!((off - made.twist).abs() < 0.01, "{off} {}", made.twist);
            assert!(off < 0.05, "{off}");
            assert!(made.open);
        }
        let round = shapes::cylinder(8.0, 6000.0);
        let mut options = MeshOptions::new(8.0);
        options.max_nodes = Some(60_000);
        let part = round.part();
        let mesh = mesh_solid(&part, &options).unwrap();
        assert!(mesh.stretched.is_some_and(|made| !made.open));
    }
}
