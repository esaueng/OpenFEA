# OpenFEA Core Validation Suite

This document defines the Core validation suite for mesh-native OpenFEA models. The suite is intended to run without UI, Cloud FEA, React, or browser services.

## How To Run

```sh
pnpm --filter @openfea/core test
pnpm --filter @openfea/solver-cpu test
```

For compiler coverage:

```sh
pnpm --filter @openfea/core typecheck
pnpm --filter @openfea/solver-cpu typecheck
pnpm --filter @openfea/core build
pnpm --filter @openfea/solver-cpu build
```

## Supported Model Schema

The validation suite targets `opencae.model` schema `0.4.0`, while preserving compatibility with `0.1.0`, `0.2.0`, and `0.3.0` models.

Supported mesh-native primitives:

- Tet4 and Tet10 volume elements for CPU solving and recovery.
- Surface facets and surface sets for load application and result surface extraction.
- Node sets, element sets, fixed and prescribed-displacement boundary conditions.
- Nodal force, total surface force, pressure, surface traction, body gravity, body force density, bearing load, remote force, and equivalent bolt preload loads.
- Static linear, dynamic linear, and modal steps. Equivalent bolt preload is static-only.
- Material density and yield strength metadata.
- Solver coordinate metadata using `m-N-s-Pa` or `mm-N-s-MPa`.

## Solver Assumptions

The CPU reference solver assumes small-strain, linear isotropic elasticity on Tet4 or Tet10 meshes. The sparse static path assembles a CSR stiffness matrix and factors it with the numerical kernel, or solves it by multigrid from 30,000 unknowns on. The dynamic MDOF path uses positive lumped mass, optional Rayleigh damping, and Newmark average acceleration, with one factorization per time-step size. It follows the highest von Mises stress of every element through all steps: in an element of constant properties the strain is linear, so the von Mises stress is highest at a corner and full recovery is not needed. Curved elements are looked at in the points that recovery uses. The total force of the supports follows from the balance of the whole body, `M(a + αv) − F`, in which the stiffness cancels.

Constraints must remove rigid-body modes. Missing or insufficient constraints are expected to fail clearly: the factorization finds a vanishing pivot, and the load does work on the free motion. If the load does not push that way, the solve succeeds and says that displacements are only relative.

Whether a load pushes a free part is judged on the faces of the part and not on the facets, because a coarse mesh can say something else: the two ends of a bore need not have the same area in it, and the few facets of a small hole can seem to hold a round pin. The corners of the facets lie on the CAD surface, so a face whose corners are on one cylinder within 1e-4 of its size counts as that cylinder. A pressure then does along a rigid motion what its rim says, and a force acts at the middle of the true face. The rim of a cylinder that a plane cuts is exact. A weight acts at the middle of the part with the volume that its mesh lacks behind cylinders; behind other curved faces that volume is an estimate. Two joined bodies are taken to touch in one point, so that turning together is not slip between them. Where a contact can open between two round faces, a gap or overlap larger than the facets explain is taken from their cylinders: on a coarse mesh, a thin pin and its hole can reach into each other by more than that. Where only the corners tell of a curve, the area it may still differ by is an estimate, and a push smaller than that counts as none. So does one below 1e-3 of the load, and what is left of loads that cancel. Each face of a selection is looked at by itself, so a pin with a flat side slides but does not turn. Heat is left out of the comparison, because its forces balance in themselves. Before the solve, what the nodal forces do along the free motions is taken out of them, so that the points which hold these motions take no force.

Production APIs do not fall back to local estimates, display-bounds proxy solves, or preview dynamic scaling. A model that identifies its mesh source as a display-bounds proxy is rejected with:

```text
OpenFEA Core requires an actual volume mesh for this solve. No estimate fallback was used.
```

Dynamic solves require density on every solved material. Missing density fails with:

```text
This study needs the density of every material.
```

## Static Benchmarks

The static validation suite covers:

- Axial bar tension: stress is checked against `F / A`, displacement against `F L / (A E)`, and reactions against the applied load.
- Cantilever beam: tip displacement and stress are compared to elementary beam theory with coarse Tet4 tolerance.
- Pressure patch: total load is checked as `pressure * selected surface area`. Pressure without a direction is checked on closed curved Tet10 solids (no net force or moment, work −3pV on a uniform expansion) and on the Lamé cylinder.
- Body gravity: total reaction is checked as `density * volume * acceleration`.
- Surface traction: Tri3/Tri6 integration is checked against `traction * selected surface area`.
- Body force density: Tet4/Tet10 integration is checked against `force density * selected volume`, and its nodal weights against the exact work on quadratic displacements.
- Bearing load: resultant and moment about the axis are checked at rounding level on whole and partial cylinders, uneven ones among them (keyway, tapered plate, open seat), holes and pins, Tet4 and Tet10, and a loaded ring against its exact solution (`packages/solver-cpu/tests/bearing-load.test.ts`).
- Remote force: nodal distribution is checked against the requested resultant and remote-point moment; deficient selections must fail the 6x6 rank check.
- Equivalent bolt preload: the opposing traction pair is checked for zero net force and moment and for static-only validation.

The axial and load-balance checks use tight force-balance tolerances. The cantilever benchmark uses a deliberately coarse one-cell Tet4 mesh and only guards order-of-magnitude beam behavior. The documented tolerance is `0.05x` to `25x` of beam-theory displacement and stress, because this fixture is a regression guard for solver wiring, not a mesh-converged beam benchmark.

## Dynamic Benchmarks

The dynamic validation suite covers:

- Zero load remains zero for displacement, velocity, and acceleration.
- Ramp load has frame 0 near zero.
- Step load can produce immediate acceleration and early response.
- Half-sine load starts and ends at near-zero load scale.
- `outputInterval` controls emitted frame count.
- MDOF response changes across frames and is not a repeated static-copy sequence.
- Missing density fails.
- Excessive frame requests fail with a frame-budget diagnostic.

## Mesh Topology Requirements

Core mesh validation covers:

- Connected Tet meshes report one component.
- Disconnected Tet meshes report multiple components.
- Boundary surface facets can be extracted from volume connectivity.
- Surface sets map back to unique sorted node sets.
- Orphan nodes are detected.
- Solver surface meshes are derived from actual boundary facets.

Complex geometry must provide an actual connected volume mesh for Core solving. Display geometry, bounding boxes, or visual-only surface data are not enough.

## Result Surface Fields

Core results include a solver surface mesh derived from the solved volume mesh. `surfaceMesh.nodeMap` is ordered one-to-one with `surfaceMesh.nodes` and maps each surface node back to its volume node id. Any field with `surfaceMeshRef` must be a node field with exactly one value per solver surface node. Displacement vectors and samples, when present, must use the same surface-node order.

Static and dynamic Core results expose surface displacement and recovered nodal von Mises stress fields for visualization. The `displacement-surface` field uses millimeters and includes surface-node-aligned vectors. The `stress-surface` field uses MPa and is tagged with `visualizationSource: "volume_weighted_nodal_recovery"` and `engineeringSource: "raw_element_von_mises"`. It is not used as the engineering max. `summary.maxStress`, the element field `stress-von-mises-element` and the element safety factor use the highest von Mises stress of each element, unaveraged between elements.

The plot stress field is built by volume-weighted nodal recovery from connected element von Mises stress, then sampled through `surfaceMesh.nodeMap`. The cloud service must not fabricate surface samples from element stress by index. The `stress-visualization` diagnostic records engineering max stress in MPa, plot min/max stress in MPa, `volume_weighted_nodal_recovery`, surface node/triangle counts, stress/displacement field value counts, field alignment status, fixed/load centroids, and effective lever arm in millimeters.

Production rendering has no replacement sampling path. Missing `surfaceMeshRef`, missing `surfaceMesh.nodeMap`, or field lengths that differ from `surfaceMesh.nodes.length` are invalid Core results and must be rejected by solver, cloud, or viewer boundaries.

## Bracket Regression Fixture

The validation suite includes a small bracket-like Tet mesh with:

- A base mount surface.
- An upright load surface.
- A triangular gusset/rib surface.
- A hole-wall style surface selection ID.

The regression requires:

- Volume mesh connected component count is `1`.
- Support and load surfaces are non-empty.
- Static sparse solve completes.
- Dynamic MDOF solve completes.
- Solver surface mesh topology stays connected.

This fixture is intentionally small. It validates topology, load routing, result surface extraction, and solver integration for non-block geometry. It is not a certified engineering benchmark.

## Local Browser Execution

Every current product solve is performed in the browser. Geometry is meshed by our own mesher in a WebAssembly worker, validated as a Core model, and transferred to the dedicated solve worker. Static, dynamic, modal, and thermal routes return their actual local solver identity in provenance. There is no HTTP solve fallback.

The former container runner is retired and is not an execution path. Its fixtures remain only as a numeric regression oracle, and pre-retirement results keep their historical provenance when displayed. See [cloud-retirement.md](../../cloud-retirement.md).

## Known Limitations

- CPU solving supports Tet4 and Tet10, but both remain small-strain linear elements and require valid, non-inverted Jacobians.
- A bearing load assumes a cosine pressure over the loaded half of a cylinder, turned where the wall is uneven so that its resultant is the load. It does not solve the contact with the pin. Where the mesh ends at the plane through the axis and the load, it is taken for half of a symmetric part and keeps a sideways force. `solveHarmonicResponse` refuses a bearing load; Core does not check the sign of a load factor.
- Remote force is a distributed wrench rather than rigid MPC coupling. Equivalent bolt preload is a bonded-linear load pair rather than contact or a fastener element.
- Every CPU solver expects a symmetric positive-definite constrained system. Linear statics and conduction from 30,000 unknowns with at most 10 load cases use conjugate gradients with multigrid; everything else factors its matrix. A direct solution counts as converged by its backward error (at most 1e-13), because the relative residual of slender parts stalls near 1e-7 whatever the solver. Multigrid stops at a relative residual of 1e-10 or, where rounding ends the progress, at a normwise backward error of 4e-16. Both agree within 1e-7 of the largest displacement and stress on ties, contacts, elastic supports, prescribed displacements and conduction (`tests/multigrid.test.ts`), and each takes over where the other gives up. Conjugate gradients with SSOR preconditioning take over for a single load case that neither can solve, and serve as an independent check in the tests.
- The number of unknowns is limited to 1,000,000 DOF for linear statics with at most 10 load cases (333,333 nodes for a thermal study) and to 500,000 DOF for everything else. Below that the memory of the factorization decides for every study that needs one, and it depends on the shape of the part: see [solve-ladder.md](../../validation/solve-ladder.md).
- Ties and contacts use a mortar method, so meshes that do not match pass a uniform stress to within 0.2% (`tests/connections.test.ts`). A contact without `separation` is linear and holds in both directions. A contact with `separation: true` opens, closes gaps and slides, with optional Coulomb friction, and is solved by `solveStaticNonlinear`. Gates: uniform pressure between non-matching meshes, gap closure, lift-off, Hertz line contact (peak pressure within 3%), and stick and slip limits, in one load step and in several (`tests/contact.test.ts`). Each pair reports its force as a normal and a friction part. Approximations: sliding stays small compared with a facet, and vibration, buckling and the other linear analyses hold the contact closed.
- Steady conduction supports temperature, convection, surface heat flux, and volumetric generation (NAFEMS T4 within 0.1 °C). Radiation and transient thermal response are not implemented.
- A `temperature` load applies thermal strain, uniform or per node, in static, contact and buckling solves. Coupling is one way: temperature drives stress, not the reverse, and material properties do not vary with temperature. Gates: stress-free expansion, a bar between rigid walls, a thick cylinder heated by conduction (hoop stress within 0.6%, second-order convergence) and Euler buckling of a heated column (`tests/thermal-stress.test.ts`).
- Linear buckling and harmonic response are solved by `solveLinearBuckling` and `solveHarmonicResponse`; gates are in `tests/buckling.test.ts` and `tests/harmonic.test.ts`. Buckling factors come from the undeformed, linear part, so imperfections lower the real load.
- `solveStaticNonlinear` lets materials with a `hardening` curve yield: von Mises, isotropic hardening, implicit integration over load steps, on Tet10 only. When a part cannot carry the full load the solve returns the last state that held, with its share of the load in `nonlinear.loadFraction` and a warning. `nonlinear.loadStepHistory` lists the largest displacement and permanent strain of every step that held. Each is a state in balance: the forces inside the part match the applied load, not only the much larger internal forces of an element. Gates: a bar along its hardening curve, Hill's thick cylinder (outer displacement within 1%, limit pressure within 2%), and yielding together with a closing gap (`tests/plasticity.test.ts`). Approximations: strains and rotations stay small, and unloading into the opposite direction has no Bauschinger effect. The linear solvers ignore the curve.
- Large deformation, kinematic hardening, creep and rubber-like materials are not implemented.
- The preview SDOF dynamic solver remains available only for legacy preview behavior. Complex Core FEA should use the MDOF dynamic solver.
- The validation benchmarks are regression tests for Core behavior. They are not a substitute for mesh convergence, verification against reference solvers, or engineering certification.
