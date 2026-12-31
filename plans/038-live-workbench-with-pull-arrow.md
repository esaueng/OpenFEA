# 038 — Live workbench with a pull arrow

## Status

Proposed on 2026-12-27 against `main` at `59191cf2` and accepted the same day, with
the recommendation for each of the five decisions.

| Increment | Status |
| - | - |
| 1 Pull the arrow | Done with this plan |
| 2 Live answer | Done, #269; measured in `docs/validation/live-answer.md` |
| 3 New look | Done, #267 |
| 4 Layout | Done, #270, leaner than first drawn: see [Increment 4 as built](#increment-4-as-built) |
| 5 Check this answer | Built: see [Increment 5 as built](#increment-5-as-built) |
| 6, 7 | Open |
| 8 Start screen and report | Done, #268; the maintainer still checks a PDF |

The maintainer chose this direction from five concepts: the live workbench, plus
the load arrow on the part from the "Islands" concept. The target screens are on
the maintainer's private design canvas, page "Workbench with arrow". They show
intent, not pixels.

## Brief

- **Goal:** easier to use, more intuitive, better looking.
- **The idea:** pull an arrow on the part and watch the answer change. The part,
  the settings and the answer are on one screen, and there is no Run step for
  the simple case.
- **For:** someone new to analysis. An engineer who uses it every day must not
  lose anything they have today.
- **Kept:** the honest-results rules, the answer words (Yes, Probably, Undecided,
  No), the stress ramp, stored files, units and solver behavior.

## What changes

1. **A pull arrow.** Drag the load arrow on the part to set its size. The slider,
   the number and the arrow are one value.
2. **A live answer.** Safety factor, stress and movement follow the drag.
3. **A mark where the goal is only just met.** It sits on the arrow's path and
   under the slider: "Holds to 3,418 N".
4. **One settings panel in reading order:** Made of, Held, Pushed, Goal, Mesh and
   solver. A section folds to one line when it is not being edited.
5. **The answer in a dock** under the part.
6. **One button, "Check this answer"**, in place of about five clicks through
   finer meshes.
7. **A new look:** light first, cobalt for what can be acted on, orange for past
   the goal, larger type, rounded cards.

## What is reversed, and why

| Today | This plan | Why |
| - | - | - |
| The frame has no color of its own; blue is left to the result scale (`theme/tokens.css`) | Cobalt for the main action, the arrow and the selection | A visible color says what can be acted on. The risk is confusion with the blue end of the ramp, so the arrow keeps an outline in the ground color, and increment 3 tests it on a loaded part. |
| Loads are purple (`--color-load`, `SCENE_COLORS`) | Loads are cobalt, orange past the goal | The arrow is now a control. |
| Outline always open on the left (037, decision 1) | Outline opens from the project name and can be pinned open | A part with one study does not need it. Several studies, contacts and runs do, so it stays and remembers its state. |
| IBM Plex, 2 px corners | Archivo, 10 px corners | The look on the canvas. |

## Rules for a live answer

These protect what a result means. They are part of the design, not polish.

- **A live answer never says Yes.** It says "Holds so far" or "Misses your goal".
  Only a check gives one of the four answer words.
- **It is exact only where the physics is linear.** A linear static study can be
  added up from solved unit loads. Contact that opens, yielding, dynamics,
  thermal, buckling and frequency studies cannot, so they solve on release, or on
  request when a run is slow. `needsNonlinearSolve` decides, not the interface.
- **Stress is added up as six components**, and von Mises is computed after that.
  Adding up von Mises values is wrong as soon as there are two loads.
- **It is not a run.** It makes no run-history entry, is not stored in the
  project file, and is never in a report or an export. Its data is marked as
  live, so no other tier can be read from it.
- **The mark needs a rule change.** Today `answer.ts` gives `loadMultiplier` only
  when the answer is not Undecided and every open place is accepted. The live
  mark is shown earlier, with "1 sharp corner left out" next to it. It is shown
  only while all loads scale together or one load is pulled, up to yield.
- **No invented figures.** While something is being solved, the previous answer
  is grey and says what it was for.

## Increments

One PR each, on its own branch cut from `main`. Order: **1 → 2 → 3 → 4 → 5 → 6 →
7 → 8**. Increment 8 does not depend on 5–7.

### 1 — Pull the arrow

Works in today's layout.

- A handle on the arrow of the open load, in `annotations/loadGlyphs.tsx`. The
  pattern for taking the pointer from the camera is `ShiftPanControls` in
  `camera/CameraControllers.tsx`.
- **Pull is relative:** twice the length is twice the force. The arrow returns to
  its normal length on release. It snaps to round steps; Shift gives fine steps.
- **The handle is the free end.** For a load that presses into its face that is
  the tail, so pulling away from the part always means more.
- Keyboard: Up and Down in the number at the arrow step it, Shift steps finely,
  Page Up and Page Down step by ten. The value follows while the key is held and
  is stored on release, so a hold is one undo step too. The number field already
  has the focus and the name, so the handle is no second tab stop. Escape during
  a drag or a hold restores the old value.
- One drag is one undo step. It stores through `entries.setQuantity`, and the box
  at the arrow (`EntryBox`) shows the value during the drag.
- Loads without one direction (pressure around a hole) have no handle.
- The direction stays in `DirectionSelect` for now.
- **Done when** the value stored after a drag equals the value shown, a drag on
  the arrow never turns the camera, a drag elsewhere always does, and
  `pnpm verify:step-selection-browser` passes.

### 2 — Live answer

- The solve worker keeps the factored matrix of the current mesh and supports and
  solves each load as three unit loads. `solveLinearVariants` already solves many
  cases on one factor; the new part is keeping it and returning the six stress
  components at the surface.
- The page adds up the fields for the current sizes and directions. No solve runs
  during a drag.
- Material density, supports, faces or mesh change: the unit loads are solved
  again. Own weight is one more unit load.
- Memory: drop the factor when the tab is hidden, when a run needs the room, or
  above a set number of unknowns. Then it solves on release.
- **Measure first.** Record solve time, memory and time per added-up frame for
  the samples and for 100,000 unknowns. Target: under 16 ms a frame. Above it,
  the figures follow the drag and the colors update on release.
- **Done when** an added-up result equals a direct solve of the same loads within
  solver tolerance for one load, two loads, a turned load and own weight. This is
  numerical code: it gets a reference test in CI and an independent review.

### 3 — New look

- `theme/tokens.css`: colors, corners, type, both themes. `SCENE_COLORS` gets the
  same load and ground values. The stress ramp does not change; the screen, the
  PDF and the exported viewer share it.
- Archivo is a new font file. It must fit `STATIC_ASSET_BUDGET_BYTES` and the
  offline precache, and Plex goes in the same PR if nothing uses it.
- **Done when** `verify:project-results-browser --layout-only` finds no new
  contrast, target or overlap fault at 1440, 1024 and 390 px in both themes, and
  the arrow is readable on a part colored to its limit.

### 4 — Layout

- `WorkspaceApp.tsx`: part on the left, one panel on the right, answer dock under
  the part. The top bar becomes three groups: project, what the part shows
  (Stress, Bent, Part, Compare), tools.
- The outline opens from the project name, over the part, and can be pinned. The
  `outlineDocked` preference already stores this; only its default changes.
- `AnswerStrip` moves into the dock. Its words, reasons and actions do not change.
- **Nothing is dropped.** The PR lists every control of today's workspace and
  where it is now. Tables, runs, connections and solver settings keep their
  sheets.

#### Increment 4 as built

[Plan 039](039-live-bench.md) replaces this layout.

The first version of this layout, with an outline, a panel and an answer strip,
still read as crowded. The maintainer asked for less, and for the most room for
the part, and chose this on 2026-12-28 for windows wider than 980 px:

- The part fills the window. At rest four things stand over it: one bar (project,
  what the part shows, undo, search), the number at the arrow, the answer in one
  line with one button, and the color scale with its highest value.
- The settings open under the project's name as five lines, and a form takes
  their place. There is no panel on the right.
- The outline is **All settings** in that card. The tables open from there and
  from the search; the row of tabs at the bottom is gone.
- The view cube is gone; its views are in the menu of what the part shows. Where a
  form asks for a direction, and with a section, a small marker names the axes. Labels
  of loads, supports and the highest value show when they are pointed at.

Up to 980 px the frame of a phone stays as it was; increment 7 looks at it.

### 5 — Check this answer

- One command chains what exists: solve, a finer mesh, and one finer still until
  the answer no longer changes or the limit is reached. The bracket sample took
  about 10 s in a local trial.
- It can be stopped, and it shows which step it is on.
- It never accepts a sharp corner by itself. If one is open, the check ends with
  that question and asks for a reason, as today.
- The result shows why it can be trusted: mesh, balance, yield, and what is left
  to look at.

#### Increment 5 as built

- The check takes the steps the answer itself asks for: a run if there is none,
  the comparison of three meshes for every load case, then a finer mesh. It stops
  once the answer has no such step left, at the ultra preset, or after making a
  typed element size smaller twice. "No longer changes" keeps the limits of the
  mesh check: 2% of movement and 5% of stress.
- A finer mesh is solved on a copy of the study. The study takes the mesh and its
  results together, as one undo step for each, if nothing the results depend on was
  changed meanwhile. Until then the project is not touched, so stopping, a failure,
  a reload or another part has nothing to take back. Text that is being typed
  meanwhile stays in its field.
- On the bracket sample in Chrome, four cores and software WebGL: 9.7 s for the
  comparison and 9 s for the ultra mesh, after the first run. Then it asks about
  the sharp corner.
- Other analyses have no comparison of meshes. Their check solves on another
  mesh, puts the two runs side by side, and goes on where they do not settle it.

### 6 — Several loads

- Each load is one line; only the open one unfolds. Loads that are not open are
  grey on the part.
- Load cases sit under the loads.
- Pulling the arrow sideways snaps to the directions `DirectionSelect` offers.

### 7 — Phone

- Part on top, answer under it, four tabs below: Made of, Held, Pushed, Goal.
- The arrow handle is at least 44 px and takes the touch before the page scrolls
  or the camera turns.

### 8 — Start screen and report

- Start screen and report cover take the new look. The first sample opens with
  its load ready to pull.
- The maintainer checks a generated PDF.

## Not in this plan

- **Rounding a sharp corner in the app.** An early mockup had a "Round it"
  button. OpenFEA cannot change imported geometry, so the button is gone. The
  corner can be shown, left out, or accepted with a reason.
- New analysis types, and changes to meshing or solver settings.

## Traps

1. `appCss.test.ts` pins token values and the first match of a selector.
2. Composed tokens must be declared again in the light scope; portals need the
   theme class of `.app-shell`.
3. Display space is Y-up and solver space is Z-up. Unit loads are made in solver
   space, the handle works in display space. Use the existing direction
   functions in `loadPreview.ts`.
4. Any load change makes results outdated (`runInputsSignature`). A drag changes
   the load many times a second; store on release only.
5. A lazy part loads only through `loadModule`.
6. New readiness rules go into `validateStudy`, not into the interface.
7. The shaded peak and the judged peak differ: the answer leaves places out. The
   live figures must use the same regions as `answer.ts`.

## Checks for each increment

- The commands in `CLAUDE.md`, in order.
- Before and after pictures at 1440, 1024 and 390 px in both themes.
- Keyboard only: set a load, read the answer, check it.

## Decisions for the maintainer

The recommendation is the default if nothing else is said.

| # | Question | Recommendation |
| - | - | - |
| 1 | Hide the outline until it is asked for? This reverses decision 1 of plan 037. | Yes, with a pin that is remembered. Open by default when a project has several studies. |
| 2 | Cobalt as the color for actions and loads? | Yes, if the arrow passes the test in increment 3. Otherwise loads stay purple. |
| 3 | Archivo in place of IBM Plex? | Yes. It is the one change here that only affects looks, so it is easy to leave out. |
| 4 | Show the "holds to" mark before a sharp corner is accepted? | Yes, with the note beside it. |
| 5 | Light theme for new users? | Yes. The current choice of existing users stays. |
