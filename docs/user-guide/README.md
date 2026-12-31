# User guide

- [Start](#start)
- [The workspace](#the-workspace)
- [Choose an analysis](#choose-an-analysis)
- [Set up a study](#set-up-a-study): [part](#part), [material](#material), [supports](#supports), [loads](#loads), [connections](#connections), [mesh](#mesh), [solver settings](#solver-settings), [goal](#goal)
- [Run](#run)
- [Results](#results): [the answer](#the-answer), [how far to trust them](#how-far-to-trust-them), [safety factor](#safety-factor), [runs](#runs), [comparing two of them](#compare-two-runs-or-load-cases)
- [Reports and exports](#reports-and-exports)
- [Size limits](#size-limits)
- [Where projects are kept](#where-projects-are-kept)

Results help you choose between designs. They do not replace a test or a
responsible engineer.

## Start

The start page asks what you want to know about your part.

- **Pick a question**: a press on a question answers it on a sample part beside
  the list. Move the slider, or pull the arrow on the part, and the answer
  follows. It is estimated with formulas for simple bars, so it is there at once.
  **Open this sample** opens that part in the workspace, with the load you set
  where the sample has one, and a run there solves the part itself. The part of a
  static stress sample is meshed as it opens, so its answer follows the load a few
  seconds later, [before any run](#an-answer-that-follows-the-load).
- The ticks at the right are what your own part is asked. As long as there is
  only one, it goes along with the question you pick. Tick more to ask several.
  Each becomes a study of your part, and the first one opens. The studies are
  separate: supports and loads set in one do not appear in the others. Parts
  that slide or lift off, and material that yields, are settings of a static
  stress study.
- **Ask your part**: choose a STEP file, or drop it anywhere on the page. It
  opens at once with the questions you ticked. **Build a simple part from
  sizes** makes a plate, a ring, a cylinder or a coat hook instead.
- **Samples** opens a part that is already set up. Press **Run simulation** to
  solve it. Each sample says what it teaches.
- **Open a project file** loads a saved `.openfea.json` file with its part
  and results. The results are labeled **From project file**, because a file can
  be changed outside OpenFEA. Run the study again to confirm them. The same goes
  for the mesh checks in the file: until you run a check again, it
  stays an open item. The runs it brings are marked **from file** under **Runs**.

Every project you open or create is a project of its own. Earlier ones stay
under **Your projects**, with the question of the study that was open last and
its answer when the project was last saved. The ⋯ button of a row renames or
deletes the project. A dash means that the answer is not known, for example for
a project saved by an earlier version. When this browser cannot store projects,
the page says so. Save the project to a file then.

A run goes on while you are on this page, and the page says when it is done.
Choosing a new part stops it, and also a mesh that is being made.

On this page, N chooses a part, O opens a project file, and Enter goes on with
the project that is still open.

## The workspace

The part fills the window, on a floor that is there for depth and measures
nothing. Around it stand the bar at the top, the setup at the left, the tools of
the view at the right and the answer at the bottom. On a result the color scale is
at the bottom right. A phone and an upright tablet have
[a sheet under the part](#on-a-phone) instead.

**The bar** has three groups:

- The mark of OpenFEA, which leads back to the start page, and the project's name,
  which opens **the Project menu**. That renames the project, starts, opens or
  saves one, and chooses its storage, the units and the theme.
- [What the part shows](#what-the-part-shows): **Part**, **Stress**, **Movement**
  and so on, with everything else under **More**. A result with several load cases
  or shapes has a menu for them beside it.
- Undo, redo, search, and the light or dark theme.

**The setup** says how the open study is set up: its material, supports, loads,
goal and mesh, each with a sign for what is done and what is not. Point at
**Supports** or **Loads** to see their faces through the part. Click a line and its
form opens in the same place. A line that needs something says what to do, such as
"Hold the part". With two studies or more they come first, to choose from. The
button at its top folds it away, and **Setup** brings it back. Below the lines:

- **All settings** lists the whole project as **the outline**: the part, every
  study, and everything in the open study with its value and state.
- **Tables** opens a [table](#tables) under the part.

**The tools of the view** are under the view cube: fit the part, cut it open, show
all labels, and on a result draw it bent or with its elements.

**The view cube** turns with the part and shows where X, Y and Z point. Click a side,
a corner or a letter to look from there, click the side you look at for the one behind
it, or drag the cube to turn the view. The view glides there and stays upright, also
while you drag it. With the keyboard, go to the cube with Tab, from one
side or corner to the next with the arrow keys, and press Enter.

**The answer strip** at the bottom says where the open study stands: it asks
for [what is still missing](#what-is-missing), shows how far a run is, and after a
run gives the [answer](#the-answer). It has, from the left:

- **The gauge**: the figure that decides the answer, beside what you asked for. The
  goal is always at the top of the arc, and further right is better. With two goals
  a yes shows the one with less room, and any other answer the one that decides it. A
  full mark is a settled answer, a ring one that is not.
- The answer in a line. Click it for the reason and the figures, for **All
  results**, and for how far a sharp corner reaches.
- **The load** of a static stress study as a slider. It is the same value as the
  arrow on the part and the number at it. After a run
  [the answer follows it](#an-answer-that-follows-the-load), with a mark where the
  part no longer holds. The study has the new size when you let go, and Esc takes
  it back.
- The button for the next thing to do.

Clicking a load on the part, or its label, opens the box at its arrow, where you
type its size. **⋯** in the box opens the whole form. So does a support with a
number, such as a spring. One without a number opens its form at once. Either way its faces are marked.

What you type is stored when you leave its field or press Enter, and also when
you go on to something else: another row, another study, a run or a save. What
you choose from a list is stored at once. Each stored change is one undo step.

- A field that is left as it was changes nothing, also when you typed the same
  number in another unit.
- Text that cannot be used stays in its field with the reason under it, and the
  old value goes on. When you leave the form, a message
  over the part says that it was not taken. What needs the number waits until it is put right: a run, a mesh,
  a mesh check, accepting an open place, or moving where the stress
  is judged from.
- Escape does one thing at a time. It takes back what you typed in the field,
  then what is picked with its card, then it closes the open load or support, then
  the open table, and last the form of a section. On a phone a table closes before
  the form it covers.

In the outline:

- Right-click a row, or use its ⋯ button, for what you can do with it.
- Arrow keys walk through the rows, Enter opens, F2 renames a study, Delete
  removes.

<a id="tables"></a>
**The tables** open under the part, from **Tables** in the setup or from the
search: the [table of the analysis](#the-table-of-the-analysis),
[Loads and cases](#load-cases), [Mesh check](#mesh), [Runs](#runs),
[Element shapes](#mesh) and **Log**. The row at the top of a table leads to the others, and Esc closes
it. Drag its upper edge, or move the
edge with the arrow keys, for more or less room. The number behind a name says
how many shapes, moments, load steps, load cases, meshes, runs, poor elements or lines it holds.
**Log** keeps what OpenFEA said; it can be copied and cleared.

<a id="on-a-phone"></a>
**On a phone or an upright tablet** the part stands over a sheet, or beside it when
the phone lies. The view has the same switch of what the part shows and the same view
cube. A tablet also has the tools of the view under the cube; on a phone they are
under **More**.

- At the top of the sheet is the answer, with its gauge and the load as a slider. It
  keeps its height, so nothing moves while you drag. Tap **›** for all results.
- Under it is one of three things, chosen in the bar at the lower edge. **Setup** has a
  tile for each section and **All settings** for the outline. **Details** is the form of
  the open section, load or support, and opens by itself with one of them. What you
  typed in it stays while you look at something else. **Tables** has the tables.
- Tap the upper edge of the sheet, or press what is chosen in the bar again, to fold
  the sheet away and give the part the room. Drag the edge for more or less. In a very
  low window it is folded at first.
- At the right of the bar is the next step: what is missing, run, stop, or what the
  answer asks for.

What is refused or fails is said for a few seconds over the part; **Log** keeps it.
**The Project menu** opens from the project's name in the top bar, with Redo in it.

**Search** (Ctrl K, ⌘K on macOS) finds every command, section, load and support
by name.

| Key | Action |
| - | - |
| Ctrl/⌘ K | Search commands |
| Ctrl/⌘ Enter | Run simulation, also from a field |
| Ctrl/⌘ S | Save the project to a file |
| Ctrl/⌘ Z, Shift Ctrl/⌘ Z | Undo, redo |
| H | Fit the part in the view |
| S, F, P | Hold the picked faces, or put a force or a pressure on them. In a heat study S is a temperature and F a heat flux |
| Arrow keys, Enter | In the view: go through the faces, pick one, then do the filled action of its card |
| Up, Down | In the size of a load: larger or smaller, in round steps. Shift makes the steps fine, Page Up and Page Down go ten at once. The study has the new size when you let go of the key |
| 1, 2 | On a result: show stress, movement |
| , and . | On a result: load case before and after |
| B | On a result: bent shape on or off. A shape of a vibration or buckling study is always drawn bent |
| E | On a result: mesh on or off |
| R | On a result: end the colour scale at the limit or at this result |
| Tab, then Left and Right | In the row under the part: go through its buttons, or on its slider to the position before and after. Shift moves by ten, Home and End go to the first and last |
| C | On a result: compare two runs or load cases, and back |
| X | While comparing: one at a time, at the same place |
| Esc | Close the comparison, else take back what is typed or picked, else close the open load or support, else the table under the part, else the open form |

**Keyboard shortcuts** in the Project menu, or in the search, lists these keys.
The keys without Ctrl can be turned off there; the hints for them then go too. They do nothing while you type in
a field. The keys for a result work in every section of a study that has one, and
bring it back where you look at the plain part or its mesh.

**Typed units.** Every number field takes a number in the unit beside it, or a
number with another unit, such as `5 kN`, `2 in`, `150 psi`, `70 GPa`, `5 ms` or
`40 °F`. The unit box shows the converted value while you type. A unit of
another kind, an unknown unit, or a number that can be read in two ways (`1,500`
may be 1500 or 1.5) is refused with a message, and nothing is saved. Case
matters where it changes the meaning: `MPa` is not `mPa`. A fixed temperature
converts with its offset; a temperature difference does not.

## Choose an analysis

A project holds any number of studies of the same part. **New study** under
**All settings** adds one from the open study and copies what applies: supports and loads
that the other analysis cannot use are not copied, and OpenFEA says so.

| Analysis | Also called | It answers | Needs |
| - | - | - | - |
| Static stress | Static structural | Stress and movement under steady loads | Supports or springs, loads, yield strength |
| Buckling | Linear eigenvalue buckling | How many times larger the loads can grow before a slender part buckles | Supports, loads |
| Vibration | Modal analysis | Natural frequencies and vibration shapes | Density. Loads play no part |
| Frequency response | Harmonic response | How strongly the part vibrates under a repeating load, at each frequency | Density, loads, a damping ratio |
| Load over time | Transient dynamic | Motion and stress over time | Density, loads, a time range |
| Heat | Steady-state thermal | Temperature and heat flow once the part has settled | Conductivity, and a fixed temperature or convection |

The second name stands beside the first in the list of analyses, and the search
finds an analysis by either. A study keeps the name it was given.

All analyses assume small deformations and one-way coupling. What is not
covered: large displacements and rotations, impact, fatigue, shells and beams,
hardening, creep, and properties that change with temperature.

## Set up a study

### What is missing

The answer strip asks for one thing at a time and has the button that answers it:

1. **Is this its real size?** Only for a STEP file you just loaded, with its
   dimensions in the view. **Yes** ends the question, and so does going on with
   the setup. **No** leads to **Part**: export the part again in the right
   unit and choose **Replace part**. OpenFEA does not scale a STEP file.
2. **What is it made of?** Four usual materials, or **All materials**. A click
   gives the material to every body that has none. If another study of the part
   has a material, that one comes first, such as **Aluminum 6061, as in Static
   stress**.
3. **What holds it?** and **What pushes or pulls on it?** Click that face. If
   another study of the part has supports and loads already, **Take over from …**
   copies those this analysis can use, with the connections if this study has
   none, and says what it left out or changed.
4. **Type the force of L1.** For a load or support without its number, such as a
   spring support without its stiffness. The button puts the cursor in that field,
   in the box at its arrow or in its form. A bolt preload also asks for the face it pulls against.
5. **The part can slide along X.** See [a part that can move](#a-part-that-can-move).

The questions are an offer. You can do everything in any order, and a question
goes away when its gap is closed. **2 missing** beside the question lists all that
is still to do. Choose one to go there; a row that says **Hold it there too**
does it at once. **Results** shows the same list before a run, with the loads,
what holds the part and the mesh the run will use. The loads of one load case are
added up as arrows, each times its factor, so equal loads from opposite sides
cancel out.

### Pick a face

Click a face, in any section and also on a result. A card opens beside the click.
It names the face and its size and has what you can do there. In **Results** and
**Connections** a click has a use of its own, see below; there a right click or a
long press opens the card. **Results** opens it with a click too until there is a
result.

- **Hold** fixes the face at once. **Force**, **Pressure** and the types under
  **⋯** act on it at once too, and the cursor stands in a box at the arrow for
  their size. A thermal
  study offers **Temperature**, **Convection** and **Heat flux** instead. On a
  STEP part **Finer mesh here** opens the local size. Enter does the filled one.
- **Here:** lists the supports and loads the face already has. Click one to open
  it. While one is open, the card also has **Move … here**: a click only picks
  the face, and this button moves the load or support to it. **Add to …** beside
  it lets the load or support act on the new face too. Right after you made one,
  Enter goes on with what the answer strip asks for instead. Of an entry on
  several faces **Move … here** moves the first, and the card says how many stay.
- **Behind it:** lists the faces a straight line through your click meets
  further back. Point at one to see it through the part, click it to pick it.
- **Add faces** under **⋯** is for several faces without a key, as on a phone. Each
  next click or tap adds a face or takes it away. **Done** opens the card of them all.
- **Name this face…** under **⋯** keeps the face, or all picked faces, under a
  name. The names are listed in [Part](#part).

Ctrl-click (⌘-click on macOS) adds a face to the picked ones or takes it out.
Escape or a click on empty space clears them. A drag turns the view, Shift and a
drag moves it, and neither picks. While **Section** cuts the part open, a click
reaches only what is still to be seen; the cut itself is no face.

**Pull the arrow of a load** to change its size. While a load is open its arrow has
a round handle at the end that leads away from the part. Twice the length is
twice the load. The arrow is drawn at 0.4 to 4 times its length; beyond that only
the number goes on. The size goes in round steps, with Shift in fine ones, and the
study has it when you let go; then the arrow is as long as before. Escape while
you pull gives back the size it had. The direction stays: choose it in the form
of the load. A pressure all round a hole has no arrow, so its size is typed.

<a id="an-answer-that-follows-the-load"></a>
**The answer follows the load** in a static study while it is open or on its slider
in the answer strip, once the part is meshed. That can be before the first run: a sample
is meshed as it opens, and your own part when you press **Generate mesh**. Where the browser
is set to save data, a sample waits for its first run too, as the mesher is a download of about 12 MB.
The answer strip says **Holds so far** or **Misses your goal**
with the safety factor and the movement. The colors follow too in von Mises stress and
in movement; the other views keep showing the last run, and the strip says so. A
ring on the line of the arrow shows the largest
size that meets the goal, and so does a mark on the slider. The answer names it, and a sharp corner that is left out of it. This is not
a run: nothing of it is stored or exported, and **Run** gives the answer. It does not
follow where parts can separate, the material can yield, a temperature comes from
another study, or the mesh is very large. How exact it is stands in
[Live answer](../validation/live-answer.md).

**In Results** a click reads the value there. The card that a right click or a
tap with a finger opens has **Read the value here**. A result that came without
its part has no faces to pick. **In Connections** a click chooses the first and then the second
of the two faces to join.

**Faces not in sight**, in the menu of what the part shows, names the largest faces
that are turned away from you while you set up supports, loads or connections. They
work like those behind a click, so you do not have to turn the part. A phone names
them at the edge of the view.

**On a phone** the card stands over the sheet, so that the part stays in view. It shows
one face behind and one load or support, and the others in a menu beside it.

**From the keyboard**, Tab to the view. The arrow keys go through the faces and
their names are read out. Enter picks the face and opens its card, Space adds it
to the picked ones or takes it out, and Escape closes the card and goes back to
the view.

### Part

Check first that the part is the right one. Its size leads the panel, in the
project's unit with the other unit beside it, because a file exported in the
wrong unit shows there first. An imported part under 1 mm or over 10 m long is
pointed out.

- Upload a STEP file (`.step` or `.stp`), build a simple part from a few
  dimensions, or open a sample. STL and OBJ files can be viewed and measured but
  not solved, because they hold only the triangles of the surface; export STEP
  from your CAD program instead.
- A STEP file whose faces have gaps between them is not a closed solid yet.
  **Close the gaps** joins them here, where that can be done. Compare the shape
  with the real one afterwards.
- **Named faces** lists the names you gave. Click one to mark its faces on the
  part; the next support or load you add then acts on them. Rename or delete a
  name beside it. One that a support, load or connection uses cannot be deleted,
  and its row says what uses it.
- The bar switches between **Part** and **Mesh**. **More** beside them shows the
  dimensions, aims the camera along an axis, and cuts the part open along X, Y or
  Z.
- The bracket sample is a simplified shape made for the solver, not a STEP file.
  The beam, cantilever and column are plain rectangular bars.

### Material

Pick a material from the library. A 3D-printing material also has print
settings; layer orientation changes the effective properties the solver uses.
A material and its settings are stored as soon as you choose them.

- The four usual ones take one press. **Change** opens the whole library.
- The lines under the stiffness, the density and the strength show where the
  material stands. Each mark is a material of the library, from the least to the
  most, and equal steps are equal factors.
- **Duplicate & edit** makes a material for this project only. Ultimate
  strength, thermal conductivity and thermal expansion are optional: leave a
  field empty if you do not know the value. Your own materials are always
  labelled user-supplied and unverified.
- A material that is assigned cannot be deleted; assign another one first.
- A part with several solid bodies lists them, each with its own material.
  Hovering a row marks that body on the part. A body without its own material
  uses the material of the part. Bodies with different materials stay separate
  volumes, and the safety factor uses the strength of each.
- Thermal expansion is not set for PLA, PLA+, PETG, CF nylon and the tough and
  standard resins, because published values differ too much. Enter a measured
  value to use them with a temperature load.

### Supports

Pick a face and press **Hold**, or choose another type under **⋯** or in the
panel. You can also choose the type first and click the face after it, or take the
face from the list under **Choose a face**. Supports and loads work the same way:

- The support or load is there at once. One with a size opens as a box at its
  arrow, where you type it; **⋯** in the box opens its form: size, direction,
  faces, what else its type needs, and its type. Others open their form at once. With several load cases it says
  which ones a load is in. **Remove** is in the **⋯** menu.
- A size is never filled in for you. Until you type it, the arrow is dashed and
  the study does not run. Escape in the empty field takes
  the new support or load back, as long as you changed nothing else about it.
- The form says what the size means, such as **about 153 kg**. In a window up to
  980 px wide the form is under the part, and the box says it too and has the
  direction. On a phone there is only the form.
- To add a face, Ctrl-click it (⌘-click on macOS) or use **Add a face**. The same
  click or the × at its name takes it off; one face has to stay. A plain click
  opens the card of the face, with **Move … here** and **Add to …**.
- Another **Type** keeps the size only where the number means the same. A force
  becomes a remote force with its size; as a pressure it asks for a new one. A
  type that acts on one face takes the other faces off, and says so.

A support says in its form which directions it holds.

| Type | What it does |
| - | - |
| Fixed | Holds all three directions, or only the global X, Y or Z components you tick |
| Displacement | Moves the face a set distance along one axis. Zero holds it. One face can take several |
| Symmetry | Holds only the motion at right angles to the face. The face must be flat and within 1° of a global axis; any other face is refused with the measured angle |
| Elastic | Rests the face on springs, given as stiffness per area. Each spring acts on its own and pulls as well as pushes, so the part cannot lift off |

- On a symmetry plane, cut the part and apply the matching share of the load. A
  vibration or buckling study then finds only the symmetric shapes.
- An elastic support with a normal and a tangential stiffness can hold a part on
  its own. With only one of them it needs another support.

In a heat study this section is called **Temperatures**. A **Temperature**
keeps a face at a set value. **Convection** exchanges heat with air or water:
enter the heat transfer coefficient and the temperature of the fluid. A study
needs at least one of the two.

#### A part that can move

OpenFEA looks at the faces of the supports and connections and works out how the
part, or one body of it, could still move as a whole. An arrow at the part shows
the direction, a double arrow for sliding and an arc for turning, and **Supports**
in the outline says for example "X free". The arrow also shows over an outdated
result.

- When the load pushes that way, a run has no single answer. The strip says so
  and offers **Hold it there too** if one of the supports can hold that direction
  as well, such as "FS 1 also holds X". It is one undo step. Otherwise add a
  support, or tie the bodies that slide.
- When the load does not push that way, you can run. The stresses are valid, and
  the movements are only relative. The answer then says so, and a goal for
  the movement stays undecided.

The check needs a load, and it does not see everything: a run can still stop
because something is free to move. Then the strip says so in general words.

#### Supports that contradict each other

Two supports cannot move the same place by different distances. This happens on
one face, and also on two faces that share an edge or a corner: a fixed face next
to one that is moved, for example. The strip then says **Check FS 1 and PD 1**
before the run. Give both the same distance, or put them on faces that do not
touch. On the built-in samples the check sees only two supports on one face; for
neighbouring faces the run itself says so.

### Loads

| Type | What it does |
| - | - |
| Force | A total, spread over the face. Where you click only places the arrow |
| Pressure | Force per area at right angles to the face everywhere, also on a curved one: into the face, or out of it (suction) |
| Bearing load | A pin or hub that presses on one side of a round hole or pin. The pressure is highest where the force points and fades to zero a quarter turn away. Static stress, load over time and buckling studies |
| Surface traction | Force per area in one fixed direction |
| Body force | Force per volume over a whole body |
| Remote force | A force at a point away from the face. The solver applies the equal force and moment to the face; nothing rigid connects the two |
| Payload mass | The weight of something resting on the part, typed or computed from an object and its material. Its inertia is not included in vibration studies |
| Bolt preload | Two equal and opposite forces that pull two faces together. The joint cannot open or slip, and the bolt has no stiffness. Static stress and buckling studies only |
| Temperature | Heats or cools the whole body against a stress-free temperature, or takes the temperatures of a heat study in the same project. Static stress and buckling studies only |
| Heat flux, heat generation | Heat through a face, or made inside a body. Heat studies only; a negative value takes heat out |

- The form and every row say what the solver does with the value: a pressure
  shows the total force it makes, a force shows its average pressure.
- Two loads that are the same, on the same faces and in the same load case, both
  count. The form and the list say so.
- A payload mass asks for the body the part carries: click it. A body force, a
  temperature and heat generation act on the whole part.
- Each direction is a button: the two sides of the face, and the global axes in the
  colors of the view cube. **Other: X, Y and Z** takes any direction, along the
  global axes. Its length does not matter, so the form shows
  the largest of the three as 1. When you move the load to another face, a side
  of the face turns with it, and an axis or a direction you typed stays.
- A bearing load has to point across the axis of its hole or pin. The form
  offers only directions that do, and can turn one you typed to the nearest of
  them. Many CAD programs split a hole into two halves; the form finds the other
  half and adds it with one click. A load along the
  split needs both halves. When you move the load to another hole, it leaves all
  faces of the first one. A hole further along the same axis counts as another
  hole; add its faces if one pin runs through both. The
  shape of the pressure is assumed: for a tight fit, a loose pin or friction,
  add the pin as a body and use contact instead. Beside a keyway or in an open seat the
  pressure turns a little, so that it adds up to exactly the force you gave. The
  highest pressure in the form is an estimate that takes the hole to be equally
  long all around. In a tapered plate or a cross hole in a shaft it can be 10 to
  25% off; the solver uses the real shape.
- Give each hole one bearing load per load case, with the combined force of the
  pin as its size and direction. Two bearing loads on one hole act as two pins:
  opposite ones squeeze the hole instead of cancelling.
- Half of a symmetric part may carry a bearing load along its symmetry plane.
  Give it half the force and put a symmetry support on the plane. The pressure
  also pushes away from the plane. **Can it be trusted?** and the report say how
  much.
- A remote force is placed in the project's length unit along the global axes,
  measured from the origin of the CAD file, or from the lowest corner of a
  sample.
- An older study may hold a pressure with a fixed direction that is not at right
  angles to its face. It still solves as it did, as a traction, and its row says
  so. Choosing a side in its form makes it an ordinary pressure.

**Several faces.** Pick them with Ctrl-click (⌘-click on macOS) before you choose
the type, or with **Add faces** in the menu of the card, or add them in the form.
A name keeps a set of faces so that several supports and loads can use it.

### Load cases

A load case is a set of loads that act together. A static stress or load over
time study starts with one, in which every load acts, and as long as there is no
second one nothing else is said about it. **Loads and cases**, the first table under the part, lists
the loads with their size, direction and face. **+ Case** adds a load case, which
is solved on its own in the same run.

Each load case is a column, and each cell of a static stress study is the factor
that the load has in it:

- Type a factor as **1.5**, **x 1.5** or **150 %**. A negative one turns the load
  round. An empty cell or **-** takes the load out of the case. The size of a load
  can be typed in its cell too, with a unit.
- One load can be in several cases with different factors, such as 1.35 × weight
  with 1.5 × wind. The supports stay as they are in every case.
- The factor of a temperature multiplies its difference from the stress-free one:
  80 °C with a factor of 2 is 140 °C where the part is free of stress at 20 °C.
- In a load over time study a load acts in one case, without a factor. A click
  moves it.
- Click the name of a case to see its loads on the part, each with its factor.
  Loads that are not in it are grey and say so. A new load goes into the case that
  is shown and no other; the Loads section names it.
- Right-click a name, or use its **⋯**, to rename, duplicate or delete the case,
  or to leave it out of runs without deleting it.
- Click a load to open its form.
- Arrow keys walk through the table, Home and End go to the ends of a row. Enter
  or a digit starts typing, Enter stores, Escape takes it back. Delete takes a
  load out of a case, and on a name it deletes the case; F2 renames it. Tab leaves
  the table.

After a run, the lowest safety factor, the highest stress that is judged, the largest
movement and the force at the supports stand under each case, with what the goal asks.
The case the answer hangs on is marked **worst**, without a goal the one with the lowest
safety factor, and a figure that misses the goal has a cross. The bar under a figure shows
how far it is from what you ask, with the goal in the middle. Click a figure to see it
on the part, with a pin where it was judged. When a run ends, the part shows the case you
looked at before, or else the worst. After a change the figures are in italics and
marked **Outdated** until the next run.

### Connections

This section appears when the part has more than one body. Without connections,
bodies that touch are joined into one part. Once a study has a tie or contact,
every body needs one.

| Type | What it does |
| - | - |
| Tied | The faces move as one, as if glued or welded. The two meshes may differ |
| Contact | The faces slide on each other but stay together |
| Fused | The bodies are joined into one before meshing. They must share one material |

- **Add wherever bodies touch** finds the touching faces and connects each pair.
- To connect two faces yourself, choose the type and click one face and then the
  other, or take them from the lists under **Choose**. The second one connects
  them.
- In a static stress study, **Can open** under a contact lets the faces
  separate, and you can add friction. The study is then nonlinear. Each body
  must be held on its own or be pressed together by the loads. Sliding is taken
  to be small.
- Ties and contacts are held by very stiff springs, so a tiny gap or overlap
  remains.
- Faces that touch in the CAD file touch in the mesh too, also where a pin and
  its hole are meshed differently. A gap or overlap smaller than the difference
  between a curved face and its flat mesh facets counts as touching.
- Contact has no friction unless you give it some, so a pin can slide along or
  turn in its hole. If the load drives that motion, the run stops and says so.
  Otherwise the part is held where it is and the result notes it.
- In a heat study both pass heat as if the bodies were one. No contact
  resistance is added.

If a run stops because a body can move freely, the message names what is loose
and links to the section where you can hold it.

### Mesh

You can skip this section: **Run simulation** builds the mesh it needs. Open it
to choose how fine the mesh is.

- **Quality preset** or **Element size.** The picture of a preset shows how fine it
  is beside the others, not the mesh of your part. A typed size replaces the preset's. The
  line below says how many nodes the mesh will have: counted for the plain bars,
  estimated for other parts, where the real count is usually within 40%.
- On a STEP part a preset takes the smaller of a share of the part's length
  (1/12, 1/20, 1/30 or 1/45) and of its thinnest wall (one element through the
  wall at medium, two at ultra), with 8 to 16 elements around holes and fillets.
- A size that needs more nodes than the browser can solve is not refused. The
  mesh gets coarser until it fits, and both sizes are reported.
- Changing the preset or the size discards the old mesh. Undo brings it back.

**Local sizing** (STEP parts) gives one face a finer mesh that grows back to the
overall size away from it. Click a face and press **Finer mesh here**: it gets a
quarter of the element size, which you can change to any size from 0.05 mm. Sizes belong to the
CAD face; if a new version of the part changed that face, the mesh warns you and
leaves it at the overall size. Edges cannot be sized.

**Element shapes** shows how many elements have which value of a shape measure,
with the warning limit as a line. Four measures can be chosen in the table under
it, which has the worst, worst-5% and median values and how many elements are
past the limit. Click a bar to see its elements on the part, or **Show worst
elements** for the 20 worst. The limits are for review and never block a run.
The elements can be shown while the mesh is in this browser, not in a project
opened from a file; run it again then. An element that is folded over is the
exception to the limits: the solver does not take it, and the mesh needs another size.

**Mesh check** says whether the result still depends on the mesh. For static stress
of a material that does not yield it solves one load case on the coarse, medium and
fine presets: press **Check with finer meshes** there or under **Mesh**.
[Check this answer](#check-this-answer) does it for every load case. The
table has what each mesh found, and what changes from mesh to mesh.

A part with a sharp inside corner or an edge of a held face gets a chart of the
stress around it, with one line for each mesh. A line gives the highest stress
that lies at least so far from the place. Near it every finer mesh shows a
higher stress. Farther away the lines come together, and the text beside the
chart says from which distance on. The run judges the stress from the marked
distance on, usually 0.4 of the wall behind the corner. Drag that line, move it
with the arrow keys or type a distance, up to five times the usual one, to judge
from elsewhere; an emptied field is the usual distance again. Esc takes a move
back that is not finished. The distance is saved in the study when you let go of
the line or leave the field, and each is one undo step. The answer says from where it judges, and goes by
the highest stress beyond. An open place stays open however far out you judge
from. At 0 the stress of the place itself is judged, which rises with every finer
mesh. Where the wall is thinner, the band around that part of the corner is
narrower in the same proportion.

The part shows what is left out **hatched** over its stress and safety factor,
with the label **Not judged, sharp corner**, also in pictures and reports. An
element that reaches into the band is left out as a whole, so the hatching follows
the elements. It follows the line while you drag it. The cut face of a section is
not hatched. A result of an earlier version has neither the chart nor the hatching
until you run the study again.

The table is about the load case that the part shows, and for the envelope about the one
with the highest stress that is judged. Another can be chosen there. After a change of
the setup the meshes of the last check stay in the table, but are no longer compared
with the run until you check again.

For the whole part the check follows the largest movement and stress, and the
movement at a point if you give one. For each it says whether the value
still depends on the mesh and estimates where it is heading. A movement
counts as settled within 2% of that estimate, a stress within 5%. A stress peak
at a support edge or a sharp inside corner cannot settle, and the check says so.
When the three meshes are too alike to judge, as on a part with engraved text,
it says so and what to do instead.
It uses the presets without your typed or local sizes, and does not change the
study's mesh or results. The check counts for that load case only,
and it is out of date once anything but the mesh changes: a load or its factor, a
support, a material and its properties, the part, a
connection or a solver setting. The [answer](#the-answer) goes by the last two
meshes: they agree when the largest movement differs by no more than 2% and the
stress it judges by no more than 5%, and the run is that close to the finest one.
A run on a still finer mesh counts as one more mesh of the check.

For every other analysis, and for a part that yields, the check compares two runs that
differ only in the mesh. Run the study, change the mesh and run it again, or press the
button there: it names the mesh that is worth trying next. The table then has both
runs side by side, with each natural frequency or load factor, the largest movement or
the temperatures, and how much each changed. Runs that are far apart ask for a third,
finer one. Two meshes of nearly the same size show nothing about each other: the button
then names an element size that differs enough. The answer uses the same
comparison.

### Solver settings

The defaults suit most studies. What can be changed:

- **Static stress:** **Material can yield** stops the stress at the yield
  strength without hardening, so real parts usually deform less than calculated.
  **Load steps** sets in how many parts the load is applied when the study is
  nonlinear.
- **Buckling and vibration:** the number of shapes, 1 to 30.
- **Frequency response:** the frequency range, the number of points and the
  damping ratio, which sets how high the peaks are. If a vibration study of the
  same setup has been solved, its frequencies are offered to set the range.
- **Load over time:** start and end time, time step (down to a microsecond), how
  often a moment is saved, the load's course over time, and damping. The moments
  of the largest movement, the highest stress and the lowest safety factor of all
  steps are saved as well, so a longer output interval saves memory without
  losing peaks. When the moments of a run do not fit in memory,
  fewer are saved; the run is not cut short.
- **This damping was measured on the part** says that the damping ratio of a
  frequency response or load over time study is no guess. Until then an answer
  that hangs on it calls it an assumption. No run changes with it. Another
  damping ratio takes the tick away.

A nonlinear study takes longer, and its results cannot be scaled: twice the load
no longer gives twice the result. Each load case is always solved with its own
loads times their factors, never added up from other results.

### Goal

A study is held against what you ask of the part. Each field of the goal says
what the last run found and whether that meets it:

| Analysis | What you can ask | A study starts with |
| - | - | - |
| Static stress | **Safety factor**, the least you accept anywhere, and **Largest movement**. With **Material can yield** also **Permanent strain** | Safety factor 2 |
| Buckling | **Times the load before it buckles** | 3, because real parts buckle earlier than the perfect shape that is computed |
| Vibration | **Lowest natural frequency**, and **No natural frequency between** two frequencies, such as those of a motor | Nothing |
| Frequency response | **Largest movement** at any frequency of the range | Nothing |
| Load over time | **Safety factor** and **Largest movement**, both at any time of the run | Safety factor 2 |
| Heat | **Warmest place** and **Coldest place** | Nothing |

- A bar beside the found figure shows how far it is from what you ask: the goal is in
  the middle, and further right is better. A temperature and a range of frequencies
  have no bar.
- The slider under a factor changes it in steps of 0.1. The mark on it is what the
  last run found, so past the mark is more than the part has. The study has the new
  factor when you let go, and Esc takes it back.

An empty field asks for nothing. **Measured against**, below a safety factor, is
the strength it divides: see [safety factor](#safety-factor).

**Ask for nothing** gives the figures without a yes or no. The goal can change
at any time: it is one undo step, and the results stay current.

## Run

**Run simulation** is in the answer strip once nothing is missing.
Before that the strip asks for [what is missing](#what-is-missing), and Ctrl/⌘
Enter names it. While a run is going it
shows the phase and the progress, and **Stop** ends it. A run that is stopped or
fails leaves the last results in place. The strip says which result is still
shown after a stop, or why a run failed and where to look.

Edits after a run mark its results **outdated** instead of removing them. The
strip says which edit it was. Undo it and they are current again.

## Results

### The answer

The strip answers the goal, over all load cases:

| Answer | Means |
| - | - |
| **Yes** | Every goal is met, the forces balance, the equations are solved, finer meshes agree, and no place is open |
| **Probably** | Every goal is met on this mesh and nothing speaks against it, but one thing is not shown yet. The strip names it and offers it: [**Check this answer**](#check-this-answer) where finer meshes can show it, or a load that is in no load case and was not solved |
| **No** | A goal is missed. The strip names the value and the load case |
| **Undecided** | The run cannot tell: one place has no settled stress, the mesh is too coarse, the forces do not balance, the value is too close to the goal, or an earlier version saved the result |

With nothing asked, the strip gives the figures without a word in front.

In a static stress study two places can stay open. Stress at a **sharp inside
corner** grows without limit with finer meshes, so its value says nothing about
the real part. Stress at the **edge of a held face** can do the same. The stress
near an open place is left out, the answer says how much room the rest has, and
the panel offers:

- **See how far it reaches** opens the [mesh check](#mesh), with the stress
  by distance from the place.
- **Use a part with fillets**, with the radius the real part has. This is the
  way to a clear answer.
- **Accept…** with your reason, when you know that the place does not matter.
  The answer then says that it holds with 1 point you accepted, and the report
  states the reason. A study holds one accepted place, so while both places are
  open neither can be accepted: settle one of them first, for example with
  fillets. **Take it back** opens the place again, and so does any change of the
  setup.

With ten times the safety factor you ask for, an open place no longer stands in
the way. An estimate or a preview says **about** how much, never yes or no.

The other analyses, and a static stress run in which the material yields, are
answered from their own checks:

- Two runs of the same setup on different meshes are compared automatically. The
  strip offers the finer mesh while the value is too close to the goal to tell.
- **Buckling** is computed for a perfect shape. When the material yields first,
  the part does not reach the buckling load, and the strip says so. Where that
  load falls with a finer mesh it stays **Undecided**, because a sharp corner
  can be the reason. A load that buckles nothing, such as a pull, ends the run
  with that message and the way to the loads.
- **Frequency response and load over time** depend on the damping, and say when
  a usual other damping would change the word. Their stress is judged like that
  of a static study: a miss only at a sharp corner or the edge of a support is
  **Undecided**, a miss of the rest is a **No**.
- **Load over time** results of earlier versions that did not save every step
  stay **Probably** at best. Run them again.
- **Permanent strain** at a sharp corner or the edge of a support grows with
  every finer mesh, so a miss only there stays **Undecided**. A miss of the
  rest is a **No**, also where the corner has more. When it passes the limit,
  the strip says between which shares of the load.
- **A part that gives way** before the full load is a **No** with the share at
  which it does at the latest: the first load step with more than 5% permanent
  strain. That counts where the calculation stops before the full load, and
  where it goes on to the full load but moves the part more than ten times as
  far for the same added load at the end as at the start. The result is then
  shown without colours, and the panel, the report and the exports leave its
  figures out, because past that load they are those of no real state.
- **A run that stops** before the full load with less strain than that is
  **Undecided**, without figures. The strip says whether the last steps look
  like a part that gives way, and offers more load steps once.
  It is a **No** where it had passed a goal already and more load cannot undo
  that: a permanent strain away from corners and held edges, or a movement that
  grew with every load step at least as fast as the load. With a temperature
  or a support that moves the part, only the strain counts that way.
- **Heat** results saved before the heat through the air was kept stay
  **Probably** at best where that heat counts. Run them again.
- **Heat** that would melt every plastic, or every metal, of the
  [material library](../validation/README.md#how-hot-a-part-can-be) is never a
  **Yes**: the part could not be solid. Below that the material data does not
  say how hot a part may get, so compare the warmest place with a data sheet.

In the panel, the table under **Goal** has what is asked against what was found,
where, and in which load case. **Show where** pins that place in the view.
**Load multiplier to the goal** says how many times larger the loads can be
until the goal is only just met. It is left out while something else would
decide first, such as an open place or the material beginning to yield. It is
also given as a force when all forces push the same way. Of a temperature,
multiply the difference from the stress-free temperature, not the temperature
itself: with 20 °C stress-free, 30 °C and a factor of 3 become 50 °C. It is
scaled from the result, so confirm it with a run.

### What each analysis shows

| Analysis | Shows |
| - | - |
| Static stress | Stress (von Mises, principal and tensor components), movement, safety factor. Contact pressure and permanent strain where they apply |
| Buckling | The load factor of each shape. The lowest decides: at 3 the part buckles under three times your loads, below 1 before they are reached. Of a temperature it multiplies the difference from the stress-free temperature. Real parts are never perfectly straight and buckle earlier |
| Vibration | Frequencies, shapes and how much of the free mass each shape moves. The size of a shape has no physical meaning |
| Frequency response | Amplitude against frequency, with the peaks marked, and the stress and movement at the frequency where the part moves most |
| Load over time | The saved moments, each value over time, with velocity and acceleration, and the largest force at the supports over all steps. A support that is moved from the first moment on has no largest one, because setting off at once takes a force without a limit. The force of the last moment is shown instead |
| Heat | Temperature, heat flow, and how well heat in and heat out balance |

Under **Goal** and **Can it be trusted?** the panel has the other **Figures** of
the run, such as the highest stress and the force at the supports, then
**Yielding** or the **Heat balance** where they apply. A figure that a goal has,
or the table under the part, is not repeated there. With nothing asked, those in
the answer strip are left out too. **Run details** says how the run was solved and
which strength the safety factor is measured against.

If a run with contact cannot carry the full load, the result is the last state
that was in balance. The panel says how much of the load that is.

A new run opens on what decides its goal: the quantity asked for, in the load
case, shape or moment that decides. Where nothing is asked, a load over time
opens at its highest stress. A project you open shows what it was saved with.

<a id="what-the-part-shows"></a>
The switch in the middle of the bar says what the part shows, and changes it. **More**
beside it has the rest:

- **Colours**, for example **Stress, von
  Mises**, **Movement** or **Safety factor**. It lists what this result has.
  **Part** and **Mesh** after them show the plain part or its element mesh
  instead. The result stays on the part in every section until you choose one of
  them, also while you change a load or a support.
- **Load cases.** Several cases have a menu of their own beside it, and so has the
  **Envelope** in it: the highest stress at each node over all of them, and the case it
  came from. Each has the lowest safety factor of its case beside it,
  and the same case as in the table is marked **worst**. A case that misses the
  goal is red with a cross. The panel names the case its figures belong to.
- **Bent shape** draws the part as it moves, enlarged by the factor in the line
  below it. Click that line to change it. **Automatic** makes the movement visible, **True
  scale** draws it as far as it really moves, **Factor** takes your own number.
- **Shapes.** A vibration or buckling study has a menu of its shapes, each with its
  frequency or its load factor. A shape that
  misses the goal is red with a cross. Shapes are always drawn bent: **Drawn**
  sets how far, and changes only the picture, because only the shape is known
  and not how far it moves.
- **Mesh over the colors** draws the solved mesh over the result, so you can see how
  many elements carry a peak.
- **The camera**: **Fit the part**, a look along X, Y or Z, and **Perspective**.
  Drag the part to turn it. **Section** is there too.
- **All labels** keeps the labels of supports, loads and the highest value on the
  part.

The row under the part is there when the result has more than one position:

- **Load over time.** Play the run, go to the moment before or after, or drag the
  slider. The row says the time and which saved moment it is. The mark under the
  slider is at the largest movement. **Largest swing** goes there and **Last** to
  the end of the run.
- **A shape.** Play it or drag the slider through one full swing, from one end
  through the middle to the other end and back.
- The menu at the right sets how many pictures a second are played, and for a
  load over time whether it plays **Back and forth**. Nothing plays until you
  press **Play**. Going to another section stops it.

At the view you also find:

- **Colour scale.** **This result** ends the scale at the lowest and highest
  value shown. For von Mises stress you can end it at the goal instead, the
  strength divided by the safety factor you ask for, such as **Goal 138 MPa**.
  Where no factor is asked, it is the strength itself. Parts over the limit are
  then magenta, and two results can be compared by colour. The scale
  still shows averaged values, so judge the part by the safety factor: where
  only the peak in one element is over the limit, the scale and the marker on
  the part say so. The strength is not offered where bodies have different ones,
  or where the material changed after the run. Click a number at either end to
  type your own: values below it are grey, values above it magenta, and the
  scale lists both. The **⋯** menu switches between continuous colours and 8
  bands. The scale stands at the bottom right and shows its highest value; point at it,
  or go to it with Tab, for the others and these choices. On a phone it is a band
  under the part, and that menu also has the ends. A report names the limit its colours end at.
- **Loads and supports.** An arrow shows each load of the case you see, with
  its factor, such as **L1 1,000 N × 1.35**. A negative factor
  turns the arrow round, and the label says **reversed**. The envelope shows
  the loads of every case it covers, without factors. Loads of a case that is
  switched off are left out. On an **outdated** result the arrows show the loads
  as they are now. Hatching runs along the edge of what is held, so the colours
  on the held face stay in sight. In **Bent** the marks move with the part.
- **Labels** of loads, supports and the highest value show when you point at their
  place, and on a phone always. Those of pinned points stay. They stand beside the part, with
  a line to their place, or above it where there is no room. **behind** says that
  the part hides the place: click the label and the view turns to it. In a small
  view with many loads the labels show only their names, and a label that finds
  no room is left out until you turn or enlarge the view.
- **Section** cuts the part open and shows the result
  inside the material on the same colours. The row under the bar, on a phone in the
  panel, sets the axis, the side and the place of the cut. Its stress is averaged at the nodes, like the surface colours,
  so it stays below the highest stress in the panel. A hatched cut has no result to
  show: while an animation plays, for older results, and for very large runs
  that keep only the moment of the highest stress.
- **Pinned points.** Click the part to read a value, on its surface and not on a cut.
  With a finger, tap it and choose **Read the value here**.

### The table of the analysis

Most analyses have a table of their own, the first under **Tables** in the
[settings](#the-workspace) and in the row at the top of an open table. It opens by itself after the first run,
unless you have opened or closed a table before, and is then as high as what is in it.
After that it stays as you leave it. On a phone it stays closed until you open it.

| Table | Has |
| - | - |
| **Buckling shapes** | At how many times the load each shape buckles, the load then, and where the material yields between them. Shapes after that line do not count: the material gives way first |
| **Natural frequencies** | Each frequency, how far it is from the range you want to keep free, how the part moves and what share of the mass moves along X, Y and Z |
| **Frequencies** | The largest movement at each frequency as a curve, with the goal as a dashed line and the natural frequencies beside it |
| **Over time** | A curve of the quantity on the part, with a dot for each saved moment, and the moments beside it. Every point you pin on the part has a column. A stress that is kept on the surface only is marked as averaged there |
| **Contacts** | For static stress with contacts that can open: what each carries, how much of it touches, the highest pressure, the largest gap and how much slides |
| **Load steps** | For static stress where the [material can yield](#solver-settings): the load as a curve over the largest movement, or over the permanent strain where the part shows that, and the numbers of each step. The goal is a dashed line, and the text beside it says between which steps it is passed. Of a part that gives way, steps that are not real are left out |

Click a shape or a moment, or go through them with the arrow keys, and the part
shows it. The bar and the row under the part follow, and the table follows them.
Point at the curve of the frequencies to read it, press on the one over time to go to
a moment, or use the arrow keys on either. A contact marks its two faces on the part.
Load steps can only be read: the part keeps the last one. A study with contacts
that also yields has both tables. After a run that stopped before the whole load,
the load steps are the one that opens, as only they have numbers then.
While you [compare](#compare-two-runs-or-load-cases) two runs, a shape or a moment
takes you back to the open result.

In a narrow window **Curve** and **Numbers** take turns.

### How far to trust them

**Can it be trusted?** in the panel gives a measured value for each check, and
opens to what it means and what to do about it: element type and count, badly
shaped elements, balance of forces or heat, the error left in the equations, how much
neighbouring elements disagree at the highest stress, and the mesh check. Once
finer meshes agree, the checks that only estimate what the mesh misses count as
passed. The checks that passed are folded away. The rows for the mesh check
and the element shapes lead to their tables. It also compares the largest
movement with the size of the part: every solve is written for small movements,
so past 5% of the longest side take the numbers as approximate, and past 10% do
not rely on them. When the solver had to assume something about a load, such as
half of a symmetric part under a bearing load, it says what. **Direct solver**
stands there when a slower, less accurate method had to solve the equations
because the mesh needs too much memory, and **Solver** when a fault in OpenFEA
stopped the first one. The word in the
strip rests on this list: a check that keeps it from **Yes** stands in it as
open, with a button where a new run or setting helps. **Assumed** marks what no
run can show, such as a perfect shape or a damping that was not measured, and
**Good to know** what does not touch the goal. Runs of a load over time add the
steps in one swing; vibration runs add the share of the mass the shapes move.

A finer mesh does not help a peak at a support edge or a sharp inside corner:
add the real fillet to the part, or judge it by the stress a few elements away.

**Compare the solver with known answers** in the Project menu lists published
and closed-form cases. **Run on this device** solves one of them on your computer
and shows the reference, the tolerance and the measured error.

### Safety factor

The safety factor is a strength divided by the highest von Mises stress in any
element. **Measured against** chooses the strength: the yield strength (the
default), the ultimate strength, or an allowable stress you type. Static stress
and load over time studies have it under **Goal**, a frequency response in its
results. Changing it rescales the stored result and never solves again. Every
report and export names the basis.

- No library material lists an ultimate strength, so that choice needs a
  material of your own that has one.
- A part whose bodies have different materials or print settings stays on yield.
  The result then names the body with the lowest factor, which need not be the
  one with the highest stress.

### Check this answer

**Check** beside the answer solves what it still needs, one after the other. It is
there where finer meshes can settle the answer. **Check this answer** in the
search does the same for every answer, such as one of a study without a goal:

1. The study itself, if it has not run or its results are outdated.
2. In a static stress study, each load case on the coarse, medium and fine
   presets: the [mesh check](#mesh).
3. The study on a finer mesh, while the last two meshes do not agree or the
   study's own result is off from them. It ends at the ultra preset, after making
   a typed element size smaller twice, or at the finest mesh the browser can solve.

The strip shows which step it is on, and **Stop** ends it. Nothing can be undone
and no other run started until then.

The study takes a finer mesh once it is solved, together with its results; undo
goes back to the one before. If a finer mesh cannot be solved, or you stop there,
the study and its answer stay as they are. You can go on editing. A change that
outdates the results, such as another load, ends the check once the solve that is
running has finished. The results of a finer mesh are then not kept, because they
are about the study before the change. What you type is not stored until you leave
the field, and stays there while the check goes on.

The check never accepts an open place. If one is left, it ends with the question
why the stress there does not matter, and only your reason closes it. It ends
with **Undecided** or **Probably** too where the finest mesh still changes the
result.

Open the answer to see why it can be trusted: whether the meshes agree, how well
the forces balance, how much of yield the stress reaches that is held against the
goal, and how many other points are left to look at. The results list all of them.

In the other analyses the check solves on another mesh and compares the two runs,
and goes on where they still differ or the value is close to the goal. A large
part or many load cases take that many solves more; **Stop** keeps what is done.

### Runs

**Runs**, one of the [tables](#tables), lists the last 20 finished runs of a study, one row each:
its number, when it ran, what changed in the setup, for example
`Mesh: medium → fine` or `L1: Force 500 N → Force 800 N`, its main figures with
the change against the run before, and its number of nodes. The run on the part
is marked. A run keeps its number, also when older ones leave the list.

Stress and safety factor are those the answer judges, so without a sharp inside
corner or a held edge; the head of the column then says **judged**. **Whole
part** under a figure means that only the highest value of the whole part is
known of that run. It is not set against a judged one. **No picture** marks a
run of which this browser has only the figures left.

Except on a phone, a bar under a figure shows how it stands to what you ask for today,
with the goal in the middle. A safety factor has one where it was judged against the
strength you measure against now.

The list is saved in the project file, and undo does not remove it.

### Compare two runs or load cases

**Compare**, in the menu of what the part shows, or C, sets the shown run beside the one before it.
With one run and several load cases it takes the shown case and the worst other
one. You can also tick two runs under **Runs**.
The command search and the menu of the load cases offer the shown case with the
worst other one too. After a new run the button
offers the run before.

- The line at the top says how the two differ, then what you changed between
  them, and below that the most important limit of the comparison. It never says whether
  either of them holds: that is what the answer is for.
- Both pictures share one colour scale and one exaggeration of the bent shape,
  and turn, move and zoom together. Each has its name and its main figures over
  it, on a phone in the table under it, marks its own highest judged value, and hatches what it does not judge.
  The scale ends at the higher of the two judged stresses. Magenta is above it
  and not judged.
  Loads, supports and values you picked are not drawn.
- **Flip**, or X, shows one at a time at the same place. **Side by side** brings
  back both. In a narrow window there is always one, and **Show Run 3** changes
  to the other.
- The two names over the part are menus: choose another run there, or the latest
  run of another study of the same type. Load cases that both have are chosen
  once for both; otherwise each side has its own. Where a run does not have the
  case you chose, another one that both have is shown and named, until you choose
  a run that has it.
- **Table** opens all figures with their change, everything that was changed,
  and all limits in words.
- **Close** or Esc brings back the result as it was, with its load case, view and
  table. Opening a section, editing the setup, undo of such an edit, starting a
  run or a mesh, or taking one of the two out of the project closes it too.

The browser keeps light pictures of earlier runs on this computer, as far as
there is room. A project file has the picture of the latest run only, and the
browser keeps that one too when you run again. Where a picture is missing, its half says why, and the figures and the sentence still
work. **Run it again** stands there when the study still has the setup of that
run.

## Reports and exports

- **Download report** in the answer strip, or **Report (PDF)** under **Export**,
  builds a PDF, usually of three or four pages, on A4 or, in a project with US
  units, on Letter paper.
  - Page one answers: the sentence of the strip in the same words, with its figure on
    a bar that has the goal in the middle, what you asked
    against what was found, the open places, the reason for the one you accepted,
    and one picture of the load case that decides, with the place marked.
    While the answer is undecided, it is the case and the place that keep it
    open, and a second mark names the stress that is held against the goal.
    Turn the part before you make the report: the picture is taken from where
    you look at it.
  - With several load cases a table compares all of them. Where you have another
    case open than the one in the figures, the caption says so. A case whose
    results are no longer stored has no values. While nothing is asked, the
    figures show the case you have open, and the table names the one with the
    lowest safety factor.
  - The results follow with the figures of the panel and the curve and table that
    the analysis has under the part, in the same words: the buckling shapes, the
    natural frequencies with the mass they move, the movement at each frequency,
    the contacts, the load steps or the heat balance. What you asked is a dashed
    line in a curve. Of a load over time, two curves have the largest movement
    and the highest stress of every saved moment, or the lowest safety factor
    where you asked for one, each with its worst moment marked. The moments are
    not listed: take them from the table or the CSV. Load steps are listed
    from the last one before anything yields.
  - The pages after that hold how the part is held and loaded, part
    and material, the checks with finer meshes of all load cases in one table,
    **Can it be trusted?** as in the panel, and how it was computed.
  - The figures show the whole part, even while **Section** cuts it open on
    screen. For natural frequencies and buckling there is one, of the shape that
    decides, or of the lowest while nothing is asked.
    Printed in black and white, high and low values look alike, so go by the
    numbers beside the marks.
  - No report is made of an estimate, a preview or a result that no longer
    matches the setup. Run the simulation first. Results from a file and
    benchmarks keep their label under the answer.
- **Page to open offline (HTML)** is one file with the solved surface and its values that a
  colleague can open without OpenFEA.
- **Table of values (CSV)** and **ParaView (VTU)** hold the raw values of the state you are looking at (one case,
  moment or shape), with units, coordinate system and origin. VTU opens in
  ParaView; its displacement vectors are in the unit of the points, so **Warp By
  Vector** with a factor of 1 is the true shape. Values that exist only on the surface are `NaN` inside the part. A
  file that would need more than 128 MB of memory is refused, not shortened.
- **Picture (PNG)** is a picture of the view, with its loads, supports and labels. It has
  the same size whatever the size of your window, as have those of the report.
  While you compare, it has both pictures with their names and the scale.
  Like the figures of a report it shows the result, also while you look at
  **Part** or **Mesh**, and leaves that choice as it is.

## Size limits

Everything runs on your computer, in one browser tab. A run is refused with
the reason when it does not fit; it is never solved in part.

| Study | Largest mesh |
|---|---|
| Static stress with up to 10 load cases, and heat | 333,333 nodes (1,000,000 degrees of freedom, three for each node) |
| Static stress with more load cases | 166,666 nodes |
| All others, also static stress with yielding or a contact that may open | 166,666 nodes for a slender part, about 100,000 for a solid block |

The studies in the last row need more memory for the same mesh, and how much
depends on the shape of the part. A browser gives the solver 4.3 GB for it.

The largest meshes take 4.5 to 6.5 GB of memory in all, so close other programs on a
computer with 8 GB. With less than 8 GB the limits are lower. Firefox and Safari
do not say how much there is, so OpenFEA cannot adapt to it there.

**Fine** and **Ultra** meshes stay inside what the study allows. If a small
element size asks for more, OpenFEA makes the elements larger or refuses the run,
and says so. Use a coarser mesh, or small elements only where they matter (local
sizes). When a change moves a study to another row, a mesh that is too large for
it, or that had to be coarser than you asked, is discarded and the next run builds
a new one.

A static stress study of parts with different materials gets the mesh sizes of
the last row. Where a stiff part is joined to a much softer one, such as steel to
plastic, it needs as much memory as those studies. If that is not there, one load
case is solved by a slower method, with a warning, and several are refused.

**Solver settings** shows an estimated range for the solve time. The
[solve ladder](../validation/solve-ladder.md) lists what was measured.

## Where projects are kept

Projects and results are kept in this browser, and nothing is uploaded unless you
allow it. A project that no longer fits says **Not saved in this browser**. Then:

- **Save to file** (Ctrl/⌘ S) writes a complete `.openfea.json` file. A file over
  96 MiB is saved without the values inside the material or, if that is not
  enough, without results, and OpenFEA says so.
- **Storage** in the project menu offers an encrypted recovery copy, and the
  project's name in the top bar says **Choose storage** if you have not chosen
  yet. The copy is encrypted in the browser, and only the encrypted data is uploaded; the key stays with
  you. Copies expire after 30 days and are used only when the browser's own copy
  is gone. All users share a daily limit (10 GiB per UTC day by default); when it
  is reached, copies are possible again after 00:00 UTC.

A browser can clear its storage. Keep a file of anything that matters.
