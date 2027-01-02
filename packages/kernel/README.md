# @openfea/kernel

The numerical core of OpenFEA: a sparse direct solver, a multigrid
solver, an eigensolver and solid element operators, written in Rust without dependencies and compiled to
WebAssembly. The TypeScript bindings embed the compiled module, so nothing is
fetched at run time and web development does not need a Rust toolchain.

It holds only computation where compiled code pays for itself. Model
validation, boundary conditions, results and provenance stay in TypeScript.

## What it does

| Part | Method |
| --- | --- |
| Ordering | Multilevel nested dissection on the node graph, minimum degree at the leaves |
| Factorization | Supernodal left-looking LDLᵀ with 128-bit SIMD, optionally multithreaded |
| Solve | Iterative refinement; reports the true residual and the backward error |
| Large models | Conjugate gradients with a multigrid preconditioner: corner nodes of quadratic elements, then smoothed aggregation |
| Eigenpairs | Shift-invert block Lanczos with full reorthogonalization, for vibration and buckling |
| Elements | Tet4 and Tet10 stiffness, geometric stiffness and thermal-strain load |

The factorization does not pivot. A vanished pivot is counted and reported,
never hidden, and the number of negative pivots equals the number of
eigenvalues below the shift, which lets callers prove no mode was missed.

Input is checked: a value that is not finite, an array of the wrong length or a
matrix that is not symmetric in its pattern is a `KernelInputError`. A
`KernelFaultError` is a bug in this package and carries the panic's text; only
`KernelMemoryError` and `KernelTrapError` mean that memory ran out. See
[When the kernel cannot answer](../../docs/architecture/numerical-kernel.md#when-the-kernel-cannot-answer).

Results have the same bits on every machine and for every thread count: the
module uses fixed-width SIMD only and each thread owns disjoint output.

## Use

```ts
import { createKernelSync } from "@openfea/kernel";

const kernel = createKernelSync();
const factor = kernel.analyze(matrix, nodeOfUnknown);
if (factor.factorize().perturbedPivots > 0) throw new Error("Singular");
const { solution, relativeResidual } = factor.solveRefined(load);
```

`kernel.createMultigrid(matrix, nodes)` is the way past the memory of the factor.
It needs the mesh behind the matrix and throws `MultigridUnsuitableError` where
it is no help; check `converged` and `minPivotRatio`, and go back to the
factorization.

Calls block the calling thread; run them in a worker. `createKernel` starts
helper threads where the page is cross-origin isolated, and falls back to one
thread otherwise.

A program that has the compiled code as a file of its own sets the import
condition `openfea-host`. The package then embeds nothing, and the program calls
`setKernelModule` with the compiled module before the first kernel, and
`setKernelMemoryBudget` of `@openfea/kernel/memory` if it allows less than 4 GiB.
`packages/engine` does this.

## Change the Rust sources

```sh
pnpm --filter @openfea/kernel test:rust
pnpm --filter @openfea/kernel lint:rust
pnpm --filter @openfea/kernel build:wasm
```

`build:wasm` rewrites `src/generated`; commit it with the sources. The build is
reproducible, and `verify:wasm` fails when the committed module does not match.
Panic messages hold source paths, which the build maps to names without the
machine; it stops when the host or one of those folders still shows up. On
Windows, run it in WSL.
`rustup` reads the pinned toolchain from `rust-toolchain.toml`.
