# Solve ladder: how large a model the browser can solve

The solve ladder runs the CPU solver on generated test parts from about 30,000 to 1,000,000 degrees of freedom (DOF, three per mesh node). It records memory, accuracy and time, and it is the evidence for the size limits in `packages/solver-cpu/src/limits.ts`.

## State of the numbers

- **Kernel memory, iterations, residuals and reactions** are final. They do not depend on what else the machine does, and the displacements and reactions from Chromium equal those from Node bit for bit.
- **JavaScript and process memory** vary a little between runs with garbage collection. The JavaScript figures are samples, so they can miss a short peak.
- **Times** come from an Apple M5 Pro with 48 GB, taken on 2026-12-31 while other work ran on it. Read them as an upper bound for that machine. An ordinary laptop is slower.
- **Chromium has run all 54 cases** with this solver, and every one passed its gates ([below](#in-chromium)). WebKit and Firefox have not run at all.

## Results

Static solves in Node with three threads. From 30,000 unknowns they use [multigrid](../architecture/numerical-kernel.md#multigrid-for-large-models). *Kernel* is all WebAssembly memory, *JavaScript* is what the worker holds next to it, *process* is the peak of the whole Node process. *Solve* is the time in the kernel, *whole study* goes from normalization to recovered stresses.

| Part and element | DOF | Iterations | Kernel GB | JavaScript GB | Process GB | Residual | Reaction error | Solve, s | Whole study, s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Block Tet4 | 74,589 | 19 | 0.13 | 0.31 | 0.67 | 2e-11 | 1e-12 | 0.2 | 1.1 |
| Block Tet10 | 74,589 | 17 | 0.14 | 0.21 | 0.58 | 9e-11 | 3e-12 | 0.2 | 0.8 |
| Bracket Tet4 | 74,865 | 20 | 0.12 | 0.29 | 0.65 | 1e-10 | 4e-10 | 0.2 | 1.0 |
| Bracket Tet10 | 74,865 | 20 | 0.13 | 0.22 | 0.56 | 1e-10 | 5e-12 | 0.2 | 0.7 |
| Slender Tet4 | 74,880 | 23 | 0.13 | 0.28 | 0.64 | 4e-8 | 4e-8 | 0.2 | 1.0 |
| Slender Tet10 | 74,601 | 23 | 0.13 | 0.21 | 0.57 | 8e-8 | 3e-8 | 0.2 | 0.7 |
| Block Tet4 | 148,857 | 18 | 0.25 | 0.61 | 1.12 | 9e-11 | 4e-12 | 0.4 | 2.3 |
| Block Tet10 | 148,857 | 17 | 0.27 | 0.39 | 0.92 | 1e-10 | 2e-12 | 0.4 | 1.4 |
| Bracket Tet4 | 146,718 | 19 | 0.24 | 0.56 | 1.03 | 1e-10 | 2e-10 | 0.3 | 2.0 |
| Bracket Tet10 | 148,473 | 18 | 0.26 | 0.33 | 0.88 | 2e-10 | 1e-12 | 0.4 | 1.3 |
| Slender Tet4 | 150,000 | 20 | 0.26 | 0.56 | 1.04 | 6e-8 | 9e-8 | 0.4 | 2.0 |
| Slender Tet10 | 149,919 | 21 | 0.26 | 0.34 | 0.90 | 1e-7 | 5e-8 | 0.4 | 1.4 |
| Block Tet4 | 299,811 | 19 | 0.50 | 1.24 | 2.03 | 7e-11 | 3e-12 | 0.7 | 4.4 |
| Block Tet10 | 299,811 | 18 | 0.55 | 0.83 | 1.60 | 5e-11 | 7e-13 | 0.7 | 2.6 |
| Bracket Tet4 | 299,145 | 19 | 0.48 | 1.18 | 1.94 | 2e-10 | 4e-10 | 0.7 | 4.1 |
| Bracket Tet10 | 295,911 | 20 | 0.52 | 0.81 | 1.52 | 3e-10 | 3e-11 | 0.6 | 2.5 |
| Slender Tet4 | 299,637 | 20 | 0.48 | 1.12 | 1.83 | 9e-8 | 2e-7 | 0.6 | 3.9 |
| Slender Tet10 | 299,637 | 22 | 0.52 | 0.74 | 1.52 | 1e-7 | 5e-8 | 0.7 | 2.6 |
| Block Tet4 | 499,488 | 19 | 0.84 | 1.02 | 2.93 | 6e-11 | 5e-12 | 1.1 | 7.3 |
| Block Tet10 | 493,683 | 18 | 0.92 | 1.22 | 2.47 | 7e-11 | 2e-12 | 1.2 | 4.4 |
| Bracket Tet4 | 495,378 | 17 | 0.82 | 1.95 | 3.01 | 3e-10 | 5e-10 | 1.1 | 7.2 |
| Bracket Tet10 | 499,317 | 20 | 0.89 | 1.19 | 2.40 | 4e-10 | 7e-11 | 1.2 | 4.4 |
| Slender Tet4 | 499,500 | 22 | 0.81 | 1.96 | 2.95 | 1e-7 | 3e-7 | 1.1 | 7.4 |
| Slender Tet10 | 498,825 | 23 | 0.89 | 1.19 | 2.44 | 2e-7 | 3e-8 | 1.2 | 4.4 |
| Block Tet4 | 750,000 | 19 | 1.24 | 1.85 | 4.40 | 8e-11 | 8e-13 | 1.9 | 10.6 |
| Block Tet10 | 741,909 | 18 | 1.34 | 2.02 | 3.53 | 7e-11 | 2e-12 | 2.1 | 6.9 |
| Bracket Tet4 | 741,888 | 22 | 1.33 | 3.01 | 4.51 | 3e-10 | 5e-10 | 1.9 | 10.5 |
| Bracket Tet10 | 744,705 | 20 | 1.30 | 1.64 | 3.31 | 5e-10 | 1e-11 | 2.0 | 6.6 |
| Slender Tet4 | 749,955 | 25 | 1.36 | 3.00 | 4.54 | 2e-7 | 2e-7 | 2.1 | 10.7 |
| Slender Tet10 | 749,955 | 22 | 1.30 | 1.82 | 3.37 | 2e-7 | 4e-8 | 2.1 | 6.7 |
| Block Tet4 | 998,250 | 20 | 1.69 | 2.33 | 5.66 | 8e-11 | 1e-11 | 2.5 | 14.6 |
| Block Tet10 | 989,175 | 18 | 1.83 | 2.74 | 4.69 | 9e-11 | 1e-12 | 2.7 | 9.0 |
| Bracket Tet4 | 994,560 | 21 | 1.66 | 1.69 | 5.66 | 4e-10 | 4e-10 | 2.6 | 14.4 |
| Bracket Tet10 | 980,595 | 19 | 1.76 | 2.67 | 4.50 | 5e-10 | 2e-11 | 2.7 | 8.8 |
| Slender Tet4 | 999,609 | 24 | 1.80 | 1.68 | 5.69 | 2e-7 | 7e-8 | 2.6 | 14.5 |
| Slender Tet10 | 999,609 | 21 | 1.79 | 2.73 | 4.65 | 2e-7 | 2e-7 | 2.9 | 9.1 |

*Residual* is ‖Ku − f‖/‖f‖ over the free DOF. *Reaction error* is the difference between load and reaction, relative to the load. On the slender bar both stop near 1e-7, the rounding floor of its matrix; the backward error, which measures what a solver can control, is at most 3e-15 in every case. Displacements and reactions agree with those of the factorization within 4e-8 on the slender bar and 1e-10 elsewhere. The tip of the slender Tet10 bar moves 12.486 mm at 500k and at 1,000k, against 12.504 mm from Timoshenko beam theory.

**One thread or several.** Browsers without shared memory use the single-threaded kernel. The result does not depend on the number of threads: the runs above had three, those in Chromium eight, and `packages/kernel/tests/threads.rs` compares one with four.

### In Chromium

All 54 cases ran in Chromium 159 on the same machine with eight threads. Every case passed its gates and gave the same displacement, reaction or frequencies as Node, bit for bit. *Process* is the largest single browser process, the one that runs the page and the solver. Raw results: [`solve-ladder/2026-12-31-chromium.json`](solve-ladder/2026-12-31-chromium.json) and, from 750k, [`solve-ladder/2026-12-31-chromium-large.json`](solve-ladder/2026-12-31-chromium-large.json).

| Case | DOF | Solver | Kernel GB | JavaScript GB | Process GB | Seconds |
|---|---:|---|---:|---:|---:|---:|
| `block-tet4-30k-static` | 29,478 | direct | 0.15 | 0.07 | 0.59 | 0.7 |
| `block-tet4-30k-modal` | 29,478 | direct | 0.17 | 0.08 | 0.63 | 0.9 |
| `block-tet4-30k-dynamic` | 29,478 | direct | 0.15 | 0.13 | 0.71 | 1.7 |
| `block-tet10-30k-static` | 28,611 | direct | 0.17 | 0.06 | 0.56 | 0.7 |
| `block-tet10-30k-modal` | 28,611 | direct | 0.18 | 0.09 | 0.57 | 0.9 |
| `block-tet10-30k-dynamic` | 28,611 | direct | 0.17 | 0.10 | 0.61 | 1.7 |
| `bracket-tet4-30k-static` | 29,325 | direct | 0.09 | 0.07 | 0.58 | 0.5 |
| `bracket-tet4-30k-modal` | 29,325 | direct | 0.10 | 0.08 | 0.58 | 0.5 |
| `bracket-tet4-30k-dynamic` | 29,325 | direct | 0.09 | 0.12 | 0.62 | 1.2 |
| `bracket-tet10-30k-static` | 29,325 | direct | 0.10 | 0.05 | 0.47 | 0.5 |
| `bracket-tet10-30k-modal` | 29,325 | direct | 0.12 | 0.06 | 0.48 | 0.6 |
| `bracket-tet10-30k-dynamic` | 29,325 | direct | 0.10 | 0.10 | 0.54 | 1.2 |
| `slender-tet4-30k-static` | 29,916 | direct | 0.07 | 0.06 | 0.55 | 0.5 |
| `slender-tet4-30k-modal` | 29,916 | direct | 0.09 | 0.06 | 0.56 | 0.5 |
| `slender-tet4-30k-dynamic` | 29,916 | direct | 0.07 | 0.10 | 0.61 | 1.2 |
| `slender-tet10-30k-static` | 29,841 | direct | 0.11 | 0.06 | 0.46 | 0.5 |
| `slender-tet10-30k-modal` | 29,841 | direct | 0.12 | 0.06 | 0.48 | 0.6 |
| `slender-tet10-30k-dynamic` | 29,841 | direct | 0.11 | 0.10 | 0.55 | 1.2 |
| `block-tet4-75k-static` | 74,589 | multigrid | 0.13 | 0.21 | 0.75 | 1.0 |
| `block-tet10-75k-static` | 74,589 | multigrid | 0.14 | 0.19 | 0.69 | 0.7 |
| `bracket-tet4-75k-static` | 74,865 | multigrid | 0.12 | 0.17 | 0.73 | 0.9 |
| `bracket-tet10-75k-static` | 74,865 | multigrid | 0.13 | 0.17 | 0.66 | 0.7 |
| `slender-tet4-75k-static` | 74,880 | multigrid | 0.13 | 0.17 | 0.74 | 0.9 |
| `slender-tet10-75k-static` | 74,601 | multigrid | 0.13 | 0.16 | 0.67 | 0.7 |
| `block-tet4-150k-static` | 148,857 | multigrid | 0.25 | 0.42 | 1.09 | 2.1 |
| `block-tet10-150k-static` | 148,857 | multigrid | 0.27 | 0.37 | 1.06 | 1.4 |
| `bracket-tet4-150k-static` | 146,718 | multigrid | 0.24 | 0.38 | 1.05 | 1.9 |
| `bracket-tet10-150k-static` | 148,473 | multigrid | 0.26 | 0.33 | 0.99 | 1.3 |
| `slender-tet4-150k-static` | 150,000 | multigrid | 0.26 | 0.38 | 1.06 | 1.9 |
| `slender-tet10-150k-static` | 149,919 | multigrid | 0.26 | 0.37 | 1.02 | 1.3 |
| `block-tet4-300k-static` | 299,811 | multigrid | 0.50 | 0.84 | 1.80 | 4.1 |
| `block-tet10-300k-static` | 299,811 | multigrid | 0.55 | 0.68 | 1.67 | 2.8 |
| `bracket-tet4-300k-static` | 299,145 | multigrid | 0.48 | 0.83 | 1.81 | 4.0 |
| `bracket-tet10-300k-static` | 295,911 | multigrid | 0.52 | 0.66 | 1.60 | 2.6 |
| `slender-tet4-300k-static` | 299,637 | multigrid | 0.48 | 0.78 | 1.70 | 3.9 |
| `slender-tet10-300k-static` | 299,637 | multigrid | 0.52 | 0.71 | 1.63 | 2.6 |
| `block-tet4-500k-static` | 499,488 | multigrid | 0.84 | 1.35 | 2.57 | 7.2 |
| `block-tet10-500k-static` | 493,683 | multigrid | 0.92 | 1.14 | 2.52 | 4.6 |
| `bracket-tet4-500k-static` | 495,378 | multigrid | 0.82 | 1.35 | 2.72 | 6.9 |
| `bracket-tet10-500k-static` | 499,317 | multigrid | 0.89 | 1.10 | 2.48 | 4.5 |
| `slender-tet4-500k-static` | 499,500 | multigrid | 0.81 | 1.35 | 2.61 | 6.7 |
| `slender-tet10-500k-static` | 498,825 | multigrid | 0.89 | 1.13 | 2.47 | 4.4 |
| `block-tet4-750k-static` | 750,000 | multigrid | 1.24 | 2.09 | 3.77 | 11.0 |
| `block-tet10-750k-static` | 741,909 | multigrid | 1.34 | 1.80 | 3.61 | 6.8 |
| `bracket-tet4-750k-static` | 741,888 | multigrid | 1.33 | 1.85 | 3.69 | 10.3 |
| `bracket-tet10-750k-static` | 744,705 | multigrid | 1.31 | 1.76 | 3.51 | 6.6 |
| `slender-tet4-750k-static` | 749,955 | multigrid | 1.37 | 2.08 | 3.89 | 11.0 |
| `slender-tet10-750k-static` | 749,955 | multigrid | 1.31 | 1.81 | 3.56 | 6.6 |
| `block-tet4-1000k-static` | 998,250 | multigrid | 1.69 | 2.82 | 4.96 | 14.3 |
| `block-tet10-1000k-static` | 989,175 | multigrid | 1.84 | 2.44 | 4.66 | 9.0 |
| `bracket-tet4-1000k-static` | 994,560 | multigrid | 1.66 | 2.47 | 4.67 | 14.5 |
| `bracket-tet10-1000k-static` | 980,595 | multigrid | 1.76 | 2.36 | 4.48 | 8.6 |
| `slender-tet4-1000k-static` | 999,609 | multigrid | 1.80 | 2.75 | 5.02 | 13.8 |
| `slender-tet10-1000k-static` | 999,609 | multigrid | 1.80 | 2.40 | 4.61 | 8.8 |

### With a factorization

Modal, dynamic, frequency-response and nonlinear studies still factorize the matrix, and so does a static study multigrid gives up on. These are the sizes, for Tet4 and Tet10 elements. *Kernel* is again all WebAssembly memory of a static solve.

| Part | DOF | Factor GB | Operations (10⁹) | Kernel GB |
|---|---:|---:|---:|---:|
| Block | 75,000 | 0.44 / 0.49 | 82 / 104 | 0.48 / 0.59 |
| Bracket | 75,000 | 0.24 / 0.25 | 18 / 20 | 0.29 / 0.34 |
| Slender | 75,000 | 0.17 / 0.21 | 7 / 10 | 0.22 / 0.30 |
| Block | 149,000 | 1.18 / 1.31 | 366 / 438 | 1.28 / 1.48 |
| Bracket | 148,000 | 0.63 / 0.70 | 80 / 91 | 0.73 / 0.87 |
| Slender | 150,000 | 0.45 / 0.55 | 26 / 39 | 0.53 / 0.73 |
| Block | 300,000 | 3.11 / 3.40 | 1,482 / 1,691 | 3.29 / 3.74 |
| Bracket | 298,000 | 1.70 / 1.82 | 332 / 360 | 1.87 / 2.14 |
| Slender | 300,000 | 1.24 / 1.34 | 120 / 132 | 1.43 / 1.68 |
| Block | 497,000 | does not fit | – | needs 6.7 / 7.5 |
| Bracket | 497,000 | 3.48 / does not fit | 950 / – | 3.75 / needs 4.4 |
| Slender | 499,000 | 2.45 / 2.68 | 313 / 352 | 2.73 / 3.24 |

Raw results: [`solve-ladder/2026-12-22-chromium.json`](solve-ladder/2026-12-22-chromium.json), from the last version that solved static studies this way.

Modal analysis needs the same factor and the vectors of the eigenvalue solver. These three were measured once in Node and are not cases of the ladder:

| Three modes | DOF | Kernel GB | Process GB | Frequencies, Hz |
|---|---:|---:|---:|---|
| Slender Tet10 | 299,637 | 1.84 | 3.04 | 16.319, 16.319, 102.08 |
| Slender Tet10 | 498,825 | 3.51 | 5.01 | 16.318, 16.318, 102.07 |
| Block Tet10 | 299,811 | 3.94 | 4.92 | 1767.1, 1767.2, 3619.3 |

A thermal study has one unknown per node and uses multigrid too. If it has to be factorized, a block of about 166,000 nodes, half of what a thermal study may have, needs 0.5 GB (Tet4, 166,496 nodes) or 0.9 GB (Tet10, 164,561 nodes) in the kernel.

## The limits that follow

**Memory of multigrid.** The solver predicts 14 bytes per matrix entry and 1,250 bytes per unknown before it allocates anything. That is 1% to 36% above the measured memory in the cases of the table, none of which took more than 1.84 GB.

**Memory of the factorization.** WebAssembly addresses 4 GiB (4.3 GB). The kernel knows the size of the factor once it has analyzed the matrix, before it computes anything. The solver adds the matrix copy (12 bytes per entry), 256 bytes per unknown of working arrays and the eigenvectors, and compares the sum with what the kernel may use. The sum was 1% to 4% above the measured memory in every case from 300k up. The kernel may use 4 GiB, or half the memory the browser reports for the device if that is less. What happens to a model that does not fit is described in [Architecture](../core/ARCHITECTURE.md#resource-boundaries-and-limitations).

**Number of unknowns.** A ceiling protects the memory outside the kernel, which the solver cannot predict as well.

- *Studies that factorize: 500,000 DOF.* They need 1.2 GB outside the kernel with Tet10 and 2.0 GB with Tet4 elements at that size. A study with a stored mesh of that size, solved the way the app does it and checked against the result schema, peaked at 5.0 GB for the whole process with either element when static studies were still factorized. They would gain little from a higher ceiling: the 50:1 bar, the cheapest shape tested, would reach 4 GiB near 610,000 DOF with Tet10 elements.
- *Linear static and heat studies: 1,000,000 DOF.* They need up to 1.8 GB in the kernel and 3.0 GB outside it. The process stays below what a factorized study of half the size may need.
- *Linear static studies with more than 10 load cases and combinations: 500,000 DOF.* The results of one case take about 0.25 GB at 1,000,000 DOF until they are stored, and the app allows 128 of them.

These are runs of the app itself in headless Chrome, development build, on the same machine. *Time* goes from the click on **Run simulation** to the results on screen, *process* is the largest browser process. Every result was there again after a reload, and the page never stood still for longer than 0.7 s.

| Study | DOF | Time, s | Process GB |
|---|---:|---:|---:|
| Block, 1.4 mm elements, the highest of three runs | about 1,000,000 | 14.1 | 4.90 |
| The same with 5 load cases | about 1,000,000 | 40.3 | 5.67 |
| The same with 10 load cases | about 1,000,000 | 72.4 | 5.64 |
| STEP part with a bore, 0.8 mm elements, meshing included | 738,816 | 21.1 | 3.93 |
| Heat in the block, 1.4 mm elements | about 333,000 | 10.1 | 1.85 |

The page took 6.3 GB for a moment when the results of the 5 load cases were opened again. A project file with the results of several load cases of this size would be larger than the 96 MiB a file may have, so it is saved without them and says so.

**What this does not cover.** A browser can refuse memory it has promised, and the solver then says so. The operating system can also close a tab that uses too much. No code can report that, and it is most likely with 8 GB of memory or less, and either an Ultra mesh of a compact part in a study that factorizes or a typed element size near the ceiling.

## Predicting the cost from the shape

The mesh presets and the time estimate need the cost before there is a matrix. `estimateFactorCost` takes it from the number of unknowns N and one number for the shape, s = volume / (surface × bounding-box diagonal). It is 0.096 for a cube and smaller for anything longer, thinner or more hollow.

- Factor memory: 381 · N^(4/3) · s^0.353 bytes
- Operations: 148 · N² · s^0.885

| Compared with | Memory, estimate / actual | Operations, estimate / actual |
|---|---|---|
| 11 generated shapes, 30,000 to 600,000 DOF (the fit) | 0.83 to 1.33 | 0.47 to 1.54 |
| 9 STEP parts, Fine and Ultra meshes from Gmsh (not in the fit) | 0.97 to 1.44 | 0.97 to 1.78 |

The presets plan with 80% of the memory. In a study that factorizes, 4.3 GB allow a cube 280,000 DOF, an L-bracket 376,000, a thin tray 460,000 and a 50:1 bar the full 500,000. Linear static and heat studies are allowed 1,000,000 DOF whatever the shape. A linear static study whose bodies have different materials counts as one that factorizes, because multigrid gives up where a stiff body is tied to a much softer one. Fine uses up to 30% of the allowance and Ultra up to 80%, and most parts need less for the element size these presets aim at. Meshed at Ultra with the allowance of a factorization, the nine STEP parts came to 198,000 to 396,000 DOF and needed 1.9 to 2.3 GB.

A mesh of a linear static study can be too large for a factorization. If it has more nodes than a cube is allowed there, 94,000 with 4.3 GB, the app discards it when an edit calls for a factorization, for example when the material may yield, and does not hand it to a study of another type.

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
  - the slender Tet10 tip is within 1% of beam theory. Tet4 is too stiff in bending: 14% at 30k, 8% at 75k, 2% at 500k, 1.4% at 1,000k;
  - JavaScript memory stays under 3.5 GB and the largest process under 7 GB. It was 2.5 GB for JavaScript up to 500k; a model twice as large needs up to 3.0 GB, while its kernel needs less than half of the 4.3 GB that a factorization may take.
- **Memory methods**: *kernel* is the size of the WebAssembly memory, which never shrinks. In Chromium the worker's memory comes from `Runtime.getHeapUsage`, polled during the solve, and the process peak is the highest of any one process of a browser started for that case alone, read twice a second: `VmHWM` on Linux, resident memory from `ps` elsewhere. Runs before December 2026 read it once at the end, which can miss the peak, so the process memory in their raw results may be too low.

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

- **The shape no longer matters for static studies.** Block, bracket and slender bar take the same time at the same size, and the time grows in proportion to the unknowns. The solver is less than a third of the whole study from 500k on; assembly, stress recovery and the checks of the model take the rest.
- **Multigrid against the factorization**, static, Tet10, three threads, on one machine. The first solve includes the setup or the factorization; every further one only repeats the last step.

  | Part | DOF | Factorization, first / each further | Multigrid, first / each further |
  |---|---:|---:|---:|
  | Slender | 30,000 | 0.47 s / 7 ms | 0.21 s / 37 ms |
  | Slender | 75,000 | 1.03 s / 22 ms | 0.44 s / 79 ms |
  | Slender | 150,000 | 2.41 s / 54 ms | 0.87 s / 150 ms |
  | Slender | 300,000 | 5.52 s / 123 ms | 1.77 s / 336 ms |
  | Bracket | 30,000 | 0.40 s / 4 ms | 0.15 s / 27 ms |
  | Bracket | 150,000 | 3.07 s / 62 ms | 0.86 s / 125 ms |
  | Block | 30,000 | 0.62 s / 11 ms | 0.16 s / 23 ms |
  | Block | 150,000 | 8.39 s / 99 ms | 0.90 s / 128 ms |

  A factorization pays off once one matrix is solved often enough. For the slender bar, the best case of a factorization, that takes 10 solves at 30,000 DOF and 19 at 300,000, hence the limit of 10 in `prefersMultigrid`.
- **Extra work is cheap once the matrix is factorized.** Measured in Node on `block-tet10-30k` on the earlier machine, one run each, while it was busy:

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
- **Conjugate gradients without multigrid stop short of their tolerance on slender parts.** They reported a residual of 1e-10 while the true one was between 1.9e-7 and 1.1e-6. The solver has recomputed the true residual since then, restarts from it a few times, and says when the tolerance was not reached. This applies today when that solver has to take over.
- **The lowest pair of modes of a slender part was once lost** to rounding in the inner solves. Vectors now stop at their own rounding floor, and a mode accepted there is marked in `precisionLimitedModes`.

Raw results: [2026-10-21](solve-ladder/2026-10-21-chromium.json) and, after the fixes, [2026-11-13](solve-ladder/2026-11-13-chromium.json).
