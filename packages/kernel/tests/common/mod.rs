#![allow(dead_code)]
use openfea_kernel::{
    assembly::{assemble_stiffness, Csr, ElementBlock},
    elements::isotropic,
    factor::CsrView,
    meshgen::Mesh,
    symbolic::{analyze, Symbolic},
};

pub struct System {
    pub row_offsets: Vec<u32>,
    pub columns: Vec<u32>,
    pub values: Vec<f64>,
    pub block_of: Vec<u32>,
    pub free_nodes: Vec<usize>,
}

impl System {
    pub fn view(&self) -> CsrView<'_> {
        CsrView {
            row_offsets: &self.row_offsets,
            columns: &self.columns,
            values: &self.values,
        }
    }
    pub fn analyze(&self) -> Symbolic {
        analyze(
            &self.row_offsets,
            &self.columns,
            &self.block_of,
            self.free_nodes.len(),
        )
        .expect("symmetric pattern")
    }
}

pub fn clamped(mesh: &Mesh, keep: impl Fn(f64) -> bool) -> System {
    let nodes = mesh.coordinates.len() / 3;
    let block = ElementBlock {
        nodes_per_element: mesh.nodes_per_element,
        connectivity: &mesh.connectivity,
        material: isotropic(200e3, 0.3),
        expansion: 0.0,
        hardening: None,
    };
    let full = assemble_stiffness(&mesh.coordinates, &[block]).unwrap();
    let free_nodes: Vec<usize> = (0..nodes)
        .filter(|&i| keep(mesh.coordinates[3 * i]))
        .collect();
    let block_of = (0..free_nodes.len() as u32).flat_map(|b| [b; 3]).collect();
    let (row_offsets, columns, values) = reduce(&full, &free_nodes);
    System {
        row_offsets,
        columns,
        values,
        block_of,
        free_nodes,
    }
}

/// Keeps the rows and columns of the free nodes.
pub fn reduce(full: &Csr, free_nodes: &[usize]) -> (Vec<u32>, Vec<u32>, Vec<f64>) {
    let mut map = vec![u32::MAX; full.row_offsets.len() - 1];
    for (index, &node) in free_nodes.iter().enumerate() {
        for axis in 0..3 {
            map[node * 3 + axis] = (index * 3 + axis) as u32;
        }
    }
    let (mut row_offsets, mut columns, mut values) = (vec![0u32], Vec::new(), Vec::new());
    for &node in free_nodes {
        for axis in 0..3 {
            let row = node * 3 + axis;
            for entry in full.row_offsets[row] as usize..full.row_offsets[row + 1] as usize {
                let column = map[full.columns[entry] as usize];
                if column != u32::MAX {
                    columns.push(column);
                    values.push(full.values[entry]);
                }
            }
            row_offsets.push(columns.len() as u32);
        }
    }
    (row_offsets, columns, values)
}
