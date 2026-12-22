//! Deterministic structured tetrahedral bars for tests and benchmarks.

use std::collections::HashMap;

pub struct Mesh {
    pub coordinates: Vec<f64>,
    pub connectivity: Vec<u32>,
    pub nodes_per_element: usize,
}

const KUHN: [[usize; 4]; 6] = [
    [0, 1, 3, 7],
    [0, 1, 7, 5],
    [0, 5, 7, 4],
    [0, 3, 2, 7],
    [0, 2, 6, 7],
    [0, 6, 4, 7],
];

pub fn bar(size: [f64; 3], cells: [usize; 3], quadratic: bool) -> Mesh {
    let [nx, ny, nz] = cells;
    let id = |i: usize, j: usize, k: usize| ((k * (ny + 1) + j) * (nx + 1) + i) as u32;
    let mut coordinates = Vec::new();
    for k in 0..=nz {
        for j in 0..=ny {
            for i in 0..=nx {
                coordinates.push(size[0] * i as f64 / nx as f64);
                coordinates.push(size[1] * j as f64 / ny as f64);
                coordinates.push(size[2] * k as f64 / nz as f64);
            }
        }
    }
    let mut linear: Vec<[u32; 4]> = Vec::new();
    for k in 0..nz {
        for j in 0..ny {
            for i in 0..nx {
                let corner: [u32; 8] = core::array::from_fn(|c| {
                    id(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1))
                });
                for tet in KUHN {
                    let mut nodes = tet.map(|c| corner[c]);
                    if signed_volume(&coordinates, &nodes) < 0.0 {
                        nodes.swap(2, 3);
                    }
                    linear.push(nodes);
                }
            }
        }
    }
    if !quadratic {
        return Mesh {
            coordinates,
            connectivity: linear.into_iter().flatten().collect(),
            nodes_per_element: 4,
        };
    }
    let mut middle: HashMap<(u32, u32), u32> = HashMap::new();
    let mut connectivity = Vec::with_capacity(linear.len() * 10);
    for nodes in linear {
        connectivity.extend(nodes);
        for [m, n] in crate::elements::TET10_EDGES {
            let (a, b) = (nodes[m].min(nodes[n]), nodes[m].max(nodes[n]));
            let next = (coordinates.len() / 3) as u32;
            let node = *middle.entry((a, b)).or_insert_with(|| {
                for axis in 0..3 {
                    coordinates.push(
                        0.5 * (coordinates[a as usize * 3 + axis]
                            + coordinates[b as usize * 3 + axis]),
                    );
                }
                next
            });
            connectivity.push(node);
        }
    }
    Mesh {
        coordinates,
        connectivity,
        nodes_per_element: 10,
    }
}

fn signed_volume(c: &[f64], n: &[u32; 4]) -> f64 {
    let p = |i: usize| -> [f64; 3] { core::array::from_fn(|a| c[n[i] as usize * 3 + a]) };
    let o = p(0);
    let e: [[f64; 3]; 3] = core::array::from_fn(|i| {
        let q = p(i + 1);
        core::array::from_fn(|a| q[a] - o[a])
    });
    e[0][0] * (e[1][1] * e[2][2] - e[1][2] * e[2][1])
        - e[0][1] * (e[1][0] * e[2][2] - e[1][2] * e[2][0])
        + e[0][2] * (e[1][0] * e[2][1] - e[1][1] * e[2][0])
}
