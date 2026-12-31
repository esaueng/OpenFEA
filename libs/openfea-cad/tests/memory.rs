//! Memory that a call takes. In WebAssembly there is no more than 4 GB of it, and
//! without enough the call ends in a trap instead of an answer.
//!
//! The only test here, as it reads the most that its process ever had.

#![cfg(all(feature = "mesher", target_os = "linux"))]

use openfea_cad::mesh::{mesh_arena_bodies, Selection};
use openfea_mesher::{FaceSize, MeshOptions, Outcome, Unused};
use remus_io::arena_io::serialize_solids;
use remus_math::mat::Mat4;
use remus_operations::primitives::make_box;
use remus_operations::transform::transform_solid;
use remus_topology::Topology;

const BODIES: u32 = 50;

/// The most memory that this process had so far, in bytes.
fn most() -> usize {
    let status = std::fs::read_to_string("/proc/self/status").unwrap();
    let line = status.lines().find(|line| line.starts_with("VmHWM:"));
    let number = line.unwrap().split_whitespace().nth(1);
    1024 * number.unwrap().parse::<usize>().unwrap()
}

/// Each size is for one face, so it does not take its place once for each body.
#[test]
fn many_sizes_and_many_bodies_do_not_multiply() {
    let mut topology = Topology::new();
    let solids: Vec<_> = (0..BODIES)
        .map(|k| {
            let solid = make_box(&mut topology, 1.0, 1.0, 1.0).unwrap();
            let to = Mat4::translation(2.0 * f64::from(k), 0.0, 0.0);
            transform_solid(&mut topology, solid, &to).unwrap();
            solid
        })
        .collect();
    let arena = serialize_solids(&topology, &solids).unwrap();
    let mesh = |count: u32| {
        // The finest is in the middle of the list.
        let size = |k: u32| FaceSize {
            face: 7,
            size: if k == count / 2 { 0.25 } else { 0.5 },
        };
        let sizes: Vec<FaceSize> = (0..count).map(size).collect();
        let all = Selection::default();
        let made = mesh_arena_bodies(&arena, &MeshOptions::new(1.0), &sizes, &all).unwrap();
        assert_eq!(made.face_sizes.len(), sizes.len());
        for (k, (sized, _)) in made.face_sizes.iter().enumerate() {
            let is_used = matches!(sized.outcome, Outcome::Applied { .. });
            assert_eq!(is_used, k as u32 == count / 2);
            assert!(is_used || sized.outcome == Outcome::Unused(Unused::FinerRule));
        }
        most()
    };
    let (few, many) = (mesh(10), mesh(50_000));
    // Some 200 bytes for each size, and not for each size and body.
    let more = many - few;
    assert!(more < 400 * 50_000, "{more} bytes more");
}
