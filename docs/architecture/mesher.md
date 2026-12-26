# Mesher: our own beside Gmsh

Date: 2026-12-26. Status: works on files with one body, not used by the app.

## Decision

OpenFEA is to run without OpenCASCADE and Gmsh ([STEP reader](step-reader.md) has the order of steps). This is the replacement for the mesher in Gmsh.

- **It lives here and not in the geometry kernel.** A kernel makes triangles to look at. What an analysis needs from a mesh is another matter, and the kernel may be replaced. The mesher therefore asks for a part through a few traits (`crates/mesher/src/part.rs`): faces and edges with stable numbers, the nearest point on a face with its normal and curvature, a point between two others along a spline, points on an edge, and a closed triangulation. Only `remus.rs` beside it names Remus. The crate that fills the inside knows no kernel at all.
- **No code of another mesher was read or used.** Every method comes from a published paper named in the module that uses it.
- **A mesh is returned only if it passed every check.** Otherwise there is an error with the reason.

The code was written as a prototype in the Remus repository and moved here with its tests. The move changed no byte of the 144 meshes described below; changes made since then did.

## Method

1. **Look at the part once**, on a triangulation as fine as the part is large: its size, its area, its volume and whether it has a sharp edge inside a face. The number of triangles that the wanted size needs is estimated from the area before the kernel is asked for a finer triangulation. Sizes above ten times the part are taken as that.
2. **Start** from the kernel's closed triangulation, where neighbouring faces already share their nodes. Working on it, and not in the plane of each face's parameters, means that seams, trimmed faces and the poles of analytic surfaces need no special treatment. A pole or tip of a spline does: the search for the nearest point knows it, but if the kernel triangulates it badly the part is refused.
3. **Element size.** The requested size, made smaller by the curvature of faces and edges (12 elements around a circle), thin walls and narrow strips, down to a fifth of the requested size. Short edges, and bends that would turn by more than 0.8 radians within one element, may go down to a fiftieth. It grows by at most 0.7 per unit of distance (Persson, 2006).
4. **Surface.** Edges of the part are divided first. A corner inside an edge that is one spline keeps a node. Then triangle edges are split, merged, swapped and smoothed until they have the wanted size (Botsch and Kobbelt, 2004), and every new node is put on the exact face.
5. **Inside.** A Delaunay mesh of the surface nodes, in which missing edges and triangles are recovered, then new nodes from the surface inwards (Rebay, 1993), then flips and smoothing for quality. The surface stays exactly as it was.
6. **Ten nodes.** Middle nodes go onto the exact face, to the place between the two corner nodes along the face, so that they can not land on the other side of a slot. For each element a bound on its Jacobian determinant proves that it does not fold (Johnen, Remacle and Geuzaine, 2013). Where it would, the edge stays straight, and the result says which edges and by how much. If such an edge is further off the surface than a tenth of its length, or the curved boundary crosses itself there, the elements around it are made smaller, in up to six rounds.
7. **Node limit.** If the mesh has more nodes than allowed, all elements are made larger until it fits, and the result says by how much.

The checks:

- The surface is closed, does not cross itself, lies on the exact faces and faces outwards.
- Every middle node lies on its face, on the side that faces the way of the corner nodes, and near the middle. This looks for the nearest point on the face anew and does not use the way the node was placed.
- No face has a sharp edge inside it. A spline can have one, and the mesh would cut it off. For every line between two pieces of the spline, the control points tell which way the surface leaves the line on both sides, and bound how much that turns along the whole line. So the answer depends neither on the size of the elements nor on places picked along the line. Knots or control points so close that the piece between them is shorter than a millionth of the part count as one. A turn of less than 0.1 radians (5.7 degrees) counts as smooth. The error names the face and a place.
- No element is inverted, and none is flat (SICN below 0.000001).
- No edge that stayed straight is further off the surface than 0.15 of its length. An arc that turns by 67 degrees is as far off its chord.
- The curved boundary does not cross itself. Triangles without a common corner are all tested. Those with one are tested around the edges that stayed straight, but not right at that corner.
- The volume of the ten-node mesh is within 1% of the exact one.

The exact volume is integrated here, over the exact faces, starting from the kernel's triangulation. It is compared with a finer one, and the part is refused if they differ by more than a quarter of the 1%. Against the integration of Remus, on 76 parts at both sizes, the median difference is 2e-11 and the largest 0.017%, on a cone on a hemisphere where Remus is the one further from the true value. A triangulation that left out a whole face would not be noticed by the volume, but it would not be closed.

Work is limited by counts and not by a clock, so the same file is refused on every machine: 400,000 triangles, estimated before the work starts, and a number of steps for recovering edges and triangles. The surfaces of the 144 meshes need at most 2% of those steps. Surfaces made by hand from long needles can need more, and are refused although they could be filled.

## Accuracy

These are the meshes of the WebAssembly build, for the parts of this repository and the test files of Remus, at sizes 12 and 5 mm. Gmsh stands for what the app does today, with the same size and 12 elements around a circle.

The solutions were computed on meshes of a native build that gives the same bytes. It needs the target `x86_64-unknown-linux-musl`, whose sine and cosine are those of WebAssembly, and the functions `hypot`, `cbrt`, `exp`, `log` and `pow` of Rust's own `libm` in place of those of musl. The nodes and elements of all 144 meshes are then the same. In two of them the face numbers differ, because the call for the browser gives both halves of a ball one number, as the STEP reader does.

- **Validity.** All 144 meshes of 72 files are valid, checked by a separate program. Thirteen files hold a part that another one holds too, so these are 59 parts. The volume is at most 0.47% off, on a small cone on a hemisphere, and 0.24% on the others.
- **Number of elements.** 1.23 times that of Gmsh in the median of 27 parts at both sizes. At 12 mm it is 4.0 times on a thin sheet and 3.6 times on a thin shell, where the energy of Gmsh's coarser meshes is 18% and 34% off, against 4% and 8%. On a hemisphere with a cone it is 6.7 times at 12 mm (253 against 38) and 34 times at 5 mm (376 against 11).
- **Worst element.** Better than Gmsh's in 49 of 54 meshes (SICN, median 0.46 over all 144). The lowest value, 0.005, is at a slot 0.01 mm wide. Gmsh leaves out three of the eleven faces of that block. The lowest one elsewhere is 0.25.
- **Error of the solution**, as a multiple of Gmsh's at the same number of nodes, averaged over three to five sizes:

| Case | Error in | Ratio |
| --- | --- | --- |
| Block with slot, bent and opened | energy | 1.13, 0.81 |
| Long bar | energy | 1.59 |
| Thin sheet | energy | 0.78 |
| Thin shell | energy | 1.00 |
| Bracket with gusset | energy | 0.93 |
| Filleted block, clamped and pulled | energy | 0.93, 0.55 (one size only) |
| Tray, and its ridge | energy | 0.87, 0.81 |
| Strip with hole | energy | 0.84 |
| Plate with hole | hoop stress, mean and largest | 1.00, 0.92 |
| Thick tube under pressure | hoop stress, mean | 0.68 |

It is about as accurate as Gmsh. The bar is worse, though its ratio is rough, because the error of Gmsh does not fall steadily there. The meshes are coarser than those of the prototype before its defaults were changed, which had the better ratios on plates with a hole.

Rounding decides ties between equal choices, so a build with another sine makes other meshes. Eight variants whose coordinates differ in the last digit, on 13 sensitive parts, have at most 1.21 times as many elements as each other on 10 of them. On three with fewer than 460 elements it is up to 1.31, 1.65 and 1.71 times, because a few elements that would fold there lead to finer ones around them in some variants and not in others. All of them passed the checks above.

## In the browser

The feature `mesher` of `openfea-cad` adds one call, `cad_mesh_step`: a STEP file, a size and options in, the mesh out. It is off, and the committed `cad.wasm` is built without it. With it the file grows from 3.11 MB to 3.84 MB, and from 1.12 MB to 1.38 MB compressed.

Times of one mesh in a worker of headless Chromium, in seconds, as processor time of the worker. The median of three runs, but one run for the three parts at the end, which had to be made coarser to fit the node limit of 166,666. They were measured before the checks for sharp edges and crossings were extended. Compared directly, one after the other on the same machine, these meshes are the same since, and so are the times within what they vary from run to run, except for the tray, which takes 10 to 18% longer.

| Part, size in mm | Ours: time | nodes | Gmsh: time | nodes |
| --- | --- | --- | --- | --- |
| Seed holder tray, 12 | 2.9 | 25,046 | 3.8 | 23,938 |
| Seed holder tray, 5 | 3.7 | 47,957 | 6.0 | 49,773 |
| Bracket with gusset, 12 | 0.09 | 1,443 | 0.59 | 1,758 |
| Bracket with gusset, 5 | 0.26 | 13,071 | 0.94 | 10,114 |
| Plate with holes, 12 | 0.19 | 3,611 | 0.95 | 4,086 |
| Plate with holes, 5 | 0.22 | 6,907 | 0.88 | 6,204 |
| Block with slot, 12 | 0.34 | 5,252 | 4.7 | 2,481 |
| Block with slot, 5 | 0.31 | 8,909 | 12.2 | 3,937 |
| Seed holder tray, 2 | 8.9 | 141,907 | 21.5 | 136,986 |
| Block with slot, 1 | 4.4 | 136,699 | 32.8 | 55,037 |
| Scale platform, 3 | 5.6 | 134,499 | 4.4 | 91,445 |

Gmsh tries the block with the slot again and again until a mesh is good enough. It uses threads of its own beside the worker, which are not in the table. Its times do not include finding the face of each triangle, which the app does afterwards and our mesher does not need.

The WebAssembly memory grew to at most 69 MB with ours. Each Gmsh module starts with 64 MB, and the app makes a new one for each try, up to ten for the block. The process of the page reached 224 MB with ours and 746 MB with Gmsh.

An ordinary native build has another sine and cosine, whose last digit differs, and makes other meshes. The tests of the crates run on such a build. Differences between browsers are not expected, because WebAssembly brings its own functions, but only Chromium was tried.

## Solving

Three parts were meshed by the WebAssembly build and solved through the adapter and the solver the app uses. The node order and the turning of all 5,408 boundary triangles are those of `packages/core`, the reaction is the applied 500 N, and all 29 faces have the numbers the app finds with its own comparison. Largest displacement in mm:

| Part, size in mm | Ours | Gmsh |
| --- | --- | --- |
| Box with bore, 6 | 0.008713 | 0.008692 |
| Bracket with gusset, 5 | 0.0002168 | 0.0002160 |
| Plate with holes, 5 | 0.40680 | 0.40625 |

## What is missing

- **Files with several bodies.** Touching bodies have to share the nodes where they touch.
- **Finer elements at chosen places**, and the presets of the app.
- **Three test files are refused** although they hold a solid: `openzcad_e_nurbs_fillet_plate`, whose edges are 0.9 mm off a face, `shapr_untrimmed_nurbs_domain`, whose surface crosses itself, and `mambo_b1_untrimmed_nurbs`, which the STEP reader refuses because an edge starts 0.00006 mm beside its curve.
- **A solid in separate pieces** is refused, because a support on one does not hold the other. With `separate_lumps` it is meshed.
- **Edges that stay straight.** In the seed holder tray, whose pocket walls touch at an angle of zero, 242 at 12 mm, 226 at 5 mm and 301 at 2 mm with the node limit. In all other files 22 together, at 12 and 5 mm.
- **Splines with a sharp edge inside a face** are refused. The mesh would have to keep that edge like one between two faces.
- **Bends of a very small radius inside a spline** are cut off without a word, unless they are so short that they count as a sharp edge. In a block of 60 mm whose top bends by 46 degrees within 0.0003 to 0.01 mm, meshes of 5 and 12 mm were up to 0.3 to 0.4 and 0.6 to 0.7 mm off the bend. A bend that turns by less than 0.8 radians within one element asks for no elements below a fifth of the size.
- **Thin spiral walls written as splines** can be refused at some sizes, because the surface would cross itself or a middle node has no safe place. Of two such parts, tried at seven sizes from 4 to 30 mm, one was refused at three sizes and one at four.
- **An edge up to a ten-thousandth of the part beside a sharp line of a spline** counts as running along it, so a sharp edge with less of the face than that on one side is not reported.
- **A cone written as a spline** is refused, because the volume measured on the kernel's triangulation does not settle; it is 15% short at the start. Cones written as cones are meshed.
- **Slots much narrower than the elements** can be refused, because the kernel's triangulation is not closed there or the surface would cross itself. In a block 130 mm wide with a curved slot of 0.25, 0.5, 1 or 2 mm, the sizes from 4 to 12 mm all worked. Of those from 15 to 30 mm, six of 16 were refused.
- **Bars more than about 1,000 times as long as they are wide** can be refused with the wrong reason, that they need too many triangles. The surface of a bar of 5 by 5 by 6000 mm is meshed at 5.5 mm with 9,418 triangles and refused at 5 mm. That of a bar of 1,500 mm is meshed at all five sizes tried from 3 to 6 mm.
- **Sizes much too small** are refused at once without a node limit. With one the elements are made larger until the mesh fits, which takes 4 to 19 seconds and at most 90 MB in WebAssembly, on a busy machine, for a tray, a ball, a torus and a pipe tee at sizes of 0.05 to 0.00001 mm. A request for 100 million elements around a circle takes 14 seconds without a node limit and 32 with one.
- **Checking and repairing** open or invalid solids, which Gmsh does today with the OpenCASCADE inside it.
