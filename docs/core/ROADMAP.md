# Roadmap

Current priorities live in [plan 037](../../plans/037-professional-analysis-in-the-browser.md).
This page records the OpenFEA Core phases and where each one stands as of
2026-12-22.

The original plan made WebGPU the production solver. What ships is a sparse
direct solver written in Rust and compiled to WebAssembly, running in a browser
worker. Preconditioned conjugate gradients remain as a fallback and as an
independent check, and WebGPU as a development benchmark path.

## Completed phases

| Phase | Scope | Outcome |
| - | - | - |
| 0 | Repository foundation | Done. Now part of the OpenFEA monorepo under `packages/*`. |
| 1 | Core FEA model | Done. Solver-neutral JSON model, validation, typed-array normalization, `m-N-s-Pa` and `mm-N-s-MPa` unit systems. |
| 2 | CPU reference Tet4 solver | Done, then superseded. The dense reference grew into the production CSR solver for Tet4 and Tet10. |
| 3–5 | WebGPU infrastructure, matrix-free Tet4 operator, CG | Partial. The matrix-free Tet4 operator runs on the GPU, but CG reductions and convergence checks run on the CPU each iteration. Automatic routing is disabled (`WEBGPU_TET4_AUTOMATIC_ENABLED = false`). |
| 6 | Post-processing and visualization | Done. Stress measures, displacement, safety factor, smoothing that is display-only. |
| 7 | Product MVP workflow | Done. The OpenFEA web app. |
| 8 | Performance pass | Partial. A ~100k-DOF browser checkpoint exists, and the solve ladder measures memory and accuracy up to the 500k ceiling in Node ([solve-ladder.md](../validation/solve-ladder.md)). The Chromium run of the direct solver and any WebKit run are outstanding. |
| 9 | Solver expansion | Done on `main`. Direct solving to a guarded 500k DOF (less for compact parts), transient Newmark dynamics, modal analysis, steady-state Tet4/Tet10 conduction, tie/fuse connections and initially closed linear frictionless contact. |
| 10 | Trust and sharing | Done. In-app validation gallery with live worker reruns, offline HTML result viewer, PDF reports, selected-state CSV/VTU. |
| 11 | Nonlinear statics | Done. Contact that opens, with friction and small sliding; yielding without hardening; both on one Newton loop with load steps. |
| 12 | Direct solver and new analyses | Done. The [numerical kernel](../architecture/numerical-kernel.md), linear buckling, frequency response, thermal expansion and convection. |

## Not planned here

GPU-resident conjugate gradients were phase 11 of the original plan. The direct
solver removed the reason for them: slender parts, where conjugate gradients
need the most iterations, now take seconds. Larger models are to come from
multigrid on the CPU first (plan 037, item A10).
