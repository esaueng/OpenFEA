//! Compares the built-in nested dissection with an external ordering.
//! Writes the node graph to a file, or reads a permutation (new -> old) back.
use openfea_kernel::{
    assembly::*, elements::isotropic, graph::Graph, meshgen::bar, ordering::*, symbolic,
};
use std::{io::Write, time::Instant};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let slender = args[0] == "slender";
    let quadratic = args[1] == "10";
    let n: usize = args[2].parse().unwrap();
    let (size, cells) = if slender {
        ([1000.0, 20.0, 20.0], [n * 25, n, n])
    } else {
        ([200.0, 100.0, 100.0], [2 * n, n, n])
    };
    let mesh = bar(size, cells, quadratic);
    let nodes = mesh.coordinates.len() / 3;
    let block = ElementBlock {
        nodes_per_element: mesh.nodes_per_element,
        connectivity: &mesh.connectivity,
        material: isotropic(200e3, 0.3),
        expansion: 0.0,
        hardening: None,
    };
    let (off, nb) = node_pattern(nodes, &[block]);
    let mut g = Graph {
        offsets: vec![0],
        ..Default::default()
    };
    for v in 0..nodes {
        for &u in &nb[off[v] as usize..off[v + 1] as usize] {
            if u as usize != v {
                g.neighbors.push(u);
                g.edge_weight.push(1);
            }
        }
        g.offsets.push(g.neighbors.len() as u32);
        g.vertex_weight.push(3);
    }
    let block_of: Vec<u32> = (0..nodes * 3).map(|i| (i / 3) as u32).collect();
    let report = |name: &str, order: Vec<u32>| {
        let s = symbolic::analyze_ordered(&g, order, &block_of);
        println!(
            "{name}: nnz(L) {:.2}M stored {:.2}M flops {:.2}G panels {}",
            s.factor_entries / 1e6,
            s.stored_values as f64 / 1e6,
            s.factor_flops / 1e9,
            s.panels.len()
        );
    };
    let t = Instant::now();
    let order = nested_dissection(&g);
    println!("own ordering {:?}", t.elapsed());
    report("own", order);
    if let Some(path) = args.get(3) {
        if let Ok(text) = std::fs::read_to_string(format!("{path}.perm")) {
            report(
                "external",
                text.split_whitespace()
                    .map(|v| v.parse().unwrap())
                    .collect(),
            );
        } else {
            let mut f = std::io::BufWriter::new(std::fs::File::create(path).unwrap());
            for v in 0..nodes {
                writeln!(
                    f,
                    "{}",
                    g.adjacent(v)
                        .iter()
                        .map(|u| u.to_string())
                        .collect::<Vec<_>>()
                        .join(" ")
                )
                .unwrap();
            }
        }
    }
}
