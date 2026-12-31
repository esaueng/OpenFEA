//! Edges that follow the curved surface beside them.
//!
//! With only the edges on curved faces bent, an element takes all of the bend in
//! the space between those and its straight edges. It is squeezed there, and
//! folds if there is too little. So the middle nodes of the other edges next to
//! the curved ones move along: those of inside edges freely, and those of edges
//! inside a flat face in its plane. How far is the smoothest way in, the
//! displacements that make the integral of their squared gradients least, with
//! those on the curved faces given and those of the corners zero. That is the
//! usual way to curve a mesh made with straight edges, with the equation of
//! Laplace in place of those of an elastic body (Persson and Peraire, "Curved
//! mesh generation and mesh refinement using Lagrangian solid mechanics", 2009).

use openfea_tetra::math::{HashMap, HashSet, Point3, Vec3};

use crate::carrier::distance;
use crate::quadratic::TET_EDGES;
use crate::surface::ASIDE_TOL;
use crate::volume::SolidMesh;

/// Steps of the conjugate gradients at most, and to which part the residual has
/// to fall. The places need not be exact: every element is measured afterwards.
const STEPS: usize = 200;
const ENOUGH: f64 = 1e-4;

/// How far a middle node may slide in a flat face, as a part of the length of its
/// edge: a little less than the check of the surface allows.
const SLIDE: f64 = 0.99 * ASIDE_TOL;

/// The corners of an edge in ascending order.
pub type Edge = (u32, u32);

pub const fn edge(a: u32, b: u32) -> Edge {
    if a < b { (a, b) } else { (b, a) }
}

/// How far middle nodes are off the middle of the straight edge.
#[derive(Debug, Default)]
pub struct Bends {
    /// On edges that have to be there because the exact surface is.
    pub given: HashMap<Edge, Vec3>,
    /// On those that follow. They could as well be straight.
    pub following: HashMap<Edge, Vec3>,
    /// The edges with the same flat face on both sides, and its normal. They
    /// have to stay in it.
    pub flat: HashMap<Edge, Vec3>,
}

impl Bends {
    pub fn of(&self, edge: Edge) -> Option<Vec3> {
        let given = self.given.get(&edge);
        given.or_else(|| self.following.get(&edge)).copied()
    }

    /// The displacement nearest to `by` that an edge of this length may have.
    pub fn held(&self, edge: Edge, by: Vec3, length: f64) -> Vec3 {
        let most = SLIDE * length;
        if self.flat.contains_key(&edge) && by.length() > most {
            by * (most / by.length())
        } else {
            by
        }
    }
}

/// The equations of an element for its edges: the number of each free one, and
/// how they hold each other.
struct Part {
    free: [Option<u32>; 6],
    stiffness: [[f64; 6]; 6],
}

/// Edges that may move, in the order they were found, with the normal of the
/// plane that holds them if there is one.
#[derive(Default)]
struct Free {
    edges: Vec<Edge>,
    normals: Vec<Option<Vec3>>,
    place: HashMap<Edge, u32>,
}

impl Free {
    fn add(&mut self, edge: Edge, normal: Option<Vec3>) {
        if !self.place.contains_key(&edge) {
            self.place.insert(edge, self.edges.len() as u32);
            self.edges.push(edge);
            self.normals.push(normal);
        }
    }
}

impl SolidMesh<'_> {
    /// The edges of ten-node elements that are not straight.
    pub(crate) fn bends(&self) -> Bends {
        // Rounding puts the middle of a straight edge beside its line.
        let slack = 1e-9 * self.surface.size.max_size();
        let at = |v: u32| self.positions[v as usize];
        let outer = &self.surface.middles;
        let given: HashMap<Edge, Vec3> = outer
            .iter()
            .map(|(&(a, b), &p)| ((a, b), p - (at(a) + (at(b) - at(a)) * 0.5)))
            .filter(|(_, by)| by.length() > slack)
            .collect();
        if given.is_empty() {
            return Bends::default();
        }
        let sides = |t: &[u32; 4]| TET_EDGES.map(|[a, b]| edge(t[a], t[b]));
        let flat = self.inside_flat_faces();
        // Those of all elements with a corner on a curved edge.
        let mut near = vec![false; self.positions.len()];
        for &(a, b) in given.keys() {
            near[a as usize] = true;
            near[b as usize] = true;
        }
        let mut free = Free::default();
        for t in &self.tets {
            if t.iter().any(|&v| near[v as usize]) {
                for side in sides(t) {
                    let normal = flat.get(&side).copied();
                    if normal.is_some() || !outer.contains_key(&side) {
                        free.add(side, normal);
                    }
                }
            }
        }
        let mut load = vec![Vec3::new(0.0, 0.0, 0.0); free.edges.len()];
        let mut parts = Vec::new();
        for t in &self.tets {
            let sides = sides(t);
            let places = sides.map(|side| free.place.get(&side).copied());
            if places.iter().all(Option::is_none) {
                continue;
            }
            let part = Part {
                free: places,
                stiffness: stiffness(t.map(at)),
            };
            for (j, side) in sides.iter().enumerate() {
                let Some(&by) = given.get(side) else { continue };
                for (row, values) in part.free.iter().zip(&part.stiffness) {
                    if let Some(row) = row {
                        load[*row as usize] += by * -values[j];
                    }
                }
            }
            parts.push(part);
        }
        let by = solved(&parts, &free.normals, load);
        let mut out = Bends {
            following: HashMap::default(),
            given,
            flat,
        };
        for (side, by) in free.edges.into_iter().zip(by) {
            let by = out.held(side, by, distance(at(side.0), at(side.1)));
            if by.length() > slack {
                out.following.insert(side, by);
            }
        }
        out
    }

    /// The edges with the same flat face on both sides, and its normal.
    fn inside_flat_faces(&self) -> HashMap<Edge, Vec3> {
        let surface = &self.surface;
        let mut once: HashSet<(Edge, u32)> = HashSet::default();
        let mut out = HashMap::default();
        for (t, &tag) in surface.triangles.iter().zip(&surface.tags) {
            if !surface.carriers[tag as usize].is_planar() {
                continue;
            }
            let [a, b, c] = t.map(|v| surface.positions[v as usize]);
            let Some(normal) = (b - a).cross(c - a).normalize() else {
                continue;
            };
            for k in 0..3 {
                let side = edge(t[k], t[(k + 1) % 3]);
                if !once.insert((side, tag)) {
                    out.insert(side, normal);
                }
            }
        }
        out
    }
}

/// Displacements in balance with `load`, square to the `normals` where there are
/// any: conjugate gradients with the diagonal as preconditioner, for the three
/// coordinates at once.
fn solved(parts: &[Part], normals: &[Option<Vec3>], mut load: Vec<Vec3>) -> Vec<Vec3> {
    let nought = Vec3::new(0.0, 0.0, 0.0);
    let held = |by: &mut [Vec3]| {
        for (by, normal) in by.iter_mut().zip(normals) {
            if let Some(n) = *normal {
                *by = *by - n * n.dot(*by);
            }
        }
    };
    let product = |a: &[Vec3], b: &[Vec3]| -> f64 { a.iter().zip(b).map(|(a, b)| a.dot(*b)).sum() };
    let mut diagonal = vec![0.0; load.len()];
    for part in parts {
        for (i, row) in part.free.iter().enumerate() {
            if let Some(row) = row {
                diagonal[*row as usize] += part.stiffness[i][i];
            }
        }
    }
    let scaled = |r: &[Vec3]| -> Vec<Vec3> {
        let all = r.iter().zip(&diagonal);
        all.map(|(r, d)| *r * (1.0 / d)).collect()
    };
    let mut out = vec![nought; load.len()];
    held(&mut load);
    let mut rest = load;
    let mut way = scaled(&rest);
    let mut size = product(&rest, &way);
    let enough = ENOUGH * ENOUGH * size;
    for _ in 0..STEPS {
        // Not the other way round, for what is not a number.
        let goes_on = size > enough;
        if !goes_on {
            break;
        }
        let mut image = vec![nought; out.len()];
        for part in parts {
            for (row, values) in part.free.iter().zip(&part.stiffness) {
                let Some(row) = row else { continue };
                for (column, value) in part.free.iter().zip(values) {
                    if let Some(column) = column {
                        image[*row as usize] += way[*column as usize] * *value;
                    }
                }
            }
        }
        held(&mut image);
        let step = size / product(&way, &image);
        for i in 0..out.len() {
            out[i] += way[i] * step;
            rest[i] += image[i] * -step;
        }
        let next = scaled(&rest);
        let before = std::mem::replace(&mut size, product(&rest, &next));
        for (way, next) in way.iter_mut().zip(next) {
            *way = next + *way * (size / before);
        }
    }
    out
}

/// The integrals of the products of the gradients of the six shape functions
/// `4 l[a] l[b]` of the middle nodes over a tetrahedron with straight edges.
fn stiffness(p: [Point3; 4]) -> [[f64; 6]; 6] {
    let [a, b, c] = [p[1] - p[0], p[2] - p[0], p[3] - p[0]];
    let six = a.dot(b.cross(c));
    let over = 1.0 / six;
    let [u, v, w] = [b.cross(c) * over, c.cross(a) * over, a.cross(b) * over];
    let gradient = [-(u + v + w), u, v, w];
    // 16 times the integral of l[a] l[b].
    let mass = |a: usize, b: usize| six * if a == b { 4.0 / 15.0 } else { 2.0 / 15.0 };
    TET_EDGES.map(|[a, b]| {
        TET_EDGES.map(|[c, d]| {
            let part =
                |a: usize, b: usize, c: usize, d: usize| gradient[b].dot(gradient[d]) * mass(a, c);
            part(a, b, c, d) + part(a, b, d, c) + part(b, a, c, d) + part(b, a, d, c)
        })
    })
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::remus::shapes;
    use crate::{MeshOptions, mesh_solid};

    #[test]
    fn the_stiffness_is_that_of_the_shape_functions() {
        let at = [
            Point3::new(0.0, 0.0, 0.0),
            Point3::new(1.0, 0.0, 0.0),
            Point3::new(0.0, 1.0, 0.0),
            Point3::new(0.0, 0.0, 1.0),
        ];
        let k = stiffness(at);
        // Of 4 x y with itself, with 4 x z, and with 4 z (1 - x - y - z).
        assert!((k[1][1] - 8.0 / 15.0).abs() < 1e-14);
        assert!((k[1][4] - 2.0 / 15.0).abs() < 1e-14);
        assert!((k[1][3] + 4.0 / 15.0).abs() < 1e-14);
        for (i, row) in k.iter().enumerate() {
            for (j, value) in row.iter().enumerate() {
                assert!((value - k[j][i]).abs() < 1e-14);
            }
        }
        // Twice as large, twice as stiff.
        let double = stiffness(at.map(|p| Point3(p.0.map(|x| 2.0 * x))));
        assert!((double[2][5] - 2.0 * k[2][5]).abs() < 1e-14);
    }

    /// Inside a ring the edges next to the surface follow it, the less the
    /// farther they are from it, and none more than it bends.
    #[test]
    fn inside_edges_follow_the_curved_ones() {
        let shape = shapes::torus(8.0, 2.0);
        let part = shape.part();
        let mesh = mesh_solid(&part, &MeshOptions::new(1.5)).unwrap();
        let bends = mesh.bends();
        let longest = |bends: &HashMap<Edge, Vec3>| {
            let all = bends.values().map(|by| by.length());
            all.fold(0.0, f64::max)
        };
        let most = longest(&bends.given);
        assert!(bends.given.len() > 100 && bends.flat.is_empty());
        assert!(bends.following.len() > 100, "{}", bends.following.len());
        let following = longest(&bends.following);
        assert!(
            following > 0.1 * most && following < most,
            "{following} {most}"
        );
        for side in bends.following.keys() {
            assert!(!mesh.surface.middles.contains_key(side));
        }
    }
}
