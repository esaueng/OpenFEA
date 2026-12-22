# Solve ladder: how large a model the browser can solve

The solve ladder runs the CPU solver on generated test parts from about 30,000 to 500,000 degrees of freedom (DOF, three per mesh node). It records memory, accuracy and time, and it is the evidence for the size limits in `packages/solver-cpu/src/limits.ts`.

## State of the numbers

- **Kernel memory, factor sizes, residuals and reactions** are final. They do not depend on what else the machine does, and the displacements and reactions from Chromium equal those from Node bit for bit.
- **JavaScript and process memory** vary a little between runs with garbage collection. The JavaScript figures are samples, so they can miss a short peak.
- **Times are provisional.** They were taken in Node on 2026-12-22 on a machine shared with other work (4 virtual cores, Intel Xeon at 2.3 GHz, 16 GB). Expect a quiet machine to be faster.
- **Chromium has run all 42 cases** with this solver, and every one passed its gates ([below](#in-chromium)). WebKit and Firefox have not run at all.

To replace the provisional times, run this on a quiet machine:

```sh
pnpm verify:solve-ladder --build --engines=chromium
```

## Results

Static solves with three threads. *Factor* is the size of the factorized stiffness matrix. *Kernel* is all WebAssembly memory, *JavaScript* is what the worker holds next to it, *process* is the peak of the whole Node process.

| Part and element | DOF | Solver | Factor GB | Operations (10⁹) | Kernel GB | JavaScript GB | Process GB | Residual | Reaction error | Seconds, provisional |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Block Tet4 | 74,589 | direct | 0.44 | 82 | 0.48 | 0.30 | 0.93 | 2e-12 | 8e-13 | 21 |
| Block Tet10 | 74,589 | direct | 0.49 | 104 | 0.59 | 0.21 | 0.92 | 3e-12 | 3e-13 | 21 |
| Bracket Tet4 | 74,865 | direct | 0.24 | 18 | 0.29 | 0.29 | 0.70 | 7e-11 | 4e-10 | 10 |
| Bracket Tet10 | 74,865 | direct | 0.25 | 20 | 0.34 | 0.19 | 0.68 | 1e-10 | 1e-12 | 8 |
| Slender Tet4 | 74,880 | direct | 0.17 | 7 | 0.22 | 0.28 | 0.63 | 3e-8 | 4e-8 | 7 |
| Slender Tet10 | 74,601 | direct | 0.21 | 10 | 0.30 | 0.20 | 0.64 | 5e-8 | 2e-8 | 6 |
| Block Tet4 | 148,857 | direct | 1.18 | 366 | 1.28 | 0.59 | 2.00 | 2e-12 | 2e-12 | 82 |
| Block Tet10 | 148,857 | direct | 1.31 | 438 | 1.48 | 0.34 | 2.02 | 5e-12 | 4e-14 | 81 |
| Bracket Tet4 | 146,718 | direct | 0.63 | 80 | 0.73 | 0.56 | 1.44 | 6e-11 | 2e-10 | 32 |
| Bracket Tet10 | 148,473 | direct | 0.70 | 91 | 0.87 | 0.40 | 1.37 | 1e-10 | 2e-11 | 23 |
| Slender Tet4 | 150,000 | direct | 0.45 | 26 | 0.53 | 0.54 | 1.25 | 3e-8 | 9e-8 | 10 |
| Slender Tet10 | 149,919 | direct | 0.55 | 39 | 0.73 | 0.33 | 1.25 | 7e-8 | 2e-8 | 11 |
| Block Tet4 | 299,811 | direct | 3.11 | 1,482 | 3.29 | 1.20 | 4.69 | 3e-12 | 2e-12 | 76 |
| Block Tet10 | 299,811 | direct | 3.40 | 1,691 | 3.74 | 0.82 | 4.69 | 7e-12 | 8e-13 | 90 |
| Bracket Tet4 | 299,145 | direct | 1.70 | 332 | 1.87 | 1.15 | 3.21 | 8e-11 | 4e-10 | 43 |
| Bracket Tet10 | 295,911 | direct | 1.82 | 360 | 2.14 | 0.68 | 3.03 | 2e-10 | 3e-11 | 62 |
| Slender Tet4 | 299,637 | direct | 1.24 | 120 | 1.43 | 1.08 | 2.68 | 4e-8 | 2e-7 | 35 |
| Slender Tet10 | 299,637 | direct | 1.34 | 132 | 1.68 | 0.78 | 2.62 | 9e-8 | 5e-9 | 23 |
| Block Tet4 | 499,488 | iterative, 560 steps | needs 6.7 in all | – | 0.35 | 1.91 | 2.43 | 7e-11 | 7e-12 | 144 |
| Block Tet10 | 493,683 | iterative, 716 steps | needs 7.5 in all | – | 0.69 | 1.17 | 2.11 | 7e-11 | 2e-12 | 289 |
| Bracket Tet4 | 495,378 | direct | 3.48 | 950 | 3.75 | 0.84 | 5.83 | 1e-10 | 5e-10 | 89 |
| Bracket Tet10 | 499,317 | iterative, 1,203 steps | needs 4.4 in all | – | 0.65 | 1.30 | 2.07 | 2e-10 | 9e-11 | 504 |
| Slender Tet4 | 499,500 | direct | 2.45 | 313 | 2.73 | 1.90 | 4.78 | 5e-8 | 3e-7 | 72 |
| Slender Tet10 | 498,825 | direct | 2.68 | 352 | 3.24 | 1.32 | 4.68 | 1e-7 | 4e-8 | 79 |

*Residual* is ‖Ku − f‖/‖f‖ over the free DOF. *Reaction error* is the difference between load and reaction, relative to the load. On the slender bar both stop near 1e-7, the rounding floor of its matrix; the backward error, which measures what a solver can control, is below 1e-15 in every direct solve. The tip of the slender Tet10 bar moves 12.486 mm at 500k, against 12.504 mm from Timoshenko beam theory.

Modal analysis needs the same factor and the vectors of the eigenvalue solver. These three were measured once in Node and are not cases of the ladder:

| Three modes | DOF | Kernel GB | Process GB | Frequencies, Hz |
|---|---:|---:|---:|---|
| Slender Tet10 | 299,637 | 1.84 | 3.04 | 16.319, 16.319, 102.08 |
| Slender Tet10 | 498,825 | 3.51 | 5.01 | 16.318, 16.318, 102.07 |
| Block Tet10 | 299,811 | 3.94 | 4.92 | 1767.1, 1767.2, 3619.3 |

A thermal study has one unknown per node, so its factor is about a ninth of the size. Blocks just below the thermal limit of 166,666 nodes needed 0.5 GB (Tet4, 166,496 nodes) and 0.9 GB (Tet10, 164,561 nodes) in the kernel.

**One thread or several.** Browsers without shared memory use the single-threaded kernel. Ten Tet10 cases, from 75k up to the block and the bracket at 300k and the slender bar at 500k, gave the same bits in displacement, reaction and residual with it, and the kernel memory differed by 1% or less. The Tet4 cases have only run with three threads.

### In Chromium

All 42 cases ran in Chromium 159 on 2026-12-22 with three threads. Every case passed its gates and gave the same displacement, reaction or frequencies as Node, bit for bit. *Process* is the largest single browser process, the one that runs the page and the solver. *Seconds* is the whole solver call, from normalization to recovered stresses; tests ran on the same machine, so read it as an upper bound. Raw results: [`solve-ladder/2026-12-22-chromium.json`](solve-ladder/2026-12-22-chromium.json).

| Case | DOF | Solver | Kernel GB | JavaScript GB | Process GB | Seconds, provisional |
|---|---:|---|---:|---:|---:|---:|
| `block-tet4-30k-static` | 29,478 | direct | 0.14 | 0.09 | 0.83 | 1.7 |
| `block-tet4-30k-modal` | 29,478 | direct | 0.16 | 0.10 | 0.88 | 2.8 |
| `block-tet4-30k-dynamic` | 29,478 | direct | 0.14 | 0.12 | 0.87 | 5.4 |
| `block-tet10-30k-static` | 28,611 | direct | 0.16 | 0.07 | 0.74 | 1.7 |
| `block-tet10-30k-modal` | 28,611 | direct | 0.18 | 0.09 | 0.81 | 2.6 |
| `block-tet10-30k-dynamic` | 28,611 | direct | 0.16 | 0.11 | 0.78 | 5.3 |
| `bracket-tet4-30k-static` | 29,325 | direct | 0.08 | 0.07 | 0.70 | 1.1 |
| `bracket-tet4-30k-modal` | 29,325 | direct | 0.09 | 0.10 | 0.73 | 1.2 |
| `bracket-tet4-30k-dynamic` | 29,325 | direct | 0.08 | 0.15 | 0.77 | 4.2 |
| `bracket-tet10-30k-static` | 29,325 | direct | 0.10 | 0.06 | 0.58 | 1.0 |
| `bracket-tet10-30k-modal` | 29,325 | direct | 0.11 | 0.08 | 0.62 | 2.2 |
| `bracket-tet10-30k-dynamic` | 29,325 | direct | 0.10 | 0.11 | 0.66 | 3.9 |
| `slender-tet4-30k-static` | 29,916 | direct | 0.07 | 0.08 | 0.64 | 1.2 |
| `slender-tet4-30k-modal` | 29,916 | direct | 0.08 | 0.08 | 0.66 | 1.1 |
| `slender-tet4-30k-dynamic` | 29,916 | direct | 0.07 | 0.12 | 0.79 | 3.0 |
| `slender-tet10-30k-static` | 29,841 | direct | 0.10 | 0.06 | 0.58 | 1.0 |
| `slender-tet10-30k-modal` | 29,841 | direct | 0.11 | 0.07 | 0.64 | 1.3 |
| `slender-tet10-30k-dynamic` | 29,841 | direct | 0.10 | 0.10 | 0.68 | 4.1 |
| `block-tet4-75k-static` | 74,589 | direct | 0.48 | 0.20 | 1.71 | 5.1 |
| `block-tet10-75k-static` | 74,589 | direct | 0.59 | 0.19 | 1.78 | 5.1 |
| `bracket-tet4-75k-static` | 74,865 | direct | 0.29 | 0.19 | 1.32 | 3.4 |
| `bracket-tet10-75k-static` | 74,865 | direct | 0.34 | 0.17 | 1.36 | 3.0 |
| `slender-tet4-75k-static` | 74,880 | direct | 0.22 | 0.19 | 1.13 | 2.9 |
| `slender-tet10-75k-static` | 74,601 | direct | 0.30 | 0.16 | 1.27 | 2.8 |
| `block-tet4-150k-static` | 148,857 | direct | 1.28 | 0.43 | 2.35 | 16.5 |
| `block-tet10-150k-static` | 148,857 | direct | 1.48 | 0.37 | 2.70 | 16.0 |
| `bracket-tet4-150k-static` | 146,718 | direct | 0.73 | 0.40 | 1.70 | 8.9 |
| `bracket-tet10-150k-static` | 148,473 | direct | 0.87 | 0.35 | 2.00 | 7.1 |
| `slender-tet4-150k-static` | 150,000 | direct | 0.53 | 0.38 | 1.60 | 6.2 |
| `slender-tet10-150k-static` | 149,919 | direct | 0.73 | 0.36 | 1.88 | 5.7 |
| `block-tet4-300k-static` | 299,811 | direct | 3.29 | 0.88 | 4.67 | 49.9 |
| `block-tet10-300k-static` | 299,811 | direct | 3.74 | 0.70 | 4.80 | 62.7 |
| `bracket-tet4-300k-static` | 299,145 | direct | 1.87 | 0.68 | 3.15 | 23.4 |
| `bracket-tet10-300k-static` | 295,911 | direct | 2.14 | 0.66 | 3.17 | 19.6 |
| `slender-tet4-300k-static` | 299,637 | direct | 1.43 | 0.79 | 2.73 | 16.1 |
| `slender-tet10-300k-static` | 299,637 | direct | 1.68 | 0.67 | 2.72 | 15.5 |
| `block-tet4-500k-static` | 499,488 | iterative, 560 steps | 0.35 | 1.41 | 2.08 | 137 |
| `block-tet10-500k-static` | 493,683 | iterative, 716 steps | 0.69 | 1.19 | 3.74 | 340 |
| `bracket-tet4-500k-static` | 495,378 | direct | 3.75 | 1.35 | 5.47 | 49.0 |
| `bracket-tet10-500k-static` | 499,317 | iterative, 1,203 steps | 0.65 | 1.16 | 3.55 | 517 |
| `slender-tet4-500k-static` | 499,500 | direct | 2.73 | 1.36 | 4.44 | 40.2 |
| `slender-tet10-500k-static` | 498,825 | direct | 3.24 | 1.17 | 4.72 | 39.0 |

## The limits that follow

**Memory of the factorization.** WebAssembly addresses 4 GiB (4.3 GB). The kernel knows the size of the factor once it has analyzed the matrix, before it computes anything. The solver adds the matrix copy (12 bytes per entry), 256 bytes per unknown of working arrays and the eigenvectors, and compares the sum with what the kernel may use. The sum was 1% to 4% above the measured memory in every case from 300k up. The kernel may use 4 GiB, or half the memory the browser reports for the device if that is less. What happens to a model that does not fit is described in [Architecture](../core/ARCHITECTURE.md#resource-boundaries-and-limitations).

**Number of unknowns.** The ceiling of 500,000 DOF protects the memory outside the kernel, which the solver cannot predict as well: 1.3 GB with Tet10 and 1.9 GB with Tet4 elements at that size. A study with a stored mesh of that size, solved the way the app does it and checked against the result schema, peaked at 5.0 GB for the whole process with either element. The 50:1 bar, the cheapest shape tested, would reach 4 GiB near 610,000 DOF with Tet10 elements, so a higher ceiling would gain little.

**What this does not cover.** A browser can refuse memory it has promised, and the solver then says so. The operating system can also close a tab that uses too much. No code can report that, and it is most likely with 8 GB of memory or less and Ultra meshes of compact parts.

## Predicting the cost from the shape

The mesh presets and the time estimate need the cost before there is a matrix. `estimateFactorCost` takes it from the number of unknowns N and one number for the shape, s = volume / (surface × bounding-box diagonal). It is 0.096 for a cube and smaller for anything longer, thinner or more hollow.

- Factor memory: 381 · N^(4/3) · s^0.353 bytes
- Operations: 148 · N² · s^0.885

| Compared with | Memory, estimate / actual | Operations, estimate / actual |
|---|---|---|
| 11 generated shapes, 30,000 to 600,000 DOF (the fit) | 0.83 to 1.33 | 0.47 to 1.54 |
| 9 STEP parts, Fine and Ultra meshes from Gmsh (not in the fit) | 0.97 to 1.44 | 0.97 to 1.78 |

The presets plan with 80% of the memory. With 4.3 GB that allows a cube 280,000 DOF, an L-bracket 376,000, a thin tray 460,000 and a 50:1 bar the full 500,000. Fine uses up to 30% of the allowance and Ultra up to 80%. Meshed at Ultra, the nine STEP parts came to 198,000 to 396,000 DOF and needed 1.9 to 2.3 GB.

## What is measured

- **Parts** come from `apps/openfea-web/src/workers/solveLadderFixtures.ts`. They are generated from a few integers, so no meshes are committed, and each has a fingerprint, so a reference value only applies to the same mesh. Units are mm-N-s-MPa, the material is steel, one end is fixed and the other carries a shear load.
  - *Block*, 200 × 100 × 100 mm, 10 kN: large cross-sections, the most expensive to factor.
  - *Bracket*, an L with legs of 120 mm, 12 mm thick and 60 mm wide, 500 N.
  - *Slender*, 1000 × 20 × 20 mm, 100 N: cheap to factor, and the worst conditioned.
- **Cases**: static at every size, modal (3 modes) and transient (20 steps) at 30k.
- **Solver path**: `solveLadderRun.ts` calls the production solver with the production limits, in a worker with one thread per core less one for the page. STEP import and meshing are not included.
- **Gates**, applied by `scripts/verify-solve-ladder.mjs`:
  - load and reaction agree within 1e-6, and the residual is at most 1e-6;
  - the browser agrees with Node within 1e-6 (`solve-ladder/reference-node.json`);
  - the slender Tet10 tip is within 1% of beam theory. Tet4 is too stiff in bending: 14% at 30k, 8% at 75k, 2% at 500k;
  - JavaScript memory stays under 2.5 GB and the largest process under 7 GB.
- **Memory methods**: *kernel* is the size of the WebAssembly memory, which never shrinks. In Chromium the worker's memory comes from `Runtime.getHeapUsage`, polled during the solve, and the process peak is the highest Linux `VmHWM` of any one process of a browser started for that case alone, read twice a second. Runs before December 2026 read it once at the end, which can miss the peak, so the process memory in their raw results may be too low.

## Running it

```sh
pnpm verify:solve-ladder --build --engines=chromium      # everything
pnpm verify:solve-ladder --rungs=30k,75k                 # some sizes, with the last build
pnpm verify:solve-ladder --cases=block-tet10-300k-static
pnpm exec tsx scripts/solve-ladder-node.ts               # the Node reference, after `pnpm build:core`
```

Run the Node reference again only when the solver or the parts change. It takes `--cases`, `--rungs` and `--threads`, and each case runs in its own process. The largest cases need 6 GB of free memory.

`CHROME_BIN` overrides browser discovery, and `PORT` and `CDP_PORT` the ports. For WebKit, set `PLAYWRIGHT_WEBKIT_DIR` to a scratch directory that has `playwright-webkit` and its browser. Results go to `docs/validation/solve-ladder/<date>-<engine>.json` (`LADDER_OUT`), a table is printed, and the script fails when a case misses a gate.

It is manual and not part of CI: the large cases need more memory than a CI runner should spend, and times on shared runners vary too much to gate on.

## What the times show

- **Slender parts are the fast ones.** Where both were solved directly, the 50:1 bar took 0.25 to 0.7 times as long as the block of the same size, because a long thin part fills in less when it is factorized. With the iterative solver it took 9 to 37 times as long.
- **Extra work is cheap once the matrix is factorized.** Measured in Node on `block-tet10-30k`, one run each, on the same busy machine:

  | Study | Time |
  |---|---|
  | Modal, 3 / 10 / 30 modes | 6.1 / 7.2 / 13.2 s |
  | Dynamic, 20 / 100 / 200 steps, 5 stored frames | 9.6 / 14.8 / 24.2 s |
  | Dynamic, 200 steps, 5 / 50 / 200 stored frames | 20.6 / 32.2 / 84.9 s |

## Before the kernel

Until December 2026 the solver was iterative (conjugate gradients). The number of iterations grew with slenderness, which is why the product stopped at 150,000 DOF whatever the shape. Chromium 141 on a quiet 4-core Xeon needed, for the static solve at 150k:

| Part | Tet4 | Tet10 |
|---|---:|---:|
| Block | 18.5 s, 369 iterations | 59 s, 479 iterations |
| Slender | 295 s, 6,240 iterations | 1,325 s, 11,221 iterations |

Three findings from then still matter:

- **Results do not depend on the engine.** Chromium matched Node exactly in static and transient cases, and within 4e-11 in frequencies.
- **Conjugate gradients stop short of their tolerance on slender parts.** They reported a residual of 1e-10 while the true one was between 1.9e-7 and 1.1e-6. The solver has recomputed the true residual since then, restarts from it a few times, and says when the tolerance was not reached. This applies today when the iterative solver takes over.
- **The lowest pair of modes of a slender part was once lost** to rounding in the inner solves. Vectors now stop at their own rounding floor, and a mode accepted there is marked in `precisionLimitedModes`.

Raw results: [2026-10-21](solve-ladder/2026-10-21-chromium.json) and, after the fixes, [2026-11-13](solve-ladder/2026-11-13-chromium.json).
