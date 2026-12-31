//! Native timing of both solvers on one structured bar:
//! `cargo run --release --example bench -- slender 10 40`.
use openfea_kernel::{assembly::*, elements::*, factor::*, meshgen::bar, multigrid::*, symbolic};
use std::time::Instant;

fn main() {
    let helpers: usize = std::env::var("THREADS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1)
        - 1;
    for _ in 0..helpers {
        std::thread::spawn(openfea_kernel::pool::helper_main);
    }
    while openfea_kernel::pool::threads() <= helpers {
        std::thread::yield_now();
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    let slender = args.first().map(|a| a == "slender").unwrap_or(false);
    let quadratic = args.get(1).map(|a| a == "10").unwrap_or(true);
    let n: usize = args.get(2).and_then(|a| a.parse().ok()).unwrap_or(8);
    let (size, cells) = if slender {
        ([1000.0, 20.0, 20.0], [n * 25, n, n])
    } else {
        ([200.0, 100.0, 100.0], [2 * n, n, n])
    };
    let mesh = bar(size, cells, quadratic);
    let nodes = mesh.coordinates.len() / 3;
    let t = Instant::now();
    let block = ElementBlock {
        nodes_per_element: mesh.nodes_per_element,
        connectivity: &mesh.connectivity,
        material: isotropic(200e3, 0.3),
        expansion: 0.0,
        hardening: None,
    };
    let full = assemble_stiffness(&mesh.coordinates, &[block]).unwrap();
    let assemble = t.elapsed();
    // Clamp x = 0.
    let free_nodes: Vec<usize> = (0..nodes)
        .filter(|&i| mesh.coordinates[3 * i] > 1e-9)
        .collect();
    let mut map = vec![u32::MAX; nodes * 3];
    let mut block_of = Vec::new();
    let mut unknowns = Vec::new();
    for (b, &node) in free_nodes.iter().enumerate() {
        for a in 0..3 {
            map[node * 3 + a] = (b * 3 + a) as u32;
            block_of.push(b as u32);
            unknowns.push((node * 3 + a) as u32);
        }
    }
    let mut ro = vec![0u32];
    let mut ci = Vec::new();
    let mut va = Vec::new();
    for &node in &free_nodes {
        for a in 0..3 {
            let r = node * 3 + a;
            for e in full.row_offsets[r] as usize..full.row_offsets[r + 1] as usize {
                let c = map[full.columns[e] as usize];
                if c != u32::MAX {
                    ci.push(c);
                    va.push(full.values[e]);
                }
            }
            ro.push(ci.len() as u32);
        }
    }
    let n = free_nodes.len() * 3;
    println!(
        "dofs {} free {} nnz {} assemble {:?}",
        nodes * 3,
        n,
        va.len(),
        assemble
    );
    let t = Instant::now();
    let s = symbolic::analyze(&ro, &ci, &block_of, free_nodes.len()).expect("symmetric pattern");
    println!(
        "analyze {:?}: panels {} nnz(L) {:.1}M stored {:.1}M flops {:.2}G",
        t.elapsed(),
        s.panels.len(),
        s.factor_entries / 1e6,
        s.stored_values as f64 / 1e6,
        s.factor_flops / 1e9
    );
    let m = CsrView {
        row_offsets: &ro,
        columns: &ci,
        values: &va,
    };
    let t = Instant::now();
    let f = Factor::factorize(&s, m);
    let el = t.elapsed();
    println!(
        "factor {:?} = {:.2} GF/s info {:?}",
        el,
        s.factor_flops / 1e9 / el.as_secs_f64(),
        f.info
    );
    let b: Vec<f64> = (0..n).map(|i| if i % 3 == 2 { 1.0 } else { 0.1 }).collect();
    let mut x = b.clone();
    let t = Instant::now();
    f.solve(&s, &mut x);
    println!("solve1 {:?}", t.elapsed());
    let res = |x: &[f64]| {
        let mut r = 0.0;
        let mut bn = 0.0;
        for i in 0..n {
            let mut v = b[i];
            for e in ro[i] as usize..ro[i + 1] as usize {
                v -= va[e] * x[ci[e] as usize];
            }
            r += v * v;
            bn += b[i] * b[i];
        }
        (r / bn).sqrt()
    };
    println!("residual {:.3e}", res(&x));
    let mut many: Vec<f64> = (0..4).flat_map(|_| b.clone()).collect();
    let t = Instant::now();
    f.solve_many(&s, &mut many, 4);
    println!(
        "solve4 {:?} residual {:.3e} {:.3e}",
        t.elapsed(),
        res(&many[..n]),
        res(&many[3 * n..])
    );

    let mut ends = vec![u32::MAX; nodes * 2];
    if quadratic {
        for element in mesh.connectivity.chunks_exact(10) {
            for (edge, [a, b]) in TET10_EDGES.iter().enumerate() {
                let middle = element[4 + edge] as usize;
                ends[middle * 2] = element[*a];
                ends[middle * 2 + 1] = element[*b];
            }
        }
    }
    let t = Instant::now();
    let layout = Nodes {
        fields: 3,
        unknowns: &unknowns,
        coordinates: &mesh.coordinates,
        ends: &ends,
    };
    let finest = Finest::new(m, layout).expect("nodes that fit the matrix");
    let Ok(mut multigrid) = Multigrid::new(finest) else {
        return println!("multigrid: not for this matrix");
    };
    let setup = t.elapsed();
    let t = Instant::now();
    let solved = multigrid.solve(&b, &mut x, 1e-10, 300).expect("solution");
    println!(
        "multigrid setup {:?} solve {:?}: {} levels {} iterations residual {:.3e}",
        setup,
        t.elapsed(),
        multigrid.depth(),
        solved.iterations,
        res(&x)
    );
}
