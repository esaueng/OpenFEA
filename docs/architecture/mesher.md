# Mesher: our own beside Gmsh

Date: 2026-12-27. Status: works on files with one body, not used by the app.

## Decision

OpenFEA is to run without OpenCASCADE and Gmsh ([STEP reader](step-reader.md) has the order of steps). This is the replacement for the mesher in Gmsh.

- **It lives here and not in the geometry kernel.** A kernel makes triangles to look at. What an analysis needs from a mesh is another matter, and the kernel may be replaced. The mesher therefore asks for a part through a few traits (`crates/mesher/src/part.rs`): faces and edges with stable numbers, the nearest point on a face with its normal and curvature, a point between two others along a spline, points on an edge, and a closed triangulation. Only `remus.rs` beside it names Remus. The crate that fills the inside knows no kernel at all.
- **No code of another mesher was read or used.** Every method comes from a published paper named in the module that uses it.
- **A mesh is returned only if it passed every check.** Otherwise there is an error with the reason.

The code was written as a prototype in the Remus repository and moved here with its tests. The move changed no byte of the 144 meshes described below; changes made since then did.

## Method

1. **Look at the part once**, on a triangulation as fine as the part is large: its size, its area, its volume and whether it has a sharp edge inside a face. How many triangles the wanted size needs at least follows from the area, and is checked before the kernel is asked for a finer triangulation. How many tetrahedra it needs at least follows from the volume, and is checked before the surface is made. Sizes above ten times the part are taken as that.
2. **Start** from the kernel's closed triangulation, where neighbouring faces already share their nodes. Working on it, and not in the plane of each face's parameters, means that seams, trimmed faces and the poles of analytic surfaces need no special treatment. A pole or tip of a spline does: the search for the nearest point knows it, but if the kernel triangulates it badly the part is refused.
3. **Element size.** The requested size, made smaller by the curvature of faces and edges (12 elements around a circle), thin walls and narrow strips, down to a fifth of the requested size. Short edges, and bends that would turn by more than 0.8 radians within one element, may go down to a fiftieth. It grows by at most 0.7 per unit of distance (Persson, 2006).
4. **Surface.** Edges of the part are divided first. A corner inside an edge that is one spline keeps a node. Then triangle edges are split, merged, swapped and smoothed until they have the wanted size (Botsch and Kobbelt, 2004), and every new node is put on the exact face. Only the longest side of a triangle is split (Rivara, 1984), and a triangle whose longest side has to wait waits too. The start has triangles as long as the part and as narrow as a bend asks for. Splitting their other sides as well made many times more of them than the finished mesh has.
5. **Inside.** A Delaunay mesh of the surface nodes, in which missing edges and triangles are recovered, then new nodes from the surface inwards (Rebay, 1993), then flips and smoothing for quality. The surface stays exactly as it was.
6. **Ten nodes.** Middle nodes go onto the exact face, to the place between the two corner nodes along the face, so that they can not land on the other side of a slot. For each element a bound on its Jacobian determinant proves that it does not fold (Johnen, Remacle and Geuzaine, 2013). Where it would, the edge stays straight, and the result says which edges and by how much. If such an edge is further off the surface than a tenth of its length, or the curved boundary crosses itself there, the elements around it are made smaller, in up to six rounds.
7. **Node limit.** If the mesh has more nodes than allowed, the elements are first made longer along the straight pieces of the part, up to twelve times, then larger across these pieces, up to 2.5 times, and closer to their ends, and only then larger everywhere (see [Long thin parts](#long-thin-parts)). If the part has no such pieces, all elements are made larger until it fits. The result says what was done and by how much. A size at which no usable mesh comes out does not end this: the elements are made a quarter larger and it goes on. The search ends when the elements can not get any larger, after eight finished meshes, or after 64 that were given up early. It ends sooner after large meshes with larger but not longer elements that lost the shape of the part, because their surface crosses itself or curved edges had to stay too straight: after two with a limit of 166,666 nodes, after three with 100,000. Three unusable meshes with longer elements end the tries with those. If nothing works, the error names the node limit, and either how many nodes the longest elements still need at the size asked for, or what was wrong with the last mesh. A fault at the size asked for is reported as it is, but with a node limit only after longer elements were tried, if the part has straight pieces.

The checks:

- The surface is closed, does not cross itself, lies on the exact faces and faces outwards.
- Every middle node lies on its face, on the side that faces the way of the corner nodes, and near the middle. This looks for the nearest point on the face anew and does not use the way the node was placed.
- No face has a sharp edge inside it. A spline can have one, and the mesh would cut it off. For every line between two pieces of the spline, the control points tell which way the surface leaves the line on both sides, and bound how much that turns along the whole line. So the answer depends neither on the size of the elements nor on places picked along the line, nor on how much the weights of a rational spline differ along it. Knots or control points so close that the piece between them is shorter than a millionth of the part count as one. A turn of less than 0.1 radians (5.7 degrees) counts as smooth. The error names the face and a place.
- No element is inverted, and none is flat (SICN below 0.000001).
- No edge that stayed straight is further off the surface than 0.15 of its length. An arc that turns by 67 degrees is as far off its chord.
- The curved boundary does not cross itself. Triangles without a common corner are all tested. Those with one are tested around the edges that stayed straight, but not right at that corner.
- The volume of the ten-node mesh is within 1% of the exact one.

The exact volume is integrated here, over the exact faces, starting from the kernel's triangulation. It is compared with a finer one, and the part is refused if they differ by more than a quarter of the 1%. Against the integration of Remus, on 76 parts at both sizes, the median difference is 2e-11 and the largest 0.017%, on a cone on a hemisphere where Remus is the one further from the true value. A triangulation that left out a whole face would not be noticed by the volume, but it would not be closed.

Work is limited by counts and not by a clock, so the same file is refused on every machine: 400,000 triangles and 5 million tetrahedra, both compared with the least number needed before the work starts and counted during it, and a number of steps for recovering edges and triangles. The limit for triangles is for the finished surface. While triangles are split, as many as that may be added to those of the start. The surfaces of the 144 meshes need at most 2% of those steps. Surfaces made by hand from long needles can need more, and are refused although they could be filled.

## Accuracy

These are the meshes of the WebAssembly build, for the parts of this repository and the test files of Remus, at sizes 12 and 5 mm. Gmsh stands for what the app does today, with the same size and 12 elements around a circle.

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

The feature `mesher` of `openfea-cad` adds one call, `cad_mesh_step`: a STEP file, a size and options in, the mesh out. It is off, and the committed `cad.wasm` is built without it. With it the file grows from 3.11 MB to 4.10 MB, and from 1.12 MB to 1.47 MB compressed.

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

## Solving

Three parts were meshed by the WebAssembly build and solved through the adapter and the solver the app uses. The node order and the turning of all 5,298 boundary triangles are those of `packages/core`, the reaction is the applied 500 N, and all 29 faces have the numbers the app finds with its own comparison. Largest displacement in mm:

| Part, size in mm | Ours | Gmsh |
| --- | --- | --- |
| Box with bore, 6 | 0.008703 | 0.008692 |
| Bracket with gusset, 5 | 0.0002158 | 0.0002160 |
| Plate with holes, 5 | 0.40678 | 0.40625 |

## Long thin parts

A pipe of 22 x 1 mm that is 12,000 mm long needs more than 800,000 nodes at 5 mm if all elements have equal sides, because they have to be small around it. The app allows 166,666. Larger elements are no way out, because the inner and the outer wall then cross. So where the mesh has too many nodes, or its walls cross, elements are made longer along the straight pieces of the part.

**This is an approximation that was chosen, and not one that the solution asked for:** it takes for granted that stresses change slowly along a straight piece, away from its ends. A load or support in the middle of a pipe, on no edge of its own, does not make the elements shorter there.

- **Where.** A straight piece is a part of the body between two planes in which all faces and edges run along one direction, to a millionth of a radian. It is used from six times its width on, and from three times with short ends (see below). Each leg of a frame or a bent pipe has its own. If the part keeps more than 80% of its area without its straight pieces, nothing is made longer.
- **How.** The straight pieces are taken out, all but 1.05 widths at each end, or one element if that is longer, but at most three widths. What is left, with a flat section where something is missing, is meshed like any other part. The triangles of the section, whose sides are those of the surface mesh there, are then drawn out over the missing length in layers of prisms, and each prism is three tetrahedra. All nodes of a layer are on the exact faces, because every section of a straight piece is the same. The whole mesh goes through the same checks as any other, on the part itself.
- **How much.** The first layer is as high as the sides of the section are long, and each further one 1.3 times higher. The largest height is the smallest with which the mesh has 60% of the nodes allowed, if that is at most four times the mean side, or else 90%. It is at most twelve times the mean side, and never so high that an element has a SICN below 0.08.
- **If that is not enough,** the elements in the middle of the straight pieces may get larger across as well, in at most three steps up to 2.5 times the size elsewhere, and less so towards the ends. Above 1.5 times they may turn by up to 92 degrees around a small radius, where 46 are the rule, and the lowest SICN allowed falls to 0.06. All elements of the part get larger only after that.
- **Short ends.** Where many holes or slots divide a part, the nodes are not in the middle of the straight pieces but at their ends. Then only half a width stays as it is at each end, whatever the size of the elements. That happens after the first step across if the surface of what is left between the longer elements needs more than a fifth of the nodes allowed, else after the last step, or after the first mesh that is not usable. It is so from the start if more than 80% of the area would be left with the usual ends.
- **If that fails too,** the part is refused. Three meshes with longer elements that are not usable end these tries. If the elements had to be larger across or everywhere by then, the search ends with the node limit as the reason, because with equal sides they would have to be larger still. If not, it goes on with equal sides. If the longest elements had too many nodes at the size asked for, the error says how many they need at least. That is the real reason then, and not what was wrong with a mesh of much larger elements.
- **What keeps edges from staying straight.** In a thin curved wall an element folds if the square of its size is much more than the thickness times the radius. With longer elements the size around the pipe stays below 1.2 times that, for any size asked for. No triangle of a section has two sides on a round outline. Next to a section, at an inner corner that one element goes around, up to three elements fold together, and no single inside node can be moved to cure that. There all inside nodes around the curved edge are moved in turn, down to a SICN of 0.1 where it is 0.25 elsewhere. Without that, ordinary thin hollow sections were refused or not depending on the size asked for.
- **What the result says.** `stretching` has the largest length along a piece as a multiple of the size across (`factor`), how much larger than elsewhere the size across was allowed to be (`across`, 1 if not at all), the two ends of each piece with its own factor, the nodes needed without all this if that is known, and the limit. It is `null` if nothing was made longer.

Without a node limit nothing changes, nor where a usable mesh fits the limit, with one exception. The 93 test files at 5, 8 and 12 mm without a limit give the same 216 meshes to the last bit and the same 63 refusals as before there were longer elements. So do they at 5 mm with a limit of 166,666 nodes, where one of them needs larger elements and none gets longer ones. The exception is none of these files. A mesh with equal sides can fit the limit only because no nodes are left to keep its elements from folding. If the part has straight pieces, it is then meshed with longer elements as well, and the mesh with fewer straight edges is kept.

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

In a bent hollow section of 40 x 40 x 3 x 1000 mm with inner radii of 1.5 mm, all three meshes compared had longer elements. Against the one with 99,378 nodes and a factor of 2.7, the one with 44,621 nodes and a factor of 8.2 has the same deflection within 0.01%, and the largest stress along the bar is 0.4% lower, at the held end 3% higher. With short ends, 20,557 nodes, a factor of 8.3 and sides 2.5 times as large across, so that one element turns by 90 degrees around the inner radius, the deflection is 0.04% lower, the largest stress along the bar 0.6% and at the held end 4%. Under pressure inside, where the inner corner is what matters, its largest stress is 2.6% lower and the largest displacement 1.3%.

**Thin hollow sections**, pulled and bent along their whole length, against the exact solution, in percent. After the slash the largest error of the stress along the bar at any node, next to the ends. All have sides 2.5 times as large across, and one element around each inner corner.

| Section in mm, size | Factor | Nodes | Stretching, stress | Bending, stress |
| --- | --- | --- | --- | --- |
| 40 x 40 x 2 x 12000, 12 | 8.3 | 148,603 | -0.01 / 1.0 | -0.04 / 1.3 |
| 50 x 50 x 1.5 x 6000, 10 | 6.1 | 145,867 | 0.00 / 0.8 | -0.01 / 1.0 |
| 20 x 20 x 1.5 x 12000, 40 | 12.0 | 155,626 | -0.01 / 0.9 | -0.08 / 1.7 |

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

**Parts at the limit of the app,** 166,666 nodes, in WebAssembly. Before there were longer elements none of those with a time in the last column had a mesh. The others were not timed then.

| Part in mm | Size | Nodes | Time in s | Time before |
| --- | --- | --- | --- | --- |
| Pipe 22 x 1 x 12000 | 5 | 158,682 | 3 | 33, refused |
| Pipe 22 x 1 x 12000 | 10 | 151,530 | 5 | 40, refused |
| Pipe 28 x 1 x 12000 | 5 | 164,665 | 3 | 36, refused |
| Pipe 28 x 1 x 12000 | 10 | 158,820 | 5 | 31, refused |
| Pipe 35 x 1 x 12000 | 5 | 153,107 | 4 | 31, refused |
| Pipe 35 x 1 x 12000 | 10 | 147,668 | 7 | 35, refused |
| Hollow section 40 x 40 x 3 x 6000 | 5 | 144,164 | 6 | 167, refused |
| Hollow section 40 x 40 x 3 x 6000 | 10 | 149,710 | 6 | 184, refused |
| Hollow section 60 x 40 x 4 x 6000 | 10 | 149,911 | 7 | 162, refused |
| Hollow section 100 x 50 x 2 x 3000 | 10 | 158,413 | 11 | 166, refused |
| Hollow section 20 x 20 x 1.5 x 12000 | 10 | 153,067 | 9 | 209, refused |
| Hollow section 40 x 40 x 3 x 3000, three holes across | 10 | 152,699 | 8 | 128, refused |
| Hollow section 40 x 40 x 2 x 12000 | 8 | 148,124 | 6 | - |
| Hollow section 40 x 40 x 2 x 12000 | 40 | 149,070 | 5 | - |
| Hollow section 50 x 50 x 1.5 x 6000 | 10 | 145,882 | 7 | - |
| Hollow section 50 x 50 x 1.5 x 6000 | 30 | 146,609 | 5 | - |
| Hollow section 40 x 40 x 1.5 x 6000 | 5 | 149,573 | 4 | - |
| Hollow section 100 x 50 x 2 x 6000 | 8 | 155,583 | 6 | - |
| Hollow section 20 x 20 x 1.5 x 12000 | 40 | 155,626 | 5 | - |
| Hollow section 30 x 30 x 1.5 x 6000 | 30 | 146,506 | 4 | - |
| Hollow section 50 x 50 x 3 x 6000, four holes across | 10 | 161,092 | 20 | - |
| Hollow section 60 x 40 x 4 x 6000, seven holes across | 10 | 161,722 | 24 | - |
| The same | 40 | 162,694 | 19 | - |
| Slotted strut 41 x 41 x 2.5 x 2000 | 5 | 148,906 at 19 times the size | 57 | - |
| The same | 8 | 154,409 at 11 times the size | 71 | - |
| The same | 20 | 159,340 at 4 times the size | 46 | - |

The hollow sections have an outer radius of 1.5 times the wall and an inner one of half the wall. The slotted strut is the slowest part found and the only one here whose elements had to be larger everywhere: seven short pieces lie between its slots, and nearly all its nodes are around these.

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

A wider set are 1,019 requests for 187 long parts: pipes, bars, angles, channels, beams, hollow sections and frames, with bends, tees, flanges, holes, slots, ribs and tapers, up to 12,000 mm long, at 3 to 40 mm, in a native build. A separate program checked every mesh, and none was invalid. With 166,666 nodes 888 of 892 have a mesh, in at most 53 seconds. The four refused are one section, of 40 x 40 x 2 x 12,000 mm with an outer radius of 1.25 times the wall. With 60,000 nodes 114 of 127 have one; [What is missing](#what-is-missing) names the refused ones. Of the 860 meshes with longer elements, 852 have no straight edge, the others have 1 to 5, and 20 have larger elements everywhere as well. The largest error in volume is 0.09%. The lowest SICN measured on the corners is 0.060.

**Time.** In WebAssembly, on a machine with other work, a pipe of 6,000 or 12,000 mm at 5 or 10 mm took 3 to 10 seconds, and the hollow sections above without holes at most 11 seconds and 120 MB. Those with holes took 9 to 24 seconds, and the slotted strut 46 to 71 seconds. The slowest of 33 meshes of long parts took 49 seconds, for a tube of 12 x 1 x 3,000 mm at 20 mm, where a mesh with equal sides is made first. It took 45 seconds before, with 430 straight edges where there are none now. Three of the 33 were refused, after 1 to 7 seconds, and before after 4 to 18. A ladder of two rods of 20 mm that are 3,000 mm long with six rungs, at 10 mm and with a limit of 60,000 nodes, took 22 seconds and 184 MB, against 25 seconds and 121 MB before. In an ordinary native build the tapered and slightly curved pipes under [What is missing](#what-is-missing) take the longest, up to 68 and 173 seconds. They get the same meshes as before, in the same time.

## What is missing

- **Files with several bodies.** Touching bodies have to share the nodes where they touch.
- **Finer elements at chosen places**, and the presets of the app.
- **Three test files are refused** although they hold a solid: `openzcad_e_nurbs_fillet_plate`, whose edges are 0.9 mm off a face, `shapr_untrimmed_nurbs_domain`, whose surface crosses itself, and `mambo_b1_untrimmed_nurbs`, which the STEP reader refuses because an edge starts 0.00006 mm beside its curve.
- **A solid in separate pieces** is refused, because a support on one does not hold the other. With `separate_lumps` it is meshed.
- **Edges that stay straight.** In the seed holder tray, whose pocket walls touch at an angle of zero, 236 at 12 mm, 228 at 5 mm and 315 at 2 mm with the node limit. In WebAssembly, three other files have 2 each, at 12 or 5 mm. An ordinary native build has them in other places: the filleted block has none in WebAssembly and 6 there, at 12 mm.
- **Splines with a sharp edge inside a face** are refused. The mesh would have to keep that edge like one between two faces.
- **Bends of a very small radius inside a spline** are cut off without a word, unless they are so short that they count as a sharp edge. In a block of 60 mm whose top bends by 46 degrees within 0.0003 to 0.01 mm, meshes of 5 and 12 mm were up to 0.3 to 0.4 and 0.6 to 0.7 mm off the bend. A bend that turns by less than 0.8 radians within one element asks for no elements below a fifth of the size.
- **Thin spiral walls written as splines** can be refused at some sizes, because the surface would cross itself or a middle node has no safe place. Of three such parts, tried at seven sizes from 4 to 30 mm, one was refused at one size.
- **An edge up to a ten-thousandth of the part beside a sharp line of a spline** counts as running along it, so a sharp edge with less of the face than that on one side is not reported.
- **Spline faces that the kernel's triangulation follows badly** are refused, because the volume measured on it does not settle. That is so for a cone written as a spline, whose volume is 15% short at the start; cones written as cones are meshed. It is also so for a smooth spline face with small raised spots at ordinary and coarse sizes: a block of 300 mm with two spots 3 mm high is refused from 10 to 60 mm and meshed from 2 to 8 mm, one of 60 mm with two spots 5 mm high is refused from 15 to 40 mm and meshed at 60 mm and from 2 to 10 mm.
- **Parts that can not fit the node limit** are refused with it, and with the least number of nodes for the longest elements or what was wrong with the last mesh. With 166,666 nodes at 5 and 10 mm, pipes of 12 x 1, 15 x 1 and 22 x 1 mm work up to a length of 24 m and not at 36 m, 35 x 1 mm up to 18 m and not at 24 m, and 28 x 1.5 mm up to 36 m, the longest one tried. These refusals took 0.5 to 22 seconds in a native build. A section of 40 x 40 x 2 x 12,000 mm with an outer radius of 1.25 times the wall and an inner one of a quarter of it needs at least 251,000 nodes at the sizes asked for, and is refused at 5, 8, 10 and 20 mm after 18 to 34 seconds. At 3 and 6 mm, and in WebAssembly at 8 and 10 mm, it has a mesh with elements 78 to 260 times larger, one around each inner corner. Which of the two happens is chance. With 60,000 nodes these were refused, after 1 to 25 seconds: pipes 12,000 mm long of 22 x 1, 28 x 1, 35 x 1, 42 x 1.2 and 76.1 x 1.5 mm, a bent pipe of 28 x 1 mm, and hollow sections of 20 x 20 x 1.5 x 12,000, 30 x 20 x 1.5 x 6,000, 50 x 50 x 1.5 x 6,000 and 50 x 50 x 3 x 12,000 mm. The section of 60 x 40 x 4 x 6,000 mm with seven holes took 38 seconds until then, 55 in WebAssembly, and the slotted strut 33 and 49. With 20,000 nodes at 20 mm, pipes of 12 x 1 x 4,000, 17.2 x 2 x 6,000 and 28 x 1 x 6,000 mm are refused, and so are some parts with bends, ribs or a flange.
- **Tubes with a wall much thinner than the elements** can be refused, because inner and outer surface would cross. Of 92 long or thin parts at 5, 10, 20 and 40 mm with a limit of 166,666 nodes, 367 of 368 meshes worked. Longer elements need a straight piece at least three times as long as wide, so they do not help a short wide tube: with a wall of 0.2 mm and 100 x 200 mm it is refused at 40 and 50 mm, and with 0.5 mm and 200 x 30 mm at 50 and 100 mm. Without a node limit nothing is made longer, so a tube of 22 x 1 x 6,000 mm at 40 mm is refused then.
- **Edges that stay straight at large sizes.** Where a mesh with equal sides fits the limit with nodes to spare and passes the checks it is kept, however many of its edges are straight. In the meshes just named, 39 have more than five of them, among them bars of 2 and 3 mm with up to 982. A tube of 25 x 1.5 x 3,000 mm at 40 mm has 344 of them and 0.58% too much volume. Its deflection is 0.5% low, but the hoop stress at a single node is up to 39% off and the shear stress up to 13%. The result says where they are. At 20 mm it has none, because it then needs longer elements. After a thousand elements that can not be kept from folding, with hardly one that could, the mesher stops trying.
- **Tapered pipes** get no longer elements along the taper, only in straight pieces, and are made coarser as before. One of 6,000 mm that narrows from 40 to 29 mm, with a wall of 2 mm, has 729 straight edges at 5 mm and a limit of 166,666 nodes. The same goes for curved pipes: one of 22 x 1.5 mm that is 2,000 mm long and turns by a thousandth of a radian took 133 to 173 seconds in a native build and has 153.
- **Shape of the longer elements, to be settled before the app uses this mesher.** The app refuses a mesh whose lowest SICN is below 0.05 and warns below 0.2. It measures the ten-node elements as they are curved. The limits here, 0.08 and 0.06 in the layers, are for the corners alone, and the value of a curved element is lower. Measured on the curved elements, 537 of the 860 meshes with longer elements named above are below 0.05, and so are 65 of the 142 with equal sides. The lowest are 0.013 and 0.012. The low ones are mostly where one or two elements go around a small radius. No element folds, and the stresses above were computed with such meshes. But the check of the app would refuse them, or straighten edges. Measured on the corners, no mesh was below 0.06. That is what was measured, and not proven for every part.
- **Long tubes with a hole across them** take long. The kernel divides such a tube into 580,000 needles before the first element is made. A tube of 15 x 1 x 6,000 mm with one hole took 42 seconds and 364 MB in WebAssembly at 5 mm. Before there were longer elements it was refused after 717 seconds.
- **A coarser size can give more elements on a thin wall.** The wall asks for elements three times as long as it is thick, and each triangle asks for that over its own area, but only as far as that length reaches. Large triangles cover the wall without a gap. Between small ones, at a size near what the wall asks for, the elements grow a little. A tube of 33.7 by 2.6 by 6,000 mm has 211,527 nodes at 16.85 mm and 150,260 at 8.4 mm. With three quarters of the reach it had 10% fewer at 16.85 mm in a native build, and 16 straight edges in place of 9. With half of it, it had 22% fewer and 22 straight edges, but a plate 1.5 mm thick had edges longer than its wall allows. So the reach was left as it is.
- **Slots much narrower than the elements** can be refused, because the kernel's triangulation is not closed there or the surface would cross itself. In a block 130 mm wide with a curved slot of 0.25, 0.5, 1 or 2 mm, the sizes from 4 to 10 mm all worked. Of those from 12 to 30 mm, eight of 20 were refused, all with the two narrowest slots. Whether one size works says little about the next.
- **A mesh much coarser than the node limit allows** can come out of the search, if the sizes in between do not work. A pipe tee with a fillet has 21,332 nodes with a limit of 166,666, when asked for 0.012 mm. Asked for 0.9 to 2 mm it is refused, with a limit of 166,666 nodes as without one, because a node there is up to 0.0005 mm off its face.
- **Sizes much too small** are refused without a node limit. Seven parts at sizes of 0.05 to 0.0000001 mm took up to 1.3 seconds and 20 MB in WebAssembly, but one of them, a torus, at 0.05 mm 4.9 seconds and 213 MB, because its area alone does not show it. With one the elements are made larger until the mesh fits. That took 5 to 20 seconds and at most 122 MB for the same parts, and up to 30 seconds and 227 MB for others at a billionth of a millimetre, all on a busy machine. A request for 100 million elements around a circle took up to 19 seconds and 229 MB without a node limit and up to 106 seconds and 121 MB with one. For absurdly small sizes, such as 1e-100 mm, the 64 tries are not enough, and there is an error in place of a mesh.
- **Checking and repairing** open or invalid solids, which Gmsh does today with the OpenCASCADE inside it.
