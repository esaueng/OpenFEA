//! The volume of the part, to measure finished meshes against.
//!
//! It comes from the starting triangulation, whose triangles are bent onto
//! the exact faces and edges and integrated. Doing so twice, the second time
//! with every triangle cut into four, tells how far off the result can be.
//!
//! The starting triangulation is much finer than a mesh, and nothing the
//! mesher does afterwards goes into this value. It does rest on the kernel's
//! triangulation being the right piece of every face. That piece is only
//! checked to be closed, on the faces, facing the same way as they do, and
//! bounded by the exact edges.

use openfea_tetra::math::{HashMap, Point3, Vec3};

use crate::MeshError;
use crate::carrier::Place;
use crate::seed::Seed;
use crate::surface::{VOLUME_TOL, curved_cone_volume};

/// Most by which the two measurements may differ, as a part of the volume.
///
/// The error falls to a sixteenth from one to the next, at the tip of a cone
/// to an eighth. There they differ by 0.15% with triangles that turn by the
/// 0.2 radians the starting triangulation is made with. The second one is
/// then within 0.04% of the volume when they differ by the most allowed.
const SETTLED: f64 = 0.25 * VOLUME_TOL;

/// Points along an edge of the triangulation at a quarter, a half and three
/// quarters, from the lower node to the higher.
type Along = [Point3; 3];

/// Volume enclosed by the faces of the part.
///
/// # Errors
/// Refuses when the two measurements differ too much to judge a mesh by.
pub fn volume(seed: &Seed<'_>) -> Result<f64, MeshError> {
    let Some(&origin) = seed.positions.first() else {
        return Err(MeshError::UnsureVolume {
            coarse: 0.0,
            fine: 0.0,
        });
    };
    let mut along: HashMap<(u32, u32), Along> = HashMap::default();
    for chain in &seed.chains {
        for (n, s) in chain.nodes.windows(2).zip(chain.s.windows(2)) {
            let mut points = [0.25, 0.5, 0.75].map(|f| chain.carrier.at(s[0] + (s[1] - s[0]) * f));
            if n[0] > n[1] {
                points.reverse();
            }
            along.insert((n[0].min(n[1]), n[0].max(n[1])), points);
        }
    }
    let mut places: HashMap<(u32, u32), Place> = HashMap::default();
    let (mut coarse, mut fine) = (0.0, 0.0);
    for (t, &tag) in seed.triangles.iter().zip(&seed.tags) {
        let face = &seed.faces[tag as usize];
        // A point of the face with its parameters, looked for from a
        // neighbour, as the face can have another part close by.
        let on = |at: Point3, near: Option<(f64, f64)>| {
            let foot = (!face.is_planar())
                .then(|| face.project(at, near))
                .flatten();
            Place {
                at: foot.map_or(at, |f| f.point),
                uv: foot.map_or((0.0, 0.0), |f| f.uv),
                normal: foot.and_then(|f| f.normal),
            }
        };
        let between = |a: Place, b: Place| face.between([a, b]);
        let corner = t.map(|v| {
            *places.entry((v, tag)).or_insert_with(|| Place {
                at: seed.positions[v as usize],
                ..on(seed.positions[v as usize], None)
            })
        });
        // Along the sides 01, 12 and 20, in that direction.
        let side = [0, 1, 2].map(|k| {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            let mut points = *along.entry((a.min(b), a.max(b))).or_insert_with(|| {
                let (low, high) = if a < b {
                    (k, (k + 1) % 3)
                } else {
                    ((k + 1) % 3, k)
                };
                let (low, high) = (corner[low], corner[high]);
                let middle = between(low, high);
                [between(low, middle).at, middle.at, between(middle, high).at]
            });
            if a > b {
                points.reverse();
            }
            points
        });
        let p = corner.map(|c| c.at);
        let patch = |p: [Point3; 3], m: [Point3; 3]| {
            let from = |x: Point3| -> Vec3 { x - origin };
            curved_cone_volume(p.map(from), m.map(from))
        };
        let middle = side.map(|s| s[1]);
        coarse += patch(p, middle);
        let around = [0, 1, 2].map(|k| on(middle[k], Some(corner[k].uv)));
        // The sides of the triangle in the middle, each across a corner.
        let inner = [0, 1, 2].map(|k| face.between([around[(k + 2) % 3], around[k]]).at);
        for k in 0..3 {
            let before = (k + 2) % 3;
            fine += patch(
                [p[k], middle[k], middle[before]],
                [side[k][0], inner[k], side[before][2]],
            );
        }
        fine += patch(middle, [inner[1], inner[2], inner[0]]);
    }
    if fine > 0.0 && (fine - coarse).abs() <= SETTLED * fine {
        // Take off what is left of an error that falls to a sixteenth.
        Ok(fine + (fine - coarse) / 15.0)
    } else {
        Err(MeshError::UnsureVolume { coarse, fine })
    }
}
