# Architecture

OpenFEA Core meshes and solves entirely in the browser. The application has no
network solve path and does not fall back to a remote service when local
meshing or solving fails.

```mermaid
flowchart TB
  page["Page<br/>study setup, CadViewer, reports"]
  subgraph solving["Solve worker"]
    adapter["core-adapter<br/>study to Core model"]
    pipeline["solve-pipeline<br/>limits, version stamps, validation"]
    solver["solver-cpu<br/>assembly and analyses"]
    kernel["kernel in WebAssembly<br/>factorization, eigenvalues, elements"]
  end
  subgraph meshing["Mesh worker"]
    intake["cad in WebAssembly<br/>our mesher and STEP reader"]
  end
  helpers["Kernel helper workers"]

  page -->|"study with its stored mesh"| adapter
  adapter -->|"Core model"| pipeline
  pipeline --> solver
  solver --> kernel
  kernel <-->|"shared memory"| helpers
  pipeline -.->|"checked result"| adapter
  adapter -.->|"fields with provenance"| page
  page -->|"geometry and mesh settings"| intake
  intake -.->|"volume mesh with CAD face ids"| page
```

Solid arrows carry work out, dotted ones carry the answer back. The page does
not import the solvers, which `performanceRewrite.test.ts` checks; it loads them
on demand only where workers do not exist.

The preview shown while a load changes is not on this path. It has a worker of
its own (`apps/openfea-web/src/workers/liveSolve.ts`), which goes from
`core-adapter` straight to `solver-cpu`, without the checks of
`solve-pipeline`.

The Cloudflare Worker hosts the static application and may support unrelated
product storage features, but its retired solve routes return HTTP 410. No
geometry, mesh, load, or result is sent to a server for computation.

## Local packages

- `@openfea/core` owns the versioned model schema, topology, validation, load
  definitions, result schemas, and Tet4-to-Tet10 elevation.
- `@openfea/solver-cpu` owns sparse static elasticity, implicit Newmark MDOF
  dynamics, modal analysis, buckling, harmonic response, nonlinear statics and
  steady-state conduction. They factor the stiffness or conductivity matrix
  directly with the kernel. Linear statics and conduction from 30,000 unknowns
  use its multigrid solver instead. SSOR-preconditioned conjugate gradients
  remain for a single load case that neither can solve.
- `@openfea/kernel` is a Rust crate compiled to WebAssembly, with a
  single-threaded and a multithreaded build. It holds the sparse factorization,
  the multigrid solver, the eigenvalue solver and the element matrices. See
  [numerical-kernel.md](../architecture/numerical-kernel.md).
- `@openfea/cad` is Rust compiled to WebAssembly. It reads a STEP file, checks
  and repairs it, and meshes it with `@openfea/mesher`. See
  [mesher.md](../architecture/mesher.md).
- `@openfea/mesh-intake` turns that mesh into a volume mesh with the CAD face id
  of every boundary facet, and judges its quality. It knows nothing about
  materials, supports or loads. Its subpath `gmsh` runs Gmsh for the tests only.
- `@openfea/solve-pipeline` is the way from a Core model to a result that may be
  shown. It applies the browser limits, runs the solver, stamps the versions
  and refuses a result that `validateCoreResult` finds incomplete.
- `@openfea/core-adapter` is the only place a study becomes a Core model. It
  applies materials, supports, loads and connections to the stored mesh on
  every run, so changes made after meshing count. Faces are found by their id
  alone; a face the mesh does not carry is an error that names the load or
  support, never a nearest match.
- The web application (`apps/openfea-web`, `solverSurfaceFields.ts` and
  `components/viewer/results`) renders the returned solver surface mesh and
  aligned result fields. The unused `@openfea/viewer` package was removed in
  November 2026 after parity tests
  (`apps/openfea-web/src/components/solverSurfaceRenderParity.test.ts`)
  showed the app reproduces its buffers.

## Solver routing

The solve worker accepts only the normalized `opencae_core_local` backend.
Static CPU results identify `opencae-core-sparse-tet`, dynamic results identify
`opencae-core-mdof-tet`, modal results identify `opencae-core-modal-tet`, and
thermal results identify `opencae-core-steady-thermal`. Saved results may name
`opencae-core-webgpu-matrix-free-tet4`, a solver that was removed; they still
open.

Thermal studies take the same way through `@openfea/solve-pipeline` as the
others: browser limits, solve, version stamps, then `validateCoreResult`, which
refuses a result with a missing or non-finite value at any node. A temperature
load that reads another study solves it on the same route.

Old project files containing `opencae_core_cloud` are accepted only as a
migration alias and are routed locally. Historical cloud results remain
readable with their original provenance; they are never reused as new solve
output. The frozen cloud fixtures are regression data, not a runtime
dependency. See [cloud-retirement.md](../cloud-retirement.md).

## Current capabilities

- Small-strain linear elasticity with Tet4 and Tet10 elements.
- Static, transient dynamic, and modal structural studies.
- Steady-state conduction on the same tetrahedral mesh.
- Surface force, pressure, traction, body-force density, bearing load, remote
  force, and bonded-linear equivalent bolt preload.
- Tied and initially closed frictionless small-sliding assembly connections
  through a mortar penalty method.
- Nonlinear statics in `nonlinear.ts`: contact that can open, close and slide
  with friction (`contact.ts`), and von Mises yielding with isotropic
  hardening, whose stress update and tangent are in the kernel.
- Linear buckling, harmonic response, convection and one-way thermal stress.
- Browser-local WebAssembly meshing for supported CAD, uploaded mesh, and
  procedural geometry inputs.

## Resource boundaries and limitations

Two limits decide whether a model is solved.

**Memory of the factorization.** It binds every study but linear statics and
conduction, which are solved by multigrid in little more than twice the memory of
their matrix: 1.8 GB at 1,000,000 DOF. Once the matrix is assembled, the kernel
analyzes its pattern and knows the size of the factor before computing it.
`memoryShortage` (`packages/solver-cpu/src/memory.ts`) adds the matrix copy, the
working arrays and the eigenvectors, and compares the sum with what the kernel
may use: 4 GiB, the WebAssembly address space, or half the memory the browser
reports for the device if that is less. A model that does not fit

- is solved by multigrid if it is a linear static or a thermal study;
- is solved by plain conjugate gradients, with a warning that names both numbers,
  if multigrid gives up too and there is one load case;
- is refused otherwise (`factor-exceeds-memory`), with both numbers and what
  helps: a coarser mesh or local sizes.

The need depends on the shape. A block reaches 4 GiB just above 300,000 DOF, an
L-bracket just below 500,000, a 50:1 bar above that.

**Number of unknowns.** `DEFAULT_STRUCTURAL_MAX_DOFS`
(`packages/solver-cpu/src/limits.ts`) stops at 1,000,000 DOF, or 333,333 nodes
for a thermal study, because the mesh, the matrices and the results also need
memory outside the kernel, up to about 3 GB. Studies that need a factorization
stop at 500,000 DOF, and so does a static study with more than 10 load cases
and combinations, whose results need that memory. On a device that reports less
than 8 GB these limits shrink in proportion, to 150,000 DOF at the least, and to
166,666 nodes for a thermal study; Firefox and Safari do not report it. A larger
model is refused with `max-dofs-exceeded`.

An allocation the browser refuses at any other point ends the solve with
`out-of-memory` and a message in words. A fault of the kernel itself is reported
as `kernel-fault` and never as a lack of memory
([numerical-kernel.md](../architecture/numerical-kernel.md#when-the-kernel-cannot-answer)).
Only a tab that the operating system closes cannot report anything. Measurements:
[solve-ladder.md](../validation/solve-ladder.md).

The mesher plans with the same limits. `studySolver` in `libs/openfea-study-core`
says whether multigrid or a factorization will solve the study, and
`structuralDofBudget` how many unknowns that has room for, less a fifth for the
error of the estimate. For a factorization it goes by the volume, surface and
length of the part. A plain block is solved on the cells its mesh was made with,
which its summary tells, and not on those that the solver or the device would
allow now. A heat study that gives a stress study its temperatures is solved on
the mesh of that study. A stress study whose bodies have different materials is
planned for a factorization, because multigrid gives up on some of them. `fine`
and `ultra` meshes use a share of the budget; `coarse` and `medium` do not grow
with it and stay quick.

Strains, rotations and sliding are taken as small, so contact normals never
change. Radiation, transient thermal response, large deformation, kinematic
hardening, creep, and rubber-like materials are not implemented. A local
meshing or solve
failure is reported directly; it never triggers a remote solve or estimate.
