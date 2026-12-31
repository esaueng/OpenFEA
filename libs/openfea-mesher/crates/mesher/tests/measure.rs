//! The volume that finished meshes are measured against.

#![allow(clippy::unwrap_used)]

use openfea_mesher::MeshError;
use openfea_mesher::measure::volume;
use openfea_mesher::prepare::Prepared;
use openfea_mesher::remus::RemusSolid;
use openfea_mesher::seed::seed_solid;
use openfea_tetra::math::Point3;
use remus_operations::primitives::{make_cone, make_cylinder, make_sphere, make_torus};
use remus_topology::Topology;

#[test]
fn known_volumes_come_out_at_every_size() {
    use std::f64::consts::PI;
    let mut topo = Topology::new();
    let solids = [
        (make_sphere(&mut topo, 3.0, 32).unwrap(), 36.0 * PI, 1e-7),
        (make_cylinder(&mut topo, 3.0, 8.0).unwrap(), 72.0 * PI, 1e-7),
        (
            make_torus(&mut topo, 9.0, 2.0, 32).unwrap(),
            72.0 * PI * PI,
            1e-7,
        ),
        (
            make_cone(&mut topo, 4.0, 0.0, 3.0).unwrap(),
            16.0 * PI,
            2e-4,
        ),
    ];
    for (solid, exact, within) in solids {
        let part = RemusSolid::new(&topo, solid).unwrap();
        for size in [1.0, 5.0, 40.0] {
            let found = volume(&seed_solid(&Prepared::new(&part).unwrap(), size).unwrap()).unwrap();
            assert!(
                (found / exact - 1.0).abs() < within,
                "{size}: {found} {exact}"
            );
        }
    }
}

#[test]
fn a_volume_that_does_not_settle_is_refused() {
    let mut topo = Topology::new();
    let ball = make_sphere(&mut topo, 3.0, 32).unwrap();
    let part = RemusSolid::new(&topo, ball).unwrap();
    // An octahedron, far too coarse for a ball.
    let mut seed = seed_solid(&Prepared::new(&part).unwrap(), 5.0).unwrap();
    seed.positions = [[3.0, 0.0, 0.0], [0.0, 3.0, 0.0], [0.0, 0.0, 3.0]]
        .iter()
        .flat_map(|p| [Point3(*p), Point3(p.map(|c: f64| -c))])
        .collect();
    seed.chains.clear();
    seed.triangles = vec![
        [0, 2, 4],
        [2, 1, 4],
        [1, 3, 4],
        [3, 0, 4],
        [2, 0, 5],
        [1, 2, 5],
        [3, 1, 5],
        [0, 3, 5],
    ];
    seed.tags = vec![0; 8];
    assert!(matches!(
        volume(&seed),
        Err(MeshError::UnsureVolume { coarse, fine }) if coarse < fine
    ));
    // Turned inside out it is refused as well, however fine it is.
    let mut seed = seed_solid(&Prepared::new(&part).unwrap(), 5.0).unwrap();
    for t in &mut seed.triangles {
        t.swap(1, 2);
    }
    assert!(volume(&seed).is_err());
}
