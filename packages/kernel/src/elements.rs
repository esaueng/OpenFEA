//! Solid element operators: Tet4 and isoparametric Tet10.
//!
//! Node numbering, strain ordering (xx, yy, zz, xy, yz, xz with engineering
//! shears) and quadrature match `packages/solver-cpu`, so both kernels produce
//! the same stiffness.

const GAUSS_A: f64 = 0.585_410_196_624_968_5;
const GAUSS_B: f64 = 0.138_196_601_125_010_5;
/// Four-point rule, exact for quadratic integrands.
pub const TET10_POINTS: [[f64; 4]; 4] = [
    [GAUSS_A, GAUSS_B, GAUSS_B, GAUSS_B],
    [GAUSS_B, GAUSS_A, GAUSS_B, GAUSS_B],
    [GAUSS_B, GAUSS_B, GAUSS_A, GAUSS_B],
    [GAUSS_B, GAUSS_B, GAUSS_B, GAUSS_A],
];
pub const TET10_EDGES: [[usize; 2]; 6] = [[0, 1], [1, 2], [0, 2], [0, 3], [1, 3], [2, 3]];
const BARYCENTRIC: [[f64; 3]; 4] = [
    [-1.0, -1.0, -1.0],
    [1.0, 0.0, 0.0],
    [0.0, 1.0, 0.0],
    [0.0, 0.0, 1.0],
];

pub const TET4_REFERENCE: [[f64; 3]; 4] = BARYCENTRIC;
const TET4_POINT: [f64; 4] = [0.25; 4];

/// Shape functions, reference gradients and weight of one quadrature point.
#[derive(Clone, Copy)]
pub struct Reference<const N: usize> {
    pub shape: [f64; N],
    pub gradients: [[f64; 3]; N],
    pub weight: f64,
}

pub fn tet4_rule() -> [Reference<4>; 1] {
    [Reference {
        shape: TET4_POINT,
        gradients: TET4_REFERENCE,
        weight: 1.0 / 6.0,
    }]
}

pub fn tet10_rule() -> [Reference<10>; 4] {
    core::array::from_fn(|index| {
        let l = &TET10_POINTS[index];
        let mut shape = [0.0; 10];
        for vertex in 0..4 {
            shape[vertex] = l[vertex] * (2.0 * l[vertex] - 1.0);
        }
        for (edge, [m, n]) in TET10_EDGES.into_iter().enumerate() {
            shape[4 + edge] = 4.0 * l[m] * l[n];
        }
        Reference {
            shape,
            gradients: reference_gradients_tet10(l),
            weight: 1.0 / 24.0,
        }
    })
}

/// Engineering strain at a point from nodal displacements.
#[inline]
pub fn strain<const N: usize>(point: &Point<N>, displacement: &[[f64; 3]; N]) -> [f64; 6] {
    let mut e = [0.0; 6];
    for node in 0..N {
        let [x, y, z] = point.gradients[node];
        let [u, v, w] = displacement[node];
        e[0] += x * u;
        e[1] += y * v;
        e[2] += z * w;
        e[3] += y * u + x * v;
        e[4] += z * v + y * w;
        e[5] += z * u + x * w;
    }
    e
}

#[inline]
pub fn stress(d: &[f64; 36], strain: &[f64; 6]) -> [f64; 6] {
    core::array::from_fn(|row| {
        (0..6)
            .map(|column| d[6 * row + column] * strain[column])
            .sum()
    })
}

#[derive(Clone, Copy)]
pub struct Point<const N: usize> {
    pub gradients: [[f64; 3]; N],
    /// Quadrature weight times the Jacobian determinant.
    pub weight: f64,
    pub determinant: f64,
}

pub fn reference_gradients_tet10(l: &[f64; 4]) -> [[f64; 3]; 10] {
    let mut out = [[0.0; 3]; 10];
    for vertex in 0..4 {
        for axis in 0..3 {
            out[vertex][axis] = (4.0 * l[vertex] - 1.0) * BARYCENTRIC[vertex][axis];
        }
    }
    for (edge, [m, n]) in TET10_EDGES.into_iter().enumerate() {
        for axis in 0..3 {
            out[4 + edge][axis] = 4.0 * (l[m] * BARYCENTRIC[n][axis] + l[n] * BARYCENTRIC[m][axis]);
        }
    }
    out
}

#[inline]
pub fn map_gradients<const N: usize>(
    coordinates: &[[f64; 3]; N],
    reference: &[[f64; 3]; N],
    weight: f64,
) -> Point<N> {
    let mut j = [[0.0f64; 3]; 3];
    for node in 0..N {
        for row in 0..3 {
            for column in 0..3 {
                j[row][column] += coordinates[node][row] * reference[node][column];
            }
        }
    }
    let determinant = j[0][0] * (j[1][1] * j[2][2] - j[1][2] * j[2][1])
        - j[0][1] * (j[1][0] * j[2][2] - j[1][2] * j[2][0])
        + j[0][2] * (j[1][0] * j[2][1] - j[1][1] * j[2][0]);
    let inverse_determinant = 1.0 / determinant;
    let inverse = [
        [
            (j[1][1] * j[2][2] - j[1][2] * j[2][1]) * inverse_determinant,
            (j[0][2] * j[2][1] - j[0][1] * j[2][2]) * inverse_determinant,
            (j[0][1] * j[1][2] - j[0][2] * j[1][1]) * inverse_determinant,
        ],
        [
            (j[1][2] * j[2][0] - j[1][0] * j[2][2]) * inverse_determinant,
            (j[0][0] * j[2][2] - j[0][2] * j[2][0]) * inverse_determinant,
            (j[0][2] * j[1][0] - j[0][0] * j[1][2]) * inverse_determinant,
        ],
        [
            (j[1][0] * j[2][1] - j[1][1] * j[2][0]) * inverse_determinant,
            (j[0][1] * j[2][0] - j[0][0] * j[2][1]) * inverse_determinant,
            (j[0][0] * j[1][1] - j[0][1] * j[1][0]) * inverse_determinant,
        ],
    ];
    let mut gradients = [[0.0f64; 3]; N];
    for node in 0..N {
        for axis in 0..3 {
            gradients[node][axis] = reference[node][0] * inverse[0][axis]
                + reference[node][1] * inverse[1][axis]
                + reference[node][2] * inverse[2][axis];
        }
    }
    Point {
        gradients,
        weight: weight * determinant,
        determinant,
    }
}

/// Adds `∫ Bᵀ D B dV` for one quadrature point to `stiffness[a][b]` (3x3 blocks, b >= a).
#[inline]
pub fn add_stiffness<const N: usize>(
    point: &Point<N>,
    d: &[f64; 36],
    stiffness: &mut [[[f64; 9]; N]; N],
) {
    for a in 0..N {
        let [x, y, z] = point.gradients[a];
        // Rows of Bₐᵀ D, one per displacement component.
        let mut bd = [[0.0f64; 6]; 3];
        for column in 0..6 {
            bd[0][column] =
                (x * d[column] + y * d[18 + column] + z * d[30 + column]) * point.weight;
            bd[1][column] =
                (y * d[6 + column] + x * d[18 + column] + z * d[24 + column]) * point.weight;
            bd[2][column] =
                (z * d[12 + column] + y * d[24 + column] + x * d[30 + column]) * point.weight;
        }
        for b in a..N {
            let [u, v, w] = point.gradients[b];
            let block = &mut stiffness[a][b];
            for row in 0..3 {
                let r = &bd[row];
                block[3 * row] += r[0] * u + r[3] * v + r[5] * w;
                block[3 * row + 1] += r[1] * v + r[3] * u + r[4] * w;
                block[3 * row + 2] += r[2] * w + r[4] * v + r[5] * u;
            }
        }
    }
}

pub fn isotropic(young: f64, poisson: f64) -> [f64; 36] {
    let lambda = young * poisson / ((1.0 + poisson) * (1.0 - 2.0 * poisson));
    let mu = young / (2.0 * (1.0 + poisson));
    let mut d = [0.0; 36];
    for row in 0..3 {
        for column in 0..3 {
            d[6 * row + column] = lambda + if row == column { 2.0 * mu } else { 0.0 };
        }
        d[6 * (row + 3) + row + 3] = mu;
    }
    d
}
