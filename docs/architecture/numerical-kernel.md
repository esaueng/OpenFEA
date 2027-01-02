# Decision: a custom numerical kernel in Rust, and nothing else rewritten

Date: 2026-12-22. Status: accepted and implemented for static, modal, transient and thermal analysis.

## Question

What should run the numerics if OpenFEA is to come close to paid FEA systems while everything stays in the browser? The options ranged from tuning the existing TypeScript solver to rewriting the project in another language.

## Decision

1. **Write our own kernel, limited to numerics.** `packages/kernel` is a dependency-free Rust crate compiled to WebAssembly. It holds sparse factorization, a multigrid solver, eigenvalues and element matrices.
2. **Keep TypeScript for everything else.** Model validation, boundary conditions, provenance, reports and the interface stay where they are.
3. **Keep Gmsh and OpenCASCADE** for meshing and CAD for now. On 2026-12-25 we decided to replace both with our own software, one step at a time: see [STEP reader](step-reader.md). Gmsh left the app in January 2027.
4. **Keep the TypeScript conjugate-gradient solver.** It checks the kernel independently in tests and takes over for a single static or thermal solve where neither solver of the kernel can go on.

## Why not rewrite the whole project?

The time was going into one place. A 30,000-unknown modal analysis of a slender part took 886 s, almost all of it in conjugate-gradient iterations, whose number grows with slenderness. Direct factorization does not have that weakness. Translating the interface to another language would have changed no result and no solve time.

Measured in Node on the same machine with one thread (`docs/validation/solve-ladder.md` has the method):

| 30k Tet10 case | Conjugate gradients | Kernel |
| --- | ---: | ---: |
| Slender, static | 98.9 s | 3.0 s |
| Slender, modal | 885.6 s | 3.9 s |
| Slender, transient | 857 s | 6.8 s |
| Block, static | 7.9 s | 3.9 s |
| Block, modal | 97.7 s | 12.5 s |

## Why not adopt an existing solver?

| Candidate | Reason |
| --- | --- |
| CalculiX | Its source is licensed under GPL version 2 only. Our own code is under Apache-2.0, and the two cannot be linked. When this was decided, the bundle was conveyed under GPLv3 terms because of Gmsh, which ruled it out as well. The known browser port also turns off mortar contact because its bounded version converges to wrong answers. |
| Code_Aster | Fortran and Python with MUMPS and MED/HDF5. No browser build exists. |
| MFEM, deal.II | Good libraries, but contact, plasticity, diagnostics and results would still be ours to write, behind a much larger binary. |
| OpenSees | The license requires permission for commercial products. |
| faer (Rust) | Close to what we need. Its threads do not compile for WebAssembly without a patch, and it does not factor independent subtrees in parallel. It is a good test oracle. |

CalculiX, run natively and outside the product, remains useful as a validation reference.

## Multigrid for large models

Added on 2026-12-31. The work of a factorization grows with the square of the unknowns and its memory with the power 4/3. Multigrid, as the preconditioner of conjugate gradients, needs both in proportion to the unknowns. `packages/kernel/src/multigrid.rs` has it:

- **Levels.** A Tet10 mesh goes to its corner nodes first: a mid-edge node moves with the mean of the two ends of its edge. Every further level comes from the matrix alone, by smoothed aggregation (Vaněk, Mandel and Brezina 1996). Clusters of nodes move as rigid bodies, or share one temperature. At 3,000 unknowns the factorization solves the rest.
- **Smoother.** Three steps of a fourth-kind Chebyshev polynomial in block-Jacobi ([Lottes 2022](https://arxiv.org/abs/2202.08830)). Gauss-Seidel would make the result depend on how rows are split across threads; this does not, so the rule of equal bits still holds.
- **When it stops.** At the relative residual asked for (1e-10), once the last step has changed the solution by less than 1e-8. The true residual decides, not the one that is updated along the way. Rounding keeps it above 1e-10 on slender parts, so each equation is first allowed the rounding of its own terms, 8 times the machine precision. One allowance for the whole model would let a stiff part hide an error in a soft one. The backward error then is near 3e-16, as with the direct solver.
- **Who takes it.** `prefersMultigrid`: a static or heat study from 30,000 unknowns with at most 10 right-hand sides. Everything else needs the factorization itself or solves with it hundreds of times.
- **When it gives up.** After 300 iterations, when the residual stops falling, on a pivot below 1e-12 in the coarsest level or an empty row (something is free to move), or on a matrix that is not positive definite. The direct solver then takes the matrix and starts over. The other way round, multigrid takes a matrix whose factor does not fit.

| Case | Iterations |
| --- | ---: |
| Block, bracket and slender bar of the solve ladder, 75,000 to 1,000,000 unknowns | 17 to 25 |
| Plate, 50 times as wide as thick | 44 |
| Five STEP parts, one with elements as poor as minSICN 0.05 | 18 to 75 |
| Poisson's ratio 0.49 / 0.499 | 62 / 184 |
| Steel tied to steel / to aluminium, meshes that do not match | 76 / 92 |
| Steel tied to plastic, a hundred times softer | gives up |

The last row is a real limit. A tie is a penalty of 100 times the stiffest material, so on the soft side it is 10,000 times as stiff as the elements behind it, and no coarse level follows both. Such a part still needs the memory for a factorization.

## Limits

- **The factor sets the ceiling of every study but static and heat.** WebAssembly addresses 4 GB. A block reaches that just above 300,000 unknowns, an L-bracket just below 500,000, a 50:1 bar above that ([measurements](../validation/solve-ladder.md)). A cube with a million unknowns needs an 18 GB factor.
- **No pivoting.** The factorization is safe for supported structures and for eigenvalue shifts. Lagrange-multiplier contact and mixed displacement-pressure elements need pivoting first, or a penalty or augmented form.
- **Loss of the last digits.** Slender parts leave a relative residual near 1e-7 whatever the solver. The kernel therefore accepts a solution by its backward error (1e-13), which measures what the solver can control.

## When the kernel cannot answer

A wrong answer shown as converged is the worst result a solver can give, so the kernel refuses what it cannot vouch for and says why:

| Situation | Kernel | Failure code of `solver-cpu` |
| --- | --- | --- |
| NaN or an infinite value in the matrix or in an eigenvalue problem | `KernelInputError` (`not-finite`) | `non-finite-values` |
| NaN or an infinite value in a load | Both error measures are NaN, never 0 | `non-finite-values`, checked before the supports are taken out of the equations: a force on a support is not in them and would only spoil the reaction |
| An eigenvalue that rounding made of a zero | Residual infinite, so not converged | Not reported as a mode |
| An array of the wrong length, a column out of range, rows out of order, or two nodes coupled in one direction only | `KernelInputError` (`malformed`) | `kernel-fault` |
| Memory ran out | `KernelMemoryError`, or `KernelTrapError` where the compiled code cannot report it | `out-of-memory` |
| A panic, or an access outside the memory | `KernelFaultError` with the panic's text and place in the sources | `kernel-fault` |
| The caller asked to stop | `KernelStoppedError` | `cancelled` |

- **Telling a fault from a lack of memory.** Both end in the same WebAssembly trap. A panic hook and an allocation hook therefore write the first cause into fixed memory, which the bindings read after the trap. A trap without a recorded cause counts as a fault. After either the instance is unusable, and the next solve gets a new one.
- **Falling back.** After a fault `auto` goes on with the other solver of the kernel, and with plain conjugate gradients if that fails too and there is one right-hand side. The diagnostics then give `kernel-fault` as the reason, with the panic's text in `fallbackDetail`, and not a lack of memory.
- **Checking the pattern.** The factorization reads one triangle and orders whole nodes, so what has to be symmetric is which nodes are coupled. The check runs once per analysis, in time proportional to the entries: 4% of the CPU time of an analysis with 26,000 unknowns, and too little to measure with 202,000. A pair with some of its nine entries missing is fine.
- **Entries that cancel.** Assembly drops sums that are exactly zero. Rounding can let a[i][j] cancel and leave 1e-34 in a[j][i], which happens where quadratic meshes are tied. If that ever leaves a whole pair of nodes one-sided, `withMirrorEntries` adds the missing zeros and the analysis runs again. It leaves anything larger than rounding alone, and the kernel refuses it.
- **Exceptions from `onProgress`.** An exception must not unwind through compiled code, where it would leave locks held and stack memory claimed. The bindings catch it, stop the kernel, and throw it again once the kernel has returned.
- **Helper threads.** A fault on a helper stops the call that waits for it, which would otherwise never end.
- **Eigenvalues that are zero.** Buckling takes every positive eigenvalue for a load factor, and rounding turns a zero into a small one of either sign. The eigensolver therefore checks every converged pair in two ways. φᵀBφ must have the sign of the eigenvalue θ beyond the rounding errors of the sum, and applying the operator once more must miss by less than |θ|. On 144,000 random matrices each check let through some zeros that the other stopped, and together they stopped all. The price is one solve per mode, and modes far beyond the others: below 1e-10 of the largest eigenvalue at a condition of 1e6, below 1e-5 at 1e12. Vibration is exempt, because positive masses leave no zeros.
- **Vanished pivots.** `firstPerturbedUnknown` is the lowest one, whatever the number of threads.

## What comes next in the kernel

Nothing is planned. Two things would raise the ceiling of the studies that need a factorization:

1. A single-precision factor with double-precision refinement, which halves memory.
2. A 64-bit build for large models. Safari has supported it only since version 27.3.

Large rotations, shells and published benchmarks separate OpenFEA from paid tools more than solver speed does.

## Maintenance

The compiled module is committed, so web development needs no Rust. The build is reproducible, and the `kernel` job in CI rebuilds it and compares the bytes. See [the package README](../../packages/kernel/README.md).
