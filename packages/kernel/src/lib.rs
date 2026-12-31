//! OpenFEA numerical kernel: assembly, sparse direct factorization and
//! eigensolution for solid finite elements, compiled to WebAssembly.
//!
//! Everything is deterministic: for given input the result has the same bits on
//! every machine and for every thread count.

// Index loops mirror the matrix notation, and `!(x > 0)` deliberately catches NaN.
#![allow(clippy::needless_range_loop, clippy::neg_cmp_op_on_partial_ord)]
// The C interface is private to the TypeScript bindings, which own its rules.
#![allow(clippy::missing_safety_doc)]
// Unstable features are safe to use here: `scripts/build-wasm.mjs` allows them
// and `rust-toolchain.toml` pins the compiler.
#![cfg_attr(target_arch = "wasm32", feature(alloc_error_hook))]
#![cfg_attr(
    all(target_arch = "wasm32", target_feature = "atomics"),
    feature(stdarch_wasm_atomic_wait)
)]
pub mod assembly;
pub mod blocks;
pub mod dense;
pub mod eigen;
pub mod elements;
pub mod factor;
pub mod fault;
pub mod ffi;
pub mod graph;
pub mod host;
pub mod meshgen;
pub mod multigrid;
pub mod ordering;
pub mod pattern;
pub mod plasticity;
pub mod pool;
pub mod refine;
pub mod simd;
pub mod symbolic;
