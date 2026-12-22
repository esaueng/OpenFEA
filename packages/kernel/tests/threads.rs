//! Own process: helper threads join a process-wide pool that only one caller may use.
mod common;

use common::clamped;
use openfea_kernel::{factor::Factor, meshgen::bar, pool};

#[test]
fn threads_do_not_change_a_single_bit() {
    let mesh = bar([200.0, 100.0, 100.0], [10, 5, 5], true);
    let system = clamped(&mesh, |x| x > 1e-9);
    let symbolic = system.analyze();
    let b: Vec<f64> = (0..system.block_of.len())
        .map(|i| (i % 7) as f64 - 3.0)
        .collect();
    let solve = || {
        let factor = Factor::factorize(&symbolic, system.view());
        let mut x = b.clone();
        factor.solve(&symbolic, &mut x);
        x
    };
    assert_eq!(pool::threads(), 1);
    let serial = solve();
    for _ in 0..3 {
        std::thread::spawn(pool::helper_main);
    }
    while pool::threads() < 4 {
        std::thread::yield_now();
    }
    for _ in 0..3 {
        let threaded = solve();
        assert!(serial
            .iter()
            .zip(&threaded)
            .all(|(a, b)| a.to_bits() == b.to_bits()));
    }
}
