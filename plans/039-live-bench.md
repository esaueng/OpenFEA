# 039 — Live bench: a workspace with instruments

## Status

Started on 2026-12-30 against `main` at `fc3981ed`.

| Increment | Status |
| - | - |
| 1 The wide workspace | Done with this plan |
| 2 Start screen | Done |
| 3 Phone and upright tablet | Done |
| 4 Forms, tables and report | Done |

## Brief

- **Goal:** simple, but not so plain that there is nothing on the screen. Easy to
  use without being taught, and it answers to every touch.
- **Why now:** increment 4 of [plan 038](038-live-workbench-with-pull-arrow.md)
  took everything off the part. The live answer of increments 1 and 2 was then
  hard to find: a grey part on a grey ground, the setup behind the name of the
  project, and the figure that decides everything in a line of small text.
- **Kept:** the honest-results rules and the answer words, the pull arrow, the
  meaning of the colors, the stress ramp, stored files, units and solver behavior.

## The idea

The part is still the hero and still fills the window. It now stands on a stage,
and what sets it up, turns it and answers for it are instruments around it that
stay in one place. Nothing on the screen is only decoration: each thing can be
pressed, dragged or read.

| Place | What stands there |
| - | - |
| Behind the part | A ground that is lighter behind it, a floor with lines, and its shadow |
| Top | Three groups: the project; what the part shows, as a switch; undo, redo, search and theme |
| Left | The setup, open from the start: a tile, a value and a state for each section |
| Right | The view cube, and under it fit, section, labels, bent shape and elements |
| Bottom | The answer: a gauge, the sentence, the load as a slider, and the next step |

## Rules

1. **The gauge says no more than the word beside it.** Its scale is a ratio: the
   goal is always at the top, twice as good is at two thirds, and it never leaves
   the scale. Only Yes and No have a full mark. An answer that follows a load has a
   color of its own, and before a run there is a question mark and no figure.
2. **For a yes the gauge shows the goal with the least room, for any other word the one
   that decides.** A goal without a true zero, such as a temperature in °C or a band,
   has no gauge.
3. **The slider, the arrow and the number are one value.** The study gets it when it
   is let go, as one undo step. A run that starts meanwhile solves what is on screen. The slider
   promises an answer once there is a mesh to work one out with, and not before.
4. **Pointing at the slider starts the live solve**, so the answer is there when the
   drag begins. It takes no more memory than opening the load does.
5. **Pointing at Supports or Loads shows their faces through the part.**
6. **The part is in the middle of what is free.** The view slides as the setup opens
   and closes. It does not turn or zoom.
7. **The stage is never in a picture of a report or an export**, takes no click, and
   has no shadow while the part is cut open.
8. **Motion shows what changed**: the needle, the count, a card that comes in from
   its edge. With reduced motion there is none.
9. **The view cube is that of OpenZCAD**, with the names of the sides from the setup.
   Its axes are red, green and blue as in every CAD program. They are the one color
   in the view that is neither a load nor a result.
10. **The view glides to where it was asked to go, and the horizon stays level**, on the way
    and in every drag. The part stays where it is on the screen. Whoever takes hold of the view
    stops it. A new part is there at once, and with reduced motion so is every view.
11. **The start page is a bench as well.** A press on a question answers it on a sample at once: the
    part bends, folds, swings or warms up, and follows a slider and a pull at its arrow. **Open this
    sample** takes that load into the workspace.
12. **What the start page works out is an estimate and says so.** It comes from closed formulas for
    bars, which a test holds against figures noted from runs of the same samples. It never gets into
    a project or a report.
13. **Motion never holds up work.** The part is drawn on a canvas, stops while something loads or
    nobody can see it, and has a button to stop it. With reduced motion it stands at its farthest.
14. **A phone has the same instruments, not others.** The switch and the cube stand over the part, the
    gauge and the slider at the head of the sheet, and the setup is the same tiles. An upright tablet
    has the tools of the view as well.
15. **Nothing in the sheet of a phone moves by itself.** The answer has one height whatever it says, and
    a longer one ends in a way to all of it. A drag of the slider leaves the sheet as it is.
16. **The sheet folds away** at a tap on its edge or a second press on what is chosen, so that the part
    has the room. The answer and the next step stay. A very low window starts that way.
17. **A choice that can be drawn is drawn**: a direction as an arrow or an axis in the color of the cube,
    a mesh as how fine it is, a type of load or support by its sign, a material by where it stands among
    the others. Its word stays with it, and a picture never passes for the part itself.
18. **The gauge laid flat is the bar of a row**, in the goal, the results, the tables and on page one of
    the report. The goal is in its middle. A bar never speaks against the word beside it, and there is
    none where the figure was not judged as today's goal asks.
19. **A section has one sign everywhere**: on its tile in the setup, in the outline and at the head of its form.

## What is reversed

| Plan 038, increment 4 | This plan |
| - | - |
| Four things over the part at rest | Five groups, each at its edge |
| The settings open from the name of the project | The setup is open and can be folded; the name opens the Project menu |
| No view cube | Back, at the top right, with the tools under it. Since then it is the cube of OpenZCAD |
| The answer in one line | The answer with a gauge and the load |
| A phone opens on the panel, with menus and tabs in a row over the part | It opens on the setup, with the switch of a wide window |
| A direction and a mesh preset are chosen from lists and words | They are buttons with signs and pictures. The box at the arrow keeps the list, as it has one line |
| A long press on a load case of a phone compares it | The menu of the load cases does, as in a wide window |

The choice to fold the setup is stored under a new name. In the old layout
everybody closed that card to see the part, which says nothing about this one.

## The mesh of a sample made ahead

The first drag on a sample has an answer without a run. It came on its own after increment 4,
as it touches the runs and not the look.

- A static stress sample is meshed as it opens. Only the bracket needs it: a plain bar is solved
  on a grid of its own. A part of one's own is not meshed unasked, as that can take minutes.
- It keeps nobody from anything. A run, a mesh or a mesh check that somebody asks for stops it and
  makes its own, so a run is never later than it was without it.
- It is no edit: there is no step to undo, and a sample that nobody touched is still dropped from
  the library when another project opens.
- It is not used once the element size changed or a run has started. Where it fails, only the log says so.
- A browser that is set to save data does not load the mesher before somebody asks for it.
