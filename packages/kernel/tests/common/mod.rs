#![allow(dead_code)]
use openfea_kernel::{
    assembly::{assemble_stiffness, Csr, ElementBlock},
    elements::{isotropic, TET10_EDGES},
    factor::CsrView,
    meshgen::Mesh,
    multigrid::Nodes,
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

/// A mesh of which some displacements are held, with what multigrid needs to
/// know of its nodes.
pub struct HeldSystem {
    pub row_offsets: Vec<u32>,
    pub columns: Vec<u32>,
    pub values: Vec<f64>,
    pub unknowns: Vec<u32>,
    pub coordinates: Vec<f64>,
    pub ends: Vec<u32>,
}

pub fn held_system(
    mesh: &Mesh,
    material: [f64; 36],
    held: impl Fn(&[f64], usize) -> bool,
) -> HeldSystem {
    HeldSystem::new(mesh, &[(&mesh.connectivity, material)], held)
}

impl HeldSystem {
    pub fn new(
        mesh: &Mesh,
        blocks: &[(&[u32], [f64; 36])],
        held: impl Fn(&[f64], usize) -> bool,
    ) -> HeldSystem {
        let per_element = mesh.nodes_per_element;
        let blocks: Vec<ElementBlock> = blocks
            .iter()
            .map(|&(connectivity, material)| ElementBlock {
                nodes_per_element: per_element,
                connectivity,
                material,
                expansion: 0.0,
                hardening: None,
            })
            .collect();
        let full = assemble_stiffness(&mesh.coordinates, &blocks).unwrap();
        let mut map = vec![u32::MAX; mesh.coordinates.len()];
        let mut unknowns = Vec::new();
        for (node, point) in mesh.coordinates.chunks_exact(3).enumerate() {
            for axis in 0..3 {
                if !held(point, axis) {
                    map[node * 3 + axis] = unknowns.len() as u32;
                    unknowns.push((node * 3 + axis) as u32);
                }
            }
        }
        let (mut row_offsets, mut columns, mut values) = (vec![0u32], Vec::new(), Vec::new());
        for &row in &unknowns {
            let row = row as usize;
            for entry in full.row_offsets[row] as usize..full.row_offsets[row + 1] as usize {
                let column = map[full.columns[entry] as usize];
                if column != u32::MAX {
                    columns.push(column);
                    values.push(full.values[entry]);
                }
            }
            row_offsets.push(columns.len() as u32);
        }
        let mut ends = vec![u32::MAX; mesh.coordinates.len() / 3 * 2];
        if per_element == 10 {
            for element in mesh.connectivity.chunks_exact(10) {
                for (edge, [a, b]) in TET10_EDGES.iter().enumerate() {
                    let middle = element[4 + edge] as usize;
                    ends[middle * 2] = element[*a];
                    ends[middle * 2 + 1] = element[*b];
                }
            }
        }
        HeldSystem {
            row_offsets,
            columns,
            values,
            unknowns,
            coordinates: mesh.coordinates.clone(),
            ends,
        }
    }

    pub fn view(&self) -> CsrView<'_> {
        CsrView {
            row_offsets: &self.row_offsets,
            columns: &self.columns,
            values: &self.values,
        }
    }

    pub fn nodes(&self) -> Nodes<'_> {
        Nodes {
            fields: 3,
            unknowns: &self.unknowns,
            coordinates: &self.coordinates,
            ends: &self.ends,
        }
    }

    pub fn load(&self, force: impl Fn(&[f64], usize) -> f64) -> Vec<f64> {
        self.unknowns
            .iter()
            .map(|&at| {
                let (node, axis) = (at as usize / 3, at as usize % 3);
                force(&self.coordinates[node * 3..node * 3 + 3], axis)
            })
            .collect()
    }

    pub fn analyze(&self) -> Symbolic {
        let mut block_of = Vec::new();
        let mut last = u32::MAX;
        let mut count = 0;
        for &at in &self.unknowns {
            if at / 3 != last {
                last = at / 3;
                count += 1;
            }
            block_of.push(count - 1);
        }
        analyze(&self.row_offsets, &self.columns, &block_of, count as usize)
            .expect("symmetric pattern")
    }
}
