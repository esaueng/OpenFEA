//! Own process: helper threads join a process-wide pool that only one caller may use.
mod common;

use common::{clamped, held_system};
use openfea_kernel::{
    elements::isotropic,
    factor::Factor,
    meshgen::bar,
    multigrid::{Finest, Multigrid},
    pool,
};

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
    let by_multigrid = || {
        let system = held_system(&mesh, isotropic(200e3, 0.3), |p, _| p[0] < 1e-9);
        let finest = Finest::new(system.view(), system.nodes()).unwrap();
        let mut multigrid = Multigrid::new(finest).unwrap();
        let mut x = vec![0.0; b.len()];
        assert!(multigrid.solve(&b, &mut x, 1e-10, 100).unwrap().converged);
        x
    };
    assert_eq!(pool::threads(), 1);
    let serial = [solve(), by_multigrid()].concat();
    for _ in 0..3 {
        std::thread::spawn(pool::helper_main);
    }
    while pool::threads() < 4 {
        std::thread::yield_now();
    }
    for _ in 0..3 {
        let threaded = [solve(), by_multigrid()].concat();
        assert!(serial
            .iter()
            .zip(&threaded)
            .all(|(a, b)| a.to_bits() == b.to_bits()));
    }
}
