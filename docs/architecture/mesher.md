# Mesher

Date: 2026-12-27, last measured 2026-12-31. Status: it makes every mesh of a STEP part and of the bracket sample in the app, with one body or several, with connections and with finer elements at chosen faces. Gmsh left the app in January 2027. The tests still compare with it.

## Decision

OpenFEA is to run without OpenCASCADE and Gmsh ([STEP reader](step-reader.md) has the order of steps). This replaced the mesher in Gmsh.

- **It lives here and not in the geometry kernel.** A kernel makes triangles to look at. What an analysis needs from a mesh is another matter, and the kernel may be replaced. The mesher therefore asks for a part through a few traits (`crates/mesher/src/part.rs`): faces and edges with stable numbers, the nearest point on a face with its normal and curvature, a point between two others along a spline, points on an edge, and a closed triangulation. Only `remus.rs` beside it names Remus. The crate that fills the inside knows no kernel at all.
- **No code of another mesher was read or used.** Every method comes from a published paper named in the module that uses it.
- **A mesh is returned only if it passed every check.** Otherwise there is an error with the reason.

The code was written as a prototype in the Remus repository and moved here with its tests. The move changed no byte of the 144 meshes described below; changes made since then did.

**Which figures are of which day.** On 2026-12-31 the edges beside curved ones began to follow them (step 6 below). What was measured after that is in [Shape of the curved elements](#shape-of-the-curved-elements), and the sizes of the WebAssembly file are new too. All other figures here, and all lists of what is refused, are from before. The corners of the elements are the same in nearly all meshes, so node numbers, `twist`, `walls` and the shape on the corners are close to what they were. Times are up to a few times longer where many elements fold.

## Method

1. **Look at the part once**, on a triangulation as fine as the part is large: its size, its area, its volume and whether it has a sharp edge inside a face. How many triangles the wanted size needs at least follows from the area, and is checked before the kernel is asked for a finer triangulation. How many tetrahedra it needs at least follows from the volume, and is checked before the surface is made. Sizes above ten times the part are taken as that.
2. **Start** from the kernel's closed triangulation, where neighbouring faces already share their nodes. Working on it, and not in the plane of each face's parameters, means that seams, trimmed faces and the poles of analytic surfaces need no special treatment. A pole or tip of a spline does: the search for the nearest point knows it, but if the kernel triangulates it badly the part is refused.
3. **Element size.** The requested size, made smaller by the curvature of faces and edges (12 elements around a circle), thin walls and narrow strips, down to a fifth of the requested size. Short edges, and bends that would turn by more than 0.8 radians within one element, may go down to a fiftieth. It grows by at most 0.7 per unit of distance (Persson, 2006). Single faces can have a smaller size of their own, from which it grows by 0.5 (see [Sizes on faces](#sizes-on-faces)).
4. **Surface.** Edges of the part are divided first. A corner inside an edge that is one spline keeps a node. Then triangle edges are split, merged, swapped and smoothed until they have the wanted size (Botsch and Kobbelt, 2004), and every new node is put on the exact face. Only the longest side of a triangle is split (Rivara, 1984), and a triangle whose longest side has to wait waits too. The start has triangles as long as the part and as narrow as a bend asks for. Splitting their other sides as well made many times more of them than the finished mesh has.
5. **Inside.** A Delaunay mesh of the surface nodes, in which missing edges and triangles are recovered, then new nodes from the surface inwards (Rebay, 1993), then flips and smoothing for quality. The surface stays exactly as it was.
6. **Ten nodes.** Middle nodes go onto the exact face, to the place between the two corner nodes along the face, so that they can not land on the other side of a slot. For each element a bound on its Jacobian determinant proves that it does not fold (Johnen, Remacle and Geuzaine, 2013). The edges beside the curved ones follow them: the middle nodes of inside edges freely, and those of edges inside a flat face in its plane, by at most a tenth of their length. How far is the smoothest way in, an equation of Laplace for the displacements in place of that of an elastic body, which is the usual one (Persson and Peraire, 2009). Without that an element takes the whole bend in the space between its curved and its straight edges, and is squeezed there. Where an element still folds, or its SICN as it is curved is below 0.05, inside nodes and middle nodes near it are moved, or a node is added. After that the same is done for those below 0.1 whose corners are at least twice as good, but not in a mesh with longer elements. Where an element would fold all the same, the edge stays straight, and the result says which edges and by how much. `min_sicn` in the result is the lowest SICN of the curved elements, at 35 places in each. If such an edge is further off the surface than a tenth of its length, or the curved boundary crosses itself there, the elements around it are made smaller, in up to six rounds.
7. **Node limit.** If the mesh has more nodes than allowed, the elements are first made longer along the straight pieces of the part, up to twelve times, then larger across these pieces, up to 2.5 times, and closer to their ends, and only then larger everywhere. Where long elements make a thin open section too stiff in twist, those around its curves are made shorter again, and those on its flat walls up to four times larger (see [Long thin parts](#long-thin-parts)). If the part has no such pieces, all elements are made larger until it fits. The result says what was done and by how much. A size at which no usable mesh comes out does not end this: the elements are made a quarter larger and it goes on. The search ends when the elements can not get any larger, after eight finished meshes, after 64 that were given up early, or after a fixed amount of work: 2.65 million, counted as the tetrahedra and four times the triangles of all meshes made. After three tries with equal sides that were given up early, the largest elements there can be are tried once, and if even those are far too many the search ends there. From 1.2 million on it is hurried. Longer elements then get at least twice as large where the last step hardly saved nodes, and the first larger mesh that is not usable is the last. The work is counted and not the time, so the answer does not depend on how fast the machine is. It ends sooner after large meshes with larger but not longer elements that lost the shape of the part, because their surface crosses itself or curved edges had to stay too straight: after two with a limit of 166,666 nodes, after three with 100,000. Three unusable meshes with longer elements end the tries with those. If nothing works, the error names the node limit, and either how many nodes the longest elements still need at the size asked for, or what was wrong with the last mesh. A fault at the size asked for is reported as it is, but with a node limit only after longer elements were tried, if the part has straight pieces.

The checks:

- The surface is closed, does not cross itself, lies on the exact faces and faces outwards.
- Every middle node lies on its face, on the side that faces the way of the corner nodes, and near the middle. This looks for the nearest point on the face anew and does not use the way the node was placed.
- No face has a sharp edge inside it. A spline can have one, and the mesh would cut it off. For every line between two pieces of the spline, the control points tell which way the surface leaves the line on both sides, and bound how much that turns along the whole line. So the answer depends neither on the size of the elements nor on places picked along the line, nor on how much the weights of a rational spline differ along it. Knots or control points so close that the piece between them is shorter than a millionth of the part count as one. A turn of less than 0.1 radians (5.7 degrees) counts as smooth. The error names the face and a place.
- No element is inverted, and none is flat (SICN of its corners below 0.000001). With longer elements none has a SICN below 0.05 as it is curved.
- No edge that stayed straight is further off the surface than 0.15 of its length. An arc that turns by 67 degrees is as far off its chord.
- The curved boundary does not cross itself. Triangles without a common corner are all tested. Those with one are tested around the edges that stayed straight, but not right at that corner.
- The volume of the ten-node mesh is within 1% of the exact one.

The exact volume is integrated here, over the exact faces, starting from the kernel's triangulation. It is compared with a finer one, and the part is refused if they differ by more than a quarter of the 1%. Against the integration of Remus, on 76 parts at both sizes, the median difference is 2e-11 and the largest 0.017%, on a cone on a hemisphere where Remus is the one further from the true value. A triangulation that left out a whole face would not be noticed by the volume, but it would not be closed.

Work is limited by counts and not by a clock, so the same file is refused on every machine: 400,000 triangles and 5 million tetrahedra, both compared with the least number needed before the work starts and counted during it, and a number of steps for recovering edges and triangles. The limit for triangles is for the finished surface. While triangles are split, as many as that may be added to those of the start. The surfaces of the 144 meshes need at most 2% of those steps. Surfaces made by hand from long needles can need more, and are refused although they could be filled.

## Accuracy

These are the meshes of the WebAssembly build, for the parts of this repository and the test files of Remus, at sizes 12 and 5 mm. Gmsh stands for what the app did before, with the same size and 12 elements around a circle.

The solutions were computed on meshes of a native build that gives the same bytes. It needs the target `x86_64-unknown-linux-musl`, whose sine and cosine are those of WebAssembly, and the functions `hypot`, `cbrt`, `exp`, `log` and `pow` of Rust's own `libm` in place of those of musl. The nodes and elements of all 144 meshes are then the same. In two of them the face numbers differ, because the call for the browser gives both halves of a ball one number, as the STEP reader does.

- **Validity.** All 144 meshes of 72 files are valid, checked by a separate program. Thirteen files hold a part that another one holds too, so these are 59 parts. The volume is at most 0.48% off, on a small cone on a hemisphere, and 0.24% on the others.
- **Number of elements.** 1.23 times that of Gmsh in the median of 27 parts at both sizes. At 12 mm it is 4.2 times on a thin sheet and 3.9 times on a thin shell, where the energy of Gmsh's coarser meshes is 18% and 34% off, against 3% and 8%. On a hemisphere with a cone it is 8.9 times at 12 mm (338 against 38) and 38 times at 5 mm (415 against 11).
- **Worst element.** Better than Gmsh's in 49 of 54 meshes (SICN, median 0.46 over all 144). The lowest value, 0.0015, is at a slot 0.01 mm wide. Gmsh leaves out three of the eleven faces of that block. The lowest one elsewhere is 0.25.
- **Error of the solution**, as a multiple of Gmsh's at the same number of nodes, averaged over three to five sizes:

| Case | Error in | Ratio |
| --- | --- | --- |
| Block with slot, bent and opened | energy | 1.17, 0.86 |
| Long bar | energy | 1.54 |
| Thin sheet | energy | 0.75 |
| Thin shell | energy | 0.95 |
| Bracket with gusset | energy | 0.94 |
| Filleted block, clamped and pulled | energy | 0.92, 0.55 (one size only) |
| Tray, and its ridge | energy | 0.89, 0.84 |
| Strip with hole | energy | 0.83 |
| Plate with hole | hoop stress, mean and largest | 0.95, 0.93 |
| Thick tube under pressure | hoop stress, mean | 0.63 |

It is about as accurate as Gmsh. The bar is worse, though its ratio is rough, because the error of Gmsh does not fall steadily there. The meshes are coarser than those of the prototype before its defaults were changed, which had the better ratios on plates with a hole.

Rounding decides ties between equal choices, so a build with another sine makes other meshes. Eight variants whose coordinates differ in the last digit, on 13 sensitive parts, have at most 1.20 times as many elements as each other on 10 of them. On three with fewer than 480 elements it is up to 1.30, 1.49 and 2.03 times, because a few elements that would fold there lead to finer ones around them in some variants and not in others. All of them passed the checks above.

## In the browser

The feature `mesher` of `openfea-cad` adds four calls. All take a size and options and give the mesh.

- `cad_mesh_step` takes a STEP file. Lengths are in millimetres, and the faces have the numbers that the STEP reader gives them.
- `cad_mesh_arena` takes a body of Remus as it is, in the bytes of its `serializeSolids`. OpenZCAD has such a body at hand, so nothing is written to STEP and read again. Lengths, the size among them, are in the unit of the document. The number of a face is its place in the list `solidFaces` of the body, which is how the caller knows it. The same body as a STEP file and as a document gives the same mesh. Remus of the caller has to write a version of the format that the pinned commit can read. Another one is refused.

`cad_mesh_step_with` and `cad_mesh_arena_with` do the same and take the options as a JSON document in place of single numbers: `{"size": 6, "minSize": 1.2, "elementsPerCircle": 12, "maxNodes": 100000, "faceSizes": [{"face": 5, "size": 1.5}]}`. Only `size` is needed, and a name that is not known is refused. A file with several bodies needs `bodies` too (see [Several bodies](#several-bodies)). The document comes from `cad_alloc` like the file, and both are given back by the call. The two older calls give the same bytes as before.

The head of the answer has `minSicn`, the lowest SICN of the curved elements, and with one body `faceCount`, how many faces it has, so that a caller without the kernel can see that each has a triangle. The committed `cad.wasm` is built with the features `joining` and `repair`, which bring `mesher` and the [check](#checking-and-repairing) with them. It has 10.82 MB, 3.69 MB compressed. Without what joins bodies and closes gaps, both of which need the boolean operations of the kernel, it had 5.6 MB, 1.88 MB compressed.

Without the feature `step` the file has only `cad_mesh_arena` and `cad_mesh_arena_with` for one body, and 2.99 MB, 1.06 MB compressed. That is the `mesher.wasm` of [`packages/engine`](../../packages/engine), the package for other apps. Its meshes are those of `cad.wasm` to the last bit.

Times of one mesh in a worker of headless Chromium, in seconds, as processor time of the worker. The median of three runs, but one run for the three parts at the end, which had to be made coarser to fit the node limit of 166,666. Other work ran on the machine at the same time, for ours and for Gmsh alike. So they are higher than on a quiet machine, and only good for a comparison with each other.

| Part, size in mm | Ours: time | nodes | Gmsh: time | nodes |
| --- | --- | --- | --- | --- |
| Seed holder tray, 12 | 4.3 | 25,119 | 4.1 | 23,938 |
| Seed holder tray, 5 | 5.7 | 47,811 | 9.7 | 49,773 |
| Bracket with gusset, 12 | 0.12 | 1,434 | 0.72 | 1,758 |
| Bracket with gusset, 5 | 0.25 | 12,642 | 1.2 | 10,114 |
| Plate with holes, 12 | 0.20 | 3,578 | 1.0 | 4,086 |
| Plate with holes, 5 | 0.24 | 6,821 | 0.86 | 6,204 |
| Block with slot, 12 | 0.32 | 4,151 | 6.1 | 2,481 |
| Block with slot, 5 | 0.65 | 11,915 | 14.8 | 3,937 |
| Seed holder tray, 2 | 10.3 | 140,570 | 34.1 | 136,986 |
| Block with slot, 1 | 6.9 | 146,910 | 50.8 | 55,037 |
| Scale platform, 3 | 6.3 | 136,045 | 7.0 | 91,445 |

Gmsh tries the block with the slot again and again until a mesh is good enough. It uses threads of its own beside the worker, which are not in the table. Its times do not include finding the face of each triangle, which the app does afterwards and our mesher does not need.

The WebAssembly memory grew to at most 65 MB with ours. Each Gmsh module starts with 64 MB, and the app makes a new one for each try, up to ten for the block. The process of the page reached 224 MB with ours and 727 MB with Gmsh.

An ordinary native build has another sine and cosine, whose last digit differs, and makes other meshes. The tests of the crates run on such a build. Differences between browsers are not expected, because WebAssembly brings its own functions, but only Chromium was tried.

## In the app

`lib/wasmMeshing.ts` asks our mesher in the mesh worker (`workers/ownMesher.ts`), and there is no other. Every reader gives a STEP file in millimetres, whatever unit it is written in, so a project in metres needs nothing else. If it refuses the part, fails, or runs out of its three minutes, there is no mesh, and the user is told why in a sentence that says what to do (`refusals.ts`). A refusal crosses the border of the worker with its name and its code, and its own words tell the place, such as the bodies that overlap. A program that breaks down has no words for a user, so it gets one sentence. The same holds for the check of an uploaded part and for the repair of its gaps, which have limits of 30 seconds and two minutes.

The mesh keeps who made it (`summary.mesher`), and `source` is `wasm_openfea`. Meshes by Gmsh in older projects have `wasm_gmsh` and a reason why ours had not made them. They open with their results as before, and the report names Gmsh and the reason. The name of a stored mesh, `wasm-gmsh-mesh.json`, is the same for both, because results are compared with it.

**Which face is which.** Projects keep the faces of supports and loads by number, as OpenCASCADE counts them. Our mesher counts as Remus does. The worker reads the file with Remus as well and compares the faces with those of the project (`stepFacePlaces` in `@openfea/cad/agreement`). If they are the same in the same order, the numbers of the mesh are used. If not, each face of the project looks for the one of Remus in the same place, with the same size and area, over all bodies of the file. The faces of Remus are then put in that order and compared again with `stepReaderDifference` ([STEP reader](step-reader.md#how-the-switch-works)). If a face finds none, or the faces of one body are on two, or one still differs, the mesh is not used. So two bodies that touch are told apart by the whole of their faces, where a vote by place, which the meshes of Gmsh needed, could take the wrong side of the wall. `workers/ownMesher.test.ts` checks this on every STEP file of the repository, with the area and the centre of each face and with the vote by place, and on files whose faces are counted in another order.

**What is asked for** follows the presets, which were chosen with Gmsh. At their sizes ours was too stiff on thin parts ([why](#both-meshers-in-the-app)), so `meshSizingForPart` gives ours a smaller size:

| Preset | Share of the size for Gmsh | Elements through the thinnest wall, at least | With Gmsh | Up to this many unknowns, estimated | With Gmsh |
| --- | --- | --- | --- | --- | --- |
| Coarse | 0.85 | 1.1 | 2/3 | 30,000 | 15,000 |
| Medium | 0.9 | 1.35 | 1 | 75,000 | 37,500 |
| Fine | 1 | 2.1 | 1.5 | 150,000 | |
| Ultra | 1 | 2.5 | 2 | 250,000 | |

Where a part would need more unknowns than that, the size is what they allow, but never larger than the one for Gmsh. The smallest size stays a fifth of the one for Gmsh, and the elements around a circle and the node limit of the solver stay too. A size that the user typed is used as it is, up to a tenth of the longest diagonal of the part, which was also the most that Gmsh made. The field in the Mesh panel and the request take that limit from the same function (`largestMeshSize`). A project that holds a larger size gets the largest one, and `actualMeshSizeMm` says so. The Mesh panel shows the size that the mesher is asked for, and once there is a mesh, the size of that one, also where Gmsh made it. Both the panel and the request plan with `planStepMesh`. Linear elements keep the corners of the quadratic ones. Four times as many nodes are allowed for those, because a mesh with ten nodes per element has at least about four times as many as it has corners.

**When no size fits.** The search for larger elements ends after so much work, and a static study may have twice the nodes of a modal one, so each try costs twice as much and there are fewer. If the mesher refuses with `too-large`, the app asks it again with a coarser plan (`COARSER_TRIES` in `lib/wasmMeshing.ts`): at most the medium preset with 0.8 of the nodes, then the coarse one with half of them, each with three minutes. If that fails too, the user is told what was wrong with the mesh that was asked for. The mesh says that it is coarser than the preset. A strut of 41 x 21 x 2.5 x 1,500 mm with 14 slots has its mesh from the first of these at each preset.

**What the user is told.** The note about thin walls comes when our elements are at least 0.95 times as long as the wall is thick. Longer elements are named with their factor. From 5% on, `twist` and `walls` are named with what they do to the result, and `panel` in a buckling study. Coarser elements and edges that stay straight have a note each.

**Results and their mesh.** A result goes out of date when the part gets another mesh, also at the same settings: who made it and its numbers of nodes and elements count in the comparison (`runInputsSignature`). So the figures of a mesh in a report or an export are always those of the mesh that was solved. A project with results on a mesh by Gmsh opens with these results current. They go out of date when the user has the part meshed again.

### Several bodies and connections in the app

`stepOwnBodies` in `stepStructuralBodies.ts` says what ours does with the bodies of a file. It is what Gmsh did in each case, but for bodies that overlap:

| The study has | Our mesher | Gmsh |
| --- | --- | --- |
| No connection | `share: true`: all bodies that touch are one piece. With `fuse: "overlapping"` those that overlap are joined | Joins all bodies that touch or overlap, up to 32 |
| No connection, and materials for each body | The same. Each element has the name of its body | Cuts the bodies at their common walls, with the same nodes there |
| A tie or a contact | Every body has nodes of its own, also where others touch | The same |
| Fused pairs, with or without ties and contacts beside them | `share: [[0, 1], ...]`: each group is one piece, every other body is on its own | Joins each group, and nothing else |
| A body that is only carried | `only`: the one that is held | The same |

- **Shared nodes are as good as a union.** With one material on both sides the stiffness is the same: the elements on both sides of a wall have the same nodes, as elements inside a part do. The wall has no facets in the mesh that the solver gets, as it has none inside a joined body. A face that is covered in part keeps its free part, with its number. On a face that is covered whole there is nothing to hold or load, and the run stops with the same words with either mesher.
- **A tie does not share nodes.** It joins the two faces that were picked, and they need not be the whole wall, nor the only one. The solver ties or presses facets of both, so both need them. With shared nodes these facets would be gone, and a contact would be a tie without a word.
- **Groups, not pairs.** A union joins everything that touches within its group, so the mesher does too. A group that does not hold together is refused: a body of it would be loose.
- **Bodies that nothing holds** stop the run, as before: the mesh counts its pieces.
- **Bodies that touch only along a line or at a point** are not connected there. The mesh says which and where, as a warning, if something else holds them together. If nothing does, and the study has no connection, there is no mesh: the message names the place and the bodies of each piece. A tie or a contact holds a roller or a ball there. It can not hold blocks of which only edges or corners meet, because the solver looks for faces that face each other. This is so as well where each piece has a support of its own, as it was for bodies that are apart. Gmsh joins such bodies with a row of common nodes, which is a hinge that the part does not have.
- **Bodies that overlap** are joined, and the user is told which, where, and to check the shape. Where that fails there is no mesh. Different materials are not mixed: nothing says what the place is made of where two bodies are, so that is refused, and so is a run whose materials were changed after the mesh. Fused bodies that overlap are joined in the same way. Ties and contacts keep the bodies as they are, and so do fused pairs the bodies that are in none.

`lib/severalBodies.test.ts` solves 29 studies on the meshes of ours and compares displacement, stress and reaction with fine meshes of Gmsh, and has one more that ours gives no mesh for. `lib/bodiesThatMeet.test.ts` and `lib/bodiesThatOverlap.test.ts` have the bodies that touch along a line and those that overlap. Both meshers have the same size, 3 to 5 mm. Stress is the equivalent one at a point away from corners and walls. The reactions of the two agree within 0.001%:

| Study | Displacement, ours to Gmsh | Stress | Nodes, Gmsh | Nodes, ours | Time, Gmsh, s | Time, ours, s |
| --- | --- | --- | --- | --- | --- | --- |
| `TouchingTBar`, no connection or fused | +0.02% | 0.00% | 4,292 | 4,195 | 1.6 | 0.3 |
| the same, tied | +0.16% | +0.05% | 4,307 | 4,196 | 1.7 | 0.2 |
| the same, fused, finer at the bore | +0.02% | 0.00% | 5,677 | 6,218 | 2.2 | 0.4 |
| `SeriesBars`, steel and aluminum | +0.02% | +0.06% | 3,482 | 4,251 | 1.0 | 0.1 |
| the same, tied | +0.02% | +0.08% | 3,634 | 4,299 | 1.0 | 0.1 |
| `SeriesBars`, in contact, pushed together | +0.01% | 0.00% | 3,634 | 4,299 | 0.9 | 0.1 |
| `ThreeBars`, two fused and one tied | +0.06% | -0.03% | 3,309 | 4,257 | 0.7 | 0.1 |
| the same, the third in contact | +0.02% | +0.03% | 3,309 | 4,257 | 0.8 | 0.1 |
| `StripOnPlate`, no connection | +0.10% | +0.30% | 4,032 | 4,508 | 1.0 | 0.1 |
| the same, tied | +0.13% | -0.10% | 4,114 | 4,619 | 0.7 | 0.1 |
| the same, in contact | +0.13% | -0.10% | 4,114 | 4,619 | 0.7 | 0.1 |
| `PinInBlock`, no connection | **+2.77%** | +0.79% | 5,133 | 7,646 | 1.0 | 0.4 |
| the same, tied | +0.50% | -1.82% | 6,467 | 7,745 | 1.2 | 0.2 |
| the same, in contact | -0.12% | **-2.11%** | 6,467 | 7,745 | 1.3 | 0.2 |
| the same with a gap of 0.1 mm, tied | +1.42% | **-4.26%** | 5,779 | 7,733 | 0.9 | 0.2 |
| `HeadedPin`, no connection | **+6.80%** | **-4.29%** | 5,164 | 8,727 | 0.8 | 0.3 |
| `SteppedPin`, no connection | -0.10% | -0.28% | 5,743 | 10,775 | 1.0 | 0.6 |
| `LappedPlates` by 20 mm, no connection | +0.33% | -0.05% | 4,923 | 6,818 | 0.8 | 0.2 |
| the same, tied | +0.21% | -0.27% | 5,188 | 6,960 | 1.0 | 0.1 |
| `LappedPlates` by 5 mm, no connection | **+2.64%** | +0.09% | 5,186 | 7,066 | 1.0 | 0.2 |
| `DiagonalWedges`, no connection | +0.08% | -0.18% | 2,647 | 3,524 | 0.5 | 0.1 |
| the same, steel and aluminum | +0.03% | -0.78% | 2,800 | 3,524 | 0.8 | 0.1 |
| the same, tied | +0.07% | -0.32% | 3,025 | 3,792 | 0.8 | 0.1 |
| `RollerOnPlate`, tied along its line | +0.96% | -0.09% | 3,564 | 4,476 | 0.8 | 0.1 |
| `DisjointBars`, one held and one carried | +0.02% | -0.07% | 3,184 | 4,129 | 2.7 | 0.4 |
| `box-with-bore`, finer at the bore | +0.08% | -0.50% | 8,246 | 10,639 | 5.2 | 0.4 |
| the same, finer at the held face and the top | +0.08% | +0.01% | 7,476 | 9,434 | 3.3 | 0.3 |

**Where they differ by more than 2%** the size is too coarse for one of them, and with elements 0.5 and 0.3 times as large the two meet within 1%. In displacement ours was the closer one at the first size each time:

| Displacement, mm | Gmsh | at 0.5 | at 0.3 | Ours | at 0.5 | at 0.3 |
| --- | --- | --- | --- | --- | --- | --- |
| `PinInBlock`, no connection | 0.004559 | 0.004723 | 0.004815 | 0.004685 | 0.004790 | 0.004844 |
| `HeadedPin`, no connection | 0.002248 | 0.002342 | 0.002380 | 0.002400 | 0.002392 | 0.002402 |
| `LappedPlates` by 5 mm, no connection | 0.05253 | 0.05493 | 0.05557 | 0.05391 | 0.05522 | 0.05572 |

The stress of `HeadedPin` goes from 7.37 to 6.95 MPa with Gmsh and from 7.05 to 6.94 with ours. The pin with a gap ends at 4.22 MPa with both, from 4.49 and 4.30, and the pin in contact at 4.33 with both, from 4.47 and 4.38. A roller tied along a line has no limit to go to with either mesher: a line takes no force without sinking in, so finer elements give more.

**Contacts that can open** are solved in passes, until the faces hardly overlap and the friction has settled. Where the rim of one surface ends just behind a row of nodes of the other, some points of the contact face it with only a sliver of their surroundings, down to 0.01%. This can happen with any two meshes that do not match. With as little stiffness as area, each pass took away only a small part of the overlap of such a point. It kept all 40 passes going, and the run ended with a warning.

- Every point now has the stiffness of a whole one (`PENALTY` in `packages/solver-cpu/src/contact.ts`), so its overlap is gone after a pass or two.
- Then friction did not settle in a few cases. Force went back and forth between a sliver and the point beside it, by 1 to 2% of all friction with each pass, and changed nearly nothing else. So for the question whether friction has settled, a point with less than 10% of its surroundings (`SLIVER`) counts together with its neighbours. This changes no force.
- Each point still has to keep to its own limit. Friction has not settled while an open point holds any, or while all that is held beyond the limits is more than 1%, the tolerance for its change. A point without pressure does not count together with others.

A sliver keeps its own force, because it can be the outermost support of a block that is about to tip. Joined to its neighbours it let blocks tip that do not: 161 of 1,152 tilted blocks had no solution that have one, and others moved up to eight times as far. Joining by extrapolation would keep a pressure that grows towards the rim, but not with pressures that may not be negative. Sharing only the friction was up to 9% off.

Two blocks pressed together with 10,000 N, of which the rim of one ends 0.0005 to 4 mm behind a row of nodes of the other, in one direction or in two. Friction of 0 to 0.5, linear and quadratic elements, one and four load steps, with and without 500 N across. The displacement is within 0.4% of that before where that had converged:

| 728 cases | Before | Now |
| --- | --- | --- |
| With a warning | 220 | 0 |
| Passes | 29,686 | 6,501 |
| More than two passes more than before | | 0 |

The same with the force 0.5 to 0.85 of the way from the middle to the rim, in six directions, on straight meshes and on ones turned by 0.3 rad, with one to three rows of elements in the contact, with and without friction:

| 1,152 cases | Before | Now |
| --- | --- | --- |
| No solution | 167 | 160, all of them also before |
| With a warning | 686 | 0 |
| Converged | 299 | 992 |
| More than 1% from before, where that had converged | | 2, by 2% at most |

A fine mesh, with nine rows, solves all of them. All 160 without a solution have a base with three elements across, where each point of the contact averages over so much that even the outermost ones lie further in than the force. Where the rim passes a row of nodes, a point appears, and the displacement steps by about 1%.

Before, a point with little stiffness could also slide with hardly any friction, as nothing asks whether a point that should stick does. So some results that had converged were wrong. Of 900 random cases 347 had converged, and 8 of them are more than 1% from the new results, one by a factor of 550. Made to go on for 1,000 passes, the old method came within 6% of the new results in all eight.

**The highest pressure at a rim has no limit to converge to.** The edge of the smaller block is sharp, and the pressure under it grows with every finer mesh, as it does in theory. So the highest pressure of such a contact says how fine the mesh is, and not more. Away from the rim the pressure converges by theory, which was not measured here. A point with less than half of its surroundings passes a part of its force to its neighbours for the pressure that is shown, and shows a part of theirs. That part goes to zero for a neighbour with no larger a share of its surroundings, so that the order of two equal ones, which is rounding, does not matter. Without this exchange a small force on a sliver would pass for a high pressure, and the point beside it for one without any.

**Time of these solves.** Every step of Newton's method had a new factorization. Now it uses the last one, with conjugate gradients for the few points that opened, closed or slid since (`nearby-factor.ts`), and makes a new one only where that would take longer. `PinInBlock` with a contact that can open and no friction, in seconds for the solve, with two or three passes each:

| Radius of the pin, size, mm | Nodes, ours | Gmsh | Factorizations before and now, ours | Seconds before and now, ours | Gmsh | Highest stress, MPa, ours | Gmsh |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1, 12 | 7,651 | 2,309 | 6, 1 | 12.5, 4.8 | 1.1, 0.7 | 0.308 | 0.309 |
| 1.5, 24 | 5,541 | 1,576 | 6, 1 | 5.6, 2.6 | 0.5, 0.3 | 0.304 | 0.273 |
| 2, 12 | 4,898 | 2,700 | 5, 1 | 6.6, 2.6 | 1.0, 0.8 | 0.273 | 0.232 |
| 3, 12 | 4,092 | 3,164 | 8, 1 | 8.0, 2.5 | 2.0, 1.3 | 0.262 | 0.271 |
| 1, 5 | 9,696 | 6,436 | 6, 1 | 13.6, 6.4 | 4.8, 2.4 | 0.290 | 0.244 |
| 2, 4 | 10,257 | 8,722 | 5, 1 | 9.8, 5.5 | 12.4, 5.2 | 0.258 | 0.246 |
| 5, 4 | 7,745 | 6,467 | 4, 1 | 3.9, 2.8 | 6.2, 3.0 | 0.283 | 0.302 |

At ordinary sizes both take as long. On a pin much thinner than the elements asked for ours has up to 3.5 times the nodes, because one element turns by at most 0.8 rad and has sides of about one length, so it is as short along the pin as around it. Gmsh puts seven elements around such a pin and makes them several times longer along it. How far the two ends move apart is the same within 0.1% with both.

**The estimate of the nodes** was fitted to Gmsh ([Sizes on faces](#sizes-on-faces)). Ours has 1.3 to 1.4 times as many with finer faces. The limit holds in any case, for all bodies together, and the note about larger elements says so when they had to be. With many bodies ours can take long, 22 seconds for 64 tight pins. It runs in the worker that a stop ends, with the same three minutes as before.

## Solving

Three parts were meshed by the WebAssembly build and solved through the adapter and the solver the app uses. The node order and the turning of all 5,298 boundary triangles are those of `packages/core`, the reaction is the applied 500 N, and all 29 faces have the numbers the app finds with its own comparison. Largest displacement in mm:

| Part, size in mm | Ours | Gmsh |
| --- | --- | --- |
| Box with bore, 6 | 0.008703 | 0.008692 |
| Bracket with gusset, 5 | 0.0002158 | 0.0002160 |
| Plate with holes, 5 | 0.40678 | 0.40625 |

## Solver accuracy on these meshes

The app checks its solver on a cantilever, on a plate with a hole and on a part with 100,000 unknowns. `libs/openfea-mesher/accuracy` does the same on meshes of this mesher, and adds beams and plates in several units and a pipe with pressure inside. It meshes with the committed `cad.wasm`, reads the mesh through the intake of the app with its quality gate, and solves through `@openfea/core-adapter`, as the app does. The results are compared with theory and not with another mesher.

```sh
pnpm build:core
pnpm --filter @openfea/mesher test:accuracy
```

The second command takes about a minute and a half. CI runs it in the job `mesher` when the mesher changed, and also when anything the checks solve with did: `accuracy/solved-with.txt` lists that, and `scripts/accuracy-imports.test.mjs` fails when they import something that is not on the list. No Rust is compiled for it: the job `cad` checks that the committed file is what the sources compile to.

Sizes are in mm. Those of the bars and of the pipe are what the app asks of Gmsh with its medium preset, and ours gets smaller ones there. That of the plate is what the app's own case asks for, and the other plates have it in proportion to their holes. No size was chosen by its result. "Nearby" is the range of errors at 0.9, 0.95, 1, 1.05 and 1.1 times the size, which are other meshes of the same fineness. The last two columns have elements 1.5 times larger and smaller. All but the larger ones have to be within the tolerance, and an error may not grow with smaller elements by more than a small margin written beside it.

| Case | Size | Nodes | Result | Value | Theory | Error | Tolerance | Nearby | 1.5 times larger | 1.5 times smaller |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `validation-cantilever` | 9.16 | 2,154 | Tip displacement | 0.1771 mm | 0.1782 mm | -0.61% | 1.00% | -0.67% to -0.55% | -0.92% | -0.45% |
| `validation-cantilever` | 9.16 | 2,154 | Bending stress | 19.55 MPa | 19.53 MPa | 0.08% | 2.00% | -0.03% to 0.08% | 0.00% | 0.02% |
| `validation-plate` | 6, 1.5 at the hole | 4,549 | Net-section Kt | 2.431 | 2.422 | 0.37% | 3.00% | -0.34% to 1.42% | -2.20% | 0.67% |
| `validation-plate` | 6, 1.5 on the face of the hole | 5,506 | Net-section Kt | 2.449 | 2.422 | 1.11% | 3.00% | -0.20% to 1.11% | -0.21% | 1.25% |
| `thick-pipe` | 4.12 | 10,438 | Hoop stress inside | 16.58 MPa | 16.67 MPa | -0.50% | 1.00% | -0.62% to -0.43% | -1.23% | -0.20% |
| `thick-pipe` | 4.12 | 10,438 | Hoop stress outside | 6.659 MPa | 6.667 MPa | -0.12% | 1.00% | -0.13% to -0.10% | -0.32% | -0.03% |
| `thick-pipe` | 4.12 | 10,438 | Radial stress inside | -9.423 MPa | -10.00 MPa | 5.77% | 11.32% | 5.16% to 6.23% | 11.12% | 3.10% |
| `thick-pipe` | 4.12 | 10,438 | Radial stress outside | 0.05597 MPa | 0 MPa | 0.56% | 1.00% | 0.49% to 0.66% | 1.41% | 0.27% |
| `thick-pipe` | 4.12 | 10,438 | Inner wall moves out | 0.0009493 mm | 0.0009503 mm | -0.10% | 0.30% | -0.14% to -0.08% | -0.33% | -0.03% |
| `beam-mm` | 10.1 | 1,053 | Tip displacement | 0.5005 mm | 0.5039 mm | -0.67% | 1.00% | -0.69% to -0.61% | -0.78% | -0.48% |
| `beam-mm` | 10.1 | 1,053 | Bending stress | 37.50 MPa | 37.50 MPa | 0.00% | 2.00% | -0.09% to 0.00% | 0.00% | 0.02% |
| `beam-cm` | 10.1 | 1,053 | Tip displacement | 0.5005 mm | 0.5039 mm | -0.67% | 1.00% | -0.68% to -0.61% | -0.78% | -0.50% |
| `beam-cm` | 10.1 | 1,053 | Bending stress | 37.50 MPa | 37.50 MPa | 0.00% | 2.00% | 0.00% to 0.02% | 0.00% | -0.02% |
| `beam-inch` | 10.1 | 1,053 | Tip displacement | 0.5005 mm | 0.5039 mm | -0.67% | 1.00% | -0.69% to -0.61% | -0.78% | -0.50% |
| `beam-inch` | 10.1 | 1,053 | Bending stress | 37.50 MPa | 37.50 MPa | 0.00% | 2.00% | 0.00% to 0.00% | 0.00% | 0.02% |
| `beam-m` | 10.1 | 1,053 | Tip displacement | 0.5005 mm | 0.5039 mm | -0.67% | 1.00% | -0.68% to -0.61% | -0.78% | -0.50% |
| `beam-m` | 10.1 | 1,053 | Bending stress | 37.50 MPa | 37.50 MPa | 0.00% | 2.00% | 0.00% to 0.00% | 0.00% | 0.02% |
| `plate-hole` | 8, 2 at the hole | 5,607 | Net-section Kt | 2.538 | 2.512 | 1.05% | 3.00% | -2.01% to 1.68% | -2.20% | -0.16% |
| `plate-hole-inch` | 8, 2 at the hole | 5,637 | Net-section Kt | 2.540 | 2.512 | 1.11% | 3.00% | -0.86% to 1.11% | -0.96% | 0.41% |
| `plate-hole-m` | 8, 2 at the hole | 5,593 | Net-section Kt | 2.538 | 2.512 | 1.03% | 3.00% | -1.07% to 1.03% | -0.08% | 0.08% |

A mean can hide two faults that cancel, so Kt is also read on each side of the hole alone, and the walls of the pipe in 8 sectors around and in 4 lengths along the axis. For the pipe, the part furthest from the theory is given:

| Case | Result | Value | Theory | Error | Tolerance | Nearby | 1.5 times larger | 1.5 times smaller |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `validation-plate` | Kt, side of smaller y | 2.416 | 2.422 | -0.23% | 3.67% | -0.86% to 1.58% | -0.66% | 0.62% |
| `validation-plate` | Kt, side of larger y | 2.446 | 2.422 | 0.98% | 3.67% | 0.09% to 1.40% | -3.75% | 0.73% |
| `validation-plate`, size on the face | Kt, side of smaller y | 2.448 | 2.422 | 1.07% | 3.67% | -0.86% to 1.07% | -0.98% | 1.15% |
| `validation-plate`, size on the face | Kt, side of larger y | 2.450 | 2.422 | 1.15% | 3.67% | 0.46% to 1.15% | 0.56% | 1.34% |
| `thick-pipe` | Hoop stress inside | 16.57 MPa | 16.67 MPa | -0.57% | 1.00% | -0.78% to -0.50% | -1.46% | -0.23% |
| `thick-pipe` | Hoop stress outside | 6.658 MPa | 6.667 MPa | -0.13% | 1.00% | -0.16% to -0.12% | -0.41% | -0.04% |
| `thick-pipe` | Radial stress inside | -9.392 MPa | -10.00 MPa | 6.08% | 11.32% | 5.52% to 6.61% | 11.65% | 3.33% |
| `thick-pipe` | Radial stress outside | 0.05965 MPa | 0 MPa | 0.60% | 1.00% | 0.53% to 0.71% | 1.60% | 0.29% |
| `thick-pipe` | Inner wall moves out | 0.0009492 mm | 0.0009503 mm | -0.11% | 0.30% | -0.17% to -0.09% | -0.36% | -0.04% |
| `plate-hole` | Kt, side of smaller y | 2.539 | 2.512 | 1.06% | 3.67% | -3.69% to 1.41% | -4.06% | -0.53% |
| `plate-hole` | Kt, side of larger y | 2.538 | 2.512 | 1.03% | 3.67% | -0.33% to 1.96% | -0.35% | 0.20% |
| `plate-hole-inch` | Kt, side of smaller y | 2.541 | 2.512 | 1.15% | 3.67% | -1.18% to 1.15% | -1.15% | 0.51% |
| `plate-hole-inch` | Kt, side of larger y | 2.539 | 2.512 | 1.06% | 3.67% | -2.24% to 1.33% | -0.78% | 0.31% |
| `plate-hole-m` | Kt, side of smaller y | 2.538 | 2.512 | 1.02% | 3.67% | -0.40% to 1.02% | -1.52% | 0.73% |
| `plate-hole-m` | Kt, side of larger y | 2.538 | 2.512 | 1.04% | 3.67% | -1.74% to 1.54% | 1.35% | -0.57% |

The part of `scale-100k`, the box with a bore, has 100,503 unknowns at the 2.54 mm of the app. With Gmsh the app asked for 2.22 mm, which gave 99,345; ours makes 147,633 of that. In every case the reaction is the applied force to more than eight digits; 0.1% is allowed. In different units the largest displacement is the same to 0.1%.

Every face of every mesh has the area and the centre of the face of the part with its number. The reaction does not show where a load acts, so the model that the adapter hands to the solver is checked too, in every case: the one face with the intended area and centre is looked up, the facets it loads and the nodes it holds are all those of that face, each once and no others, and the sum of the nodal forces is the intended force. The lines along which Kt is read cover each side over the full thickness, and the walls of the pipe are read on every triangle of their faces, each once and no others, and on their full area, but for what flat triangles lose of a round wall. `faults.accuracy.ts` puts in faults that a mean or a reaction does not show, and each has to be found.

What the figures say, and what they do not:

- **Tolerances.** Those of the bars and plates are the app's own, and are read from its list. Those of the pipe were chosen here. Its errors fall with about the square of the size, so 1% for the hoop stress inside and 0.3% for the displacement are above what nearby meshes give and below what elements 1.5 times larger give. The hoop stress outside has the same 1%, but is only 0.32% off with those larger elements, so there the tolerance does not tell such a mesh from a good one. The parts of the walls have the tolerances of the whole.
- **Radial stress where the pressure acts** is 5.8% off. Stress is linear in an element, and this one bends. The best straight line misses the end of a curve by h² s / 12, with h the size of the element and s the second derivative, here 11.3% of the pressure. That is the tolerance, and it falls with the square of the size.
- **Kt on one side of the hole** may be off by the app's 3%, or by what the elements can miss of the peak if that is more. By the same rule and Kirsch's solution that is 3.67% with elements of a tenth of the hole's diameter, 4.44% with those 1.1 times larger, and less than 3% with those 1.5 times smaller. One side of one mesh comes near: `plate-hole` at 1.1 times the size is 3.69% low at the side of smaller y and 0.33% low at the other. The elements there reach 3.3 to 3.8 mm into the plate, where the size asked for is 2.2 mm; on the other side they reach 2.3 to 2.9 mm. The mean of both sides, which the app judges, is 2.01% low.
- **The cantilever does not tend to the value of the theory.** The clamp also stops the bar from getting thinner or thicker at the wall, which the theory leaves out. With a Poisson's ratio of zero the deflection of the axis is within 0.02% of it; with that of steel it is 0.9% less on a fine mesh. The app compares the largest displacement of any point, which is 0.5% more than the deflection of the axis because the end also turns. Both together leave 0.4 to 0.7%.
- **Kt does not tend to Heywood's formula either**, but to 1.4% above it for `validation-plate`: 1.34% and 1.36% with about 80 elements around the hole, on 12,136 and 48,079 nodes. Smaller errors on coarser meshes are chance. Kt is read along one line through the plate, which meets only a few nodes, and scatters by up to 2 points from mesh to mesh. Its margin is 1.5 points for the first reason.
- **The pipe** has rollers on both ends, so the theory holds along all of it, and rests on a bed that takes a millionth of the load.

## Shape of the curved elements

The app refuses a mesh whose lowest SICN is below 0.05 and warns below 0.2. It measures the ten-node elements as they are curved, at their nodes. `min_sicn` looks at 25 more places, so it is never higher. Before edges followed the curved ones, most long thin parts and a fifth of the ordinary ones were below 0.05.

All in a native build, with a limit of 166,666 nodes. "Before" is the same program one commit earlier.

| Parts | Meshes | Lowest SICN, before | now | Below 0.05, before | now | Straight edges, before | now |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 68 STEP files with one body, at 5 and 12 mm | 126 | 0.019 | 0.057 | 25 | 0 | 461 | 449 |
| 26 bodies made with OpenZCAD, at three sizes each | 78 | 0.011 | 0.050 | 3 | 0 | 68 | 149 |
| 31 tubes and hollow sections, some with chambers, 200 to 12,000 mm long | 29, now 31 | 0.004 | 0.050 | 24 | 0 | 1,218 | 58 |

- **The STEP files.** The median of the lowest values rose from 0.394 to 0.423, and 20 meshes are below 0.2 where 36 were. The median number of nodes did not change, and that of single meshes by at most 10%. The same 10 of the 136 requests are refused. Nearly all straight edges are in the seed holder tray, whose pocket walls touch at an angle of zero.
- **The bodies of OpenZCAD.** All but two are at 0.25 or above at every size. A flange has 0.12 at 12 mm, where it had 0.056, and 0.033 in WebAssembly. A threaded rod has all the straight edges, 37 to 58 where it had 8 to 32, and 0.050 where it had 0.011: the faces of its thread end in tips of a few degrees, and there more edges stay straight so that no element is too flat. It has fewer since (see [Qualification list](#qualification-list)).
- **The long parts.** Half of them are between 0.050 and 0.056, just above what the app refuses, because the elements are as long as the limits for their corners allow. The app will warn there. Two that were refused have a mesh: a section of 120 x 40 x 1.2 x 2,000 mm with two chambers at 10 mm, and one of 35 x 35 x 2 x 12,000 mm with an inner radius of 0.5 mm at 15 mm, with elements 30 times larger. One is worse: 92 x 32 x 1.5 x 1,500 mm with three chambers at 10 mm has 52 straight edges in place of none. Its lowest SICN was 0.006 and is 0.050.
- **Sections that need nearly all nodes** still keep the size asked for or not by the last digit of their coordinates. One of 60 x 20 x 1.5 x 2,000 mm with three chambers at 12 mm did so in 24 of 28 variants that differ only in that, and got elements 2.3 times larger in the others. Before, it did in 3 of 6. With 1,900 mm it did in all of 18.

**Accuracy.** Tubes under pressure inside, free to widen, in meshes of the WebAssembly build, against Lamé's formulas, in percent. The hoop stress is the root mean square of the error at the nodes, and after the slash the largest one. Before and now have the same corner nodes, but for the two sizes with two numbers of nodes.

| Tube, length, size in mm | Nodes | Hoop stress, before | now | Widening, before | now |
| --- | --- | --- | --- | --- | --- |
| 8 x 1 x 40, 2 | 3,845 | 1.84 / 6.1 | 1.58 / 4.6 | -0.09 | -0.16 |
| The same, 3 | 3,782 | 1.86 / 5.8 | 1.57 / 4.4 | -0.09 | -0.15 |
| The same, 5 | 3,916 | 1.79 / 6.1 | 1.52 / 4.6 | -0.09 | -0.15 |
| The same, 10 | 2,813, 2,800 | 2.63 / 9.2 | 2.05 / 7.5 | -0.16 | -0.24 |
| 15 x 1 x 60, 3 | 4,480 | 1.37 / 3.8 | 0.99 / 2.8 | -0.03 | -0.04 |
| The same, 5 | 5,994 | 1.07 / 3.7 | 0.78 / 2.6 | -0.02 | -0.03 |
| The same, 10 | 5,752 | 1.14 / 3.6 | 0.83 / 2.6 | -0.03 | -0.03 |
| The same, 20 | 3,221, 2,396 | 2.31 / 32 | 2.11 / 6.1 | -0.48 | -0.14 |
| 60 x 3 x 120, 6 | 8,417 | 0.30 / 1.0 | 0.24 / 0.7 | -0.01 | -0.01 |
| The same, 10 | 3,957 | 0.82 / 2.9 | 0.60 / 1.8 | -0.03 | -0.03 |
| The same, 20 | 5,708 | 0.47 / 1.9 | 0.35 / 1.3 | -0.01 | -0.01 |

The stress is better in all of them, by 9 to 28%. The widening is a little worse in the narrow tube with a thick wall. The deflection of a beam and the peak stress at a hole in a plate, both made with OpenZCAD, did not change.

**Time.** The seed holder tray took 5.3 seconds at 12 mm and 6.5 at 5 mm, where it took 2.6 to 3.3, because each of its 220 straight edges is one that nothing could cure. Most of the long parts took 3 to 25 seconds, as before. The slowest one, 92 x 32 x 1.5 x 1,500 mm with three chambers, took 69 seconds and before that 29.

## Long thin parts

A pipe of 22 x 1 mm that is 12,000 mm long needs more than 800,000 nodes at 5 mm if all elements have equal sides, because they have to be small around it. The app allows 333,333 for linear static and heat studies and 166,666 for the others. Larger elements are no way out, because the inner and the outer wall then cross. So where the mesh has too many nodes, or its walls cross, elements are made longer along the straight pieces of the part.

**This is an approximation that was chosen, and not one that the solution asked for:** it takes for granted that stresses change slowly along a straight piece, away from its ends. A load or support in the middle of a pipe, on no edge of its own, does not make the elements shorter there. A load that changes the shape of the section over a short length is not followed well: see [Loads on the walls](#loads-on-the-walls).

- **Where.** A straight piece is a part of the body between two planes in which all faces and edges run along one direction, to a millionth of a radian. It is used from six times its width on, and from three times with short ends (see below). Each leg of a frame or a bent pipe has its own. If the part keeps more than 80% of its area without its straight pieces, nothing is made longer.
- **How.** The straight pieces are taken out, all but 1.05 widths at each end, or one element if that is longer, but at most three widths. What is left, with a flat section where something is missing, is meshed like any other part. The triangles of the section, whose sides are those of the surface mesh there, are then drawn out over the missing length in layers of prisms, and each prism is three tetrahedra. All nodes of a layer are on the exact faces, because every section of a straight piece is the same. The whole mesh goes through the same checks as any other, on the part itself.
- **How much.** The first layer is as high as the sides of the section are long, and each further one 1.3 times higher. The largest height is the smallest with which the mesh has 60% of the nodes allowed, if that is at most four times the mean side, or else 90%. It is at most twelve times the mean side, and never so high that an element has a SICN below 0.08.
- **If that is not enough,** the elements in the middle of the straight pieces may get larger across as well, in at most three steps up to 2.5 times the size elsewhere, and less so towards the ends. Above 1.5 times they may turn by up to 92 degrees around a small radius, where 46 are the rule, and the lowest SICN allowed falls to 0.06. The last try before all elements get larger has a quarter of a width at each end, layers divided where the section is curved, and elements up to four times larger on flat walls. All elements of the part get larger only after that. If more than 30% of the nodes allowed are on the surface of the ends and that last try needed the fewest nodes, it is the one whose elements get larger. If one of the two ways leads to nothing, the other one gets its turn, unless the search has taken long by then.
- **Short ends.** Where many holes or slots divide a part, the nodes are not in the middle of the straight pieces but at their ends. Then only half a width stays as it is at each end, whatever the size of the elements. That happens after the first step across if the surface of what is left between the longer elements needs more than a fifth of the nodes allowed, else after the last step, or after the first mesh that is not usable. It is so from the start if more than 80% of the area would be left with the usual ends.
- **If that fails too,** the part is refused. Three meshes with longer elements that are not usable end these tries. If the elements had to be larger across or everywhere by then, the search ends with the node limit as the reason, because with equal sides they would have to be larger still. If not, it goes on with equal sides. If the longest elements had too many nodes at the size asked for, the error says how many they need at least. That is the real reason then, and not what was wrong with a mesh of much larger elements. If a mesh fits but folds, and the smaller elements that might cure that do not fit, the error names the edge that would have to stay straight, and not the nodes these need.
- **What keeps edges from staying straight.** In a thin curved wall an element folds if the square of its size is much more than the thickness times the radius. With longer elements the size around the pipe stays below 1.2 times that, for any size asked for. No triangle of a section has two sides on a round outline. Next to a section, at an inner corner that one element goes around, up to three elements fold together, and no single inside node can be moved to cure that. There all inside nodes around the curved edge are moved in turn, down to a SICN of 0.1 where it is 0.25 elsewhere. Without that, ordinary thin hollow sections were refused or not depending on the size asked for.
- **Walls that bend.** The nodes on the two sides of a flat wall face each other on a section, because a wall is much too stiff if they take turns. How stiff it is comes with the result (see [Loads on the walls](#loads-on-the-walls)). In some sections that leaves no good place for the node next to an inner corner, and the one element that goes around the corner folds, at every size alike. So elements that failed at the size asked for, or needed less than 10% too many nodes, are tried once more with nodes that have places of their own on each side. With the shortest ends that is done for the one with the fewest nodes, if these were less than 8% too many. Their turn comes when the tries above gave no mesh of that size, before all elements get larger. If the last of those tries gave a mesh, but with walls more than 15% or a twist more than 3% too stiff, it is compared with them, and the less stiff one is taken.
- **Twist.** Long elements around a curve make an open section too stiff in twist. What each mesh costs there is worked out before it is returned, and above 3% other lengths and sizes are tried (see [Open sections in twist](#open-sections-in-twist)).
- **Too flat.** A mesh with longer elements that has an element with a SICN below 0.05 as it is curved is not usable, because the app refuses it too. The search goes on then. A mesh with equal sides is returned all the same, and `min_sicn` says how flat it is.
- **What the result says.** `stretching` has the largest length along a piece as a multiple of the size across (`factor`), how much larger than elsewhere the size across was allowed to be (`across`, 1 if not at all), how much too stiff in twist the longest elements make a straight piece (`twist`, 0.02 for 2%, the most for any piece), how much too stiff its walls are where they bend across it (`walls`, the same), how long the longest elements are for the width of the widest thin flat wall (`panel`, see [Walls that buckle](#walls-that-buckle)), the two ends of each piece with its own factor, the nodes needed without all this if that is known, and the limit. It is `null` if nothing was made longer.

Without a node limit nothing changes, nor where a usable mesh fits the limit, with one exception. The 93 test files at 5, 8 and 12 mm without a limit give the same 216 meshes to the last bit and the same 63 refusals as before there were longer elements. So do they at 5 mm with a limit of 166,666 nodes, where one of them needs larger elements and none gets longer ones. The exception is none of these files. If a mesh with equal sides fits the limit, but no nodes are left to keep its elements from folding, or it has more than ten straight edges or an element with a SICN below 0.05, and the part has straight pieces, it is meshed with longer elements as well. The mesh with fewer straight edges is kept.

**Accuracy**, against beam theory with shear and Lamé's formulas, in percent. The pipes are held at one end, with an end load, a pull and a twist at the other, or free with a pressure of 10 MPa inside. Stresses are the root mean square of the error at the nodes away from the ends, and after the slash the largest error at any single node there. For bending and twist that is a part of the largest stress.

| Pipe, size in mm | Factor | Across | Nodes | Deflection | Bending stress | Twist | Shear stress | Widening | Hoop stress |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 8 x 1 x 400, 5 | 1 | 1 | 37,612 | -0.11 | 0.38 / 2.3 | -0.02 | 0.88 / 3.1 | -0.11 | 1.26 / 5.5 |
| 8 x 1 x 400, 5 | 3.8 | 1 | 12,715 | -0.18 | 0.31 / 2.1 | -0.28 | 0.87 / 1.8 | -0.08 | 1.12 / 4.3 |
| 8 x 1 x 400, 5 | 5.8 | 1 | 9,637 | -0.26 | 0.42 / 2.2 | -0.62 | 1.02 / 2.2 | -0.08 | 1.13 / 4.2 |
| 8 x 1 x 400, 5 | 11.7 | 1 | 7,045 | -0.59 | 0.81 / 3.1 | -2.12 | 2.06 / 4.4 | -0.08 | 1.14 / 4.2 |
| 28 x 1.5 x 900, 8 | 1 | 1 | 63,724 | -0.13 | 0.15 / 0.9 | 0.00 | 0.35 / 1.2 | -0.01 | 0.69 / 2.5 |
| 28 x 1.5 x 900, 8 | 4.0 | 1 | 19,248 | -0.15 | 0.16 / 0.7 | -0.08 | 0.37 / 1.0 | -0.01 | 0.79 / 2.1 |
| 28 x 1.5 x 900, 8 | 7.5 | 1 | 13,956 | -0.20 | 0.29 / 1.1 | -0.26 | 0.45 / 1.0 | -0.01 | 0.77 / 2.1 |
| 28 x 1.5 x 900, 8 | 8.8 | 1 | 13,200 | -0.22 | 0.35 / 1.3 | -0.34 | 0.49 / 1.1 | -0.01 | 0.77 / 2.1 |
| 15 x 1 x 6000, 20 | 4.0 | 1 | 108,307 | -0.09 | 0.30 / 1.5 | -0.29 | 0.67 / 1.4 | -0.02 | 1.42 / 3.5 |
| 15 x 1 x 6000, 40 | 4.0 | 1 | 111,470 | -0.10 | 0.28 / 1.4 | -0.29 | 0.66 / 1.9 | -0.02 | 1.41 / 3.4 |
| 22 x 1 x 12000, 5 | 8.8 | 1 | 164,968 | -0.09 | 0.25 / 0.9 | -0.22 | 0.38 / 0.8 | 0.00 | 0.58 / 1.5 |
| 22 x 1 x 12000, 10 | 8.3 | 1 | 158,965 | -0.17 | 0.27 / 1.0 | -0.25 | 0.40 / 0.8 | 0.00 | 0.65 / 1.9 |
| 28 x 1 x 12000, 5 | 7.1 | 1.3 | 158,816 | -0.09 | 0.23 / 0.9 | -0.20 | 0.35 / 0.7 | 0.00 | 0.65 / 2.1 |
| 28 x 1 x 12000, 10 | 7.1 | 1.3 | 158,887 | -0.09 | 0.23 / 0.9 | -0.20 | 0.35 / 0.8 | 0.00 | 0.65 / 1.9 |
| 35 x 1 x 12000, 5 | 6.1 | 1.8 | 149,268 | -0.11 | 0.25 / 1.0 | -0.21 | 0.33 / 0.7 | 0.00 | 0.69 / 2.1 |
| 35 x 1 x 12000, 10 | 6.1 | 1.8 | 143,581 | -0.11 | 0.24 / 1.1 | -0.23 | 0.39 / 0.8 | 0.00 | 0.70 / 2.0 |
| 28 x 1 x 6000, limit 60,000, 10 | 7.5 | 2.5 | 53,183 | -0.28 | 0.57 / 2.2 | -0.76 | 0.85 / 1.7 | -0.01 | 1.09 / 3.2 |

- **What a large factor costs** is stiffness in twist, where the pipe has few elements around it: 2.1% at a factor of 11.7 for 8 x 1 mm, 0.3% at 8.8 for 28 x 1.5 mm. The deflection is up to 0.6% low, of which 0.1% is there with equal sides too, because beam theory lets the held end change its section. Pull and pressure do not depend on it.
- **No edge stayed straight in any of these meshes,** and no single node is more than 5% off, except with equal sides. A thicker wall for its size does worse: in a tube of 3 x 0.5 x 1000 mm at 8 mm with a limit of 60,000 nodes (37,673 nodes, factor 4.0) the hoop stress is 2.0% off in the root mean square and 10.8% at one node, the twist 1.5% low and the deflection 0.4% low. Before the elements were chosen this way, 500 to 860 edges stayed straight in the pipes of 12,000 mm at 10 mm and in 15 x 1 x 6000 at 20 and 40 mm, and the hoop stress at single nodes was 45 to 58% off, also where nothing was longer.
- **At ends, holes, bends and flanges** the elements are those of a mesh without longer ones. Largest von Mises stress at a node there, on parts short enough to be solved both ways:

| Part, size in mm | Load and place | Equal sides: MPa (nodes) | Longer elements: MPa (nodes; factor) |
| --- | --- | --- | --- |
| Pipe 15 x 1 x 1000 with a 5 mm hole, 4 | pulled, at the hole | 81.5 (78,582), 81.8 (100,915 at 2.5 mm) | 82.4 (26,524; 3.8) |
| The same | bent, at the hole | 102.8 and 103.1 | 104.5 |
| Pipe 28 x 1.5 with a bend, 4 | pushed sideways, in the bend | 91.8 (71,357) | 91.7 (26,716; 7.7) |
| Pipe 28 x 1.5 with a flange, 5 | bent and pulled, at the flange | 105.3 (45,368) | 106.5 (26,534; 4.3) |

The stress at a hole can also be too low. In a hollow section of 60 x 40 x 3 x 600 mm with a hole of 7 mm through two walls, at 8 mm, the largest von Mises stress at the hole was 65.3 to 67.5 MPa with longer elements and 70.2 MPa with equal sides, 4 to 7% less. The deflection was the same within 0.02%. In other parts the largest stress at a hole or notch was 6 to 10% less.

In a bent hollow section of 40 x 40 x 3 x 1000 mm with inner radii of 1.5 mm, all three meshes compared had longer elements. Against the one with 99,378 nodes and a factor of 2.7, the one with 44,621 nodes and a factor of 8.2 has the same deflection within 0.01%, and the largest stress along the bar is 0.4% lower, at the held end 3% higher. With short ends, 20,557 nodes, a factor of 8.3 and sides 2.5 times as large across, so that one element turns by 90 degrees around the inner radius, the deflection is 0.04% lower, the largest stress along the bar 0.6% and at the held end 4%. Under pressure inside, where the inner corner is what matters, its largest stress is 2.6% lower and the largest displacement 1.3%. That says how these three meshes differ, and not how far they are from the truth: against equal sides the error at such a corner is larger (see [Loads on the walls](#loads-on-the-walls)).

**Thin hollow sections**, pulled and bent along their whole length, against the exact solution, in percent. After the slash the largest error of the stress along the bar at any node, next to the ends. All have sides 2.5 times as large across, and one element around each inner corner.

| Section in mm, size | Factor | Nodes | Stretching, stress | Bending, stress |
| --- | --- | --- | --- | --- |
| 40 x 40 x 2 x 12000, 12 | 8.3 | 148,603 | -0.01 / 1.0 | -0.04 / 1.3 |
| 50 x 50 x 1.5 x 6000, 10 | 6.1 | 145,867 | 0.00 / 0.8 | -0.01 / 1.0 |
| 20 x 20 x 1.5 x 12000, 40 | 10.8 | 149,393 | -0.01 / 0.9 | -0.02 / 1.5 |

One element around a small inner corner leaves the area of that face about 0.54% wrong. The volume is within 0.01%.

**What short ends cost.** A hollow section of 40 x 40 x 3 x 700 mm with a hole of 11 mm through two walls, at 7 mm, solved with the usual ends and with short ones:

| Ends, limit | Nodes; factor; across | Deflection | Largest stress at the hole, bent and pulled | At the held end | Largest displacement under pressure inside |
| --- | --- | --- | --- | --- | --- |
| Usual, 90,000 | 80,483; 4.4; 1 | 1.7077 mm | 52.0 MPa | 94.5 MPa | 0.10917 mm |
| Short, 60,000 | 57,044; 4.3; 1.5 | 1.7077 mm | 53.9 MPa | 92.2 MPa | 0.10916 mm |
| Short, 45,000 | 42,184; 6.7; 1.5 | 1.7077 mm | 53.9 MPa | 91.1 MPa | 0.10911 mm |
| Short, 38,000 | 34,030; 5.0; 2.5 | 1.7073 mm | 53.3 MPa | 91.7 MPa | 0.10910 mm |
| Short, 32,000 | 31,780; 8.2; 2.5 | 1.7071 mm | 53.3 MPa | 92.2 MPa | 0.10906 mm |

The held end has a sharp edge, where the stress grows with every finer mesh.

### Loads on the walls

Pressure inside a hollow section, or a load on two opposite walls, bends the walls across the piece, and there the longer elements are at their worst. Nothing else shows it: bending, pull and twist of the same bars were right.

**Cause.** A wall has one element through its thickness. If the nodes on its two sides take turns, all sides of the triangles between them lean. Such an element can not bend without shear, and the wall gets stiffer with the square of the length of the elements over its thickness. Before, chance decided how the nodes lay, and the largest stress in the middle of a wall was up to 45% too low without a word.

**Remedy.** Two straight edges of a section with a thin wall between them get the same places for their nodes, so that every second side is square to the wall. The longer edge takes over the places of the shorter one. If up to 8% too many nodes are left after the last step across, or with the shortest ends, there is another try, in which it leaves out places that are close together. The section can have a few nodes more than before, and the elements then get a little longer or, at times, larger. What is left is measured: one layer of the longest elements and the section alone, with each triangle divided into sixteen, get the same loads. How much stiffer the layer is under the worst of them is `walls`. The loads are

- forces that grow in proportion to the distance from the middle, outwards on all sides, and outwards one way and inwards the other,
- pressure in each hollow by itself,
- for each flat wall without a hollow beside it that is at least 20 times as wide as thick, forces square to it, one way at both ends and the other way in the middle.

Against bars of 1,000 mm that were solved as a whole under the first of these loads, by a separate program, it was 0.42 for 0.43, 0.13 for 0.14, 0.09 for 0.09, 0.12 for 0.12 and 0.02 for 0.02. **A caller has to show it where something presses on the walls.**

The other loads are there because the first ones are judged by the work on the whole section. A thin flange that sticks out of a hollow section gives so much more than the walls that it hid them. Long bars under pressure inside, solved as a whole, with 166,666 nodes. The fin is at half the height of one side, and the loss of work is turned into what `walls` should be:

| Hollow section, fin, in mm, length 6,000; size | `walls` before, needed | `walls` now, needed |
| --- | --- | --- |
| 50 x 50 x 2, 80 x 1; 10 | 0.057, 0.256 | 0.249, 0.256 |
| The same; 15 | 0.049, 0.188 | 0.186, 0.188 |
| The same without fillets at the fin; 10 | 0.053, 0.161 | 0.159, 0.161 |
| 50 x 50 x 2, 40 x 1; 10 | 0.174, 0.206 | 0.202, 0.206 |
| 50 x 50 x 2, 60 x 1.5; 10 | 0.062, 0.082 | 0.079, 0.082 |
| 40 x 40 x 2, 50 x 1; 15 | 0.039, 0.174 | 0.158, 0.160 |

In plain hollow sections pressure inside was the worst of the loads on whole bars in nearly all cases, and `walls` is hardly changed by the new ones.

Against short bars with equal sides, in percent, in the middle of the bar. The stress is the one across the bar on the outside of a wall, and the work is that of the load, which says how much the section changes its shape.

| Hollow section in mm, size | Limit | Inside: stress before, now | Inside: work before, now | Two walls: stress before, now | Two walls: work before, now |
| --- | --- | --- | --- | --- | --- |
| 60 x 40 x 2 x 6,000, inner radius 0.5; 10 | 166,666 | -42.1, -6.3 | -26.4, -10.6 | -34.5, -5.0 | -14.2, -5.3 |
| 60 x 40 x 2 x 6,000, inner radius 2; 10 | 166,666 | -0.5, -0.6 | -1.0, -0.7 | -0.4, -0.5 | -0.8, -0.6 |
| 50 x 50 x 1.5 x 6,000; 10 | 166,666 | -35.1, -11.9 | -16.7, -5.1 | -17.3, -5.7 | -4.7, -1.7 |
| 50 x 50 x 2 x 6,000; 10 | 166,666 | -22.0, -12.2 | -8.0, -2.7 | -11.1, -6.2 | -2.6, -1.2 |
| 50 x 50 x 2 x 12,000; 10 | 166,666 | -22.2, -13.1 | -10.3, -5.4 | -10.9, -6.3 | -2.9, -1.7 |
| 40 x 40 x 3 x 12,000; 10 | 166,666 | +0.9, -5.7 | -1.6, -1.4 | +0.5, -3.0 | -1.0, -0.9 |
| 60 x 60 x 3 x 12,000; 10 | 166,666 | -16.0, +4.2 | -4.8, -1.5 | -8.0, +2.1 | -1.8, -1.0 |
| 80 x 40 x 3 x 12,000; 10 | 166,666 | -17.5, -9.0 | -5.3, -1.8 | -16.2, -8.4 | -4.1, -1.5 |
| 80 x 80 x 3 x 12,000, inner radius 3; 15 | 166,666 | -7.6, -5.7 | -4.3, -1.8 | -3.7, -2.7 | -1.6, -1.0 |
| 100 x 50 x 2 x 6,000; 10 | 166,666 | -12.8, -1.6 | -6.4, -1.4 | -11.7, -1.4 | -4.8, -1.2 |
| 80 x 80 x 2.5 x 3,000; 10 | 60,000 | -26.2, -9.5 | -11.3, -3.2 | -12.9, -4.6 | -3.4, -1.3 |
| 60 x 40 x 2 x 3,000, inner radius 0.5; 10 | 60,000 | -1.9, -1.3 | -8.0, -5.2 | -1.3, -0.9 | -4.3, -2.7 |

The stress is the mean of the values at the nodes in the middle fifth of a wall.

- **The stress in the middle of a wall can still be much too low,** by more than `walls` says. In the table it is up to 13%, where `walls` was 0.07. In other sections with rounded corners it was 15 to 28% with 166,666 nodes, 25% in a tube with eight sides of 46 mm, a wall of 2 mm and 5,000 mm long, and 40% with 100,000 nodes in 60 x 60 x 2.5 x 3,000 mm with two by two chambers. With a thin fin on a section of 60 x 40 x 2 mm it was 48%, and 64% with 60,000 nodes, where `walls` was 0.38 and 2.1. These are the largest that were found, and not a limit. There a wall has about three elements from corner to corner, and the bending moment changes within each of them, which the stress in such an element can not follow. A smaller size with a higher limit helps.
- **Sections with sharp corners** depend more on the size. With 40 x 40 x 3 x 6,000 mm at 10 mm the stress under pressure inside is 22% too low and was 18% too low before, which is what equal sides of that size give as well. With 50 x 50 x 2 x 6,000 mm at 30 mm it is 5.5% too low and was 2.7%. `walls` is 0.43 and 0.26, which is more than the loss of work, 26 and 8%.
- **At the inner corners** the largest von Mises stress under pressure inside was 1 to 36% too low in the sections of the table and up to 53% in others, and that did not get better: in the first section of the table it was 18% too low before and is 36% too low now. One or two elements go around the corner there. That holds with sides of the size asked for as well: 10% in a section of 60 x 40 x 2 mm with an inner radius of 2 mm. It is worst with an inner radius of 0.5 mm, 29 to 36%.
- **Loads that change along the bar and the shape of its section** are followed less well the more suddenly they do. A channel of 100 x 50 x 2 x 700 mm with pressure over a length of 350 mm took up 4.6% less work with 60,000 nodes, and 18% less with 40,000. The end of a section of 60 x 40 x 2 x 6,000 mm that a torque deforms moved 37% less. The mesher does not know the loads. An edge where the load ends makes the elements short there.

### Walls that buckle

**A linear buckling analysis of a thin-walled part needs shorter elements than these.** Pushed along the bar, thin flat walls buckle in half waves about as long as they are wide. Elements longer than about a tenth of that do not follow them well, and the load comes out too high, which is the unsafe side. Nothing else in the result shows it. So `panel` says how long the longest elements are, as a part of the width of the widest flat wall between its corners. Only walls at least 20 times as wide as thick count, because thicker ones that are held along both edges do not buckle below the yield stress of steel. By plate theory a flange with a free edge can from about 15 times on, in waves longer than it is wide. `panel` leaves those out, and none was measured. It is 0 without such a wall.

The lowest buckling stress of bars held at both ends, by a separate program, against what is right for that section and length, for steel. The right value is that of a very long bar, plus what the held ends add in shorter ones: 3 to 8% at 400 to 600 mm and about 1% at 1,500 mm. Finite strips and whole bars of 400 to 900 mm with equal sides gave the same within 0.5%.

| Section in mm | Length, size | Limit | `panel` | Stress in MPa | Right | Too high by |
| --- | --- | --- | --- | --- | --- | --- |
| 100 x 100 x 2 | 600; 13 | 166,666 | 0.09 | 326 | 323 | 1% |
| The same | 1,000; 13 | 166,666 | 0.20 | 351 | 317 | 11% |
| The same | 1,500; 13 | 166,666 | 0.20 | 350 | 315 | 11% |
| The same | 1,500; 13 | 100,000 | 0.35 | 384 | 315 | 22% |
| The same | 3,000; 13 | 166,666 | 0.34 | 378 | 313 | 21% |
| The same | 6,000; 13 | 166,666 | 0.42 | 362 | 313 | 16% |
| The same | 3,000; 13 | 60,000 | 0.58 | 487 | 313 | 56% |
| 150 x 50 x 2 | 1,500; 13 | 166,666 | 0.22 | 221 | 189 | 17% |
| The same | 4,000; 13 | 166,666 | 0.22 | 244 | 188 | 30% |
| Lipped channel 100 x 50 x 1.5 | 1,000; 10 | 166,666 | 0.13 | 260 | 243 | 7% |
| The same | 2,000; 10 | 166,666 | 0.20 | 292 | 241 | 21% |
| The same | 2,000; 10 | 60,000 | 0.38 | 398 | 241 | 65% |
| 120 x 120 x 3 | 1,500; 15 | 166,666 | 0.22 | 559 | 496 | 13% |
| The same | 4,000; 15 | 166,666 | 0.24 | 596 | 494 | 21% |
| The same | 4,000; 15 | 60,000 | 0.57 | 817 | 494 | 65% |

- **`panel` is no estimate of the error.** At 0.2 the load was 11% too high in one section and 21% in another, because the thickness of the wall and the size across count as well. The largest error seen was 72%, at 0.56, in a section of 80 x 80 x 1.5 x 2,500 mm with 60,000 nodes. Below 0.1 the one bar measured was right within 1%.
- **Walls of different thickness.** `panel` looks at the widest wall. If a narrower and thinner one buckles first, its waves are shorter and `panel` is too small. A section of 120 x 60 x 1,500 mm with walls of 4 mm along the wide sides and 1.2 mm along the others had 0.15 and a load 21% too high with 166,666 nodes, and 0.23 and 52% with 60,000.
- **Curved walls** are left out too, also slightly curved ones, which buckle as well, and in shorter waves. A flat profile of 80 x 17 x 0.8 x 600 mm whose wide sides bulge by 3.4 mm buckles in half waves of 27 mm. It has a `panel` of 0, and its load was 11% too high with 60,000 nodes and 5% with 166,666.
- **Where the whole bar buckles and not its walls, the load is right,** however long the elements are. A section of 40 x 40 x 3 x 1,500 mm with a factor of 8.7 had 808.8 MPa, and 808.5 with 386,397 nodes and equal sides. `panel` can not tell which of the two comes first.
- **What helps** is a higher limit or a shorter part, because the node limit is what makes the elements long. A piece a few times as long as its walls are wide is enough for the buckling of the walls, and not for that of the whole bar. In such a short piece the held ends raise the load by a few percent.

### Open sections in twist

**Cause.** When a bar twists, a point of its section moves along the bar by a part that depends on its place in the section, and around it by its height times its distance from the axis. The second part is a product of two coordinates. A ten-node element follows it exactly if its sides are straight. If a side is curved it can not, and is too stiff. The error grows with the square of the height of the element and the square of the distance between the curved side and its chord. In a pipe or a closed section the stiffness is that of the whole ring, and the error is small beside it. A thin open section has almost none of its own, so the few elements around its corners decide. With the middle nodes of all sides moved onto their chords, the torsion constant of the same meshes was right at any length. Flat bars and other sections without curves are not affected.

**Remedy.** It looks at no list of shapes. For each straight piece the torsion constant of its section is computed twice with the triangles of the finished mesh: from the warping of the section alone, and from one layer of the longest elements, held as in a long bar that twists evenly. What the second is above the first is `twist`. So a tube with a slit counts as open, and a strut counts as open between its slots, where it is. If it is above 3% and the section has curved sides, more meshes are made. In them

- the sides around curves are so short that their distance from the curve is what 2% allow,
- the layers are divided into up to eight elements along the piece where the section is curved, and into fewer away from there,
- the elements on flat walls are up to four times larger, and they may grow by two per unit of distance instead of 0.7,
- a quarter of the width stays as it is at each end, and 97% of the nodes allowed are used,
- if more than 3% are left, the layers are also divided at small triangles, such as those at the round toes of an angle, whose elements would be too flat in a high layer.

If more than 5% are left, all elements are also made 1.5, 2.25, 3.4 and 5 times larger, unless the search has taken long by then. If they had to be larger everywhere before, all this starts from there, but only for an open section: one whose torsion constant is less than a tenth of its second moment of area about its middle. A pipe has all of that. Still larger elements would do it more harm than a little too much stiffness. The mesh that is least too stiff is taken, where walls that are too stiff across the piece count a fifth as much as twist. If not one gets below 3% there is still a mesh, and `twist` says what is left. **A caller has to show that, or the result in twist is wrong without a word.** `twist` and `walls` are for a Poisson's ratio of 0.3. With a higher one the elements are stiffer: a lipped channel of 60 x 40 x 2 x 3,000 mm with 3.3% at 0.3 had 8.4% at 0.45 and 27% at 0.49, and a hat with 8.8% at 0.33 had 19% at 0.45 and 60% at 0.49. They are also for four places of integration in an element, as the solver has. With more places the excess is about twice as large. `twist` does not have what the coarse section itself costs, which is 0.1 to 0.9% in the table with 166,666 nodes, and up to 4.9% in thick sections with 60,000, or what the elements at the ends cost.

The torsion constant of bars that were solved as a whole with a twist at both ends, by a separate program, against that of a very fine mesh of the section, in percent. The column before is that of the longest layer, with elements up to twelve times longer and no look at the twist.

| Section in mm, size | Limit | Before | Now | `twist` |
| --- | --- | --- | --- | --- |
| Lipped channel 60 x 40 x 2, lip 12, x 3,000; 12 | 166,666 | 3.9 | 2.2 | 0.023 |
| The same | 60,000 | 47.2 | 3.1 | 0.033 |
| The same; 5 | 60,000 | 47.2 | 2.8 | 0.030 |
| Lipped channel 100 x 50 x 1.5, lip 15, x 6,000; 10 | 166,666 | 15.1 | 2.3 | 0.023 |
| Z 100 x 50 x 2 x 6,000; 10 | 166,666 | 6.8 | 0.9 | 0.009 |
| The same | 60,000 | 59.9 | 2.1 | 0.021 |
| Channel 50 x 25 x 2 x 6,000; 10 | 166,666 | 3.0 | 2.8 | 0.028 |
| The same | 60,000 | 48.6 | 3.1 | 0.032 |
| Channel 30 x 15 x 1.5 x 3,000; 5 | 60,000 | 10.0 | 1.9 | 0.020 |
| I beam 120 x 64 x 12,000; 12 | 166,666 | 2.1 | 1.5 | 0.016 |
| The same | 60,000 | 20.0 | 3.5 | 0.035 |
| IPE 100 x 6,000; 10 | 60,000 | 9.4 | 2.7 | 0.029 |
| HEA 100 x 12,000; 12 | 60,000 | 9.6 | 2.9 | 0.029 |
| Channel 60 x 30 x 6 x 12,000; 8 | 60,000 | 5.5 | 3.8 | 0.041 |
| Angle 40 x 40 x 4 x 6,000; 10 | 60,000 | 5.4 | 2.2 | 0.024 |
| Tube 48.3 x 3.2 x 3,000 with a slit of 4 mm; 8 | 60,000 | 11.2 | 2.9 | 0.031 |
| Half a tube 60.3 x 2.9 x 3,000; 8 | 60,000 | 4.8 | 1.9 | 0.020 |

**Long bars with thin walls stay too stiff with 166,666 nodes as well.** The same measure, at 10 mm:

| Section in mm | Now | `twist` | All elements larger by |
| --- | --- | --- | --- |
| Sigma section 140 x 50 x 2 x 6,000 | 5.8 | 0.060 | 1.5 |
| Hat 60 x 100 x 1 x 6,000 | 9.7 | 0.099 | 3.4 |
| Hat 40 x 40 x 20 x 2 x 12,000 | 9.0 | 0.091 | 1.0 |
| Lipped channel 80 x 40 x 1.5 x 12,000 | 11.1 | 0.111 | 1.5 |
| Lipped channel 75 x 35 x 1 x 8,000 | 12.0 | 0.120 | 18.8 |
| Lipped channel 120 x 50 x 1.5 x 12,000 | 14.4 | 0.146 | 3.9 |
| Lipped channel 75 x 40 x 1.5 x 12,000 | 21.5 | 0.216 | 3.4 |
| Tube 60 x 1 x 6,000 with a slit | 28.9 | 0.295 | 1.0 |
| Lipped channel 150 x 65 x 1.2 x 12,000 | 42.9 | 0.434 | 2.3 |
| Tube 150 x 2 x 12,000 with a slit | 46.8 | 0.479 | 1.0 |

The size makes a difference, and larger is not always worse. A sigma section of 6,000 mm was 78 to 82% too stiff at 5 to 30 mm before, and 4 to 6% now.

- **Shorter bars.** A lipped channel of 60 x 40 x 2 x 400 mm at 8 mm has a constant of 383.5 mm⁴ with equal sides (124,087 nodes), which is below the 401.7 of the section because the ends are free. With a limit of 25,000 nodes it was 450.0 and is 386.6, and with 19,000 it was 498.5 and is 391.6.
- **Bent off the shear centre.** A lipped channel of 60 x 30 x 2 x 500 mm with a force of 100 and 300 N beside its shear centre moves by 1.5042 mm with 98,413 nodes. With a limit of 25,000 nodes it was 6.7% less, and is 0.6% less now. The largest stress away from the ends was 17% too high and is 0.2% too high.
- **Not every section gets there.** A tube of 40 x 2 x 3,000 mm with a slit of 2 mm is round everywhere, so there are no flat walls to save nodes on. With 60,000 nodes it is 9% too stiff. With few nodes for the length the loss can be large. With 60,000 nodes, by `twist`: 8% for a lipped channel of 80 x 40 x 2 x 6,000 mm at 15 mm, 9% for an angle of 25 x 25 x 3 x 12,000 mm at 5 mm and for a profile of 20 x 20 x 3,000 mm with T slots at 11 mm, 11% for an angle of 30 x 30 x 2 x 3,000 mm at 40 mm, 12% for a hat of 80 x 40 x 2 x 6,000 mm at 12 mm, 15% for a lipped channel of 175 x 65 x 2 x 4,300 mm at 10 and 12 mm, 21% for an angle of 30 x 30 x 3 x 10,000 mm at 40 mm, 22% for a profile of 40 x 40 x 6,000 mm with T slots at 8 mm, and 28% for a lipped channel of 41 x 41 x 2 x 8,500 mm at 6 mm. Most of these also needed elements 14 to 57 times larger everywhere. With 20,000 nodes round bars and pipes are up to 10% too stiff as well. With 166,666 nodes the largest of the wider set below is 5.4%, for a slotted strut, but that set has few long bars with thin walls: see the table above. Holes make it worse, because they leave fewer nodes: 80% for a lipped channel of 100 x 50 x 2 x 4,000 mm with four holes at 5 mm, with elements 20 times larger, 29% at 10 mm and 4% at 20 mm. These are the largest that were found, and not a limit. If a caller gets a high `twist`, another size can help.
- **Stress in twist.** The largest shear stress at a single node of a rounded corner was up to 26% too high in the parts measured, and at the inner fillets of angles, T and I beams 5 to 10% too low. `twist` is about the stiffness and does not show that.
- **Pipes** keep the mesh they had, node for node, with one exception: one of 12 x 1.5 x 10,000 mm at 20 mm with 60,000 nodes, 3.6% too stiff in twist, now has the least stiff mesh that was found. Closed sections with flat walls have other meshes than before, because their nodes face each other. Where all elements had to be larger everywhere, the last try before that now often keeps the size asked for, as in a section of 120 x 60 x 3 x 6,000 mm with an inner radius of 0.5 mm at 5 mm, whose elements were 8.8 times larger.

**Parts at the lower limit of the app,** 166,666 nodes, in WebAssembly. Before there were longer elements none of those with a time in the last column had a mesh. The others were not timed then.

| Part in mm | Size | Nodes | Time in s | Time before |
| --- | --- | --- | --- | --- |
| Pipe 22 x 1 x 12000 | 5 | 158,682 | 3 | 33, refused |
| Pipe 22 x 1 x 12000 | 10 | 151,530 | 5 | 40, refused |
| Pipe 28 x 1 x 12000 | 5 | 164,665 | 3 | 36, refused |
| Pipe 28 x 1 x 12000 | 10 | 158,820 | 5 | 31, refused |
| Pipe 35 x 1 x 12000 | 5 | 153,107 | 4 | 31, refused |
| Pipe 35 x 1 x 12000 | 10 | 147,668 | 7 | 35, refused |
| Hollow section 40 x 40 x 3 x 6000 | 5 | 144,083 | 4 | 167, refused |
| Hollow section 40 x 40 x 3 x 6000 | 10 | 144,008 | 5 | 184, refused |
| Hollow section 60 x 40 x 4 x 6000 | 10 | 144,548 | 5 | 162, refused |
| Hollow section 100 x 50 x 2 x 3000 | 10 | 158,413 | 11 | 166, refused |
| Hollow section 20 x 20 x 1.5 x 12000 | 10 | 146,643 | 8 | 209, refused |
| Hollow section 40 x 40 x 3 x 3000, three holes across | 10 | 159,193 | 6 | 128, refused |
| Hollow section 40 x 40 x 2 x 12000 | 8 | 151,286 | 5 | - |
| Hollow section 40 x 40 x 2 x 12000 | 40 | 145,691 | 5 | - |
| Hollow section 50 x 50 x 1.5 x 6000 | 10 | 150,786 | 7 | - |
| Hollow section 50 x 50 x 1.5 x 6000 | 30 | 146,350 | 5 | - |
| Hollow section 40 x 40 x 1.5 x 6000 | 5 | 145,302 | 4 | - |
| Hollow section 100 x 50 x 2 x 6000 | 8 | 160,641 | 6 | - |
| Hollow section 20 x 20 x 1.5 x 12000 | 40 | 149,393 | 6 | - |
| Hollow section 30 x 30 x 1.5 x 6000 | 30 | 148,667 | 5 | - |
| Hollow section 50 x 50 x 3 x 6000, four holes across | 10 | 149,510 | 16 | - |
| Hollow section 60 x 40 x 4 x 6000, seven holes across | 10 | 158,128 | 22 | - |
| The same | 40 | 159,906 | 18 | - |
| Slotted strut 41 x 41 x 2.5 x 2000 | 5 | 165,388 | 19 | - |
| The same | 8 | 165,757 | 48 | - |
| The same | 20 | 159,443 | 23 | - |

The hollow sections have an outer radius of 1.5 times the wall and an inner one of half the wall. The slotted strut has seven short pieces between its slots, and nearly all its nodes are around these. It kept the size asked for. Before elements could be larger on flat walls only, they had to be 4 to 19 times larger everywhere.

**Tubes of 6,000 mm** with a limit of 166,666 nodes, in an ordinary native build. Each entry has the nodes and the factor along the tube. All sizes were kept.

| Tube in mm | 2 mm | 5 mm | 10 mm | 20 mm | 40 mm |
| --- | --- | --- | --- | --- | --- |
| 8 x 1 | 143,726; 4.3 | 143,629; 4.3 | 130,346; 4.0 | 111,778; 4.0 | 112,165; 4.0 |
| 10 x 1 | 136,257; 4.0 | 118,056; 4.0 | 118,100; 4.0 | 110,963; 4.0 | 112,226; 4.0 |
| 10 x 2 | 145,499; 5.5 | 148,583; 4.3 | 155,824; 9.3 | 95,185; 2.8 | 95,892; 2.8 |
| 12 x 1.5 | 145,282; 4.5 | 101,523; 4.0 | 101,503; 4.0 | 95,837; 3.1 | 95,383; 3.5 |
| 15 x 1 | 149,186; 5.8 | 114,403; 4.0 | 114,468; 4.0 | 122,564; 4.0 | 111,244; 4.0 |
| 18 x 1 | 145,726; 7.5 | 138,841; 4.0 | 132,151; 4.0 | 112,701; 4.0 | 115,703; 4.0 |
| 20 x 2 | 147,814; 7.9 | 98,891; 2.4 | 98,818; 2.4 | 98,799; 2.4 | 97,461; 2.3 |
| 21.3 x 2 | 144,095; 8.8 | 97,165; 2.3 | 98,926; 2.4 | 97,112; 2.3 | 97,975; 2.3 |
| 22 x 1 | 147,851; 9.3 | 146,195; 4.7 | 146,907; 4.5 | 113,032; 4.0 | 115,746; 4.0 |
| 22 x 1.5 | 149,540; 8.8 | 99,656; 3.0 | 96,290; 3.3 | 99,885; 3.0 | 96,325; 3.1 |
| 26.9 x 2.3 | 145,413; 11.4 | 95,951; 2.4 | 97,231; 2.1 | 95,402; 2.0 | 148,593; 1.0 (234 straight) |
| 28 x 1.5 | 148,875; 12.0 | 99,307; 3.6 | 99,667; 3.6 | 99,732; 3.6 | 97,282; 3.1 |

No edge stayed straight in the tubes that got longer elements, and their volume is within 0.03%. The one that needed none, 26.9 x 2.3 at 40 mm, has 234 (see [What is missing](#what-is-missing)).

A wider set are 1,474 requests for 494 long parts: pipes, bars, angles, channels, beams, hollow sections, struts and frames, with bends, tees, flanges, holes, slots, ribs and tapers, up to 12,000 mm long, at 3 to 40 mm, in a native build. Many were picked to be hard, with thin walls, small inner radii, holes and slots. A separate program checked every mesh, and none was invalid. With 166,666 nodes 1,126 of 1,152 have a mesh, with 60,000 257 of 306, with 20,000 14 of 16, and [What is missing](#what-is-missing) names the refused ones. Of the 1,224 meshes with longer elements, 1,202 have no straight edge, 15 have 1 to 10, and seven have 16 to 306. 75 have larger elements everywhere as well. The error in volume is at most 0.22%, except for the pipe with a branch named under [What is missing](#what-is-missing). The lowest SICN measured on the corners is 0.053. With 166,666 nodes `walls` is below 0.05 in half of the meshes with longer elements, below 0.1 in 90%, and above 0.3 in 16. Those have sharp corners or very small inner radii. The largest is 2.3.

**Very large elements.** If all elements have to be larger as well, the search can end far from the size asked for, because it takes the first size at which a mesh fits and passes the checks. In the set above 35 meshes have elements more than 8 times larger than asked for, up to 189 times, or 1,135 mm in place of 6. Such a mesh has one element around each small corner, and long elements that are only as good as the straight pieces allow. It is not refused, because bending, pull and the stress along the bar away from the ends are those of the section, but it is not the mesh that was asked for, and its walls can be far too stiff: `walls` is up to 2.3 there. `coarsened` gives the size used, and a caller has to show it. Heat sinks with many thin fins get such meshes too. With 40 fins of 1 x 22 mm that are 2,000 mm long the elements are 61 and 16 times larger at 5 and 20 mm, and with 60 fins of 0.8 x 18 mm that are 1,000 mm long 31 and 8 times. With 30 fins on 600 mm the size asked for is kept.

**Time.** In WebAssembly, on a machine with other work, a pipe of 6,000 or 12,000 mm at 5 or 10 mm took 3 to 10 seconds, and the hollow sections above without holes at most 8 seconds and 120 MB. Open sections of 3,000 to 6,000 mm with a second search for the twist took 4 to 10 seconds, and a sigma section 27. Sections with holes took 6 to 22 seconds, and the slotted strut 19 to 48. Parts with many holes or slots close together, and thin open sections with a few holes, take the longest: 36 to 111 seconds were seen for a mesh. Refusals took 23 to 142 seconds, the longest ones while the machine was busy. All these are times that were measured, and not limits. The slowest mesh found, a pipe of 48.3 x 2.6 x 6,000 mm with seven holes at 15 mm and 60,000 nodes, took 85 seconds, and it has equal sides. A tube of 12 x 1 x 3,000 mm at 20 mm, where a mesh with equal sides is made first, took 49 seconds. A ladder of two rods of 20 mm that are 3,000 mm long with six rungs, at 10 mm and with a limit of 60,000 nodes, took 22 seconds and 184 MB. In an ordinary native build the slightly curved pipes under [What is missing](#what-is-missing) take the longest, up to 173 seconds, and the tapered ones up to 68. They get the same meshes as before.

## Sizes on faces

Elements can be smaller at chosen faces: at a hole, in a fillet, where a load acts. Each of these faces has a size, and the rule is the one that the app used with Gmsh and that its estimate of the nodes is made for (`localSizing.ts`). On the face the elements have that size, and from there it grows by 0.5 for each unit of distance until it is the general one. This holds on the surface and inside.

**Inside** each element is asked for the size in its middle too, not only at its corners. Those can all be on coarse walls far away while the size between them is small, as in a block with a narrow pocket. Its longest edge there is up to 1.8 times that size in four such blocks, where it was 2.1 times before. In an octahedron with edges 14 times as long as the size asked for inside, 99% of the elements stay below 2.5 times and the worst below 4 times. In a block with one size everywhere the worst is 2.45 times. An element may get longer than that only where a flat one beside it gets better by it.

**The distance is that to the face**, not to points on it, so the size is the same all over a face however large it is. The face is held as the triangles of the first triangulation and the pieces of its edges, in a box tree. Where they are further from the exact face than a tenth of the size, they are halved, up to 4,000 times for each face, and what is left of that distance counts as none.

**With everything else that has a say:**

- **Curvature, thin walls, narrow strips and short edges.** The smallest size wins. So a size on a face never makes its elements larger.
- **The least size** (a fifth of the general one) is a limit for what curvature and walls may ask for. A size on a face may be below it, and does not change it elsewhere.
- **A general size far above the part** counts as one of the part. The sizes on faces get larger with it in proportion, so it has to stay a number.
- **A size that is not below the general one** is not applied. Nor is one for a number that no face has, or the larger one of two for the same face. The answer says which of these it was, and the mesh is the same as without, to the last bit.
- **Longer elements along straight pieces.** Next to a face with a size of its own nothing is drawn out as far as that size is felt. If the face runs along the straight piece itself, as the inner wall of a pipe does, that would leave nothing to draw out. There the elements keep the size around the piece and get longer along it.

**What gives way first** when the mesh has more nodes than allowed:

1. Elements get longer along straight pieces, where no size on a face is felt but for faces that run along the piece.
2. They get larger across these pieces, up to 2.5 times, but not on the faces with a size of their own, and longer closer to the ends.
3. All elements get larger by the same factor, those on the faces too, and the app tells the user. Bodies that share no nodes are made larger each by its own factor, and the app then names the range.

A part without straight pieces starts with the third. So the sizes on faces are the last to give way, and never alone. The factor is `coarsening.factor`.

**What the answer says.** `faceSizes` in its head has one entry for each size asked for, in the same order: `face`, `requestedSize`, then `usedSize` (the requested one times the factor), `meanEdge` and `longestEdge`, measured on the face between the corners of the elements, and `unused`, which is null or `not-finer`, `no-such-face` or `finer-rule`. A longest edge several times the used size says that the face runs along a straight piece whose elements are longer. `faceSizes` is left out if none were asked for.

**What comes out.** Each of 64 parts of the qualification list was meshed five times with sizes on faces: three times on one face, at 0.25, 0.4 and 0.15 times its medium size, once on all faces at 0.6 times, and once on one face at 0.2 times with a limit of 6,000 nodes. 315 of the 320 have a mesh. The other five, the swept elbow, the seed holder tray, the tapped block, the threaded rod and the spring with 6,000 nodes, are refused at that limit without a size on a face too. Where the elements have equal sides the mean edge on the face is at most 1.14 times the used size, and in the median of the single faces 0.98 times. The longest edge is at most 1.55 times that size but in nine meshes, of a rod and a block with a thread and of a block with a tangent ball, where it goes up to 3 times. Such edges are where faces meet at an angle of nearly zero or where smaller elements were needed around edges that had to stay straight.

One mesh has an element that the app refuses: the block with a tangent ball, with 0.15 times the size on one face, has a lowest SICN of 0.01. The mesher returns such a mesh and says so in `minSicn`, as it does without sizes on faces. With elements small everywhere that part stays above 0.08.

**Against the estimate of the app.** It was fitted to meshes of Gmsh. The nodes of ten-node meshes, with sizes in mm, and in the last column how many nodes the sizes on the faces add, as a multiple of what they add to the estimate:

| Part | Size | Nodes | Estimate | Sizes on faces | Nodes | Estimate | Added |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `validation-plate` | 6 | 3,084 | 3,165 | 1.5 on face 5 | 5,506 | 4,671 | 1.61 |
| `validation-plate` | 6 | 3,084 | 3,165 | 0.75 on face 5 | 12,151 | 9,787 | 1.37 |
| `validation-plate` | 4 | 10,539 | 7,230 | 1 on face 4 | 16,291 | 11,078 | 1.49 |
| `validation-cantilever` | 9.16 | 2,154 | 1,518 | 3 on face 2 | 8,256 | 6,120 | 1.33 |
| `validation-cantilever` | 9.16 | 2,154 | 1,518 | 1 on face 4 | 11,902 | 8,455 | 1.41 |
| `beam-mm` | 6 | 5,349 | 3,824 | 2 on face 0 | 18,645 | 13,350 | 1.40 |
| `demo-bracket` | 4.89 | 12,287 | 4,409 | 1 on face 1, 1 on face 2 | 16,901 | 8,835 | 1.04 |
| `thick-pipe` | 4.12 | 10,438 | 7,830 | 1.5 on face 3 | 34,525 | 24,321 | 1.46 |
| `tiny-details` | 18.1 | 13,677 | 2,953 | 6 on face 0 | 34,839 | 18,187 | 1.39 |

So the sizes on faces add up to 1.6 times as many nodes as the app expects, 1.4 times in the median, and never far fewer. The rest of a mesh is above the estimate by as much on plain parts, and by more where details or thin walls decide, which it does not know. The app keeps its factors, which are for both meshers. If the estimate is too low nothing breaks: the node limit holds, and the elements get larger. `estimate.accuracy.ts` and the `localsizing` proof in the browser check that the added nodes stay between half and twice the estimate (`OWN_MESHER_ADDED_NODES_WITHIN` in `localSizing.ts`).

**Against theory.** `validation-plate`, the plate with a hole of [Solver accuracy on these meshes](#solver-accuracy-on-these-meshes) but with 1.5 mm asked for on the wall of the hole in place of more elements around a circle, has Kt 1.1% above the fit of Heywood with 5,506 nodes. Nearby meshes are between -0.2% and 1.1%, one with elements 1.5 times smaller is at 1.3%, and the true value for this part is about 1.4% above the fit. The same plate with 1.5 mm everywhere has 149,970 nodes.

## Several bodies

Without the option `bodies` a file with several bodies is refused, as before. With it `cad_mesh_step_with` and `cad_mesh_arena_with` mesh them in one call:

- `"bodies": {}` gives each body a mesh of its own, all in one answer.
- `"only": [0, 2]` leaves out the others. The numbers are those that `read_step` gives the bodies, from 0.
- `"share": true` gives bodies that touch the same nodes there ([below](#bodies-that-share-nodes)). `"share": [[0, 1], [2, 4]]` does so within each group, and all other bodies keep nodes of their own.
- `"fuse": "touching"` joins all bodies that touch or overlap before they are meshed. `"fuse": [[0, 1], [2, 4]]` joins those of each group, which have to become one piece, and nothing else. `"fuse": "overlapping"`, only together with `share`, joins two bodies where they turn out to overlap, one pair after the other, and leaves those that touch to `share`. `joined` in the head says which and where.

**Only a build with the feature `joining` can join.** The committed file has it. The feature `mesher` alone is much smaller (see [In the browser](#in-the-browser)). It does all of the above but `fuse`, which it refuses with the code `no-joining` and "this build of the mesher can not join bodies, only mesh them apart". The Rust tests run on both in CI. The app asks for `fuse: "overlapping"` when a study has no connection.

**What the answer has.** The arrays are those of a single body, for all bodies one after another. After them comes one more, with the lowest number of the bodies that each element is in. The tag of a boundary triangle is a place in `faces` of the head, and there are the faces of the file that the triangle is on, counted over all bodies in the order of the reader. If nothing is joined or left out, that is the same number. `hiddenFaces` are the faces of meshed bodies that have no triangle, because they are inside a joined body. `bodies` says for each mesh which bodies it is made of, how many nodes, elements and triangles it has, its lowest SICN, and what was done to keep the node limit. In TypeScript (`SolidMesh` of `@openfea/cad`) `faces` of the head is `sources`, and the last array is `tetBodies`.

**Joining** is the exact union of the kernel, two bodies at a time. What only touches at a point, along a line or not at all is no single piece. With `"touching"` such bodies stay apart, unless the kernel refuses to join them, and then the call is refused. Whether the kernel can make a union can depend on the order, so three orders are tried: that of the file, the largest first, and the last first.

**Where a face comes from has to be certain**, because supports and loads are on faces of the file. The kernel records for every face of a union which face it was cut from. That is not enough where two bodies lie flush: such a face is on one of each, and the kernel names one. So at least 64 points spread over each face of the union are held against the exact faces of all bodies in it, and then the borders of the two faces against each other:

- A face of a body is named if all points are on it, with the body on the same side. The kernel cuts faces where the border of another one crosses them, so some points on it and some not is an error.
- The points are not close to a border and can miss one. So points along the exact edges of both faces are looked at too: no edge of the face of the body may run inside the face of the union, and that one may not go beyond the other. On a flat face this is told by the edges alone. A face that ends within 1e-6 + 1e-9 times the size of the body (in the unit of the file) of another one still counts as ending there. Everything from 1.2 times that on was noticed, for blocks and rods of 1 to 10,000 and up to 1e6 from the origin.
- The face that the kernel named has to be among these.
- Points on every face of the bodies have to be on a face of the union that names it, or inside or against another body. So no face is lost without a word.

If any of this does not hold there is no mesh. The areas of all faces and the volumes were compared with a count of cells for 1,500 random sets of blocks on a grid, most with flush faces: 841 were joined, all of them right, 206 were refused, all with bodies that touch at an edge or a corner.

**The node limit is for all bodies together.** If the sizes asked for fit, each body has the mesh that it has alone, to the last bit. If not, the nodes are shared in proportion to what the bodies need. The one that needs the fewest is first, and what it leaves goes to the others. None gets less than 1.1 times what it needs with the largest elements, as long as there is enough for all.

**Limits.**

- Bodies that are not joined share no nodes, also where they touch, unless `share` asks for it. Without it something else has to hold them together, and nothing here says that they touch or overlap.
- A size on a face counts in the mesh that this face is on. Of several for one face each body only gets the finest. It does not make a separate body beside it finer, except with `share`. On a face that is gone or left out it says `"not-meshed"`.
- A joined body has no walls inside, so it has one material. Bodies of different materials need `share`.

**A bar of two bodies.** `accuracy/joined.accuracy.ts` joins two bars of 60 and 40 mm into one of 100 x 20 x 20 mm and bends it as `validation-cantilever` is bent. With elements of 5.2 mm the end moves 0.32% less than in theory, on nearby meshes 0.29 to 0.37% and with elements 1.5 times smaller 0.22%. The bending stress at mid-span, 10 mm beside the seam, is within 0.05%. The bars of one piece in [Solver accuracy on these meshes](#solver-accuracy-on-these-meshes) are 0.6 to 0.7% off.

**Refusals.** If the bodies do not fit at the size asked for, a mesh of each with the largest elements there can be is made before the nodes are shared. A body that has too many nodes even then, or bodies whose sum times 0.65 is above the limit, end the call there. Of 53 bodies of the qualification list 47 had no mesh with fewer than 0.9 times the nodes of that one, and the lowest found has 0.65 times. So bodies at the very edge of what is possible could be refused although a mesh with elements as large as the part exists. Copies of a body are looked at once. A copy has the same edges around the same faces, equal in length and area, its corners in the same places to each other, and the same sizes on its faces. This shows nothing for a body whose mesh loses its shape with such elements, as a spring does.

Times in WebAssembly, in Node.js on a machine with other work:

| Bodies | Size | Node limit | Time to the refusal, s |
| --- | --- | --- | --- |
| two threaded rods | 3.15 | 12,000 | 22 |
| a threaded rod, a tapped block and a spring | 3 | 18,000 | 62 |
| two springs | 1.94 | 12,000 | 114 |
| eight threaded rods | 3.15 | 110,000 | 133 |

The coarsest mesh of the rod still has 46,128 nodes, because its thread needs them, and takes longer to make than a finer one. A mesh of such bodies takes as long too: four springs of 1.94 mm within 110,000 nodes took 159 seconds. The caller has to run this in a worker that it can stop.

### Bodies that share nodes

With `"bodies": {"share": true}` bodies that touch have the same nodes and the same triangles where they do, and every element keeps the number of its body. So they hold together without anything else, and each can have its own material. It works in the build of the app and needs no union. `only` can be used with it, and `fuse` in a build that can join: then the groups are joined first. Without `share`, and with `"share": false`, every answer is byte for byte what it was.

**Groups.** With a list of groups only bodies of the same group share nodes. Nothing is asked of two bodies in different groups: they may touch, overlap or lie along a line, as without `share`, and each has its own nodes and triangles there. A group has to be one piece in the end, or the call is refused with the two bodies that do not hang together. A body can be in one group only. The code is `unmeshed`. Node limit and sizes on faces count for all bodies together, as with `true`.

**The method.** A common wall is where two faces are on the same surface and turn their backs to each other.

1. The exact edges of all bodies are laid on each other (`touch`). An edge is cut where a corner or an edge of another body meets it, two pieces that lie on each other become one, and what then runs inside a face of another body cuts that face too. Only points on curves and the closest points of surfaces are needed for that, so it is the same for planes, cylinders and splines.
2. The triangulations that the mesher starts from are cut along the new edges (`cut`). The region where two bodies touch is then a face of each, with the same border. The faces stay on their exact surfaces, and the pieces keep the number of the face in the file.
3. Each body is meshed once to see how small its elements have to be. All of these sizes hold for all bodies, so they are the same on both sides of a wall.
4. The surfaces are made one after another (`shared`). An edge that an earlier body has too gets its nodes, and a common wall all of its triangles. If a later body needs more nodes on a common edge than the earlier one, as in the narrow strip between a bolt and the rim of its hole, all get these and the surfaces are made again, up to four times.
5. Each body is filled by itself, which leaves its surface as it is.
6. The middle nodes get their places in one mesh of all bodies, so an edge on a wall is curved or straight for both.
7. Every body then has to pass all the checks of a body alone. The walls are found again by their nodes alone, and two nodes in one place that are not the same one are an error. `apart` looks for everything else: wherever two bodies share no node, their exact faces have to be far enough from each other. It knows nothing of how the walls were found.
8. `clash` looks at the finished curved boundary of all bodies, because elements that are large against a small gap reach into each other though the exact faces do not. See below.

**Small gaps.** A curved element is a little off its face. Round a bore of 10 mm with eight elements that is up to 0.004 mm, so with a clearance of 0.002 mm the elements of the pin and of the block would overlap. `clash` holds every boundary triangle against all those of other bodies near it, with its six nodes. Two without common nodes are quartered until a plane is between the hulls of their Bernstein control points, or a parabola, which fits two faces that run beside each other, or until they are flat and have a distance. What is not known after 100,000 pieces of a pair, or 20 million in all, counts as an overlap, so nothing is passed over for lack of time. Two with a common node, where a face leaves a wall, may not be behind each other by more than what counts as touching. That is looked at in places that get closer to the common nodes by halves.

Where two faces overlap all of their triangles that are further off them than a quarter of the gap get smaller ones, and all is meshed again, up to six times. If the elements still overlap after that, or if the node limit has no room for smaller ones, the bodies are refused.

**What was looked at and not done:**

- *Cutting the bodies with each other in the kernel* (a union that keeps the inner walls). It needs the boolean operations, which add 6.4 MB to the file, 2.3 MB compressed, when compiled for speed, and the app has no room for that. The crate that cuts the faces is 2.7 MB of it by itself. A wall would then also depend on a union of the bodies that nobody asked for.
- *Meshing each body alone and gluing the walls.* Two finished meshes have different triangles on a wall. To make them the same, one of them has to be made again there, which is what step 4 does from the start.
- *A remesher for surfaces where three or more sheets meet in one edge.* It would do all bodies at once. But the remesher relies on two triangles at every edge in all of its steps. To change that puts every mesh of a single body at risk, and these have to stay as they are.
- *One hull around all bodies, with the walls as faces inside it*, filled at once. The part that fills a hull would have to keep given triangles inside it, and the quality next to a wall would depend on it. Filled apart, each body is a case that is already checked.
- *Nodes of each body alone in the last step*, with those on walls held. The middles on a wall would have to be right for a body that is not there yet.

**How close is touching.** The distances are parts of the largest side of the smaller of the two bodies.

| Distance | For a body of 40 mm | What happens |
| --- | --- | --- |
| up to 4 millionths | 0.00016 mm | They touch. Both get the nodes of the first body |
| from there to 40 millionths | to 0.0016 mm | Refused, with the distance and both limits |
| from 40 millionths on | from 0.0016 mm | They are apart and share nothing, and a mesh has the gap between them |

Far from the origin numbers lose places. What they lose is taken as eight units in the last place of the largest coordinate, and as two millionths of a millionth of it for bodies with spline faces, where the search for the closest point ends at that. It makes the first limit smaller and the second one larger, so a gap never closes because the file is somewhere else. Once it is more than a quarter of the first limit, two bodies near each other are refused. For a body of 40 mm that is at 22,500 km, and at 20 km with a spline. The first limit can not be higher, because the triangulation that a mesh starts from has to have a node within 5 millionths of every corner. The refusal in between is there so that a fault in a file is not taken for a gap that is meant, nor a fine gap for a fault. A distance just beside a limit is known to 2% of it. Bodies that are apart are in the same mesh, each in its own piece.

**What the answer has.** Every node is there once, also those on walls. The elements come body by body as before. The triangles on the outside of all bodies come first, and after them those of the walls, each once. `walls` of the head, and of `SolidMesh` in TypeScript, says for each wall:

- `bodies`: the two bodies, as `tetBodies` names them,
- `faces`: the faces of the file that lie on each other there, of each of the two,
- `first` and `triangles`: where its triangles are. They turn counter-clockwise seen from outside the first body.

A triangle on the outside has the number of its face in the file. Where a wall covers only part of a face, the rest of that face keeps its number. A triangle on a wall stands for the faces of both bodies. `nodes` of a body counts all nodes of its elements, so those on a wall count for both, and `triangles` only those outside. A solver gets the triangles before the first wall as its surface. Those on the walls are inside.

**Bodies that touch only along a line or at a point** share nothing there, and the mesh is made. `lines` in the head has the two bodies and a place for each. Common nodes would be a hinge. That neither body goes into the other is looked at with smaller and smaller triangles of both, as the distance is (`apart.rs`): no place of one may be further behind the faces of the other than what counts as touching. That is told to a tenth: what is deeper is always found, and from nine tenths of it on it can be. If that can not be told within a fixed amount of work, or if the faces lie on each other over more than a narrow strip, the bodies are refused as before. With both bodies behind such faces it is an overlap. The same body twice, or two with one whole face in common and both on the same side of it, are told by that face (`touch.rs`), before anything is meshed. So it does not matter how large the elements are, or that a third body has a wall with both there. For 400 random pairs of blocks on a grid what is told (overlap, wall, line or nothing) is what their corners say.

**Round walls written as splines**, often in two halves, are the same surface if each lies on the other, seam or no seam (`on_two_splines` in `touch.rs`). Before, the pins of the test assemblies `as1` and `dm1` counted as touching only along lines, because their halves end elsewhere than those of the holes.

**What is refused**, always with the two bodies and a place:

- Bodies that overlap, unless the call asks to join them with `fuse`.
- Bodies of a group that hang together only along a line or at a point, such as a roller on a plate. See below.
- Bodies in the gap between the two limits.
- Bodies that are so far from the origin that rounding hides whether they touch.
- Edges of two bodies that run so close to each other, or cross at such a small angle, that it is not known where the wall ends.
- Bodies in a gap that is too small for the elements, as above, with the distance. It has the code `unmeshed`, because another size or a higher node limit can help.
- A wall whose nodes did not become the same for both. None of the parts below fails this check. It has the code `unmeshed` too. The others have `unsupported`.

**Limits.**

- The node limit is for all nodes, each counted once. To keep it all elements get larger. Longer elements along straight pieces are not made with `share`, so long thin bodies need more nodes than alone, or are refused.
- A size on a face also makes the other body finer beside a wall.
- A narrow strip between the border of a wall and another edge has to be filled with narrow elements. With a strip of 0.02 to 0.4 mm the lowest SICN seen was 0.031, and the app does not take a mesh below 0.05. The same goes for a narrow face of a single body.

**What was tried.** All parts of this repository with bodies that touch (`sharedWalls.test.ts`, on the committed file): bars end to end, a T-bar, a strip on a plate, plates that lap, wedges on a diagonal, a pin in its hole, one with a step and one with a head. For each of them every body ends exactly where its own triangles and the walls are, and walls and volumes are those worked out by hand. Then 60 random assemblies of two to six bodies, at six sizes from 3 to 15 mm: stacks of blocks that cover each other in part, plates with bolts with and without clearance, sleeves in each other, ribs on the side of a block, and round and square feet near the edges of a plate. All 360 have a mesh. At one sleeve whose border leaves a narrow strip the lowest SICN is 0.031 to 0.041, which the app would not take. In all others it is above 0.05.

Times of the committed file in Node.js, in seconds, the best of three on a machine with other work:

| Bodies | Size in mm | Apart: time | nodes | With shared nodes: time | nodes | Lowest SICN |
| --- | --- | --- | --- | --- | --- | --- |
| two bars end to end | 3 | 0.15 | 19,181 | 0.23 | 18,957 | 0.524 |
| a strip on a plate | 3 | 0.18 | 21,606 | 0.25 | 20,920 | 0.535 |
| a pin in its hole | 2 | 0.46 | 49,784 | 0.66 | 49,078 | 0.499 |
| a pin with a step | 2 | 0.58 | 53,712 | 1.04 | 52,905 | 0.346 |
| a pin with a head | 2 | 0.47 | 51,474 | 0.70 | 50,610 | 0.383 |
| six bodies, bolted with clearance | 4 | 0.37 | 23,737 | 1.43 | 27,680 | 0.291 |
| 27 blocks in a cube | 4 | 0.42 | 50,790 | 0.99 | 43,072 | 0.456 |

With bolts it takes longest, because the surfaces are made again for the narrow strips between shank and rim. The memory grew to at most 32 MB.

A pin in a bore through a block of 40 x 40 x 20 mm, with the sizes that the app uses for it by default (3.11 mm, and ten elements per circle). Where the nodes of the first mesh are given too, its elements overlapped:

| Diameter of the bore | Clearance on each side | Nodes | Time in s | Lowest SICN |
| --- | --- | --- | --- | --- |
| 5 | 0.002 | 16,918 (first 16,203) | 0.75 | 0.278 |
| 5 | 0.01 | 16,258 | 0.33 | 0.194 |
| 5 | 0.05 | 16,359 | 0.33 | 0.329 |
| 5 | 0.2 | 16,288 | 0.31 | 0.195 |
| 10 | 0.002 | 15,520 (first 14,489) | 0.54 | 0.476 |
| 10 | 0.01 | 14,590 | 0.22 | 0.341 |
| 10 | 0.05 | 14,399 | 0.21 | 0.341 |
| 10 | 0.2 | 14,616 | 0.23 | 0.463 |
| 20 | 0.002 | 16,671 | 0.32 | 0.482 |
| 20 | 0.01 | 16,973 | 0.27 | 0.482 |
| 20 | 0.05 | 16,643 | 0.26 | 0.482 |
| 20 | 0.2 | 16,712 | 0.26 | 0.426 |

With many bodies the time grows with the number of nodes. At 6 mm a plate with 16 pins that have a clearance of 0.002 mm takes 3.6 s (23,011 nodes), and one with 64 pins 22 s (91,912 nodes, made three times). The same 64 pins with 0.2 mm take 5.9 s, and 125 blocks in a cube 2.2 s.

**Two bars against theory.** `shared.accuracy.ts` meshes a file with bars of 60 and 40 mm that touch, with their common wall, and bends them as one bar of 100 x 20 x 20 mm, as in the case of the joined bars. The model of the solver gets the bodies with their numbers, and in the second case the first is of steel and the second of aluminium.

| Bars | Nodes | Result | Value | Theory | Error | Tolerance | Nearby | 1.5 times larger | 1.5 times smaller |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| both of steel | 4,033 | Tip displacement | 0.06422 mm | 0.06444 mm | -0.33% | 1.00% | -0.37% to -0.27% | -0.49% | -0.22% |
| both of steel | 4,033 | Bending stress | 18.76 MPa | 18.75 MPa | 0.05% | 2.00% | -0.03% to 0.07% | -0.24% | 0.00% |
| steel and aluminium | 4,033 | Tip displacement | 0.07363 mm | 0.07359 mm | 0.05% | 1.00% | 0.02% to 0.12% | -0.14% | 0.18% |
| steel and aluminium | 4,033 | Bending stress | 18.88 MPa | 18.75 MPa | 0.70% | 2.00% | 0.46% to 0.78% | 0.95% | 0.44% |

Elements are 5.2 mm. Both bars of steel are as far off as the joined bars.

With two materials the theory is that of a beam whose stiffness changes at the wall. It lets each piece get narrower and wider as it likes, and the wall does not. So the tip does not tend to it but to about 0.3% above it: 0.25% with 52,093 nodes and 0.26% with 78,976. The margin for finer meshes is 0.3 points there, for that reason. The tolerances are the same as for the other bars. With the two materials the other way round the check fails, and a mesh whose bodies have nodes of their own on the wall is refused by the intake.

## Qualification list

The mesher took the place of Gmsh in the app on the condition that it meshes the parts of one list: `libs/openfea-mesher/qualification/list.json`. It has the ten STEP fixtures of this repository and the 59 bodies that OpenZCAD built, and says for each what it stands for: holes, fillets, lofts, thin walls, closed voids, threads and so on. A check meshes them all, through the calls that the app would use (`mesh_step` and `mesh_arena`), and CI runs it in the job `mesher`:

```sh
pnpm --filter @openfea/mesher test:qualification
pnpm --filter @openfea/mesher test:qualification threaded-rod spring
```

Nine of the parts are on the list a second time with sizes on some faces, under a name of their own and with `file` for that of the file: holes, a fillet that is a spline, a rounded root, the flank of a tooth, the wall of a branch, a whole ring and the floor of a tray. `faceSizes` has the numbers of the faces and the sizes, which hold at both sizes of the part.

Seven entries have several bodies. `bodies` says so, with the options `fuse` and `share` as the app gives them and in `with` the files whose bodies come after those of its own. The three bodies of the scissors are meshed apart in one call. A pin in the bore of a block, which it fills, is meshed apart and joined. A T-bar of two bars that overlap is joined. For joined bodies the list has what follows by hand from their dimensions: the `volumes` of the pieces, and in `left` the area and centre of what is left of each face that is covered in part or whole. All other faces have to be as large as before. Three entries share the nodes where their bodies touch: the pin in the bore, a pin with a step in a block, and a T-bar of two bars that touch. `share` has for each of their walls the faces of both bodies and the area, worked out by hand.

With names it meshes only these parts. `QUALIFICATION_THREADS` sets how many are meshed at the same time.

**Sizes and node limits.** Each part is meshed at the size that the app's default preset, medium, gives it, and at that of fine. Its node limit is the one the app has for its shape on a device with enough memory, in a study that needs a factorization. That is 94,198 to 166,666 nodes, and only six parts have the highest. The values were worked out once with `meshSizing.ts` and are written in the list. If the presets of the app change, the list has to follow by hand.

**What is checked** for each part and size:

- There is a mesh within the node limit, with elements no larger and no longer than asked for.
- With sizes on faces, each one was applied, and on its face the mean side of the triangles is at most 1.15 times the size and no side is longer than 1.8 times. The check measures them itself.
- No element has a SICN below 0.05 as it is curved, by `min_sicn` and by a second calculation at the ten nodes, where the app measures it. Below 0.2, where the app warns, the check says so and passes.
- The boundary triangles are the outer faces of the elements: each face that only one element has is there once, with the same six nodes in the same places and turned outwards, and there are no others. So the quality of the elements counts for the boundary too, and it can not fold where they do not.
- Each boundary triangle lies on the face whose number it has: its six nodes and its middle are no further from it than 1% of its longest side and twice the chord of the triangulation it is compared with. The kernel makes that one, with a chord of 0.001 to 0.003% of the size of the part, and it ends at the edges of the face. So all types of faces are covered, and also two that lie on one plane or one cylinder. A triangle with the wrong number is only missed if all of it is that close to the other face.
- Each face has its area within 0.5% and its centre within 1% of the root of its area. The areas and centres are those of `bodies.json`, for the fixtures those of the STEP reader.
- An edge that had to stay straight excuses nothing in these two. The mesher says where on the face the middle node of such an edge belongs. It is put back there for them, that place is checked to be on the face like every other node, and the area then has to be right. Where an edge put back folds its triangle, which is why it had to stay straight, the folded part counts as less than nothing, because a neighbour covers it too. In all other triangles a fold counts in full. With the edges straight, as they are, no face may be more than 15% off, and faces more than 2% off are named.
- The volume is within 1%. The boundary has as many closed surfaces as the part, and each encloses its volume within 1%. A closed void therefore has to be there and empty.

- Of several bodies, each is in one piece, a piece has triangles only on the faces of its own bodies, and the faces that are gone are the ones said to be gone. A triangle on two faces that lie flush has to be on both. Each piece encloses its volume within 1%.
- Of bodies that share nodes, both have the same triangles with the same nodes on each wall, and no two nodes are in one place. The walls are those of the list and no others, each with its area within 0.5%.

It also fails if a file in one of the two folders is not on the list or a listed one is missing, if two parts have the same name, if something the list has to stand for has no part that is meshed, if a part is left out without a reason, if a file can not be read, or if one of the tries gave neither a mesh nor a refusal. Numbers of nodes are not compared, because they change with the last digit of a sine.

**Two states for parts that are not meshed.**

- `notMeshedYet` is for a part that should be meshed and is not, with the sizes at which it is not, the text of the refusal and its cause. The check fails when one of these sizes is refused for another reason, and also when it is meshed, so that it is taken out and has to work from then on. Sizes that are not named have to work already. No part has this state. `loft-square-to-round` was the last: it turns by 135 degrees on its way up, and Remus cut each of its 32 twisted faces into four triangles at any accuracy, so the mesher started from triangles that faced the wrong way. Since Remus 2026.3.65 such a face has as many as the accuracy needs. The meshes of the other 80 parts are the same bit for bit, at both sizes.
- `excluded` is for a part that no mesher can be expected to handle, with the reason. No part has it.

**Results.** An ordinary native build on 2026-12-31, medium before the slash and fine after it, sizes in mm where no unit is given. All 130 tries of the parts without sizes on faces and their checks took 39 seconds with six threads, on a machine with other work. The time in the table is that of the mesh alone.

| Part | Size | Nodes | Elements | Lowest SICN | Time, s |
| --- | --- | --- | --- | --- | --- |
| box-with-bore | 3.74 / 2.49 | 11,349 / 35,460 | 7,211 / 23,870 | 0.443 / 0.513 | 0.1 / 0.3 |
| filleted-block | 3.74 / 2.49 | 19,038 / 40,989 | 11,316 / 27,114 | 0.347 / 0.449 | 0.3 / 0.5 |
| l-bracket-gusset | 7.07 / 4.71 | 5,680 / 15,452 | 3,140 / 9,287 | 0.422 / 0.291 | 0.0 / 0.1 |
| multi-hole-plate | 5.84 / 3.9 | 5,793 / 11,393 | 3,035 / 6,507 | 0.360 / 0.282 | 0.1 / 0.1 |
| seed-holder-tray | 7.98 / 3.98 | 26,737 / 58,123 | 14,577 / 34,033 | 0.071 / 0.100 | 4.1 / 5.0 |
| thin-walled-tray | 2.97 / 1.55 | 14,293 / 63,007 | 7,324 / 35,439 | 0.469 / 0.344 | 0.1 / 0.6 |
| beam-mm | 10.1 / 6.73 | 1,053 / 4,293 | 496 / 2,412 | 0.627 / 0.508 | 0.0 / 0.0 |
| beam-cm | 1.01 / 0.673 cm | 1,053 / 4,336 | 496 / 2,434 | 0.627 / 0.509 | 0.0 / 0.0 |
| beam-m | 0.0101 / 0.00673 m | 1,053 / 4,333 | 496 / 2,428 | 0.627 / 0.519 | 0.0 / 0.0 |
| beam-inch | 0.3976 / 0.265 inch | 1,053 / 4,330 | 496 / 2,425 | 0.627 / 0.529 | 0.0 / 0.0 |
| plate-hole | 4.82 / 2.67 | 12,178 / 61,732 | 5,891 / 35,739 | 0.427 / 0.506 | 0.1 / 0.6 |
| plate-hole-m | 0.00482 / 0.00267 m | 11,990 / 62,529 | 5,811 / 36,241 | 0.431 / 0.505 | 0.1 / 0.6 |
| plate-hole-inch | 0.1898 / 0.1051 inch | 12,012 / 62,882 | 5,824 / 36,406 | 0.409 / 0.520 | 0.1 / 0.6 |
| validation-cantilever | 9.16 / 6.11 | 2,154 / 5,897 | 1,163 / 3,528 | 0.616 / 0.524 | 0.0 / 0.0 |
| validation-plate | 6 / 4 | 3,160 / 10,518 | 1,486 / 5,901 | 0.387 / 0.527 | 0.0 / 0.1 |
| thick-pipe | 4.12 / 2.75 | 10,494 / 34,663 | 6,472 / 22,688 | 0.448 / 0.508 | 0.1 / 0.4 |
| two-fillet-cylinder | 6.71 / 4.47 | 22,247 / 39,715 | 12,911 / 25,323 | 0.387 / 0.443 | 0.4 / 0.5 |
| filleted-corner | 2.79 / 1.86 | 11,687 / 33,763 | 7,232 / 22,394 | 0.471 / 0.451 | 0.1 / 0.3 |
| rounded-block | 2.46 / 1.85 | 18,136 / 39,637 | 11,977 / 27,214 | 0.443 / 0.484 | 0.2 / 0.3 |
| rounded-corner-box | 2.69 / 1.91 | 14,955 / 39,690 | 9,906 / 27,292 | 0.513 / 0.446 | 0.1 / 0.3 |
| chamfer-4 | 2.12 / 1.56 | 16,572 / 39,344 | 11,030 / 27,053 | 0.529 / 0.502 | 0.1 / 0.3 |
| curved-chain | 1.95 / 1.38 | 14,825 / 39,675 | 9,787 / 27,246 | 0.523 / 0.518 | 0.1 / 0.3 |
| counterbore | 2.12 / 1.54 | 16,399 / 40,922 | 10,826 / 27,870 | 0.457 / 0.471 | 0.1 / 0.3 |
| loft-ruled | 4.64 / 3.09 | 7,735 / 24,471 | 5,002 / 16,648 | 0.526 / 0.507 | 0.2 / 0.6 |
| loft-smooth | 6.96 / 4.64 | 5,976 / 12,195 | 3,308 / 7,487 | 0.389 / 0.501 | 0.4 / 0.5 |
| lofted-duct | 2.71 / 1.43 | 13,499 / 66,892 | 6,758 / 38,531 | 0.338 / 0.483 | 0.1 / 0.6 |
| swept-elbow | 4.96 / 3.31 | 12,263 / 12,581 | 6,201 / 6,453 | 0.421 / 0.405 | 0.3 / 0.4 |
| thin-tray | 3.88 / 1.94 | 14,989 / 54,638 | 7,683 / 27,604 | 0.355 / 0.302 | 0.2 / 0.6 |
| cavity-box | 3.91 / 2.65 | 14,112 / 42,651 | 9,021 / 28,657 | 0.504 / 0.511 | 0.1 / 0.3 |
| cavity-ball | 3.5 / 2.59 | 17,891 / 41,046 | 11,693 / 27,862 | 0.483 / 0.531 | 0.2 / 0.4 |
| cavity-channel | 4.53 / 3.02 | 10,437 / 29,257 | 6,449 / 19,328 | 0.322 / 0.493 | 0.1 / 0.3 |
| threaded-rod | 3.15 / 0.775 | 48,405 / 70,910 | 29,677 / 45,306 | 0.050 / 0.050 | 17.1 / 24.1 |
| demo-bracket | 4.89 / 3.26 | 12,261 / 22,683 | 6,661 / 13,420 | 0.211 / 0.272 | 0.2 / 0.3 |
| demo-flange | 6.5 / 4.33 | 11,289 / 18,932 | 6,289 / 11,251 | 0.299 / 0.242 | 0.2 / 0.3 |
| demo-heatsink | 4.39 / 2.5 | 16,619 / 62,083 | 8,893 / 36,291 | 0.313 / 0.435 | 0.2 / 0.6 |
| demo-scissors | 2.4 / 1.6 | 7,607 / 23,453 | 3,506 / 12,860 | 0.372 / 0.515 | 0.1 / 0.2 |
| demo-scissors-1 | 2.4 / 1.6 | 7,514 / 22,602 | 3,487 / 12,381 | 0.413 / 0.490 | 0.1 / 0.2 |
| demo-scissors-2 | 0.876 / 0.584 | 8,408 / 23,153 | 5,028 / 14,880 | 0.537 / 0.504 | 0.1 / 0.2 |
| boss-root-fillet-inch | 0.1516 / 0.1012 inch | 7,847 / 20,165 | 4,479 / 12,526 | 0.325 / 0.299 | 0.1 / 0.2 |
| cavity-two | 3.67 / 2.45 | 11,968 / 39,661 | 7,436 / 26,028 | 0.498 / 0.491 | 0.2 / 0.4 |
| countersunk-plate-inch | 0.224 / 0.1492 inch | 5,851 / 10,783 | 3,045 / 5,983 | 0.338 / 0.379 | 0.1 / 0.1 |
| drafted-cup | 2.69 / 1.37 | 14,647 / 52,590 | 7,531 / 26,572 | 0.357 / 0.312 | 0.1 / 0.5 |
| embossed-text | 2.7 / 1.8 | 11,725 / 17,470 | 6,830 / 10,444 | 0.287 / 0.288 | 0.4 / 0.5 |
| fillet-face | 2.61 / 1.74 | 13,952 / 40,404 | 8,878 / 27,525 | 0.286 / 0.344 | 0.4 / 0.7 |
| fillet-into-fillet | 3 / 2 | 7,151 / 16,328 | 3,997 / 10,053 | 0.453 / 0.499 | 0.1 / 0.2 |
| fillet-variable | 3.74 / 2.49 | 12,273 / 36,883 | 7,845 / 25,038 | 0.483 / 0.514 | 0.4 / 0.7 |
| loft-square-to-round | 2.61 / 1.84 | 19,699 / 48,381 | 12,593 / 32,449 | 0.228 / 0.264 | 1.1 / 1.1 |
| mirrored-clevis | 3.98 / 2.66 | 6,484 / 20,474 | 3,639 / 12,610 | 0.293 / 0.474 | 0.1 / 0.2 |
| perforated-plate | 3 / 2 | 9,920 / 17,889 | 4,427 / 9,171 | 0.296 / 0.435 | 0.2 / 0.2 |
| pipe-tee | 3.04 / 2 | 13,733 / 44,368 | 6,814 / 25,915 | 0.350 / 0.506 | 0.3 / 0.7 |
| revolved-dome | 2.06 / 1.37 | 11,484 / 37,544 | 7,683 / 26,088 | 0.518 / 0.508 | 0.2 / 0.4 |
| revolved-sector | 2.15 / 1.43 | 5,279 / 15,236 | 3,187 / 9,889 | 0.364 / 0.392 | 0.1 / 0.1 |
| ribbed-bracket | 2 / 1.33 | 13,328 / 43,595 | 7,930 / 28,053 | 0.343 / 0.517 | 0.1 / 0.3 |
| ring-torus | 3.57 / 2.38 | 5,337 / 9,660 | 2,913 / 5,907 | 0.468 / 0.480 | 0.2 / 0.2 |
| sharp-wedge | 1.58 / 1.05 | 21,911 / 59,871 | 12,937 / 38,273 | 0.139 / 0.129 | 0.2 / 0.6 |
| sheet-bracket-inch | 0.07362 / 0.04173 inch | 14,535 / 57,609 | 7,350 / 33,398 | 0.262 / 0.488 | 0.2 / 0.6 |
| shell-three-openings | 2.3 / 1.33 | 12,999 / 57,900 | 6,453 / 33,680 | 0.358 / 0.526 | 0.1 / 0.5 |
| shelled-filleted-box | 2.86 / 1.44 | 22,063 / 69,630 | 12,198 / 40,487 | 0.180 / 0.390 | 0.4 / 0.8 |
| spring | 1.94 / 1.29 | 43,832 / 45,253 | 22,319 / 23,157 | 0.399 / 0.406 | 10.6 / 12.6 |
| spur-gear | 2.84 / 1.9 | 37,407 / 66,037 | 20,737 / 38,335 | 0.217 / 0.122 | 2.0 / 2.8 |
| tangent-cylinder | 2.8 / 1.86 | 8,461 / 26,737 | 5,400 / 17,989 | 0.558 / 0.509 | 0.1 / 0.2 |
| tangent-sphere | 2.45 / 1.63 | 11,768 / 39,021 | 7,747 / 26,727 | 0.150 / 0.149 | 0.3 / 0.8 |
| tapped-block | 1.45 / 0.964 | 23,838 / 42,225 | 14,967 / 27,327 | 0.051 / 0.051 | 4.8 / 5.0 |
| thin-fin-block | 2.98 / 2.16 | 24,423 / 50,774 | 14,981 / 33,251 | 0.310 / 0.320 | 0.2 / 0.4 |
| tiny-details | 18.1 / 12 | 13,636 / 21,301 | 7,962 / 12,568 | 0.134 / 0.124 | 0.2 / 0.3 |

The parts with sizes on faces, from a later run of all 148 tries on the same day:

| Part | Size | Sizes on faces | Nodes | Elements | Lowest SICN | Time, s |
| --- | --- | --- | --- | --- | --- | --- |
| validation-plate-fine-hole | 6 / 4 | 1.5 on face 5 | 5,494 / 12,439 | 2,850 / 7,026 | 0.509 / 0.499 | 0.1 / 0.3 |
| demo-bracket-fine-holes | 4.89 / 3.26 | 1 on faces 1 and 2 | 16,907 / 26,778 | 9,717 / 16,074 | 0.446 / 0.303 | 0.8 / 0.8 |
| pipe-tee-fine-branch | 3.04 / 2 | 1 on face 5 | 32,352 / 57,939 | 18,210 / 34,236 | 0.362 / 0.470 | 1.9 / 3.9 |
| ring-torus-fine | 3.57 / 2.38 | 1.2 on face 0 | 33,098 / 34,219 | 19,865 / 20,553 | 0.482 / 0.370 | 2.2 / 1.6 |
| fillet-variable-fine-fillet | 3.74 / 2.49 | 0.8 on face 6 | 22,893 / 45,732 | 14,567 / 30,577 | 0.450 / 0.486 | 3.4 / 6.5 |
| spur-gear-fine-tooth | 2.84 / 1.9 | 0.3 on faces 2 and 4 | 45,653 / 73,252 | 25,979 / 42,905 | 0.223 / 0.104 | 5.4 / 8.1 |
| boss-root-fillet-inch-fine-root | 0.1516 / 0.1012 inch | 0.03 on face 8 | 25,225 / 35,315 | 15,963 / 22,317 | 0.320 / 0.451 | 0.9 / 1.3 |
| thin-tray-fine-floor | 3.88 / 1.94 | 1.2 on face 5 | 51,693 / 73,075 | 25,971 / 36,650 | 0.306 / 0.304 | 1.0 / 1.4 |
| box-with-bore-fine-bore | 3.74 / 2.49 | 0.8 on face 6 | 32,294 / 53,436 | 20,499 / 35,063 | 0.329 / 0.461 | 1.4 / 1.8 |

The parts with several bodies, from another run on the same day:

| Part | Size | Nodes | Elements | Lowest SICN | Time, s |
| --- | --- | --- | --- | --- | --- |
| scissors-together | 2.4 / 1.6 | 16,158 / 47,654 | 7,522 / 26,053 | 0.341 / 0.321 | 0.2 / 0.5 |
| pin-in-block | 3.46 / 2.31 | 11,311 / 32,414 | 7,014 / 21,620 | 0.465 / 0.409 | 0.1 / 0.3 |
| pin-in-block-joined | 3.46 / 2.31 | 10,653 / 31,888 | 6,814 / 21,603 | 0.534 / 0.495 | 0.1 / 0.3 |
| overlapping-t-bar | 9.03 / 6.02 | 2,403 / 3,842 | 1,248 / 2,007 | 0.223 / 0.318 | 0.0 / 0.0 |

Those that share nodes, each node counted once, from a run of all 162 tries:

| Part | Size | Nodes | Elements | Lowest SICN | Time, s |
| --- | --- | --- | --- | --- | --- |
| pin-in-block-shared | 3.46 / 2.31 | 11,205 / 31,787 | 7,195 / 21,514 | 0.488 / 0.409 | 0.2 / 0.4 |
| stepped-pin-shared | 3.2 / 2.13 | 18,108 / 45,535 | 11,940 / 31,128 | 0.210 / 0.255 | 0.5 / 0.8 |
| touching-t-bar-shared | 9.03 / 6.02 | 2,101 / 3,537 | 1,054 / 1,810 | 0.351 / 0.364 | 0.1 / 0.1 |

**Close to the limit.** Rounding decides ties, so all meshed parts were made again in 12 variants whose sines, cosines and arcs differ in the last digit. None of the 1,536 meshes was below 0.05. `loft-square-to-round` was not among them, as it could not be meshed then. The lowest and highest values of the parts that were below 0.1 in any of them:

| Part, size in mm | Lowest SICN | Of the corners alone | Straight edges |
| --- | --- | --- | --- |
| threaded-rod, 3.15 | 0.050 to 0.052 | 0.084 to 0.097 | 23 to 42 |
| threaded-rod, 0.775 | 0.050 to 0.053 | 0.095 to 0.104 | 5 to 13 |
| tapped-block, 1.45 | 0.051 to 0.059 | 0.076 to 0.086 | 11 to 15 |
| tapped-block, 0.964 | 0.052 to 0.073 | 0.078 to 0.088 | 9 to 12 |
| seed-holder-tray, 7.98 | 0.052 to 0.103 | 0.253 to 0.346 | 214 to 228 |
| seed-holder-tray, 3.98 | 0.054 to 0.141 | 0.280 to 0.373 | 210 to 227 |

The curved elements of the first two are at the limit because the mesher works towards it: where a curved edge would squeeze an element below 0.05, the edge stays straight. That works as long as the element with straight edges is good enough, so the third column is the real margin. It is smallest in the threads, whose faces end in tips of about 3 degrees between two curved edges.

**Straight edges in threads.** The nodes that crowd at such a tip can not be merged. An edge of the part that had enough nodes in all then lost the ones just made in its long pieces, again and again, and pieces twice as long as they should be were left. They bend too much for the elements beside them and had to stay straight. A node is no longer merged where that leaves a piece as long as those that are split. The threaded rod now has 28 and 8 straight edges at medium and fine where it had 60 and 55, and the tapped block 13 and 7 where it had 19 and 16.

**Faces.** The largest error of an area is 0.27%, on curved sides of `loft-smooth`, and that of a centre 0.15% of the root of the area, in `embossed-text`. The threads are within 0.09% for both in this build and in the 12 variants above. These are the values with straight edges put back in place.

**Faces that straight edges change.** Four small corner faces of `fillet-face`, of 1.9 mm² each, are 11% off at both sizes, because the fillet touches its neighbour there at an angle of zero. Faces of the threads are up to 2.3% off in this build. In the 12 variants it was up to 7.3% in the tapped block, and in the threaded rod mostly below 4%, but once 13.0%, on a strip at the root of the thread with an area of 4.9 mm². That is not far from the 15% at which the check fails, so another build could fail there.

## What is missing

- **Bodies that share nodes where they overlap.** Most are joined, but not a weld bead along an edge, a ball over the end of a rod, a screw that is larger than its hole, a ring with a press fit of 0.05 mm, or a frame of tubes that go into each other. See [Bodies that share nodes](#bodies-that-share-nodes).
- **Three test files are refused** although they hold a solid: `openzcad_e_nurbs_fillet_plate`, whose edges are 0.9 mm off a face, `shapr_untrimmed_nurbs_domain`, whose surface crosses itself, and `mambo_b1_untrimmed_nurbs`, which the STEP reader refuses because an edge starts 0.00006 mm beside its curve.
- **A solid in separate pieces** is refused, because a support on one does not hold the other. With `separate_lumps` it is meshed.
- **Edges that stay straight.** In the seed holder tray, whose pocket walls touch at an angle of zero, 236 at 12 mm, 228 at 5 mm and 315 at 2 mm with the node limit. In WebAssembly, three other files have 2 each, at 12 or 5 mm. An ordinary native build has them in other places: the filleted block has none in WebAssembly and 6 there, at 12 mm.
- **Splines with a sharp edge inside a face** are refused. The mesh would have to keep that edge like one between two faces.
- **Bends of a very small radius inside a spline** are cut off without a word, unless they are so short that they count as a sharp edge. In a block of 60 mm whose top bends by 46 degrees within 0.0003 to 0.01 mm, meshes of 5 and 12 mm were up to 0.3 to 0.4 and 0.6 to 0.7 mm off the bend. A bend that turns by less than 0.8 radians within one element asks for no elements below a fifth of the size.
- **Thin spiral walls written as splines** can be refused at some sizes, because the surface would cross itself or a middle node has no safe place. Of three such parts, tried at seven sizes from 4 to 30 mm, one was refused at one size.
- **An edge up to a ten-thousandth of the part beside a sharp line of a spline** counts as running along it, so a sharp edge with less of the face than that on one side is not reported.
- **Spline faces that the kernel's triangulation follows badly** are refused, because the volume measured on it does not settle. That is so for a cone written as a spline, whose volume is 15% short at the start; cones written as cones are meshed. It is also so for a smooth spline face with small raised spots at ordinary and coarse sizes: a block of 300 mm with two spots 3 mm high is refused from 10 to 60 mm and meshed from 2 to 8 mm, one of 60 mm with two spots 5 mm high is refused from 15 to 40 mm and meshed at 60 mm and from 2 to 10 mm.
- **Parts that can not fit the node limit** are refused with it, and with the least number of nodes for the longest elements or what was wrong with the last mesh. With 166,666 nodes at 5 and 10 mm, pipes of 12 x 1, 15 x 1 and 22 x 1 mm work up to a length of 24 m and not at 36 m, 35 x 1 mm up to 18 m and not at 24 m, and 28 x 1.5 mm up to 36 m, the longest one tried. These refusals took 0.5 to 22 seconds in a native build.
- **Thin open sections with a few holes far apart.** Cold-formed lipped channels and hats that mesh in a few seconds without holes can be refused with two to six, although these are meters apart. The section has many small radii, so the short pieces around the holes and at the ends need nearly all nodes. With 166,666 nodes, most of these at 5, 10, 20 and 35 mm:
  - refused at each size tried: lipped channels of 100 x 50 x 1.5 x 6,000 mm with two holes of 14 mm 5.4 m apart (without them it has a mesh at 10 mm after 7 seconds), and of 150 x 60 x 2 x 6,000 mm with six holes,
  - refused at some: a lipped channel of 150 x 60 x 2 x 6,000 mm with three holes (at 20 and 35 mm; at 5 and 10 mm it has elements 1.7 and 5.2 times larger and is 17 and 6% too stiff in twist), one of 200 x 75 x 2.5 x 5,000 mm with four holes of 18 mm (at 10 mm; elsewhere 2.1 to 2.7 times larger), and a hat of 80 x 40 x 2 x 6,000 mm with four holes (at 10 mm; at 20 mm 6.8 times larger),
  - with a mesh at each size tried, but larger elements: lipped channels of 75 x 40 x 2 x 4,300 mm with four holes (1.3 to 12 times), and of 100 x 50 x 2 x 4,000 mm with four holes (1.5 to 20 times, and up to 80% too stiff in twist).

  Which sizes work is chance, and not the same in WebAssembly as in a native build: 150 x 60 x 2 mm with three holes has a mesh at 20 mm there. Refusals took 25 to 57 seconds in a native build and 39 to 104 in WebAssembly in these parts, and up to 142 in others. Shorter and smaller ones have a mesh, such as 75 x 40 x 2 x 3,000 and 60 x 40 x 2 x 2,000 mm, and so do plain channels, Z sections and angles with holes. A higher limit, shorter pieces or leaving the holes out helps.
- **Thin open sections of 8 to 12 m** are refused with 166,666 nodes at some or all sizes, without any hole: a sigma section of 140 x 50 x 2 mm that is 12,000 mm long at 5, 10 and 30 mm and one of 8,000 mm at 20 mm, and at 10 mm a hat of 60 x 100 x 1 and lipped channels of 100 x 50 x 1 and 75 x 35 x 1 mm, all 12,000 mm long. These refusals took 21 to 44 seconds in a native build, and up to 49 in WebAssembly. Others of that length have a mesh, but some with elements up to 70 times larger, or far too stiff in twist (see [Open sections in twist](#open-sections-in-twist)).
- **Many holes or slots close together.** The longer elements need straight pieces between the holes, and nearly all nodes are around these. With 166,666 nodes these were refused at every size tried: a strut of 41 x 21 x 2.5 x 1,500 mm with 14 slots of 14 x 28 mm (eight sizes from 5 to 40 mm), and a strut of 41 x 21 mm that is 2,000 mm long with a slot every 100 mm (5, 10, 20 and 30 mm). One that is 3,000 mm long with a slot every 200 mm is refused at 5, 10 and 20 mm, and at 30 mm in WebAssembly only. Struts of 41 x 21 and 41 x 41 mm that are 1,000 mm long with a slot every 50 mm work at one of the four sizes, with elements 10 to 23 times larger. Hollow sections of 60 x 60 x 3 x 6,000 mm with eight holes are refused at 5 mm and work from 10 to 30. One with twelve holes of 13 mm through two walls was refused at every size before. It now has a mesh at all twelve sizes from 4 to 40 mm, with elements 1.2 to 2 times larger. One of 50 x 50 x 2.5 x 4,500 mm with nine holes is refused at 10 mm in a native build, and has elements 11 times larger in WebAssembly. The refusals took 22 to 62 seconds in a native build, and 52 to 92 in WebAssembly. With 60,000 nodes fewer holes are enough: one in 40 x 40 x 2 x 6,000 mm, four in 80 x 40 x 3 x 6,000 mm, seven in 60 x 40 x 4 x 6,000 mm, nine in 50 x 50 x 2.5 x 4,500 mm, eight slots in a strut of 41 x 41 x 2.5 x 2,000 mm. Those refusals took up to 76 seconds in a native build.
- **Sizes many times the width of a pipe** are refused, also where a smaller size works. A pipe of 57 x 2 x 3,500 mm has a mesh at 500 mm and none at 1,000 mm. That refusal took 15 seconds in a native build and 21 in WebAssembly, where it had taken minutes.
- **Very small inner radii.** Whether a long section with an inner radius of 0.5 mm, or of a quarter of the wall, has a mesh is chance, because one element has to go around each corner. With 166,666 nodes, sections of 40 x 40 x 2, 60 x 30 x 2 and 35 x 35 x 2 mm with an outer radius of 1.25 times the wall, all 12,000 mm long, are refused at some sizes: the first at 3, 5 and 8 mm, the second at 35, the third at 8. At others they have a mesh, with elements 39 to 89 times larger and walls far too stiff where they bend across the bar, by 49 to 232%. One of 60 x 40 x 3 mm with an inner radius of 0.5 mm has a mesh at 6, 15 and 20 mm, with elements 43 to 145 times larger and walls 55% too stiff. The refusals took 10 to 31 seconds in a native build.
- **Sections with several chambers** and rounded inner corners need many nodes, because an element goes around each corner. With 166,666 nodes, 66 sections of two to eight chambers, with walls of 1.5 to 3 mm and 1,000 to 6,000 mm long, were tried at up to five sizes each, most of them at 5 to 25 mm. 32 have a mesh of the size asked for at every size tried. Twelve are refused at some sizes, or have elements 1.25 to 46 times larger. In one of them, 80 x 40 x 2 x 6,000 mm with two chambers, they are up to 697 times larger, and `walls` is up to 3.6. 22 are refused at every size tried:
  - because of the nodes (the least that any size needed): with two by two chambers, 80 x 80 x 2 x 4,000 (221,693) and x 6,000 mm (310,595); with three chambers in a row or two rows of three, 120 x 40 x 2.5 x 6,000 (216,704), 100 x 60 x 2.5 x 2,000 (183,859) and 120 x 60 x 2.5 x 2,600 (186,609); with four in a row or two rows of four, 120 x 40 x 2 x 3,000 (169,345), 160 x 40 x 2.5 x 3,000 (168,679), 80 x 40 x 2 x 1,000 (167,501) and 100 x 50 x 2 x 1,000 (167,553); with five to eight in a row, 100 x 20 x 2 x 1,000 (183,729) and x 6,000 (484,648) with an inner radius of 0.5 mm (with 1 mm the shorter one has a mesh at every size tried), 100 x 25 x 1.5 x 3,200 (238,004), 150 x 30 x 2.5 x 3,000 (206,752), 200 x 40 x 3 x 3,000 (171,200), 150 x 30 x 2 x 2,000 (283,297) and 200 x 25 x 2 x 2,000 (396,811),
  - because an element at an inner corner folds: with two by two chambers 40 x 40 x 1.5 x 2,000, 50 x 50 x 2.5 x 2,000, 60 x 60 x 2 x 2,000 with an outer radius of 1.5 mm, 60 x 60 x 3 x 3,000 and 100 x 100 x 3 x 3,000, and with three in a row 90 x 30 x 2 x 2,000.

  Two chambers in a row can be refused as well if the walls are thin and the inner radius is about as large as the wall. The nodes fit then, but an element folds at an inner corner, and smaller ones there need too many nodes or do not help. With 166,666 nodes 102 x 52 x 1.5 x 1,500 mm is refused at seven sizes from 4 to 25 mm and has a mesh at 40, 115 x 39 x 1.2 x 3,500 mm is refused at five sizes from 6 to 40 mm, and 120 x 40 x 1.2 and 100 x 50 x 1.2 x 2,000 mm at some. At 20 mm the first of these is refused with 220,000 nodes too, and with 260,000 it has a mesh with elements 1.25 times larger.

  Some sections had a mesh of the size asked for before nodes faced each other across the walls, and are refused now, among them 120 x 40 x 1.2 x 2,000 mm at 5, 6 and 25 mm and 100 x 50 x 1.2 x 2,000 mm at 20 mm with two chambers in a row, 92 x 32 x 1.5 x 1,500 mm at 3 and 5 mm and 120 x 40 x 1.5 x 1,500 mm at 5 mm with three, and 154 x 40 x 1.8 x 1,000 mm at 4 mm with four. At other sizes it is the other way round. 102 x 52 x 1.5 x 1,500 mm had one at 8 to 20 mm too, but with 138 to 168 edges left straight at the inner corners.

  The refusals took 14 to 92 seconds in a native build and up to 128 in WebAssembly. 24 of the 74 refused requests for the 66 sections had a mesh before nodes faced each other across the walls, with elements 1.6 to 27 times larger than asked for. Nodes with places of their own are tried at the size asked for only. Sharp inner corners need fewer nodes: all sections with those have a mesh. A higher limit or shorter pieces help.
- **Channels with hollow flanges** are refused for the same reason. One of 200 x 60 x 2 x 6,000 mm needs 167,010 to 171,634 nodes at 5, 10 and 20 mm, and one of 150 x 45 x 1.6 x 4,000 mm 167,191 to 180,394, a little more than the 166,666 of the app. These refusals took 21 to 35 seconds in a native build. Hollow sections with a thin flange that is curved or has a T at its end can be refused too: 50 x 50 x 2 x 6,000 mm with a flange of 1 mm bent to a quarter circle needs 198,708 nodes at 10 mm and 185,412 at 20 mm, and 50 x 50 x 2 x 5,000 mm with a T-shaped one 181,801 at 10 mm. At 20 mm the second one has a mesh, with elements 4.8 times larger. These refusals took 38 to 76 seconds.
- **With 60,000 nodes** long thin sections of ordinary kinds are refused as well, each at the one size tried, after 1 to 22 seconds in a native build where nothing else is said:
  - pipes of 22 x 1, 28 x 1, 35 x 1, 42 x 1.2, 66.7 x 1.2 and 76.1 x 1.5 mm that are 12,000 mm long, 54 x 1.2 x 8,000, and bent ones of 28 x 1 mm and of 22 x 1.5 mm with legs of 2,000 mm at 120 degrees, the last after 31 to 38 seconds,
  - square sections of 15 x 15 x 1.5 (5,000 and 12,000 long), 20 x 20 x 1 x 8,000, 20 x 20 x 1.5 x 12,000, 20 x 20 x 2 x 10,000, 25 x 25 x 1.5 x 12,000, 35 x 35 x 2 x 12,000, 40 x 40 x 2 (6,000 and 12,000), 45 x 45 x 2 x 8,000, 50 x 50 x 1.5 x 6,000, 50 x 50 x 2 x 6,000, 50 x 50 x 3 x 12,000, 70 x 70 x 3 x 12,000 and 120 x 120 x 3 x 6,000,
  - flat ones of 25 x 15 x 1.5 x 6,000, 30 x 20 x 1.5 x 6,000, 60 x 30 x 2 x 12,000, 60 x 40 x 2.5 x 12,000, 60 x 40 x 3 x 12,000, 70 x 50 x 2 x 10,000, 100 x 20 x 1.5 (6,000 and 12,000), 100 x 40 x 2 x 12,000, 120 x 40 x 3 x 12,000, 120 x 60 x 3 x 6,000 and 200 x 100 x 4 x 12,000,
  - a lipped channel of 100 x 50 x 1.5 x 6,000.

  With 20,000 nodes at 20 mm, pipes of 17.2 x 2 x 6,000 and 28 x 1 x 6,000 mm are refused.
- **Tubes with a wall much thinner than the elements** can be refused, because inner and outer surface would cross. Of 92 long or thin parts at 5, 10, 20 and 40 mm with a limit of 166,666 nodes, 367 of 368 meshes worked. Longer elements need a straight piece at least three times as long as wide, so they do not help a short wide tube: with a wall of 0.2 mm and 100 x 200 mm it is refused at 40 and 50 mm, and with 0.5 mm and 200 x 30 mm at 50 and 100 mm. Without a node limit nothing is made longer, so a tube of 22 x 1 x 6,000 mm at 40 mm is refused then.
- **Edges that stay straight at large sizes.** Before edges followed, 39 of the meshes just named had more than five straight ones, among them bars of 2 and 3 mm with up to 982. A tube of 25 x 1.5 x 3,000 mm at 40 mm had 344 of them and 0.58% too much volume, and the hoop stress at a single node was up to 39% off. It has none now, and neither has any other tube tried again, except one with a wall of 0.2 mm. Where such edges are left the result says where. After a thousand elements that can not be kept from folding, with hardly one that could, the mesher stops trying. The same happened with longer elements if all had to be larger as well: a pipe of 42.4 x 2.6 mm with a branch at 45 degrees has 306 straight edges and 0.68% too much volume at 9 mm, and 93 and 0.17% at 20 mm, with elements 4 to 5 times larger, with a limit of 60,000 nodes. At 12 mm it is refused. The hoop stress away from the joint was within 5.9% there.
- **Tapered pipes** get no longer elements along the taper, only in straight pieces, and are made coarser as before. One of 6,000 mm that narrows from 40 to 29 mm, with a wall of 2 mm, has 729 straight edges at 5 mm and a limit of 166,666 nodes. The same goes for curved pipes: one of 22 x 1.5 mm that is 2,000 mm long and turns by a thousandth of a radian took 133 to 173 seconds in a native build and has 153.
- **Very thin walls can still squeeze an element too much.** Only longer elements are refused below a SICN of 0.05. A tube of 100 x 0.2 x 200 mm at 20 mm, too short for them, has 0.050 and 6 straight edges, and had 0.046 before a small change to how nodes are moved. The app refuses such a mesh if it falls below.
- **Long tubes with a hole across them** take long. The kernel divides such a tube into 580,000 needles before the first element is made. A tube of 15 x 1 x 6,000 mm with one hole took 42 seconds and 364 MB in WebAssembly at 5 mm. Before there were longer elements it was refused after 717 seconds.
- **A coarser size can give more elements on a thin wall.** The wall asks for elements three times as long as it is thick, and each triangle asks for that over its own area, but only as far as that length reaches. Large triangles cover the wall without a gap. Between small ones, at a size near what the wall asks for, the elements grow a little. A tube of 33.7 by 2.6 by 6,000 mm has 211,527 nodes at 16.85 mm and 150,260 at 8.4 mm. With three quarters of the reach it had 10% fewer at 16.85 mm in a native build, and 16 straight edges in place of 9. With half of it, it had 22% fewer and 22 straight edges, but a plate 1.5 mm thick had edges longer than its wall allows. So the reach was left as it is.
- **Slots much narrower than the elements** can be refused, because the kernel's triangulation is not closed there or the surface would cross itself. In a block 130 mm wide with a curved slot of 0.25, 0.5, 1 or 2 mm, the sizes from 4 to 10 mm all worked. Of those from 12 to 30 mm, eight of 20 were refused, all with the two narrowest slots. Whether one size works says little about the next.
- **A mesh much coarser than the node limit allows** can come out of the search, if the sizes in between do not work. A pipe tee with a fillet has 21,332 nodes with a limit of 166,666, when asked for 0.012 mm. Asked for 0.9 to 2 mm it is refused, with a limit of 166,666 nodes as without one, because a node there is up to 0.0005 mm off its face.
- **Sizes much too small** are refused without a node limit. Seven parts at sizes of 0.05 to 0.0000001 mm took up to 1.3 seconds and 20 MB in WebAssembly, but one of them, a torus, at 0.05 mm 4.9 seconds and 213 MB, because its area alone does not show it. With one the elements are made larger until the mesh fits. That took 5 to 20 seconds and at most 122 MB for the same parts, and up to 30 seconds and 227 MB for others at a billionth of a millimetre, all on a busy machine. A request for 100 million elements around a circle took up to 19 seconds and 229 MB without a node limit and up to 106 seconds and 121 MB with one. For absurdly small sizes, such as 1e-100 mm, the 64 tries are not enough, and there is an error in place of a mesh.
- **Absurdly small steps and chamfers** can keep the mesher busy without an end: a chamfer of 0.00001 mm and a step of 0.0001 mm did not finish.
- **Some repairs of open parts.** See [Checking and repairing](#checking-and-repairing).

## What went with Gmsh

Gmsh is a development dependency. The tests compare with it through `@openfea/mesh-intake/gmsh`, which nothing in the app may import (`scripts/cloud-retirement-guard.test.mjs` looks at the sources and at the build). These parts had a mesh, an answer or a repair only from Gmsh, and the user is now told that there is none:

| Part | What the app says now |
| --- | --- |
| Bodies that overlap and can not be joined, without a connection or fused | There is no mesh, which two overlap and where, and to join them or remove the overlap. See [What is missing](#what-is-missing) |
| Bodies of different materials that overlap, without a connection | There is no mesh, which they are, and to give them the same material or remove the overlap |
| Bodies that touch only along a line or at a point, when nothing else holds them together and the study has no connection | There is no mesh, which they are and where. A roller or a ball on a plate works with a tie or a contact. Blocks of which only edges or corners meet have to be joined in CAD |
| Bodies with a gap of 4 to 40 millionths of the smaller one, without a connection | There is no mesh, and how far they are apart. Gmsh left them apart, and the run stopped because one was loose |
| Fused bodies that do not touch each other on a wall | There is no mesh. Gmsh refused them too |
| Parts that the mesher refuses, or for which its elements are too flat | There is no mesh, and why. See [What is missing](#what-is-missing) |
| Files that our reader refuses: what it calls damaged, several `DATA` sections, solids built from primitives, edges further from their faces than it allows | Whether the part is a closed solid could not be checked. The upload and a run go on. If OpenCASCADE can not show the part either, the upload ends |
| Gaps that the repair can not close | The gaps could not be closed here |
| A solid of which some faces point inwards and others outwards. Gmsh does not look at that | That, and to export the part again |

### Checking and repairing

`apps/openfea-web/src/workers/stepGeometryAnswer.ts` asks our own reader. What it finds wrong with the part, such as an open side or a solid without volume, is the answer. Where it says that it can not tell, where it breaks down, can not be loaded or takes more than 30 seconds, the part is not checked. Then nothing says that the file is bad: the status is `unchecked`, the message after the upload and the Model panel ask the user to compare the shape with the real part, and a run is not stopped. A file that ours calls damaged is such a case too, because other readers read some files in which a few statements are missing. The messages, the order in which faults are looked for, and the limits for a repair are in `libs/openfea-mesh-intake/src/stepGeometry.ts`.

The code is in `check.rs` (feature `solids`) and `repair.rs` (feature `repair`) in `libs/openfea-cad/src`, and both are in the committed `cad.wasm`.

What the check can answer, and what the app does with it:

| Answer of ours | In the app |
| --- | --- |
| Closed solids | The part is used |
| No solid, loose faces, or a solid without volume | The part is open or invalid |
| A solid whose faces all point inwards (`insideOutSolids`) | The message says so and not that there are gaps. **Close the gaps** turns it round |
| A solid of which only some do (`mixedSolids`) | The part is shown and can not be run. No repair is offered, as nothing tells which faces are right |
| On which side of its faces a solid is can not be told | The part is not checked |
| Faces that the file names but does not hold in full (`unreadFaces`) | The part is open. The message gives their number, and says that the file may be damaged |
| An answer that the reader or the file speaks against, as said below | The part is not checked, and the picture of it is not used |
| A volume that can not be told, bodies without a known place, a part of the file that it does not read, more work than it allows, faces without triangles | The part is not checked |
| A damaged file | The part is not checked |

**Ours answers only where nothing of ours speaks against it** (`stated.rs`). Remus calls a solid closed when its edges are used as often as they should be. It passes over items that it does not know beside a solid without a word, and it puts some things right in its own answer that other readers take as the file says them, such as the order of edges. So three things have to hold, or there is no answer:

1. The reader that the display uses (`read_step`) finds the file closed or not as the check does, with as many faces. It reads the file again and looks whether the triangles close. Of a solid that is inside out it has to find just that: closed, with all it encloses of the wrong sign. Neither the display nor the mesher takes such a solid, so it has to be repaired first.
2. Every item that a shape representation lists is of a known type: a body, a point, a curve, an axis, a placed part, a set of points, curves and axes, or a drawing note. A note, such as a dimension with its text and arrows, says nothing about the shape. An assembly part that holds no body, only a loose sketch or point, does not count against the rest either.
3. Remus noticed nothing about the part but changes within its accuracy. Three things count for open parts too: edges that do not lie on their face and edges that Remus had to put in order, because the triangles of that face are wrong or not those of other readers, and surfaces that it did not read, because they are in none of its numbers.

Until Remus 2026.3.65 our own code also looked whether the edges of a loop follow one another. Remus does that now for every loop that a face of the part uses, and by place and not by vertex: two vertices within 1e-8 mm of each other are one.

Each item is looked at once, however often the file refers to it, so the time grows with the size of the file. A part to be repaired has to meet the second point before the repair starts. A repaired file has to pass the whole check before it is handed over.

This was tried on 595 files damaged on purpose: edges out of order, turned, used twice or missing, bounds and faces missing, doubled or turned, vertices and surfaces moved, and surfaces, curves, points and bodies beside a solid in nine kinds of representation. Before the rule the check called 333 closed, and the reader refused 88 of them. With it 182 are called closed and 56 open, and the reader agrees on each. Our mesher meshes all 182. Another 14 have one face that points inwards, and the check says so. The other 343 get no answer. In 169 files with one of these faults and a missing face too it holds as well: 62 are called open and 107 get no answer. A surface in a representation that is not one of shape, such as construction geometry, is no part of it, for Gmsh neither. In a file without a solid nothing tells that a face lies on another surface than its edges. It is called open, which it is, but its picture can be wrong.

The committed file was compared with Gmsh on 222 files: the parts of this repository, test files of `occt-import-js` and Remus, and parts made with gaps, missing faces and other faults. Status, fault and the numbers of solids, faces and loose faces were the same for 193. An empty file is refused before either is asked. These 18 get no answer from ours:

- eight files that ours calls damaged. Gmsh reads none of them,
- a file with two `DATA` sections, which Gmsh finds closed, and a solid built from primitives, only triangles and only wires, which it can not read,
- one with a spline face whose edge is 0.00006 mm away from it, which is more than Remus allows. Gmsh finds it closed,
- four that ours called closed before the rule, as Gmsh does: two with edges 0.05 and 1.1 mm off their faces, and two with flat faces that have no edges of their own,
- a part with a gap in the border of a face, which Gmsh can not read.

In ten ours differs and gives the answer. In four of them ours says closed and Gmsh does not. The other way round there is one, the solid that is inside out.

- **Closed only with ours:** a half cylinder of splines and a band of a torus, of which Gmsh reads nothing, and two caps of a ball, where Gmsh finds no volume in one and an open face in the other. They have two to four faces, and our mesher meshes all four.
- A solid that is inside out (one file) is called that. Gmsh does not look at the side of a face.
- A solid that is flat (one file) is a solid without volume, where Gmsh finds none.
- A face whose border crosses itself (one file) is one face, as in the file, and not two.
- Two faces that refer to a missing curve (one file) are counted as not complete, and Gmsh counts them as faces. Both call the part open.
- A solid of several pieces that do not touch (two files) counts as one, and not as one for each piece.

Gmsh also counts the seams of round faces as open edges. Ours does not, and for a closed solid the number is only reported.

**Close the gaps** gave a closed solid for 173 of the files and for 117 with Gmsh. Most of the difference are healthy parts that Gmsh refuses, because it can not join their faces or measures them too large afterwards. All 173 files have only exact faces, are read back as closed solids, and open in OpenCASCADE with the same faces. Of the parts with a fault:

- Both close gaps of 0.005 and 0.015 mm in a part of 17.5 mm, where the tolerance is 0.0175 mm, and neither one of 0.019 mm. Both cover 1 to 16 openings and not 17.
- Only ours closes a box without two neighbouring sides, a box with a twisted opening, two open boxes, half a ball without its floor, and a rounded block without one of its round edges or corners.
- A side that was drawn 0.015 mm too high stays there, and the others are made longer. The block has 961.8 mm³ then, as drawn. Gmsh moves corners and gets 960.6.
- Only Gmsh repaired these: a gap of 0.1 mm beside a round face, a solid with a copy of one of its faces beside it, the files above with two `DATA` sections and with the spline edge, and one with edges about 1 mm off a face.

**Some repairs are a guess**, and ours says so (`doubts`): more than one new face, a new curved face, open faces in separate pieces, more than one solid, faces that were not complete in the file, a solid that was inside out, faces that lay the other way round than their neighbours, and bodies without a known place. That was so for 11 of the 173. The part is used all the same. The Model panel says in words what was guessed and asks the user to compare the part with the real one (`repairDoubts.ts`), and the message after the repair says to look at it. A cover over a missing round corner makes the part 0.7% larger from corner to corner, for example.

The volumes in the report of a repair are an approximation: they come from triangles and are up to about 1% low on round parts. They only serve to compare the part before with the part after, and the app shows them nowhere.

In Node a check took 7 ms at the median and at most 5.4 seconds, for 18,000 triangles as faces, against 1.3 and 28 seconds with Gmsh, which has to start each time. About half of that is the second reading. A repair took 17 ms and at most 11.2 seconds, against 1 second and 173.

**Size.** Remus is compiled for a small file and not for speed (`opt-level = "z"`), and our mesher for speed. That was necessary while Gmsh took most of the limit for offline use. 100 meshes of 33 parts are the same byte for byte either way, and take 3 to 5% longer. Reading a part takes about twice as long, at most 0.6 seconds for those parts.

**One crate of Remus is compiled for speed.** An assembly of 18 bodies with spline faces (`as1-tu-203` of the CAx test files), meshed apart at 20 mm, spends three quarters of its time in `remus-math`, where points on splines and their derivatives are computed. The meshes are the same byte for byte with each of these:

| Compiled for speed | Bytes compressed | Free offline | Assembly, s | Box with bore, 3 mm, s | L bracket with gusset, 5 mm, s |
| --- | --- | --- | --- | --- | --- |
| Nothing of Remus (`"z"`) | 1,820,079 | 45,950 | 22.9 | 0.18 | 0.11 |
| **`remus-math` at `"s"`** | 1,836,952 | 29,077 | 11.3 | 0.18 | 0.11 |
| `remus-math` at 2 | 1,847,177 | 18,852 | 10.3 | 0.18 | 0.11 |
| `remus-math` at 3 | 1,853,587 | 12,442 | 11.0 | 0.18 | 0.11 |
| All of Remus at 3 | 2,169,297 | does not fit | 10.4 | 0.18 | 0.11 |

`"s"` is used. The free bytes are those of the limit for offline use, while Gmsh was in the app and without the repair. Now there is room for a faster build of the rest of Remus. Nobody has measured yet what that is worth.

### The bracket sample

Since 2026-12-31 our mesher makes this one too. Its solid comes with the app as a STEP file (`bracketSolid.step`), with the seam between base and upright and with the faces of the display model. The worker knows their names in the order of the file (`BRACKET_FACE_IDS`), so it compares nothing with OpenCASCADE. `sampleFaceAreas.test.ts` checks the name, area and place of all 17.

If the program of the mesher cannot be loaded, the user is told to reload the page, and the next mesh asks for it again. A project can hold a bracket of other dimensions, in a file written by hand. It is refused (`isSampleBracket`), since the mesh of the sample would answer for another part. Where the project says that it is the sample, its shape is corrected when it opens, and that is said.

Before, a test compared its result with `bracket-static.json`, the answer of a retired server on one mesh of 611 nodes with linear elements. That is 18% below the converged displacement, so it says whether the solver still gives the same on that mesh and nothing about a mesher. It is kept for that. The reference for the mesh is now a converged result, from six meshes of each mesher (`testdata/bracket-reference.json`). Aluminium, held at the base, 1,000 N sideways on the top, quadratic elements:

| Size in mm | Around a hole | Ours: nodes | Displacement, mm | Stress at 40 mm, MPa | At 30 mm | Highest | Gmsh: nodes | Displacement | At 40 mm | At 30 mm | Highest |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 7.5 | 16 | 8,103 | 0.07237 | 18.31 | 15.01 | 59.0 | 6,996 | 0.07150 | 18.19 | 15.03 | 52.9 |
| 5 | 16 | 13,150 | 0.07251 | 18.20 | 14.99 | 63.3 | 12,312 | 0.07223 | 18.00 | 15.06 | 65.2 |
| 3.5 | 32 | 43,533 | 0.07287 | 18.26 | 15.03 | 76.9 | 39,407 | 0.07261 | 18.38 | 15.00 | 71.7 |
| 2.5 | 40 | 93,774 | 0.07298 | 18.29 | 15.02 | 76.4 | 80,514 | 0.07286 | 18.29 | 15.01 | 79.9 |
| 1.8 | 56 | 229,392 | 0.07305 | 18.29 | 15.03 | 88.1 | 197,159 | 0.07299 | 18.30 | 15.03 | 91.7 |
| 1.6, Gmsh 1.65 | 64, Gmsh 60 | 320,080 | 0.07307 | 18.29 | 15.03 | 100.5 | 246,287 | 0.07301 | 18.27 | 15.03 | 94.6 |
| **Reference** | | | **0.0731** | **18.29** | **15.03** | none | | **0.0731** | **18.29** | **15.03** | none |

- On the finest meshes the two agree within 0.1% in displacement and in both stresses. The reaction is the applied 1,000 N on every mesh. The test compares the part of the displacement along the load and the reaction with their signs, so a load turned around does not pass.
- **The highest stress is not compared.** It sits at the sharp inside corner on top of the rib, where it grows with every finer mesh and has no end. The stresses compared are on the outer side of the upright, 40 and 30 mm above the ground, away from corners, holes and edges. They settle.
- The displacement is compared within 2%, the tolerance the recorded result had, and both stresses too (`bracketReference.test.ts`). With `BRACKET_LADDER=1` that test solves the twelve meshes again.

**Presets.** The sizes are those of a STEP part, with more elements around the holes:

| Preset | Size in mm | Around a hole | Nodes | Displacement, from the reference | Away from the corner, MPa | Before, with Gmsh: size | Nodes | Displacement | Away from the corner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Coarse | 9.09 | 12 | 5,096 | -1.4% | 30.3 | 12.5 | 3,302 | -5.7% | 27.0 |
| Medium | 6.87 | 24 | 13,235 | -0.8% | 35.9 | 7.5 | 6,996 | -2.2% | 37.4 |
| Fine | 4.76 | 28 | 24,056 | -0.5% | 36.7 | 5 | 14,301 | -1.2% | 40.4 |
| Ultra | 3.39 | 32 | 46,081 | -0.3% | 36.1 | 3.5 | 32,270 | -0.7% | 39.8 |

**The stress away from the corner has not settled**, with either mesher. It is the highest stress outside a band of 2.4 mm around the corner, and an element belongs to the band when one of its corners lies in it. So the value depends on where the edges of the elements fall: 30 to 43.5 MPa over the sizes and numbers around a hole that were tried with ours, 27 to 40.4 with Gmsh. From medium to fine it changes by 2.2% at these presets, which passes the 5% of the mesh check, and by 7.4% with Gmsh. The numbers around a hole were chosen for the stress on the wall of the upright's hole, which comes within 5% of its converged 33.5 MPa from medium on, but other numbers would have failed the check. That it passes here does not prove that this value is right within 5%. A better measure of the region would be the cure.

### Both meshers in the app

Every STEP part went through the app's own path twice, once with each mesher, at the sizes and node limits of the presets. Two load cases of 100 N, in steel:

- **Push:** held at the largest flat face, with a slanted force on the face furthest from it. On a thin part the wall itself carries this load, close to the held face.
- **Bend:** held at one end of the longest side, and pushed at the other end across the thinnest one.

The errors are against a converged value and not against the other mesher. For the 48 parts where the two meshers differed by more than 2% in some value, each made a mesh of 65,000 to 171,000 nodes. The displacements on those agree within 1.4%, mostly within 0.8%. For each part the displacement is the mean movement of the loaded face along the load, which is the work of the load. It comes from below, so the larger of the two is the reference. The stress is the von Mises stress that 98% of the surface stays under, at least a tenth of the diagonal away from the held and the loaded face, and its reference is the mean of the two. The largest stress at a node is not compared, because it grows with every finer mesh at a sharp corner.

Error of the displacement in the push case:

| Part | Coarse: ours | Gmsh | Medium: ours | Gmsh | Nodes: ours | Gmsh | Fine: ours | Gmsh |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BentShellStand | -1.0% | -2.4% | -0.2% | -1.3% | 33,127 | 13,616 | -0.1% | -0.4% |
| BoltedBracket | -1.1% | -3.3% | -0.5% | -1.4% | 6,743 | 4,886 | -0.2% | -0.5% |
| box-with-bore | -0.8% | -1.0% | -0.3% | -0.4% | 15,330 | 7,907 | -0.1% | -0.1% |
| filleted-block | -2.7% | -1.9% | -1.2% | -1.2% | 19,120 | 13,276 | -0.5% | -0.8% |
| l-bracket-gusset | -4.1% | -4.4% | -1.7% | -3.3% | 6,861 | 4,588 | -0.9% | -1.4% |
| LongBar | -8.4% | -10.5% | -5.8% | -4.1% | 7,277 | 6,338 | -3.2% | -5.3% |
| multi-hole-plate | -8.2% | -10.6% | -4.5% | -6.0% | 5,837 | 4,556 | -3.1% | -2.9% |
| seed-holder-tray | -1.8% | -2.2% | -1.4% | -1.0% | 28,190 | 27,365 | -1.0% | -0.7% |
| SmallBoss | -1.6% | -1.9% | -0.6% | -0.8% | 8,592 | 4,800 | -0.3% | -0.4% |
| SplitBorePlate | -4.5% | -6.0% | -2.1% | -2.7% | 6,659 | 4,159 | -1.1% | -1.2% |
| thin-walled-tray | -3.4% | -5.6% | -2.2% | -3.3% | 26,558 | 13,413 | -0.2% | -1.5% |
| ThinClipStand | -1.6% | -2.7% | -0.6% | -1.6% | 26,792 | 13,955 | 0.0% | -0.2% |
| ThinSheetStand | -1.6% | -4.2% | -0.6% | -1.5% | 25,973 | 14,201 | -0.2% | -0.3% |
| beam-cm | -7.7% | -6.2% | -3.2% | -3.5% | 1,253 | 998 | -1.6% | -1.8% |
| beam-inch | -7.7% | -5.7% | -3.8% | -3.6% | 1,253 | 998 | -2.1% | -1.8% |
| beam-m | -5.6% | -6.0% | -3.9% | -3.8% | 1,254 | 998 | -2.1% | -2.3% |
| beam-mm | -5.7% | -6.1% | -3.3% | -3.3% | 1,245 | 1,010 | -2.1% | -1.9% |
| cavity-box | -0.7% | -1.2% | -0.2% | -0.4% | 18,953 | 9,923 | -0.1% | -0.2% |
| cavity-channel | -0.8% | -0.9% | -0.3% | -0.5% | 12,483 | 7,362 | -0.1% | -0.2% |
| chamfer-4 | -1.2% | -1.7% | -0.4% | -0.7% | 21,864 | 10,892 | -0.1% | -0.2% |
| countersunk-plate-inch | -4.8% | -8.1% | -3.0% | -5.4% | 7,152 | 4,775 | -1.8% | -3.6% |
| demo-bracket | -4.5% | -6.2% | -2.1% | -4.9% | 11,982 | 9,135 | -1.2% | -2.0% |
| demo-flange | -3.0% | -3.0% | -1.6% | -2.5% | 10,319 | 8,262 | -0.5% | -1.2% |
| demo-heatsink | -3.3% | -2.0% | -2.2% | -1.0% | 34,029 | 17,847 | -0.5% | 0.0% |
| demo-scissors | -10.0% | -13.2% | -8.9% | -7.6% | 18,565 | 11,092 | -3.0% | -1.4% |
| demo-scissors-1 | -6.7% | -9.1% | -2.5% | -5.4% | 18,072 | 8,609 | -2.2% | +0.1% |
| fillet-face | -22.1% | -21.2% | -11.0% | -8.1% | 18,017 | 10,130 | -7.0% | -7.6% |
| fillet-variable | -0.7% | -0.6% | -0.2% | -0.4% | 16,229 | 8,334 | -0.1% | -0.1% |
| filleted-corner | -1.2% | -1.9% | -0.4% | -1.7% | 14,711 | 8,156 | -0.1% | -0.6% |
| mirrored-clevis | -3.3% | -5.6% | -1.8% | -2.5% | 8,627 | 6,600 | -0.8% | -1.4% |
| perforated-plate | -4.0% | -11.6% | -2.6% | -2.3% | 15,269 | 14,637 | -1.3% | -2.0% |
| plate-hole | -11.7% | -15.5% | -2.8% | -8.8% | 30,875 | 13,655 | -0.8% | +0.6% |
| plate-hole-inch | -10.0% | -4.5% | -2.6% | -7.7% | 30,312 | 13,580 | -0.6% | -1.7% |
| plate-hole-m | -9.4% | -4.6% | -2.6% | -7.2% | 32,304 | 13,630 | -0.6% | -1.9% |
| revolved-dome | -0.3% | -0.5% | -0.1% | -0.2% | 16,186 | 7,447 | -0.1% | -0.1% |
| revolved-sector | -0.4% | -0.7% | -0.2% | -0.2% | 6,673 | 4,173 | -0.1% | -0.1% |
| rounded-block | -2.1% | -1.2% | -0.5% | -0.9% | 23,515 | 11,943 | -0.3% | -0.5% |
| rounded-corner-box | -1.2% | -1.5% | -0.4% | -0.8% | 19,612 | 9,998 | -0.1% | -0.2% |
| sheet-bracket-inch | -1.4% | -2.6% | -0.4% | -2.3% | 33,567 | 14,018 | -0.2% | -1.1% |
| shelled-filleted-box | -2.7% | -6.1% | -1.7% | -4.5% | 33,046 | 16,611 | -0.1% | -2.6% |
| swept-elbow | -0.1% | -0.2% | -0.1% | -0.1% | 12,217 | 11,127 | -0.1% | -0.1% |
| tangent-cylinder | -0.9% | -1.1% | -0.4% | -0.5% | 11,164 | 5,836 | -0.1% | -0.2% |
| tangent-sphere | -8.7% | -12.7% | -4.7% | -5.1% | 15,919 | 8,559 | -1.6% | -1.7% |
| tapped-block | -1.0% | -1.0% | -0.4% | -0.3% | 26,677 | 10,644 | -0.2% | -0.1% |
| thin-fin-block | -0.1% | -8.3% | +0.1% | -2.2% | 42,374 | 12,399 | -0.1% | -0.1% |
| thin-tray | -5.8% | -13.4% | -1.6% | -5.0% | 27,156 | 13,336 | +0.2% | -0.1% |
| tiny-details | -9.7% | -0.2% | -5.2% | -3.2% | 16,318 | 4,623 | -2.9% | -3.3% |
| validation-plate | -7.2% | -5.2% | -4.1% | -9.4% | 8,674 | 3,615 | -2.6% | -5.2% |

- **Displacement.** Ours is at least as close as Gmsh for 37 of the 48 parts at coarse and 38 at medium and at fine. The median error is 3.2, 1.7 and 0.5%, and 4.3, 2.4 and 0.8% with Gmsh.
- **More than 2 points worse than Gmsh** are six of the 144 pairs, where 24 were with the sizes for Gmsh. `plate-hole-inch` and `plate-hole-m` at coarse are the same part as `plate-hole` in other units: Gmsh is 4.5, 4.6 and 15.5% off on the three, ours 10.0, 9.4 and 11.7%, so there Gmsh was lucky twice. On `tiny-details` at coarse Gmsh made 50,775 nodes, more than at medium and fine, and ours 9,624. `fillet-face` at medium is 2.9 points worse, `demo-scissors-1` at fine 2.1 and `beam-inch` at coarse 2.0. The largest displacement at a single node is more than 2 points worse in two cases, by 3.5 on `filleted-block` at coarse and 2.8 on `demo-scissors` at medium.
- **Bending** is never more than 0.6 points worse in displacement. Both are far off only on `swept-elbow`, ours by 16 to 18% and Gmsh by 23 to 31%.
- **Stress in bending** is at most 2.3 points worse, with a median error of 0.8, 0.5 and 0.2% against 0.6, 0.6 and 0.3% with Gmsh. In the push case it is compared only where it is more than a tenth of that in bending. Elsewhere, as on the bars, next to nothing reaches the places where it is read. It is more than 2 points worse in five of these cases, by 3.9 at most: `filleted-corner` at coarse, `l-bracket-gusset`, `demo-bracket` and `tangent-sphere` at medium, and `demo-bracket` at fine.
- **Nodes and time.** Ours has 1.7 times as many nodes as Gmsh in the median at coarse, 1.9 times at medium and 1.5 times at fine. With the sizes for Gmsh it was 1.1, 1.2 and 1.4 times. Meshing and solving six parts of this repository at coarse took 8.1 s in all, against 10.5 s with Gmsh. Five of them at medium took 17.0 s against 14.4 s. The times are of a busy machine in Node. The lowest SICN is higher with ours in 57 of the 67 meshes at medium, with a median of 0.41 against 0.26.

**Why ours needs a smaller size.** It puts a node inside a wall only where that is far enough from both sides, so from a size of about the thickness on there are hardly any, and every tetrahedron reaches from side to side or lies on one. Gmsh puts some there at the same size: at medium, where the size is the thickness, 29% of the corners of `perforated-plate` were inside with Gmsh and 2% with ours. The parts with a wall thinner than a tenth of their diagonal, at all the sizes that were tried, without `swept-elbow`:

| Size over thickness | Meshes | Corners inside, median | Push: median error | A quarter is worse than | Bend: median error | Worst |
| --- | --- | --- | --- | --- | --- | --- |
| up to 0.5 | 36 | 32% | -2.1% | -2.5% | -0.2% | -0.8% |
| to 0.65 | 37 | 22% | -3.4% | -4.7% | -0.3% | -1.9% |
| to 0.8 | 47 | 21% | -4.1% | -5.7% | -0.4% | -1.6% |
| to 0.95 | 55 | 9% | -4.7% | -8.2% | -0.6% | -3.5% |
| to 1.1 | 34 | 3% | -8.2% | -11.4% | -0.7% | -4.4% |
| to 1.5 | 48 | 4% | -10.7% | -12.2% | -1.0% | -5.7% |

One layer of quadratic elements bends nearly as it should. What it can not follow is a load that goes into the wall beside a support. That is where the note about thin walls begins.

`lib/ownMesherAccuracy.test.ts` holds a bar and a plate at coarse and medium to 2 points more than the error of Gmsh. With the sizes for Gmsh all four fail.

Of the 59 bodies of the [Qualification list](#qualification-list), written as STEP files by Remus and meshed at medium and fine:

- **56 are meshed by ours in the app**, and 57 by Gmsh. `ring-torus` is not in these numbers: it has one face, so it can not be held and pushed. Ours meshes it when called directly.
- **Only Gmsh:** `spur-gear`. Ours meshes it, but OpenCASCADE does not show all its faces as they are, so the app can not tell which is which.
- **Only ours:** `embossed-text` at medium, where the worst element of Gmsh is too flat.
- **Neither:** `pipe-tee`. OpenCASCADE shows two of its faces with no area. Ours meshes it, but the app can not tell its faces apart, and Gmsh takes them for damaged.

Of the files in this repository only Gmsh meshes `SlottedBlock`, whose slot is 0.01 mm wide, `OverlappingTBar`, and `RollerOnPlate` while nothing connects its two bodies. `DisjointBars` is meshed by neither as one piece, since its bars are 5 mm apart.

### At a million unknowns

With the limit of 333,333 nodes that studies solved with multigrid have, at sizes that ask for more: 10 to 29 seconds and 93 to 111 MB of WebAssembly memory for a box with a bore, a bracket and a thin tray, with 277,000 to 298,000 nodes. Linear elements may have four times as many before the middle nodes are dropped. The box took 44 seconds and 344 MB then, and the tray 67 seconds and 271 MB, on a busy machine. The app stops the mesher after 180 seconds.
