# OpenFEA Architecture

OpenFEA's production workflow runs in the browser. There is no separate API server; the Cloudflare Worker serves the app and a small set of non-solve routes.

## Production path

- The React/Vite web app owns CAD import and analytic part creation, study setup, meshing, solving, local project save/open, result visualization, and reports.
- Browser workers run geometry/mesh and OpenFEA Core solve jobs. localStorage and IndexedDB persist workspace state and completed results; portable project files embed geometry and saved results.
- The service worker caches app and analysis assets. The app reports offline readiness only after installation completes.
- Chrome can abort script requests of a healthy page. Every lazy chunk loads through `loadModule`, which tries once more, and `startup-recovery.js` does the same for the entry script. [Aborted module loads](module-load-failures.md) has the cause and the evidence.
- The Cloudflare Worker serves static assets, health routes, consent-gated client-encrypted recovery backups, and the Glimpse analytics relay. It stores no plaintext project snapshot or decryption key. Aggregate backend metrics and optional browser analytics follow the controls in [Glimpse integration](../glimpse.md).
- `pnpm build:cloudflare` builds Core and the web app. Core packages resolve from this repo's emitted `packages/*/dist` exports.

CAD entities remain the source of truth. Mesh entities are generated artifacts. Results and reports are immutable study-run artifacts. Loads, supports, contacts, and named selections bind to CAD topology references.

## Numerical kernel

Factorization, multigrid, eigenvalues and element matrices run in `@openfea/kernel`, a Rust module compiled to WebAssembly that uses helper threads inside the solve worker. [Numerical kernel](numerical-kernel.md) records why it exists, what was rejected and where its limits are.

## STEP reader

`occt-import-js` reads STEP files for the 3D view and for picking faces. `@openfea/cad`, which is Remus compiled to WebAssembly, can take over behind a switch, and is used only for files where both find the same faces. [STEP reader](step-reader.md) has the reasons and what is missing.

## Mesher

`@openfea/mesher`, written in Rust, meshes STEP files with one body or several. Where it refuses a part, the app says why. Gmsh is a reference of the tests and not part of the app. [Mesher](mesher.md) has the method, the measured accuracy, how the app uses it, and what it cannot do.

## The package for other apps

`packages/engine` is the mesher and the solver as one package that another app pins to a commit, with its built files committed. It is built from `libs/openfea-engine`, over the same code that the app runs, and the app itself does not use it. [Its README](../../packages/engine/README.md) is the contract, and [the one of its sources](../../libs/openfea-engine/README.md) says how it is built and proved.

## Solver Boundaries

Static, dynamic, and modal structural studies run through OpenFEA Core with explicit attribution. `BROWSER_SOLVE_LIMITS.maxDofs` is the code authority for the guarded product ceiling, currently 1,000,000 DOF for linear static and heat studies (less on a device with under 8 GB of memory), and is passed by `@openfea/solve-pipeline` into every solver call. The solver stops every other study at 500,000 DOF, and below that the memory of its factorization decides, which depends on the shape of the part; [Architecture of the Core](../core/ARCHITECTURE.md#resource-boundaries-and-limitations) explains both limits. The cross-browser scale benchmark exercises approximately 100,000 DOF; it is a validation checkpoint, not performance certification of either ceiling. The built-in block models are meshed with a structured tetrahedral grid of the exact block (`structured_block_core`) and are computed FEA; proxy meshes (`structured_block_proxy`, `display_bounds_proxy`) and preview solvers stay labeled preview-only. Complex geometry is blocked from that path unless an actual connected Core volume mesh artifact is available, in which case the result can carry actual-volume-mesh FEA provenance.

Dynamic and modal analysis share sparse stiffness, constraint reduction, and positive HRZ lumped-mass assembly. Modal analysis starts from the kernel's Lanczos vectors, polishes them by shift-invert subspace iteration and returns only modes that satisfy the scaled residual tolerance. An inertia count reports any mode that was missed. A mode whose residual has stalled at its double-precision rounding floor above that tolerance also counts, and is labelled in `precisionLimitedModes` (see `docs/validation/README.md`). Its normalized vector fields use the same deformation renderer as displacement, while the web app creates 24 phase frames without storing duplicate solver output.

## Run Variants And Linear Reuse

Structural load cases own only load membership. Geometry, supports, material, mesh, and solver settings remain on the study, so every case necessarily shares the same constrained system. Static batches assemble, reduce and factor `K` once and solve every enabled case and combination with the same factor. A batch whose factor does not fit in memory is refused; only a single solve goes to conjugate gradients. A combination is a solve of its own: the loads of its cases, each times its factor, in the order of the study. Results are never added, so contact and yielding need no exception. The factor of a temperature applies to its difference from the stress-free temperature; imposed support movements are not factored.

The app shows cases and combinations as one kind of thing, columns of a table with a factor for each load. `loadColumns.ts` in `libs/openfea-study-core` is the only place that knows how a column is stored. Columns stay plain cases while each load is in one of them in full. Otherwise a column is a combination, over cases that hold one load each where it needs them apart. Those cases have the id `load:<load id>`, are switched off, and are neither shown nor solved.

Static envelopes keep pointwise maximum von Mises, the displacement vector from the variant with the largest nodal magnitude, and compact integer arrays that map each surface node to its governing case or combination. Run and variant ids both participate in field-selection, probe-topology, and packed-playback identities.

Dynamic cases reuse one K/M preparation, one factor per time-step size and the Rayleigh calibration but start each transient solve from independent zero displacement, velocity, and acceleration. The solve worker posts each completed case immediately. The web app writes each transient case to a separate IndexedDB record and retains only the active case payload in memory; cancellation or batch failure removes partial records.

## Static Mesh Convergence

Static convergence studies are project records, not run variants. The browser clones one selected load case and executes `coarse -> medium -> fine` through isolated mesh and solve jobs, leaving the working study's mesh and active results unchanged. Each generated mesh is preflighted through the Core adapter for actual node, element, total-DOF, and free-DOF counts before solving. The guarded product ceiling for the study is imported from the lightweight `@openfea/solve-pipeline/limits` entry point and an over-limit rung is persisted as skipped instead of entering the worker.

The orchestrator retains only compact rung metrics: requested preset, actual mesh size and counts, peak displacement, raw element peak von Mises stress and where it sits. A displacement probe at a point the user gives is optional. It reuses the result probe's barycentric vector interpolation on the nearest solver-surface triangle, and a point too far from the surface leaves a reason instead of a value. Full mesh and result fields remain transient to each worker job and are not attached to the convergence record.

## Advanced Load Assembly

All surface loads share one facet-integration boundary. Total face force, pressure, and surface traction are converted to a physical facet resultant and integrated with Tri3/Tri6-consistent nodal weights. Facet integrals follow the curve of quadratic facets, and a pressure without a direction pushes into the material along the local normal. Gravity and body force density are integrated over the selected elements with consistent shape-function weights; positive HRZ lumping is used for mass only. Each path records the actual area or volume and assembled resultant so force conservation is observable at the solver boundary.

Bearing load assembly (`packages/core/src/bearing-load.ts`) fits one circular cylinder to the selected facets and integrates `p₀ cos θ` over the half that the load presses on. The pressure is turned until its resultant is the load, because a mesh, a keyway or a tapered wall is not even around it; `bearingAmplitude` does this for the mesh and for the pressure shown in the form. The fit, not the CAD metadata, decides whether the face is a cylinder, so an imported mesh works too. The nodal forces have no moment about the axis. Only where the mesh ends at the plane through the axis and the load, as in a half model, does a sideways force stay, with a note. Because the pressure can only push, a study refuses a load combination that would reverse it.

Remote force assembly treats the selected face as a distributed wrench. It solves the area-weighted minimum-norm nodal distribution subject to three resultant-force and three remote-point-moment constraints. Constraint rows are geometry-scaled before a pivoted 6x6 rank check; a degenerate selection fails instead of dropping moment equations. Diagnostics report requested and assembled force/moment plus their balance errors. The formulation does not create rigid MPC kinematics.

Equivalent bolt preload is a static load pair, not a contact model. Preflight requires two nonzero-area, separated, opposing surface sets on one connected structure and an axis aligned from the first centroid toward the second. Equal and opposite consistently distributed tractions must have zero net force and moment within scale-aware tolerance. The approximation omits contact, slip, and fastener stiffness and is labeled as such in UI and reports.

## Materials And Workspace Sections

Starter materials and optional project-scoped custom materials resolve through `@openfea/materials`. The same strict resolver is used by UI assignment, study validation, mesh intake, the browser Core adapter, and reports. An explicit dangling material ID is an error; no solver boundary substitutes a default material. Custom values are stored canonically in Pa and kg/m³, are marked user-supplied/unverified, and remain local to the owning project.

## Result Viewer

`CadViewer.tsx` is the entry the workspace lazy-loads; its scene is built from the modules under `components/viewer`. `viewer/results` draws the solver surface mesh and nothing else: a run without a stored surface mesh shows no contours.

- **Contours.** Each vertex carries the result value, not a color. The fragment shader looks the interpolated value up in a color table, so band edges are sharp and every color shown is one on the legend. Range, banding, and out-of-range colors change the table and two uniforms, never the geometry. Safety factor is interpolated as its reciprocal, because stress is what varies linearly.
- **Deformation.** `surfaceDeformation` in `resultDeformation.ts` is the only definition of the scale factor. It works in meters from the displacement field's own unit, so the factor does not depend on the display units, and it uses the run's peak displacement, so playing, pausing, and stepping through frames keep one factor. The `true_scale` mode draws the shape at 1:1. The vertex shader applies it.
- **Positions.** `positionsOf` in `state/positions.ts` says what a result can be gone through by: the saved moments of a run over time, or the 24 phases of a shape. The play row and the playback loop both use it. The loop gives the viewer its frames outside React and tells the store the position four times a second.
- **Element edges.** Edges come from the facet connectivity. A six-node facet is drawn as its three curved sides in two straight halves each, without the lines that only divide it for drawing.
- **Section.** A run also stores the solid mesh and its nodal fields as an optional `volume`. `sliceVolumeField` in `viewer/results/volumeSection.ts` cuts them with the section plane, so the cut face shows the result inside the part. A run without that data, and any section during playback, shows a hatched face instead.
- **Camera.** The view is fitted when the geometry changes or the user asks. Changing the workflow step, the result, or the playback frame does not move it.

The open-section plane belongs to workspace UI state rather than the project model. Three.js local clipping is applied only below explicit geometry roots, including mesh/result materials and line-based feature/undeformed edges. Boundary-condition glyphs, probes, dimensions, and labels are separate scene branches and are not clipped. The WebGL `Open section` label is therefore present in PNG exports without becoming portable project data. Report figures are taken without the section and its label (`captureBusy`), and the user's cut returns after them.
