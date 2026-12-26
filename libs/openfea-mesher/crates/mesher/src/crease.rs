//! Sharp edges inside one face.
//!
//! A spline can have a kink where two of its pieces meet, or where its two
//! ends close a loop. Such an edge is no edge between two faces, so nothing
//! would hold a node on it and the mesh would cut it off. The files that have
//! one are refused.
//!
//! It is found from the way the exact normal turns between neighbouring
//! triangles of the starting triangulation. Halving the way between them
//! again and again halves the turn as well on a smooth face, however tight
//! its bend, but not at a kink. The way goes along the surface: straight
//! across, the two walls of a slot would look like the sides of a blade.

use openfea_tetra::math::{HashMap, Vec3};

use crate::MeshError;
use crate::carrier::Place;
use crate::seed::Seed;

/// Largest turn of the normal that is taken for the leftover of a fit and not
/// for an edge, in radians.
pub const LARGEST_KINK: f64 = 0.1;
/// How often the way between two triangles is halved.
const HALVINGS: usize = 20;

fn turn(a: &Place, b: &Place) -> f64 {
    match (a.normal, b.normal) {
        (Some(a), Some(b)) => a.cross(b).length().atan2(a.dot(b)),
        _ => 0.0,
    }
}

/// Refuse a part with a sharp edge inside a face.
///
/// # Errors
/// [`MeshError::SharpInside`] with the face and a place on the edge.
pub fn refuse_creases(seed: &Seed<'_>) -> Result<(), MeshError> {
    let mut centres: Vec<Option<Place>> = Vec::with_capacity(seed.triangles.len());
    let mut sides: HashMap<(u32, u32), usize> = HashMap::default();
    for (i, (t, &tag)) in seed.triangles.iter().zip(&seed.tags).enumerate() {
        let face = &seed.faces[tag as usize];
        if !face.is_fitted() {
            centres.push(None);
            continue;
        }
        let [a, b, c] = t.map(|v| seed.positions[v as usize]);
        let sum: Vec3 = (b - a) + (c - a);
        let centre = face.project(a + sum * (1.0 / 3.0), None).map(|foot| Place {
            at: foot.point,
            uv: foot.uv,
            normal: foot.normal,
        });
        centres.push(centre);
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            let Some(other) = sides.insert((a.min(b), a.max(b)), i) else {
                continue;
            };
            if seed.tags[other] != tag {
                continue;
            }
            let (Some(mut p), Some(mut q)) = (centres[i], centres[other]) else {
                continue;
            };
            let mut halvings = 0;
            let mut angle = turn(&p, &q);
            while angle > LARGEST_KINK && halvings < HALVINGS {
                let Some(half) = face.along(p, q, 0.5) else {
                    break;
                };
                let (before, after) = (turn(&p, &half), turn(&half, &q));
                if before > after {
                    (q, angle) = (half, before);
                } else {
                    (p, angle) = (half, after);
                }
                halvings += 1;
            }
            if angle > LARGEST_KINK {
                return Err(MeshError::SharpInside {
                    face: tag,
                    at: p.at,
                    angle: angle.to_degrees(),
                });
            }
        }
    }
    Ok(())
}
