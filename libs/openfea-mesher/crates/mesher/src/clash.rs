//! That the curved elements of parts that are apart do not overlap.
//!
//! `apart` looks at the exact faces. The elements are off them by more than a small
//! gap if they are large, and then those of a pin reach into those of its hole. This
//! looks at the boundary as it is in the mesh, with six nodes for each triangle, and
//! asks for smaller elements on two faces where it finds that.
//!
//! Triangles without common nodes have to be apart: both are quartered until a plane
//! or a parabola is between their Bernstein control points, or until they are flat and
//! have a distance. Beside a common wall they meet, often at an angle of zero, as the
//! rounded edge of a foot on a plate. There one may not be behind the other by more
//! than what still counts as touching.
//!
//! Faces that touch along a line and have no wall there are left out. Their elements
//! overlap beside the line at any size, and as nothing joins them there, that changes
//! nothing in an analysis.

use openfea_tetra::math::{HashSet, Point3, Vec3};

use crate::apart::distance_of;
use crate::carrier::{FaceCarrier, distance};
use crate::crossing::{Piece, separate};
use crate::prepare::Prepared;
use crate::size::SizeDemand;
use crate::touch::{apart, touching};
use crate::tree::{BoxTree, box_around};

/// A piece counts as flat when it is out of flat by less than this part of the least
/// gap.
const FLAT: f64 = 0.02;
/// Most pairs of pieces that are looked at for two triangles, and for all of them.
/// Where it is not known after that whether they overlap it counts as if they did.
const EACH: usize = 100_000;
const MOST: usize = 20_000_000;
/// Part of a gap that the elements on one side may be off their face.
const WANTED: f64 = 0.25;
/// How much smaller elements get at a time.
const SMALLER: [f64; 2] = [0.4, 0.85];
/// Two that overlap get at least this much smaller.
const OVERLAPPING: f64 = 0.7;
/// Steps towards the nodes that two triangles have in common, each half as far away.
const STEPS: i32 = 8;
const MIDDLE: [f64; 3] = [1.0 / 3.0; 3];

/// The boundary of all parts with one numbering of the nodes.
pub struct Skin<'m> {
    pub positions: &'m [Point3],
    pub triangles: Vec<[u32; 6]>,
    /// The part and the face that each is on, in ascending order of the parts.
    pub owners: Vec<(usize, u32)>,
}

/// Where two parts overlap in the mesh though they do not.
#[derive(Debug, Clone, Copy)]
pub struct Clash {
    pub parts: [usize; 2],
    pub at: Point3,
    /// How far their faces are apart there.
    pub gap: f64,
}

/// Two faces, each with its part, in ascending order of the parts.
pub type FacePair = [(usize, u32); 2];

/// A place where elements of parts of one group overlap, if there is any, and the
/// sizes that should help. `lines` are the faces that touch along a line.
pub fn clash(
    parts: &[Prepared<'_>],
    groups: &[u32],
    skin: &Skin<'_>,
    lines: &HashSet<FacePair>,
    demands: &mut Vec<SizeDemand>,
) -> Option<Clash> {
    let pieces = skin.triangles.iter();
    let pieces: Vec<Piece> = pieces.map(|t| Piece::whole(skin.positions, *t)).collect();
    let boxes: Vec<_> = pieces.iter().map(|p| box_around(p.points)).collect();
    let tree = BoxTree::new(boxes.clone());
    let mut left = MOST;
    // One pair of triangles for each pair of faces.
    let mut found: Vec<[usize; 2]> = Vec::new();
    let mut near: Vec<u32> = Vec::new();
    let (mut of, mut limits) = ((usize::MAX, 0), [0.0; 2]);
    for (i, bounds) in boxes.into_iter().enumerate() {
        let own = skin.owners[i];
        near.clear();
        tree.visit(bounds, |j| {
            let other = skin.owners[j as usize].0;
            if other > own.0 && groups[other] == groups[own.0] {
                near.push(j);
            }
        });
        near.sort_unstable();
        for j in near.iter().map(|j| *j as usize) {
            let other = skin.owners[j];
            // All of these two faces gets smaller elements already.
            let is_known = |f: &[usize; 2]| f.map(|t| skin.owners[t]) == [own, other];
            if found.iter().any(is_known) || lines.contains(&[own, other]) {
                continue;
            }
            if of != (own.0, other.0) {
                of = (own.0, other.0);
                let (a, b) = (&parts[own.0], &parts[other.0]);
                limits = [touching(a, b), apart(a, b)];
            }
            let [touching, apart] = limits;
            let (s, t) = (&skin.triangles[i], &skin.triangles[j]);
            let common = t[..3].iter().filter(|v| s[..3].contains(v)).count();
            let overlap = if common == 0 {
                let mut some = EACH.min(left);
                let before = some;
                let met = meet(&pieces[i], &pieces[j], FLAT * apart, &mut some);
                left -= before - some;
                met
            } else {
                // All six nodes are the same on a common wall.
                let is_wall = common == 3 && t[3..].iter().all(|v| s[3..].contains(v));
                let on = [own, other].map(|(part, face)| &parts[part].faces[face as usize]);
                !is_wall && is_behind([&pieces[i], &pieces[j]], [s, t], on, touching)
            };
            if overlap {
                found.push([i, j]);
            }
        }
    }
    let &[i, j] = found.first()?;
    let carrier = |(part, face): (usize, u32)| &parts[part].faces[face as usize];
    // For each triangle the part of its size that is wanted.
    let mut wanted = vec![1.0_f64; pieces.len()];
    for [i, j] in found {
        let (a, b) = (skin.owners[i], skin.owners[j]);
        let touching = touching(&parts[a.0], &parts[b.0]);
        for (own, other, one) in [(a, b, i), (b, a, j)] {
            for (t, piece) in pieces.iter().enumerate() {
                if skin.owners[t] != own {
                    continue;
                }
                let off = off_face(piece, carrier(own));
                let gap = gap(piece.at(MIDDLE), carrier(own), carrier(other)).1;
                let most = WANTED * (gap + touching);
                if off > most {
                    // What a curved triangle is off falls with the third power at least.
                    let part = (most / off).cbrt().clamp(SMALLER[0], SMALLER[1]);
                    wanted[t] = wanted[t].min(part);
                }
                if t == one {
                    wanted[t] = wanted[t].min(OVERLAPPING);
                }
            }
        }
    }
    for (piece, part) in pieces.iter().zip(wanted) {
        if part < 1.0 {
            let longest = piece.longest();
            demands.push(SizeDemand {
                at: piece.at(MIDDLE),
                size: part * longest,
                reach: 0.5 * longest,
            });
        }
    }
    let (a, b) = (skin.owners[i], skin.owners[j]);
    let mut out = Clash {
        parts: [a.0, b.0],
        at: pieces[i].at(MIDDLE),
        gap: f64::INFINITY,
    };
    // Where the two are closest, as one of them can be large.
    for (own, other, t) in [(a, b, i), (b, a, j)] {
        for k in 0..3 {
            for l in [[1.0, 0.0, 0.0], [0.5, 0.5, 0.0], MIDDLE] {
                let p = pieces[t].at([l[k], l[(k + 1) % 3], l[(k + 2) % 3]]);
                let (at, gap) = gap(p, carrier(own), carrier(other));
                if gap < out.gap {
                    (out.at, out.gap) = (at, gap);
                }
            }
        }
    }
    Some(out)
}

/// A place on a face, and how far another face is from there.
fn gap(p: Point3, own: &FaceCarrier<'_>, other: &FaceCarrier<'_>) -> (Point3, f64) {
    let p = own.project(p, None).map_or(p, |foot| foot.point);
    let foot = other.project(p, None);
    (p, foot.map_or(0.0, |foot| distance(foot.point, p)))
}

/// How far a curved triangle is off its face.
fn off_face(piece: &Piece, face: &FaceCarrier<'_>) -> f64 {
    if face.is_planar() {
        return 0.0;
    }
    let mut off = 0.0_f64;
    for k in 0..3 {
        let turn = |p: [f64; 3]| [p[k], p[(k + 1) % 3], p[(k + 2) % 3]];
        for l in [
            [0.5, 0.25, 0.25],
            [0.75, 0.25, 0.0],
            [0.25, 0.75, 0.0],
            MIDDLE,
        ] {
            let p = piece.at(turn(l));
            off = off.max(face.project(p, None).map_or(0.0, |f| distance(f.point, p)));
        }
    }
    off
}

/// Whether two curved triangles overlap, or come closer than can be told.
fn meet(p: &Piece, q: &Piece, flat: f64, left: &mut usize) -> bool {
    if *left == 0 {
        return true;
    }
    *left -= 1;
    let beside = |x: &Piece, y: &Piece| x.clearance(y).iter().any(|d| *d > 0.0);
    if separate(p, q) || beside(p, q) || beside(q, p) {
        return false;
    }
    let (a, b) = (p.bulge(), q.bulge());
    if a.max(b) <= flat {
        distance_of(p.flat(), q.flat()) <= a + b
    } else if a >= b {
        p.quarters().iter().any(|x| meet(x, q, flat, left))
    } else {
        q.quarters().iter().any(|x| meet(p, x, flat, left))
    }
}

/// Whether the second of two triangles with common nodes is behind the first by more
/// than `enough`, and would not be there on the exact faces.
fn is_behind(
    [p, q]: [&Piece; 2],
    [s, t]: [&[u32; 6]; 2],
    [own, other]: [&FaceCarrier<'_>; 2],
    enough: f64,
) -> bool {
    if p.clearance(q)[0] >= -enough {
        return false;
    }
    // They face each other at a small angle, unless they are bent by more than that.
    let (n, m) = (p.normal(), q.normal());
    let bent = |x: &Piece, n: Vec3| 4.0 * x.rise(n) * x.longest() / n.length();
    let facing = -n.dot(m) / (n.length() * m.length());
    if facing + bent(p, n) + bent(q, m) < 0.8 {
        return false;
    }
    let is_common = [0, 1, 2].map(|k| s[..3].contains(&t[k]));
    // The corner across from a common side, or the one that is common.
    let two = is_common.iter().filter(|c| **c).count() == 2;
    let tip = is_common.iter().position(|c| *c != two).unwrap_or(0);
    (0..STEPS).any(|step| {
        let near = 0.5_f64.powi(step);
        let at_tip = if two { near } else { 1.0 - near };
        (0..5).any(|k| {
            let f = 0.25 * f64::from(k);
            let mut l = [0.0; 3];
            l[tip] = at_tip;
            l[(tip + 1) % 3] = (1.0 - at_tip) * (1.0 - f);
            l[(tip + 2) % 3] = (1.0 - at_tip) * f;
            let at = q.at(l);
            if p.height_of(at).is_none_or(|height| height >= -enough) {
                return false;
            }
            // Behind a thin part it is there for good.
            let exact = other.project(at, None).and_then(|at| {
                let foot = own.project(at.point, None)?;
                Some((at.point - foot.point).dot(foot.normal?))
            });
            exact.is_none_or(|height| height >= -enough)
        })
    })
}
