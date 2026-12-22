//! Global operators assembled from solid elements into symmetric CSR.

use crate::elements::{
    add_stiffness, map_gradients, strain, stress, tet10_rule, tet4_rule, Reference,
};

pub struct Csr {
    pub row_offsets: Vec<u32>,
    pub columns: Vec<u32>,
    pub values: Vec<f64>,
}

pub struct ElementBlock<'a> {
    /// 4 or 10.
    pub nodes_per_element: usize,
    pub connectivity: &'a [u32],
    pub material: [f64; 36],
    /// Secant coefficient of thermal expansion, per kelvin.
    pub expansion: f64,
}

/// Index of the first element that is inverted or numerically flat.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvalidElement(pub usize);

/// Node-to-node pattern: offsets and sorted neighbours, self included.
pub fn node_pattern(node_count: usize, blocks: &[ElementBlock]) -> (Vec<u32>, Vec<u32>) {
    let mut element_offsets = vec![0u32; node_count + 1];
    for block in blocks {
        for &node in block.connectivity {
            element_offsets[node as usize + 1] += 1;
        }
    }
    for node in 0..node_count {
        element_offsets[node + 1] += element_offsets[node];
    }
    // Pack (block, element start) for every incidence.
    let mut incidence = vec![(0u32, 0u32); element_offsets[node_count] as usize];
    let mut cursor = element_offsets.clone();
    for (index, block) in blocks.iter().enumerate() {
        for start in (0..block.connectivity.len()).step_by(block.nodes_per_element) {
            for &node in &block.connectivity[start..start + block.nodes_per_element] {
                incidence[cursor[node as usize] as usize] = (index as u32, start as u32);
                cursor[node as usize] += 1;
            }
        }
    }
    let mut marker = vec![u32::MAX; node_count];
    let mut offsets = Vec::with_capacity(node_count + 1);
    let mut neighbors = Vec::new();
    offsets.push(0u32);
    for node in 0..node_count {
        let begin = neighbors.len();
        for &(block, start) in
            &incidence[element_offsets[node] as usize..element_offsets[node + 1] as usize]
        {
            let block = &blocks[block as usize];
            for &other in
                &block.connectivity[start as usize..start as usize + block.nodes_per_element]
            {
                if marker[other as usize] != node as u32 {
                    marker[other as usize] = node as u32;
                    neighbors.push(other);
                }
            }
        }
        neighbors[begin..].sort_unstable();
        offsets.push(neighbors.len() as u32);
    }
    (offsets, neighbors)
}

/// Nodal scatter target. `FULL` stores 3x3 blocks per node pair; otherwise a
/// block is a multiple of the identity and only its diagonal is stored.
struct Scatter<const FULL: bool> {
    node_offsets: Vec<u32>,
    neighbors: Vec<u32>,
    values: Vec<f64>,
}

impl<const FULL: bool> Scatter<FULL> {
    const PER_PAIR: usize = if FULL { 9 } else { 3 };
    const PER_ROW: usize = if FULL { 3 } else { 1 };

    fn new(node_count: usize, blocks: &[ElementBlock]) -> Self {
        let (node_offsets, neighbors) = node_pattern(node_count, blocks);
        let values = vec![0.0; neighbors.len() * Self::PER_PAIR];
        Scatter {
            node_offsets,
            neighbors,
            values,
        }
    }

    /// Position of the value block for a node pair: start of the first row and
    /// distance between rows.
    #[inline]
    fn locate(&self, row: u32, column: u32) -> (usize, usize) {
        let begin = self.node_offsets[row as usize] as usize;
        let end = self.node_offsets[row as usize + 1] as usize;
        let position = self.neighbors[begin..end]
            .binary_search(&column)
            .expect("assembly pattern contains every element pair");
        (
            begin * Self::PER_PAIR + position * Self::PER_ROW,
            (end - begin) * Self::PER_ROW,
        )
    }

    fn finish(self) -> Csr {
        let node_count = self.node_offsets.len() - 1;
        let mut row_offsets = Vec::with_capacity(node_count * 3 + 1);
        let mut columns = Vec::with_capacity(self.values.len());
        for node in 0..node_count {
            let adjacent = &self.neighbors
                [self.node_offsets[node] as usize..self.node_offsets[node + 1] as usize];
            for axis in 0..3u32 {
                row_offsets.push(columns.len() as u32);
                for &other in adjacent {
                    if FULL {
                        columns.extend([other * 3, other * 3 + 1, other * 3 + 2]);
                    } else {
                        columns.push(other * 3 + axis);
                    }
                }
            }
        }
        row_offsets.push(columns.len() as u32);
        Csr {
            row_offsets,
            columns,
            values: self.values,
        }
    }
}

/// Elastic stiffness `∫ Bᵀ D B dV`.
pub fn assemble_stiffness(
    coordinates: &[f64],
    blocks: &[ElementBlock],
) -> Result<Csr, InvalidElement> {
    let mut scatter = Scatter::<true>::new(coordinates.len() / 3, blocks);
    let mut first = 0usize;
    for block in blocks {
        if block.nodes_per_element == 10 {
            stiffness_block(coordinates, block, &tet10_rule(), first, &mut scatter)?;
        } else {
            stiffness_block(coordinates, block, &tet4_rule(), first, &mut scatter)?;
        }
        first += block.connectivity.len() / block.nodes_per_element;
    }
    Ok(scatter.finish())
}

fn stiffness_block<const N: usize, const Q: usize>(
    coordinates: &[f64],
    block: &ElementBlock,
    rule: &[Reference<N>; Q],
    first: usize,
    scatter: &mut Scatter<true>,
) -> Result<(), InvalidElement> {
    for (index, element) in block.connectivity.chunks_exact(N).enumerate() {
        let nodes: [[f64; 3]; N] = gather(coordinates, element);
        let smallest = smallest_determinant(&nodes);
        let mut stiffness = [[[0.0f64; 9]; N]; N];
        for reference in rule {
            let point = map_gradients(&nodes, &reference.gradients, reference.weight);
            if !(point.determinant > smallest) {
                return Err(InvalidElement(first + index));
            }
            add_stiffness(&point, &block.material, &mut stiffness);
        }
        for a in 0..N {
            for b in a..N {
                let pair = &stiffness[a][b];
                let (start, stride) = scatter.locate(element[a], element[b]);
                for i in 0..3 {
                    for j in 0..3 {
                        scatter.values[start + i * stride + j] += pair[3 * i + j];
                    }
                }
                if b > a {
                    let (start, stride) = scatter.locate(element[b], element[a]);
                    for i in 0..3 {
                        for j in 0..3 {
                            scatter.values[start + i * stride + j] += pair[3 * j + i];
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

/// Geometric (initial-stress) stiffness `∫ (∇Nᵃ · σ ∇Nᵇ) I dV` of the stress
/// state produced by `displacement` and, when given, nodal temperature change.
pub fn assemble_geometric(
    coordinates: &[f64],
    blocks: &[ElementBlock],
    displacement: &[f64],
    temperature_change: Option<&[f64]>,
) -> Result<Csr, InvalidElement> {
    let mut scatter = Scatter::<false>::new(coordinates.len() / 3, blocks);
    let mut first = 0usize;
    for block in blocks {
        let state = (displacement, temperature_change);
        if block.nodes_per_element == 10 {
            geometric_block(
                coordinates,
                block,
                &tet10_rule(),
                state,
                first,
                &mut scatter,
            )?;
        } else {
            geometric_block(coordinates, block, &tet4_rule(), state, first, &mut scatter)?;
        }
        first += block.connectivity.len() / block.nodes_per_element;
    }
    Ok(scatter.finish())
}

fn geometric_block<const N: usize, const Q: usize>(
    coordinates: &[f64],
    block: &ElementBlock,
    rule: &[Reference<N>; Q],
    (displacement, temperature_change): (&[f64], Option<&[f64]>),
    first: usize,
    scatter: &mut Scatter<false>,
) -> Result<(), InvalidElement> {
    for (index, element) in block.connectivity.chunks_exact(N).enumerate() {
        let nodes: [[f64; 3]; N] = gather(coordinates, element);
        let smallest = smallest_determinant(&nodes);
        let local: [[f64; 3]; N] = gather(displacement, element);
        let mut stiffness = [[0.0f64; N]; N];
        for reference in rule {
            let point = map_gradients(&nodes, &reference.gradients, reference.weight);
            if !(point.determinant > smallest) {
                return Err(InvalidElement(first + index));
            }
            let mut elastic = strain(&point, &local);
            if let Some(field) = temperature_change {
                let thermal = block.expansion * interpolate(field, element, &reference.shape);
                for component in &mut elastic[..3] {
                    *component -= thermal;
                }
            }
            let [xx, yy, zz, xy, yz, xz] = stress(&block.material, &elastic);
            for a in 0..N {
                let [x, y, z] = point.gradients[a];
                let flux = [
                    (xx * x + xy * y + xz * z) * point.weight,
                    (xy * x + yy * y + yz * z) * point.weight,
                    (xz * x + yz * y + zz * z) * point.weight,
                ];
                for b in a..N {
                    let [u, v, w] = point.gradients[b];
                    stiffness[a][b] += flux[0] * u + flux[1] * v + flux[2] * w;
                }
            }
        }
        for a in 0..N {
            for b in a..N {
                let (start, stride) = scatter.locate(element[a], element[b]);
                for axis in 0..3 {
                    scatter.values[start + axis * stride] += stiffness[a][b];
                }
                if b > a {
                    let (start, stride) = scatter.locate(element[b], element[a]);
                    for axis in 0..3 {
                        scatter.values[start + axis * stride] += stiffness[a][b];
                    }
                }
            }
        }
    }
    Ok(())
}

/// Adds the thermal-strain load `∫ Bᵀ D α ΔT m dV` to `load`.
pub fn add_thermal_load(
    coordinates: &[f64],
    blocks: &[ElementBlock],
    temperature_change: &[f64],
    load: &mut [f64],
) -> Result<(), InvalidElement> {
    let mut first = 0usize;
    for block in blocks {
        if block.nodes_per_element == 10 {
            thermal_block(
                coordinates,
                block,
                &tet10_rule(),
                temperature_change,
                first,
                load,
            )?;
        } else {
            thermal_block(
                coordinates,
                block,
                &tet4_rule(),
                temperature_change,
                first,
                load,
            )?;
        }
        first += block.connectivity.len() / block.nodes_per_element;
    }
    Ok(())
}

fn thermal_block<const N: usize, const Q: usize>(
    coordinates: &[f64],
    block: &ElementBlock,
    rule: &[Reference<N>; Q],
    temperature_change: &[f64],
    first: usize,
    load: &mut [f64],
) -> Result<(), InvalidElement> {
    if block.expansion == 0.0 {
        return Ok(());
    }
    for (index, element) in block.connectivity.chunks_exact(N).enumerate() {
        let nodes: [[f64; 3]; N] = gather(coordinates, element);
        let smallest = smallest_determinant(&nodes);
        for reference in rule {
            let point = map_gradients(&nodes, &reference.gradients, reference.weight);
            if !(point.determinant > smallest) {
                return Err(InvalidElement(first + index));
            }
            let thermal =
                block.expansion * interpolate(temperature_change, element, &reference.shape);
            let [xx, yy, zz, xy, yz, xz] =
                stress(&block.material, &[thermal, thermal, thermal, 0.0, 0.0, 0.0]);
            for (local, &node) in element.iter().enumerate() {
                let [x, y, z] = point.gradients[local];
                let at = node as usize * 3;
                load[at] += (xx * x + xy * y + xz * z) * point.weight;
                load[at + 1] += (xy * x + yy * y + yz * z) * point.weight;
                load[at + 2] += (xz * x + yz * y + zz * z) * point.weight;
            }
        }
    }
    Ok(())
}

/// Jacobian determinant below which an element counts as flat, relative to the
/// cube of its longest node distance. Matches `ELEMENT_GEOMETRY_POLICY` in
/// solver-cpu, which compares the volume for Tet4 and the determinant for Tet10.
fn smallest_determinant<const N: usize>(nodes: &[[f64; 3]; N]) -> f64 {
    let mut longest = 0.0f64;
    for a in 0..N {
        for b in 0..a {
            let square = (0..3).map(|i| (nodes[a][i] - nodes[b][i]).powi(2)).sum();
            longest = longest.max(square);
        }
    }
    let volumes = if N == 4 { 6.0 } else { 1.0 };
    volumes * 1e-12 * longest * longest.sqrt()
}

#[inline]
fn interpolate<const N: usize>(field: &[f64], element: &[u32], shape: &[f64; N]) -> f64 {
    element
        .iter()
        .zip(shape)
        .map(|(&node, weight)| field[node as usize] * weight)
        .sum()
}

#[inline]
fn gather<const N: usize>(values: &[f64], element: &[u32]) -> [[f64; 3]; N] {
    core::array::from_fn(|local| {
        let at = element[local] as usize * 3;
        [values[at], values[at + 1], values[at + 2]]
    })
}
