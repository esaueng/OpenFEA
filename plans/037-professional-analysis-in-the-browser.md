# 037 — Professional analysis in the browser

## Status

Written on 2026-12-22 against `main` at `9e7786d`, at the maintainer's request
for a first-principles look at the whole system: numerics, interface and
language. The work marked **Done** below landed with this plan; anything not marked is
not built.

This plan replaces the ordering in plan 036. Plan 036 stays the specification
for the items it describes.

## The short answers

| Question | Answer |
| - | - |
| Do we need our own FEA kernel? | Yes, for the numerics only: factorization, eigenvalues, element matrices, material laws. No existing solver fits a browser and our license. See [the decision](../docs/architecture/numerical-kernel.md). |
| Rewrite the project in another language? | No. Rust where time is spent in loops over numbers, TypeScript everywhere else. Rewriting the interface or the study model would change no result and no solve time. |
| Replace Gmsh or OpenCASCADE? | No. They are the parts that would take years to match. |
| Can it be on par with Ansys or Abaqus? | No, and it is the wrong target. Explicit dynamics, composites, fluids and large assemblies need another product. |
| What is reachable? | The scope of a mid-range desktop package (static, contact, yielding, buckling, vibration, thermal stress), on parts up to a few hundred thousand unknowns, with better guidance and evidence than those packages give. |
| Why would someone choose it? | It runs locally, at once, with nothing to install and no model leaving the computer. And it says how far to trust a result. |

## Principles

1. **Evidence before breadth.** An analysis type ships with published or
   closed-form cases in CI. The common complaint about simulation tools is
   "I cannot tell whether to believe it"; adding features does not answer it.
2. **One description per concept.** A study, support, load or result type is
   one registry entry that the forms, validation, reports and tests read. A
   contract test walks every entry.
3. **One mental model.** The outline of the study is the navigation. Guidance
   sits on the outline; there is no separate beginner mode.
4. **Say what was assumed.** Defaults the user did not choose, approximations
   and unconverged peaks are stated next to the result and in the report.
5. **Honest limits.** A model that is too large or a load that is too high
   gives a sentence that says so, before or instead of a number.

## Where the paid packages stand

Taken from vendor documentation in December 2026.

| Need of a bracket engineer | Entry packages | Mid-range | OpenFEA after this plan |
| - | - | - | - |
| Linear static, mesh control, report | yes | yes | yes |
| Vibration modes | some | yes | yes |
| Contact that opens, with friction | rare | yes | yes, small sliding |
| Yielding | no | top tier only | yes, small strain |
| Linear buckling | no | yes | yes |
| Thermal with convection, thermal stress | some | yes | yes, one-way |
| Frequency response | no | top tier only | yes, by modes |
| Error estimate, convergence | some | yes | yes |
| Fatigue | some | yes | not yet |
| Large displacement | no | top tier only | not yet |
| Shells and beams | some | yes | not yet |

## Work

### A. Numerics

| # | Item | State |
| - | - | - |
| A1 | Sparse direct solver, block Lanczos, threads, in Rust and WebAssembly. | **Done.** ADR and `packages/kernel`. |
| A2 | Static, modal, transient and thermal solves on the kernel; iterative solver kept as fallback and check. | **Done.** |
| A3 | Contact with separation and friction (mortar, augmented Lagrangian), ties between different meshes. | **Done**, small sliding. Hertz case in CI. |
| A4 | Yielding (von Mises), also with contact. | **Done**, small strain. The solver has linear hardening; the app offers none, because no library material has a sourced value (D3). |
| A5 | Linear buckling. | **Done.** Euler column in CI. |
| A6 | Frequency response by modal superposition. | **Done.** |
| A7 | Thermal expansion, convection. | **Done.** One-way coupling. |
| A8 | Stress error estimate (Zienkiewicz–Zhu). | **Done** as an indicator. |
| A9 | Limit the model by predicted factor memory instead of a count of unknowns. | **Done.** A count of unknowns still ends it, for the memory that everything else needs: 500,000, and 1,000,000 with A10. |
| A10 | p-multigrid conjugate gradients for chunky parts above 300,000 unknowns. | **Done** for static and heat studies, from 30,000 unknowns ([the method](../docs/architecture/numerical-kernel.md#multigrid-for-large-models)). They go up to 1,000,000 unknowns, and the mesh sizes offered follow. |
| A11 | Large displacement and rotation, total Lagrangian, on the same Newton loop. | After D1 and B3. |
| A12 | Shells, then beams, with a mid-surface workflow. | Needs its own plan; the geometry side is the hard part. |
| A13 | Bolt pretension with a real section and contact, replacing the equivalent load. | After A11. |

### B. Evidence

| # | Item | State |
| - | - | - |
| B1 | Published cases (NAFEMS LE1, LE10, LE11, FV32, T4 and similar) as CI gates and in the in-app gallery. | **Partly done.** `docs/validation/README.md` lists what is covered. |
| B2 | A result-quality card: element order, equilibrium, stress jump, convergence, flagged elements. | **Done.** |
| B3 | Automatic refinement driven by A8, and a verdict when a peak does not converge. | Next. |
| B4 | A list of assumptions the user did not confirm, printed in the report. | Next. |

### C. Interface

| # | Item | State |
| - | - | - |
| C1 | Outline of the study on the left, inspector on the right. | **Done.** |
| C2 | Several studies in one project, with duplicate and compare. | **Done.** Figures are compared, not fields side by side. |
| C3 | Run history per study. | **Done.** Figures and setup changes; only the latest run keeps its fields. |
| C4 | Command palette and context menus over one list of commands. | **Done.** |
| C5 | Project library in browser storage in place of the single autosave slot. | **Done.** |
| C6 | Section contours from the volume result. | **Done.** Hidden while an animation plays. |
| C7 | Path plots and linearized stress. | Next. |
| C8 | Typed units in fields (`5 kN`). | **Done.** |

### D. Loads and materials

| # | Item | State |
| - | - | - |
| D1 | Bearing load, cylindrical coordinate systems, remote displacement (036 R1.6–R1.8). | Bearing load **done**, with directions typed as X, Y and Z for every load. The other two are next. |
| D2 | S-N fatigue as post-processing, labelled strictly. | After D1. |
| D3 | Tabulated hardening curves with a stated source per material. | After A4 has users. |

## The interface

Plan 035 put seven steps in the top bar and removed the left column. That suits
one static study. It cannot show several studies, load cases, contacts or runs,
and those are what separates a professional tool from a wizard. **This plan
reverses that placement** and keeps the rest of 035: one question per step in
plain words, results that lead with the answer, and nothing taken from
experienced users.

```
Project
  Geometry          bodies, named selections
  Study 1 · Static  ready / 2 to fix
    Material
    Supports        Fixed 1
    Loads           Force 1 · 500 N
    Connections
    Mesh            medium · 41,000 nodes
    Results         run 3 · current
  Study 2 · Buckling
```

- The outline shows items, their values and their state. A problem on an item
  shows on its parents too.
- The inspector edits the selected item. It does not repeat the lists.
- Selecting in the outline highlights the faces in the viewer and never moves
  the camera.
- "Next: add a support" stays visible for people who want to be led.
- Narrow screens open the outline as a drawer.

## Pushback

- **Do not chase a million unknowns with a direct solver.** The factor of a
  solid cube that size needs 18 GB; a browser tab has 4. A10 is the way up, for
  static and heat studies only, and for most brackets 100,000–300,000 unknowns with a good local mesh are enough.
- **Do not add physics faster than evidence.** Each new analysis type is a
  promise that someone may rely on for a part that carries a person.
- **Do not promise certification.** Results help to choose a design. They do
  not replace a test or a responsible engineer, and the wording stays that way.
- **Do not build a cloud solver to look bigger.** It would give up the one
  clear advantage and bring back the cost and privacy questions that
  `docs/cloud-retirement.md` closed.

## Decisions for the maintainer

| # | Question | Recommendation |
| - | - | - |
| 1 | Accept the outline and inspector in place of the stepper of plan 035? | Yes, for the reasons above. **Accepted.** |
| 2 | Is the audience engineers who know what a load case is, or people new to analysis? | Engineers first. Plain wording serves both. |
| 3 | What comes first after this plan: larger models (A10), large displacement (A11) or shells (A12)? | D1 and B3 before any of them, then A11. **Started with the bearing load of D1.** |
