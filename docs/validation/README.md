# Validation

OpenFEA runs production structural solves locally in the browser with OpenFEA Core (wasm meshing + local solve pipeline). The former OpenCAE Core Cloud backend was retired in July 2026 — see [docs/cloud-retirement.md](../cloud-retirement.md) — and its historical solve contract is frozen as a numeric regression oracle. Replays preserve current local solver provenance rather than impersonating the retired runner.

- **OpenFEA Core (local, in-browser)** is the production backend. Results must carry `opencae_core_fea`, `computed` result provenance, and `actual_volume_mesh` or `structured_block_core` mesh provenance.
- **OpenFEA Core Preview** is allowed only for explicit local development/demo flows. It uses structured display-bounds proxy meshes and must never be presented as production FEA.

Bracket and other complex geometry must fail Core Preview eligibility unless an actual Core volume mesh artifact is present; the production path meshes them in-browser before solving.

## Legacy Backend Results

Older project files can contain historical result provenance from retired backends: the removed CalculiX-backed container and the OpenCAE Core Cloud service retired in July 2026. OpenFEA may display those results as read-only history with their original labels, but it must not dispatch new work to those backends or reuse those artifacts as new production output. Re-run the study to solve locally in the browser before treating the result as current production FEA.

## Validate Locally

Run the full validation suite from the repository root:

```sh
pnpm test
```

Run only the frozen cloud-contract and Worker validation:

```sh
pnpm vitest run libs/openfea-solve-pipeline/src/goldenParity.test.ts apps/openfea-web/src/lib/coreCloudGolden.test.ts apps/openfea-web/worker/index.test.ts scripts/core-cloud-validation-docs.test.mjs
```

The golden parity suite replays every recorded OpenCAE Core Cloud solve fixture (`apps/openfea-web/src/testdata/core-cloud-golden`) through the browser pipeline and compares the retired production response numerically while requiring local solver and runner provenance. No local estimate fallback is allowed in these tests.

## Browser Solve Envelope

[solve-ladder.md](solve-ladder.md) records memory, accuracy and time of the CPU solver from about 30k to 1,000k DOF for a block, a bracket and a slender bar (`pnpm verify:solve-ladder --build`, manual, not CI), and explains the size limits that follow.

[live-answer.md](live-answer.md) says when the answer that follows a load is exact, how it is checked against runs, and what it costs.

## Historical: Validate Deployed Cloud (retired 2026-07)

The deployed-cloud validation flow (cloud health readiness, run creation through the Worker, runner-version cross-checks) was retired with the cloud infrastructure; the retired routes now return HTTP 410 (see [docs/cloud-retirement.md](../cloud-retirement.md) for the exact route list). The deploy gates that remain are `pnpm verify:cloudflare-config` (asserts the retired bindings stay absent) and the Cloudflare dry run:

```sh
pnpm verify:cloudflare-config
pnpm deploy:cloudflare:dry-run
```

## OpenFEA Core Structural Load Support

The Core adapter preserves the study load's physical meaning and converts only at the model boundary:

- `force` is a total force in `N`, consistently distributed over its selected face. The UI arrow point is visual only.
- `pressure` and `surface_traction` are force densities converted to the Core coordinate system and integrated over the actual selected facets, along the curve of quadratic facets.
- A Core `pressure` load without a `direction` acts along the local normal: a positive value pushes into the material, a negative value pulls. With a `direction` it is a uniform traction along that vector.
- `volume_force` is force per volume over an explicit body/element set. Nodal forces are the consistent integral of each shape function: a quarter of the element force per Tet4 node; −1/20 per vertex and +1/5 per midside node of a straight-sided Tet10. Ambiguous multi-body mapping is rejected.
- `gravity` payload mass in `kg` is converted to equivalent force with `massKg * 9.80665`.
- `remote_force` is an area-weighted minimum-norm distributed wrench. A scaled, rank-checked 6x6 solve must reproduce both total force and remote-point moment; it is not a rigid MPC coupling.
- `bearing_load` is a total force that a pin or hub presses into one side of a cylinder: a pressure `p₀ cos θ` within a quarter turn of its middle and none beyond, whose resultant is the load in size and direction. The middle is the load direction where the wall is even around it, and turns a little where it is not, as beside a keyway, in a tapered plate or in an open seat. **Approximation:** this shape is assumed, not solved. It is that of a stiff pin without clearance or friction. A load more than 1° out of the plane across the axis, a face that is not one circular cylinder and a load that points out of the wall are rejected. See [Bearing load](#bearing-load).
- `bolt_preload` is static-only. It validates two opposing faces and applies equal/opposite distributed tractions as an explicitly bonded-linear approximation without contact, slip, or fastener stiffness.

Surface traction, volume force, remote force, and bearing load are supported in static and dynamic cases. Load diagnostics record integrated area/volume, resultant and moment, and balance errors where applicable.

Unsupported or incomplete studies must fail with clear Core diagnostics instead of publishing generated fallback results.

## OpenFEA Core Dynamic Support

Dynamic structural studies generate timed frames with Newmark average-acceleration integration in the local OpenFEA Core solve pipeline (and, historically, the retired Core Cloud flow). OpenFEA Core Preview dynamic results cannot be presented as validated FEA for complex geometry.

Supported dynamic load profiles:

- `ramp`: load scale is `0` at `startTime` and `1` at `endTime`.
- `step`: load scale is `1` for the whole step.
- `quasi_static`: smoothstep easing (`3s²−2s³`) over the time range — a slow
  ramp intended to reduce inertial effects, not a step load.
- `sinusoidal` (stored as `half_sine`): a half-sine lobe, `sin(πs)`, over the
  selected time range — zero at both ends, peaking mid-window. Not a full
  sine cycle.

Choose `timeStep` small enough to resolve the fastest meaningful response change. Choose `outputInterval` for result and animation frame cadence; it is normalized to be greater than or equal to `timeStep`.

The largest displacement, the highest stress of every element, the lowest safety factor and the largest support force are taken from every step, whatever `outputInterval` is, and the moments of the first three are stored as frames. The tests in `packages/solver-cpu/tests/stress-history.test.ts` compare them with a run that stores every step.

A support with a prescribed displacement that sets off at once (`ramp`, `sinusoidal` and `step`) needs a force that grows without limit as the elements get smaller, so no largest support force is reported for it. `quasi_static` sets off from rest and has one (`packages/solver-cpu/tests/dynamic-prescribed-motion.test.ts`).

## Structural Load Cases And Combinations

Every structural load must belong to exactly one stored load case. The app shows cases and combinations alike as load cases: columns of factors by load (`loadColumns.ts` in `libs/openfea-study-core`). Validation, the free-motion rule, the answer and the mesh check judge those columns, by the sum of their factored loads. A column that is on may not turn a bearing load or a bolt preload round, because the one only pushes and the other only clamps. A load that no column has is allowed; no run solves it, and the answer names it as a gap. Case ids must be unique, case load references must exist, and static combination factors must be finite and reference cases directly. Supports are structurally shared at the study level; Core also rejects any hand-built multi-step model whose case steps do not carry identical boundary-condition lists. Dynamic combinations and envelopes are not supported.

Static case batches must match separate direct solves. A combination is a solve of its own with factored loads in every static study, also with contact, yielding, temperature, bolt preload and bearing loads; results are never added. Regressions compare it with one study whose loads are scaled by hand (relative difference below 1e-9 for linear studies, 1e-6 for yielding), include negative factors, and compare displacement, reactions, strain and all six stress components. A table and the same combinations typed by hand give identical results. Envelope tests verify the pointwise stress maximum, complete governing displacement vector, and compact governing-variant indices.

Dynamic case validation requires one K/M assembly, shared damping calibration, independent zero initial conditions, ordered completion callbacks, separate persistence, cancellation cleanup, and no aggregate transient retention. All case, combination, envelope, playback, and probe keys include the active variant identity.

## Static Mesh-Convergence Studies

The automatic convergence ladder is available only for a selected static load case and always runs `coarse`, `medium`, then `fine`; `ultra` is intentionally manual. It tracks the maximum displacement and the unaveraged element peak von Mises stress, the same two peaks the results panel and report print. An extra displacement probe is optional. Its coordinates are millimetres in the solver frame, converted with the solved mesh's declared unit and never inferred from their size, and it must lie within 1% of the part's diagonal of the solver surface. A probe that misses leaves a reason on the rung; it does not fail the rung.

Each rung records actual generated node/element counts, element type, total/free DOF, actual mesh size, both peaks and where the stress peak sits. A generated mesh above the current 1,000,000-DOF guarded product ceiling (500,000 for a nonlinear study) is marked skipped before a solve begins, and later rungs are still attempted so failures and caps remain visible.

The approximately 100,000-DOF Chromium/WebKit benchmark is the existing cross-browser validation checkpoint. It does not establish a runtime or memory envelope at the product ceiling; the [solve ladder](solve-ladder.md) does, in Chromium.

With three completed rungs of one element type, each at least 10% finer than the last, element size is taken as (element count)^(-1/3) and the observed order `p` is solved from `(f1 - f2) / (f2 - f3) = (h1^p - h2^p) / (h2^p - h3^p)`. The Richardson estimate is `f3 + (f3 - f2) / ((h2/h3)^p - 1)`, with `p` limited to the element's theoretical order. A fitted `p` more than 0.1 above that limit means that the steps shrink faster than the element can converge, so the last one is small by luck. The verdict and the check of a run still use the limited estimate, but no estimate is printed: a converged value is only said to pass the check, with the change in the last step. The verdicts are:

- **Converged**: the fine value is within 2% (displacement) or 5% (peak stress) of the estimate, or the last step changed it by no more than 0.2%.
- **Not converged**: outside that, or the values rise and fall by more than it.
- **Not converging**: a peak stress that keeps rising with `p < 0.5`. Linear elasticity has no finite stress at a sharp inside corner, at the edge of a rigid support or under a point load, so refining cannot settle it. The verdict names the site when the peak was located on one.
- **Inconclusive**: a missing, skipped or failed rung, mixed element types, or too little refinement. The Mesh step, the report and the result card say which of these it was and what to do. Too little refinement is common on parts with small details such as engraved text, which need small elements at every preset.

A run passes the mesh-convergence check of its result card only when the record is of its own load case, the record's `setupFingerprint` equals that of the case now, both quantities converged, and the run's own maximum displacement and peak stress lie within the same 2% and 5% of the estimates (of the finest value where the three meshes show no trend). The fingerprint is a digest of every input of a run but the mesh (`runInputsSignature`), so an edited custom material, geometry, connection, thermal study or solver setting makes the record out of date. The factors of its loads enter it where one is not 1. Records of versions that hashed the material assignment, supports and loads only are out of date too. A combination has a record of its own; an envelope has none.

The estimate is labelled as an estimate everywhere, never as a solved result. The stored `classification` keeps its earlier definition (last-step change at most 5% for displacement and 10% for peak stress) so that saved records stay valid; it is not shown. `apps/openfea-web/src/meshConvergence.test.ts` runs the cantilever sample's ladder: tip displacement 0.5106, 0.5126 and 0.5133 mm, observed order 2.0, estimate 0.514 mm, and a root stress that is reported as not converging.

## Where a Stress Belongs to the Mesh

Every static result, and every rung of a convergence study, records the highest unaveraged element stress of three regions: `corner` (sharp inside corners), `held_edge` (edges of clamped faces) and `rest`. Linear elasticity has no finite stress at the first two, so only the third settles. `apps/openfea-web/src/stressRegions.ts` draws the line:

- An inside corner is sharp where two named faces of the part turn by more than 20 degrees beyond what their own faceting explains, or, where the model names no faces, where two facets turn by more than 50. Where bodies are tied or pressed together, the edge at which one ends on a face of the other is such a corner too.
- A face held in two or more directions counts as clamped, and all of its edge is a held edge. A face held in one direction meets a free one without a singularity at a right angle, like a symmetry plane, so its edge only counts where the free face turns less than 70 degrees from it or folds inward, as around a pad on a flat face.
- The band around them is 0.4 of the wall thickness, the distance from a weld toe at which the hot-spot method reads the stress of the part. The wall is the thinner one of those behind the two faces that meet there, looking straight into the material and between those looks, and a hole beside the corner ends it as its far side does. The band is never wider than either face, because a low step disturbs the stress no farther than about its own height. One width holds for the whole line. It is a property of the part: the same on every mesh of a flat-walled part, 5.0 to 5.2 mm over four meshes of the round shaft below, and 2.4 to 2.8 mm where the round hole of the bracket is the far side. An element belongs to the band when one of its corners lies in it.
- Where the elements at a line are larger than its wall is thick, the band reaches further than it should. The record says so (`meshTooCoarse`) when the elements it takes from the rest carry more than the rest does.

Highest stress in MPa at the coarse, medium and fine presets, with the change from medium to fine. All parts are aluminum in quadratic tetrahedra, and "!" marks a mesh too coarse for the wall:

| Part (corner band, held band in mm) | Corner | Held edge | Rest |
| --- | --- | --- | --- |
| Bracket sample, by our mesher (2.4 to 4.8, 4 to 7.2) | 53.3, 59.3, 65.5 (9.4%) | 11.2, 11.2, 11.8 | 30.3, 35.9, 36.7 (2.2%) |
| The same by Gmsh, as the app made it before | 46.6!, 52.9!, 62.6 (15%) | 10.9, 10.7, 11.2 | 27.0, 37.4, 40.4 (7.4%) |
| L section, 10 mm plates (4, 4 to 24) | 43.0!, 43.6, 59.2 (26%) | 45.5, 45.8, 49.3 | 40.4, 39.6, 39.7 (0.3%) |
| Shaft shoulder, 30 to 20 mm (5.0 to 5.2, 12) | 79.2, 81.5, 92.8 (12%) | 47.2, 50.8, 50.2 | 71.4, 69.2, 67.9 (1.9%) |
| Stepped flat bar, 25 MPa nominal (8, 4 to 16) | 40.0, 46.0, 55.7 (17%) | 15.5, 18.4, 21.6 | 25.4, 25.4, 25.8 (1.6%) |
| Clamped bar, 60 MPa by beam theory at the clamp (4 to 8) | none | 65.4, 66.7, 67.5 | 54.2, 55.8, 55.2 (1.1%) |
| Cantilever sample (9.6) | none | 45.1, 47.2, 48.4 | 37.2, 36.2, 36.5 (0.8%) |
| Plate held by two bolt holes (3.2) | none | 44.3, 50.5, 50.3 | 31.1, 29.9, 30.8 (2.9%) |
| L section with a 4 mm fillet (4 to 24) | none | 39.6, 46.3, 48.1 | 63.6, 65.5, 64.9 (0.9%) |
| Milled pocket, 5 mm walls (2, 2 to 2.4) | 95.9!, 83.7, 95.3 (12%) | 72.7!, 102.9, 114.0 | 71.6, 82.3, 86.9 (5.3%) |
| 2 mm rib on a 30 mm plate, 279 MPa by beam theory at its root (0.8, 12) | 201.4!, 235.3!, 245.1! | 4.0, 4.8, 5.5 | 117.7, 171.3, 185.0 (7.4%) |
| Flat L, 6 mm hole 10 mm from the corner (4.3, 2.4 to 16) | 158.9, 191.2, 203.5 (6.0%) | 76.9, 77.3, 81.8 | 191.7, 210.9, 208.2 (1.3%) |
| Block on a pad held in one direction (8) | none | 30.5, 40.3, 52.0 (22%) | 17.0, 17.5, 17.6 (0.6%) |
| L of two tied 10 mm plates (4, 4 to 8) | 57.6, 62.4, 67.2 (7.2%) | 52.9, 51.5, 53.4 | 54.1, 56.7, 48.3 (17%) |

The last four are the hard ones: the bending of a thin rib or the edge of a hole must not count as the corner, nor the edge of a pad or of a tie as the rest. A fourth mesh (`ultra`) of the first nine moved the rest of six by at most 1.1%, the bracket's by 1.5% (1.5% with Gmsh too), the fillet's by 3.0% and the plate's by 4.3%. So the last two presets agreeing within 5% bounds the error of the rest loosely, not strictly. The rest of the bracket depends on where the elements fall at its band, whatever their size ([measured](../architecture/mesher.md#the-bracket-sample)). `apps/openfea-web/src/state/answerOfSamples.test.ts` repeats the bracket and the cantilever up to `fine`.

## Local Mesh Sizing

Plan 036 R2.2 sizes chosen STEP faces with gmsh Distance + Threshold fields (size grows from the local size on the face to the preset size at distance (preset − local) / 0.5). Status: the plan 036 development-grade label was lifted on this branch once all four gates below passed (Node and a local headless-Chromium run; the CI `browser-proof` job runs the same browser proof):

- **Kt at equal DOF** (`apps/openfea-web/src/workers/localSizingKt.test.ts`): the plan 013 plate (W = 60, L = 120, t = 6, d = 15 mm, d/W = 0.25, 1 kN tension, fixed end) through the production STEP path (OCC-exported STEP, occt face registry, persisted rule on the hole wall resolved by face id + fingerprint, pre-mesh preflight, Tet10 mesh, facet attribution, browser solve pipeline). Oracle: Heywood/Howland Kt_net = 2 + (1 − d/W)³ = 2.422, a plane-stress value. The compared quantity is therefore the hole-edge hoop stress σxx at θ = ±90° averaged through the thickness (generalized plane stress), interpolated linearly along the solved surface. The 3D midplane peak is a few percent above the plane-stress value and the free faces below it, so a raw peak would not measure discretization error against this oracle. Measured (Node, gmsh-wasm 0.4.0, Tet10, 2026-11-13):

  | Mesh | Total DOF | Kt (thickness-averaged hoop) | Error vs 2.422 |
  | --- | --- | --- | --- |
  | Uniform 3.8 mm | 25,920 | 2.347 | 3.1% |
  | Local 1 mm on the hole wall, 6 mm elsewhere | 26,310 (+1.5%) | 2.464 | 1.7% |

  The gate requires equal DOF within ±10%, a smaller error with local sizing, a local error below 3%, reaction balance within 1% and the pre-mesh DOF estimate within ±30% (22,077 estimated vs 26,310). Context from the exploration runs: uniform 4 mm (22,791 DOF) 2.323 (4.1%), uniform 2.5 mm (75,009 DOF) 2.375 (1.9%), local 1 mm under 8 mm (20,640 DOF) 2.457 (1.5%). The raw 3D peaks (hole-wall surface von Mises 2.36–2.51, raw element peak 2.41–2.54) lie above the plane-stress oracle once the hole is resolved, as expected for t/r = 0.8, and are not the gated quantity.
- **mm vs m** (`libs/openfea-mesh-intake/src/wasmMesherLocalSizing.test.ts`): the same plate meshed from an OCC `.geo` in mm and in m with the size field scaled by 1/1000 gives element and node counts within 3% (gmsh has absolute tolerances), the same local/uniform refinement ratio within 3%, and the same meshed volume within 0.1%. The estimate and the face matcher are exactly scale invariant (unit tests).
- **Pre-mesh estimate** (APPROXIMATION): against real gmsh counts on the plate, elements and nodes are within ±30% (measured within 12%) for global sizes up to the wall thickness, and only err high above it, so the preflight errs toward blocking. Fitted constants and their ranges are documented in `localSizing.ts`.
- **Browser**: `pnpm verify:wasm-mesh-browser` includes a `localsizing` proof (box-with-bore STEP, 1.5 mm on the bore wall, 6 mm elsewhere), with the meshes made by our own mesher. The rule must reach it, the estimate must allow the mesh, and the mesh must have more than 1.5× the elements and none inverted. The mean edge must be within 20% of 1.5 mm on the bore, and within 20% of what it is without the rule on the ends of the part. The rule must add between half and twice as many nodes as the estimate says, the limits of [`estimate.accuracy.ts`](../architecture/mesher.md) too. Measured: 2,028 elements and 3,517 nodes without the rule, 5,772 and 9,338 with it, 1.35× the nodes that the estimate adds; the edges are 1.45 mm on the bore and 6.11 mm on the ends, with the rule and without. `localSizingStep.test.ts` runs the same proof in Node, and keeps the element estimate within ±30% for the same part meshed by gmsh.

Limits: faces only (the STEP face registry has no B-rep edge ids); a face split or merged by a multi-body fuse is matched only when its pieces lie inside the face's bounds and sum to its area, otherwise it is reported unmatched; the convergence ladder stays uniform.

## In-App Validation Gallery

The gallery's accuracy cases are judged where a closed-form answer exists, at tolerances of 3% or less (`apps/openfea-web/src/validation/`). The plate is a STEP file that comes with the app (`plateWithHole.step`), and our own mesher meshes it: 1.5 mm on the wall of the hole, growing to 6 mm, which gives 4,604 nodes and 2,262 elements. The third case is about scale: our mesher gives the box with a bore 33,501 nodes and so 100,503 unknowns at 2.54 mm, and the reaction has to be the load of 500 N to 0.1%. Meshing and solving it took 3.4 to 3.7 s in Chromium on a desktop computer, 2.7 s of it the solve. No case loads Gmsh. `runValidationBenchmark.test.ts` runs all three and fails if a checked-in baseline drifts more than 0.5% from what the build measures; times are not compared.

| Case | Quantity | Reference | Measured | Tolerance |
| --- | --- | --- | --- | --- |
| Cantilever, 180 × 24 × 24 mm steel, 500 N, medium preset | Tip displacement | 0.1782 mm (Timoshenko) | 0.1771 mm (0.6%) | 1% |
| | Bending stress across the top face at mid-span | 19.53 MPa (Mc/I) | 19.51 MPa (0.1%) | 2% |
| Plate with a central hole, d/W = 0.25 | Net-section Kt from hoop stress averaged through the thickness | 2.422 (Heywood) | 2.446 (1.0%) | 3% |

The peak stress at the clamped root is shown but not judged: a rigid clamp makes it grow with every refinement (43.5, 45.2, 46.2 and 46.9 MPa over the four presets), so it has no reference value.

## OpenFEA Core Modal Support

Modal studies require positive density for every solved material, a generated mesh, and enough supports to make the constrained stiffness matrix nonsingular. They do not require or apply loads. The solver requests 1–10 modes (default 6) and uses deterministic block shift-invert subspace iteration with a block size of `min(modeCount + 2, freeDOFs)`.

A mode converges only when its unit-independent scaled residual

`||K phi - lambda M phi|| / max(||K phi||, |lambda| ||M phi||)`

is at most `1e-6`. The solver returns only converged modes and reports requested versus converged counts.

That tolerance can lie below what double precision can resolve. A vector stored in doubles cannot have a computed residual much below its rounding floor `gamma_n ||(|K||phi| + |lambda| M|phi|)|| / max(||K phi||, |lambda| ||M phi||)`, where `gamma_n = n u / (1 - n u)`, `u = eps / 2`, and `n` is the longest stiffness row plus two. For the lowest bending modes of slender, finely meshed parts this floor grows roughly with `(L/H)^2 (L/h)^2`. Inner shift-invert CG solves therefore stop at each vector's representation floor (`eps` times the same ratio) rather than at a fixed `1e-9`. Driving the recursive CG residual past that floor only widened the gap to the true residual, which is why the slender 30k-DOF solve-ladder pair stalled at 2.5e-6 / 2.0e-6. A mode is also accepted when its residual is within its own floor and the last subspace pass shrank it by less than half. The measured residual is still exported unchanged. The mode is listed in `precisionLimitedModes` with its floor, and `precisionLimitWarning` names it in the result warning. On well-conditioned parts the floor is far below `1e-6`, so the criterion is unchanged there. Inner CG non-convergence or singular constrained systems must produce an explicit insufficient-supports error naming the Supports step. A raw CG error is not an acceptable user diagnostic.

## Per-Component Fixed and Symmetry Supports (plan 036 R1.4)

Development-grade. The closed-form, unit-equivalence and balance gates below pass in `pnpm test`; the browser run that exercises a symmetry half model in the app was manual and is not part of CI yet. In that run (Chromium, 2026-11-13) the `box-with-bore.step` fixture got a fixed −X face, a symmetry support added through the Supports panel on the −Y face (the panel and row both reported "holds Y"), and a 500 N load on the +X face; it meshed with gmsh-wasm and solved in the browser with a 500 N reaction and no page errors.

- A fixed support holds any non-empty subset of the global X, Y and Z displacement components. Without a stored component list it holds all three, exactly as before.
- A symmetry/roller support holds only the component normal to its face. Version 1 has no local coordinate systems: every solver surface facet of the face must lie within `SUPPORT_GEOMETRY_POLICY.symmetryAxisToleranceDegrees` (1°) of the same global axis (`packages/core/src/support-policy.ts`). A curved, tilted or multi-axis selection is rejected with an explicit error naming the measured angle; it is never snapped to the nearest axis. Skew symmetry waits for local coordinate systems (R1.7).
- Both become Core `fixed` boundary conditions with a component list, so reactions, provenance and result fields are unchanged.
- In a modal study a symmetry plane admits only modes that are symmetric about it; antisymmetric modes need the full model or an antisymmetry support.
- Symmetry supports on fewer than three orthogonal planes do not stop rigid-body motion on their own; the model still needs a fixed or other restraining support.

Gate (`apps/openfea-web/src/workers/symmetrySupports.test.ts`): the 180 x 24 x 24 mm steel cantilever (Tet10, 500 N tip load) meshed mirror-symmetrically about both mid-planes, so a cut model is exactly the retained part of the full mesh.

| Case | Supports | Tolerance | Measured |
| --- | --- | --- | --- |
| Half model, vertical tip load F/2 | Fixed root, symmetry on y = 0 | `SYMMETRY_MODEL_RELATIVE_TOLERANCE` 1e-6 | tip 0.176840 mm, peak 45.842 MPa; relative error 1.2e-13 and 4.7e-13 |
| Quarter model, vertical tip load F/4 | Fixed root, symmetry on y = 0, antisymmetry on the z = 0 neutral plane (fixed X and Y only) | 1e-6 | relative error 1.3e-12 and 2.1e-12 |
| Quarter model, axial tip load F/4 | Fixed root, symmetry on y = 0 and z = 0 | 1e-6 | relative error 2.7e-11 and 4.8e-11 |
| Half model in mm-N-s-MPa vs m-N-s-Pa | As above | `UNIT_EQUIVALENCE_RELATIVE_TOLERANCE` 1e-6 | 9.5e-14 (tip), 1.3e-12 (stress), 2.2e-11 (reaction) |
| Reaction balance | Full, half and quarter | `REACTION_BALANCE_RELATIVE_TOLERANCE` 1e-6 | |sum of reactions| = F, F/2, F/4 to within 1.3e-11 |

A vertical load is antisymmetric about the neutral plane, so the quarter model needs the antisymmetry condition (in-plane components held, normal free) there, not a symmetry support. The full model's tip deflection is within 0.8% of Timoshenko beam theory (0.1782 mm); its peak stress includes the clamped-root corner concentration.

## Elastic (Foundation) Supports (plan 036 R1.5)

Development-grade. The closed-form, unit-equivalence, balance and modal gates below pass in `pnpm test`; the in-app browser run was manual and is not part of CI yet. In that run (Chromium, 2026-11-13) the `box-with-bore.step` fixture, held only by an elastic support added through the Supports panel on its −Z face (0.05 and 0.02 N/mm³), meshed with gmsh-wasm and solved in the browser under a 500 N load with a 500 N reaction and no page errors.

- Model: a Winkler foundation. Each support face carries independent linear springs per unit area: `normalStiffness` along each facet's normal and `tangentialStiffness` in its tangent plane (N/m³ in `m-N-s-Pa`, N/mm³ in `mm-N-s-MPa`). The springs pull as well as push (no lift-off or contact) and do not spread load through the foundation.
- Assembly (`packages/solver-cpu/src/elastic-support.ts`): the consistent face matrix k∫NᵀN dA ⊗ (k_n nnᵀ + k_t (I − nnᵀ)) per facet, exact for Tri3 and straight-sided Tri6 facets (A/12 and A/180 closed forms; Tri6 corner rows sum to 0 and midside rows to A/3, matching the consistent load vector). It is symmetric and positive semidefinite per facet and positive definite on the face DOFs when both stiffnesses are positive, so a part held only by such a face has no rigid-body modes. Static, dynamic and modal solves include it.
- Reactions: the reported support reaction includes the foundation force −K_found·u, so a part held only by springs reports the full reaction.
- A study held only by elastic supports needs one with both stiffnesses positive; otherwise validation and eligibility refuse it before solving.

Gates (`packages/solver-cpu/tests/elastic-support.test.ts`, `apps/openfea-web/src/workers/elasticSupport.test.ts`): a 100 x 100 x 50 mm steel block (ν = 0, so the state is exactly uniaxial) on k_n = 2e8 N/m³, k_t = 1e8 N/m³ under a 1 kN top load.

| Case | Tolerance | Measured |
| --- | --- | --- |
| Base settles F/(k_n A) = 0.5 mm, top adds F h/(E A) (Tet4 and Tet10, solver level) | `FOUNDATION_CLOSED_FORM_RELATIVE_TOLERANCE` 1e-6 | worst nodal error 5.9e-11 |
| Product path (mesh-intake → adapter → browser solver, Tet10): top 0.500025 mm | 1e-6 | 2.1e-11 |
| mm-N-s-MPa (k in N/mm³) vs m-N-s-Pa | `UNIT_EQUIVALENCE_RELATIVE_TOLERANCE` 1e-6 | 2.2e-11 (displacement), 4.6e-11 (stress), 2.6e-11 (reaction) |
| Reaction balance, block held only by the foundation | `REACTION_BALANCE_RELATIVE_TOLERANCE` 1e-6 (1e-8 at solver level) | 2.1e-12 |
| Modal, foundation only: six modes, none near zero; bounce mode √(k_n A / m)/2π = 113.61 Hz | every mode > 0.1 × bounce; bounce within 1% | 62.9, 63.0, 79.1, 113.61, 125.8, 127.1 Hz (bounce error 8e-6) |

The pre-R1.5 fixture (`pre-elastic-supports-study.json`: base held in Z, symmetry on x0 and y0) reads unchanged and compresses exactly F h/(E A) (error 7.9e-11).

## Reference Benchmarks

`packages/solver-cpu/tests/reference-benchmarks.test.ts` solves standard problems with known answers on structured meshes. The meshes come from `packages/solver-cpu/tests/structured-mesh.ts`, which splits a mapped block of hexahedra into tetrahedra and puts Tet10 midside nodes on the curved surface.

| Case | Mesh | Reference | Measured error | Test tolerance |
| --- | --- | --- | --- | --- |
| Constant-stress patch, interior distorted by up to 10%, straight edges | 162 Tet10 | the applied stress | 3e-13 | 1e-10 |
| Same patch with curved interior edges | 162 Tet10 | the applied stress | 0.35% | 0.5% |
| NAFEMS LE1, σyy at D | 1,440 Tet10, 9,225 DOF | 92.7 MPa | −0.16% | 0.4% |
| NAFEMS LE10, σyy at D | 2,304 Tet10, 11,475 DOF | −5.38 MPa | 0.26% | 1% |
| Thick cylinder under internal pressure, hoop stress at the bore | 1,152 Tet10, 6,375 DOF | Lamé, plane strain | 0.34% | 0.5% |
| Same cylinder, bore displacement | same | Lamé, plane strain | 0.016% | 0.05% |
| Cantilever under self-weight, tip deflection | 1,920 Tet10, 9,963 DOF | Timoshenko beam | −0.01% | 0.05% |
| Same cantilever, Tet4 | 15,360 Tet4, 9,963 DOF | Timoshenko beam | −11% | 12% |

Tet10 stiffness uses a four-point rule. It is exact for straight edges and approximate for curved ones, which is why the curved patch does not reach rounding level.

### Bearing load

The gate is a ring in plane strain: inner radius 10 mm, outer radius 30 mm, thickness 5 mm, E = 210 GPa, ν = 0.3, rim held, and 10 kN on the hole towards +X. The peak pressure is `2F / (π r t)` = 127.32 MPa. The exact answer is a Fourier series of the Airy stress function; a separate p-version finite element solution agrees with it to 4e-8 in displacement and energy and 7e-7 in stress.

| Quantity | Exact | Tet10, 6 × 24 cells over half the ring |
| --- | --- | --- |
| Displacement of the hole along the load at 0°, 90°, 180° | 5.72105, 1.20325, 0.121723 µm | 0.02%, 0.03%, 0.09% off |
| Displacement across the load at 90° | 0.380346 µm | 0.05% off |
| Hoop stress on the hole at 0°, 45°, 90°, 135° | 25.391, 27.285, 49.942, 9.797 MPa | 0.6%, 0.6%, 7.8%, 0.8% off |
| Strain energy | 28.2449 N·mm | 0.004% low |

The hoop stress has a kink at 90°, where the pressure ends, so a mesh rounds its highest value off: 15% on a mesh half as fine. Tet4 strain energy is 4.3% low on 5 × 20 cells and 1.2% low on 10 × 40.

The nodal forces add up to the load within 1e-11 and have no moment about the axis within 1e-10. That includes a bore with a keyway over 33° of it at any angle to the load, a hole in a plate that gets thicker to one side, and an open half-round seat up to 88° from the load. The pressure is then the smallest one, in the mean square, that has the load as its resultant, and with 40 elements around half a hole its peak is within 0.5% of the closed form. Close to the edge of a seat it needs such a mesh: with 12 elements the peak at 88° is 5% off. It rises steeply towards the edge of a seat: 1.2 times the peak of a complete hole at 45°, 6 times at 80° and 30 times at 88°. A load that points out of the wall, or along the cut of a split hole of which only one half is selected, is refused. So is one straight into an opening of 135° or more, because next to nothing presses on it.

The exception is half of a symmetric part, where the mesh ends at the plane through the axis and the load: no more than 1° beyond it, or short of it by at most a tenth of the radius with a cut that runs along the load. There the pressure stays in line with the load and also pushes sideways, by `2/π` of the load on half a plain hole, because the other half would balance it. The symmetry support takes that force, and the result carries a note. A whole part that ends at this plane, such as a seat loaded along its rim, looks the same to the solver, so read that note.

A face counts as a cylinder when its corner nodes lie on one within 1% of the depth of the arc, and never more than 1% of the radius. A load that leans by up to 1° keeps its small part along the axis, spread like the pressure.

The bearing pressure of a real pin also depends on its fit: a tight or stiff pin spreads the load differently, and a loose one concentrates it.

## Stress Recovery and Error Estimate

Tet10 stress is evaluated at the Gauss points and extrapolated linearly to the element's nodes. Nodal stress is the volume-weighted average of the elements around a node, taken within one material. The surface von Mises, principal, maximum shear and safety-factor fields are all computed from that averaged tensor. Where two materials meet, each side of the surface has its own nodes and shows its own stress and yield strength. Reported peak stress and minimum safety factor still use the highest unaveraged element value.

Static results carry an optional `stressErrorEstimate` diagnostic: the Zienkiewicz–Zhu estimate, which compares the averaged stress with the raw element stress in the energy norm and gives the difference as a percentage. It measures the discretization error of the whole model, not of the peak stress. On the thick cylinder meshes above and half as fine, it is between 14% below and 28% above the true energy error for Tet4 and Tet10. It does not see errors in loads, supports or material data, and near a singularity it falls only slowly with refinement.

Dynamic analysis moves supports with a prescribed displacement along the load profile. A slow ramp ends at the static answer within 0.1%.

## Benchmark Matrix

| Case | Model | Material | Load and support | Expected behavior |
| --- | --- | --- | --- | --- |
| Simple cantilever static | Connected Tet4 block | Linear elastic validation material | Fixed left face and transverse right-face force | Reaction force balances applied force, displacement/stress are finite and positive, safety factor is finite, fields are non-empty, and the solver surface mesh is connected. |
| Simple cantilever dynamic | Same connected Tet4 block | Linear elastic validation material with density | Fixed left face and ramp or step right-face force | Dynamic frame count matches the requested cadence, frames are unique, velocity/acceleration fields are present, fields are non-empty, and no frame is reused as a fake response. |
| Cantilever symmetry half/quarter models | Mirror-symmetric Tet10 cantilever and its cut halves/quarters | Steel (E 200 GPa, ν 0.29) | Fixed root plus symmetry (and, for a vertical load, antisymmetry) supports on the cut planes | Tip deflection and peak stress match the full model within 1e-6; reactions balance the applied share of the load; a face more than 1° off an axis is rejected. |
| Block on elastic foundation | Structured Tet4/Tet10 block | Steel, ν = 0 | Elastic support (k_n, k_t) on the base, total load on the top; also modal with no load | Settlement F/(k_n A) and compression F h/(E A) within 1e-6; mm/m equivalence; reaction equals F; modal has no zero-frequency modes and the bounce mode matches √(k_n A / m). |
| Simple cantilever modal | Connected Tet10 beam | Linear elastic validation material with density | Fixed left face; no loads | First bending frequency is within 10% of Euler–Bernoulli theory, returned shapes are M-orthogonal, and every returned scaled residual is at most `1e-6`. |
| Pressure patch | Connected Tet4 block | Linear elastic validation material | Pressure on right face with explicit direction | Reaction force balances `pressure * surface area`; result provenance is computed production provenance. |
| Surface traction patch | Connected Tet4/Tet10 block | Linear elastic validation material | Vector traction on one surface | Tri3/Tri6 integration balances `traction * surface area` and conserves direction. |
| Volume force | Connected Tet4/Tet10 body | Linear elastic validation material | Vector force density on an explicit element set | Tet4/Tet10 nodal forces balance `force density * volume` and do the exact work on quadratic displacements. |
| Remote wrench | Nondegenerate selected surface | Linear elastic validation material | Total force and explicit remote point | Rank-checked distribution balances requested resultant and remote-point moment; degenerate selections fail. |
| Bearing load | Whole and split bores, bores with a keyway, a tapered plate, open seats, pins, half models and slanted axes, Tet4 and Tet10; a half ring in plane strain | Linear elastic validation material | Total force across the axis of a hole or pin | Resultant equals the load within 1e-11 and the moment about the axis is zero within 1e-10; the ring matches its exact solution; flat, domed and conical faces, axial loads and loads out of a seat fail. |
| Equivalent bolt preload | One connected static model with opposing faces | Linear elastic validation material | Axis and positive preload force | Equal/opposite tractions have zero net force and moment; invalid normals/centroids and dynamic use fail. |
| Payload mass | Connected Tet4 block | Linear elastic validation material with density | Body gravity equivalent of payload mass | Reaction force balances `mass * 9.80665`; no preview or local estimate fallback is used. |
| Bracket actual mesh static | Connected bracket Tet4 Core mesh artifact | Steel fixture material | Fixed base-mount surface and load on upright surface | Static result uses `actual_volume_mesh`, has connected surface output, finite stress/displacement/safety/reaction values, and non-empty fields. |
| Bracket actual mesh dynamic | Same connected bracket Tet4 Core mesh artifact | Steel fixture material with density | Dynamic ramp load on upright surface | MDOF dynamic result uses `actual_volume_mesh`, contains multiple unique frames, connected surface output, and production provenance. |
| Disconnected mesh rejection | Two disconnected Tet4 bodies without contact/tie metadata | Linear elastic validation material | Any nonzero load | The solve fails with disconnected-body diagnostics before solving. |
| Bracket without actual volume mesh | Bracket sample display model | Aluminum 6061 | Fixed base mounting face and top face load | OpenFEA Core Preview solving is rejected with an actual-volume-mesh diagnostic; the production path meshes the bracket in-browser first. |
| Bracket with actual volume mesh | Connected Tet4 Core mesh artifact | Aluminum 6061 | Mesh-bound supports and loads | Result may be labeled production FEA only with `actual_volume_mesh`, `computed`, and one connected component. |
| Material swap | Same cantilever block | Aluminum 6061 vs PETG or titanium | Same load/support | Dynamic response changes with density and damping. |
| Load scaling | Same block | Aluminum 6061 | Compare 1 N vs 2 N | Linear static response scales with load. |
| Dynamic cadence | Same block | Aluminum 6061 | `timeStep=0.005`, `outputInterval=0.01`, `endTime=0.025` | Frames appear at `0`, `0.01`, `0.02`, and final `0.025`. |
| Static signed combination | Connected Tet4 block | Linear elastic validation material | Two shared-support cases with positive and negative factors | The factored loads are solved together, so every field matches a direct solve. The factors apply to loads only: supports keep their prescribed displacements. |
| Dynamic case isolation | Connected Tet4 block | Linear elastic validation material with density | Two cases sharing supports but carrying different loads | K/M is assembled once; both cases start from zero state, stream in order, and persist as separate transient records. |
| Static convergence ladder | Same static case remeshed coarse, medium, and fine | Same material and supports for every rung | Max displacement and unaveraged peak stress; optional probe in solver-frame millimetres | Working mesh/results stay unchanged; actual DOF rises strictly; observed order and Richardson estimate give each quantity its own verdict; over-limit meshes skip before solving. |

## Beam Theory Comparison

Use the simple cantilever cases as a coarse regression check against elementary beam theory, not as a certification-quality benchmark. For a rectangular cantilever with length `L`, modulus `E`, second moment of area `I`, and transverse tip load `F`:

- Tip displacement target: `delta = F * L^3 / (3 * E * I)`.
- Fixed-end bending stress target: `sigma = F * L * c / I`, where `c` is half the beam height.
- Reaction force target: the reported reaction magnitude must balance the applied load within solver tolerance.

The validation mesh is intentionally coarse Tet4 geometry, so displacement and stress checks use broad ranges. The strict checks are finite values, correct sign/direction behavior, reaction balance, non-empty fields, connected solver surface mesh, production provenance, and no preview/local fallback.

## Known Limitations

- The local validation suites use compact Tet4 and Tet10 fixtures; they are production-path regression suites, not mesh-convergence studies.
- Bracket validation uses a compact actual Core mesh fixture. Larger imported brackets still require a real Core volume mesh (generated in-browser) before solving.
- Modal validation reports partial convergence honestly. Passing the cantilever benchmark does not certify convergence or physical fidelity for arbitrary geometries.
- Result budgets compact visualization fields and frame payloads only. Engineering summary values such as max stress, max displacement, safety factor, and reaction force must remain full computed values.
- The local solver must fail with diagnostics when the model cannot be solved exactly. No local estimate fallback or CalculiX rerun path is permitted.

## How Hot a Part Can Be

The material library holds no temperature limits, and a linear heat study has none either: enough heat into a small acrylic part gives thousands of degrees. The answer of a heat study is therefore never a Yes once the warmest place passes the melting point of the last solid of its kind in the library. This is an upper bound for a result that cannot be real, not a service temperature, which lies far below it for most plastics.

| Bodies | Limit | Source |
| --- | --- | --- |
| All of plastic, composite or resin | 343 °C, where PEEK melts | Victrex PEEK 450G data sheet (ISO 11357) |
| Any of metal, or of a kind that is not known | 1,670 °C, where titanium grade 5 (Ti-6Al-4V) melts: 1,943 K | A. Cezairliyan, J. L. McClure, R. Taylor, *Thermophysical measurements on 90Ti-6Al-4V alloy above 1450 K using a transient (subsecond) technique*, J. Res. Natl. Bur. Stand. 81A (1977) |

Below the limit the list of checks says that the material data does not tell how hot the part may get.

## Hard Failure Rules

Validation fails if any of these conditions are found:

- Complex geometry receives OpenFEA Core Preview, `structured_block_proxy`, or `computed_preview` provenance and is displayed as valid FEA.
- Complex geometry receives production FEA labels without `actual_volume_mesh`, `computed`, and a single connected component.
- An OpenFEA Core Preview dynamic result reports `reactionForce: 0` while nonzero loads exist without a reaction-force diagnostic.
- Static results omit stress, displacement, or safety-factor fields.
- Dynamic results omit velocity or acceleration frames.
- Modal results contain unconverged modes, displacement units, non-vector shapes, or omit requested/converged counts.
- A load is unassigned or repeated across cases, a combination references another combination, or a dynamic study contains combinations.
- A combination is added up from the results of its cases instead of solved with its factored loads.
- Legacy or retired backend settings are exposed as selectable runtime options instead of being normalized to the local backend.
- New work is dispatched to any retired OpenCAE Core Cloud surface (guarded by `scripts/cloud-retirement-guard.test.mjs`).
