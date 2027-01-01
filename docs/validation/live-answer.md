# Live answer

While a load of a static study is open, the answer follows it: its size on the
arrow, in the field or by the arrow keys. The figures are added up from loads
of the size 1 that were solved once. This page says when that is exact, how it
is checked and what it costs.

## What is added up

- A total is the field of the prescribed displacements, once, plus every unit
  load times its size and its factor in the load case. The stiffness is
  factorized once and kept in a worker.
- Forces, surface tractions, remote forces and own weight are solved along x, y
  and z, so another direction needs no new solve. Other loads keep the
  direction they have. A temperature counts from its reference.
- Stress is added as components, and the von Mises stress is taken last. For
  one changing load the square of it at an element corner is a parabola in the
  size of the load, and so is the square of the movement of a node.
- Another material, support, face or mesh gives another stiffness, and
  everything is solved again.
- How strong and stiff a printed part is depends on the layers its loads pull
  across, so its material is taken from the loads of the study and never from
  the unit loads. A load that is turned, or is pulled so far that it becomes the
  critical one, changes the material: there is no live answer until everything
  is solved again.
- Loads that cancel leave only rounding. A square below 1e-14 of the parts it is
  made of counts as zero.

It is not a run. It is not stored, is in no report or export, and says "Holds so
far" or "Misses your goal", never "Yes". It judges stress as an answer on a mesh
that has not been checked does, with the same places left out. The size it
"holds to" is rounded down and names the places that are left out at that size.
It is not said of a smaller load that already misses the goal, and not beside an
answer whose mesh check has settled a place the size leaves out.

The part follows in von Mises stress and in movement while a load is open. In
the other views, and in a section, it goes on showing the last run, and the
strip says so. The ends of the color scale stay those of the run, and what is
above them has a color of its own.

No live answer is given where loads cannot be added up: when parts can separate,
when the material can yield, for temperatures from another study, and for a load
of an older file whose unit is not the one the app stores. Then the
last answer stays, in grey and with its load, until the next run.

## Checks in CI

| Test | Compares | Allowed difference |
| - | - | - |
| `packages/solver-cpu/tests/unit-loads.test.ts` | Added unit loads with direct solves | 1e-10, and 1e-9 where bodies with meshes of their own are tied |
| `apps/openfea-web/src/state/liveFigures.solver.test.ts` | Safety factor, movement and verdict with runs of the app: one load, a turned load, two loads in cases and a combination, own weight with a temperature and a moved support, chosen distances from a corner, a printed part along two directions | 1e-6 of the value |
| The same file | The colors with those of a run of the pulled load, in both unit systems | 1e-5 of the highest value, as colors are single precision |

## Cost

Measured on 2026-12-28 in a cloud container with 4 cores and no graphics card.
Drawing there is done by the processor, so times on a computer with a graphics
card are lower. Chromium, production build, bracket sample on the meshes Gmsh
made of it then. Its presets have about twice as many unknowns now.

| Mesh | Unknowns | From opening the load to a live answer | Page script for each step |
| - | - | - | - |
| Medium | 20,988 | 1.1 s | 16–20 ms |
| Fine | 42,903 | 2.0–2.1 s | 17–19 ms |
| 2.9 mm | 108,624 | 5.7 s | 18 ms |

The first column of times contains a wait of 0.25 s for the study to settle.
With the live answer switched off, a step on the medium mesh takes 19 ms. The
time is spent on the page and on drawing. The colors take about 0.3 ms of it.
So the target of 16 ms is not met here with or without the live answer, and the
live answer is not what misses it.

With 108,624 unknowns the memory of the page grew by 0.9 GB, from 1.3 GB to
2.1 GB. In Node a factorization of 103,443 unknowns took 771 MB, and the fields
of one unit load 4.9 MB.

## Limits

- 120,000 unknowns, and fewer in proportion on a device that reports less than
  8 GB of memory. A larger part gets no live answer.
- The worker and its factorization go when the tab is hidden, when a run or the
  mesher starts, and 30 s after the load is closed. The solved fields stay, so
  sizes and directions still follow.
