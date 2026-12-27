# Mesher: our own beside Gmsh

Date: 2026-12-26. Status: works on files with one body, not used by the app.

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
7. **Node limit.** If the mesh has more nodes than allowed, the elements are first made longer along the straight pieces of the part, up to four times (see [Long thin parts](#long-thin-parts)). If it still has too many, or no such pieces, all elements are made larger until it fits. The result says what was done and by how much. A size at which no usable mesh comes out does not end this: the elements are made a quarter larger and it goes on. The search ends when the elements can not get any larger, after eight finished meshes, or after 64 that were given up early. It ends sooner after large meshes with larger but not longer elements that lost the shape of the part, because their surface crosses itself or curved edges had to stay too straight: after two with a limit of 166,666 nodes, after three with 100,000. If nothing works, the error names the node limit, and what was wrong with the last mesh. A fault at the size asked for is reported as it is. The exception is walls that cross in a part with straight pieces: there half the size is tried, and then a quarter.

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

The feature `mesher` of `openfea-cad` adds one call, `cad_mesh_step`: a STEP file, a size and options in, the mesh out. It is off, and the committed `cad.wasm` is built without it. With it the file grows from 3.11 MB to 3.97 MB, and from 1.12 MB to 1.42 MB compressed.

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

A tube of 15 x 1 mm that is 6,000 mm long needs more than 500,000 nodes at 5 mm if all elements have equal sides, because they have to be small around it. The app allows 166,666. Larger elements are no way out, because the inner and the outer wall then cross. So where the mesh has too many nodes, elements are made longer along the straight pieces of the part.

**This is an approximation that was chosen, and not one that the solution asked for:** it takes for granted that stresses change slowly along a straight piece, away from its ends. A load or support in the middle of a pipe, on no edge of its own, does not make the elements shorter there.

- **Where.** A straight piece is a part of the body between two planes in which all faces and edges run along one direction. It is used from six times its width on. Each leg of a frame or a bent pipe has its own.
- **How much.** At most four times as long as across. The first width from an end, a hole, a bend or a flange stays as it is, or the first element if that is longer, but at most three widths. From there the factor grows by one per width. If it is known how many nodes the mesh would need, the factor is only as large as that asks for.
- **How.** The straight pieces are drawn together, the shorter part is meshed like any other, and the mesh is pulled back to the full length. That is a mesh for a metric stretched one way (Borouchaki, George, Hecht, Laug and Saltel, 1997), and all exact tests, sizes and measures of shape stay as they are. Everything is then checked at the full length, with the same limits.
- **What the result says.** `stretching` has the largest factor, the two ends of each piece with its own factor, the nodes needed without it if that is known, and the limit. It is `null` if nothing was stretched. `coarsening.factor` can now be below one: 0.5 or 0.25 where the walls crossed at the size asked for and smaller elements were tried.

Without a node limit, and where a usable mesh fits the limit, nothing changes. The 93 test files at 5, 8 and 12 mm without a limit give the same 216 meshes to the last bit and the same 63 refusals as before. So do they at 5 mm with a limit of 166,666 nodes, where one of them needs larger elements and none gets longer ones.

**Accuracy**, against beam theory with shear and Lamé's formulas, in percent. The pipes are held at one end, with an end load, a pull and a twist at the other, or free with a pressure of 10 MPa inside. Stresses are the root mean square of the error away from the ends, for the bending and twisting stress as a part of the largest one.

| Tube, size in mm | Factor | Nodes | Deflection | Bending stress | Extension | Twist | Shear stress | Widening | Hoop stress |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 8 x 1 x 400, 5 | 1 | 37,612 | -0.11 | 0.38 | 0.01 | -0.02 | 0.88 | -0.11 | 1.26 |
| 8 x 1 x 400, 5 | 2 | 20,001 | -0.12 | 0.37 | 0.01 | -0.05 | 0.88 | -0.11 | 1.28 |
| 8 x 1 x 400, 5 | 4 | 11,881 | -0.16 | 0.38 | 0.01 | -0.19 | 0.92 | -0.10 | 1.23 |
| 8 x 1 x 400, 5 | 6 | 9,643 | -0.22 | 0.39 | 0.01 | -0.39 | 0.94 | -0.10 | 1.26 |
| 15 x 1 x 600, 5 | 1 | 53,617 | -0.11 | 0.22 | 0.00 | -0.01 | 0.51 | -0.02 | 0.94 |
| 15 x 1 x 600, 5 | 2 | 31,322 | -0.12 | 0.23 | 0.00 | -0.02 | 0.51 | -0.02 | 0.89 |
| 15 x 1 x 600, 5 | 4 | 19,302 | -0.13 | 0.24 | 0.01 | -0.06 | 0.52 | -0.02 | 0.93 |
| 15 x 1 x 600, 5 | 6 | 14,133 | -0.17 | 0.26 | 0.00 | -0.18 | 0.57 | -0.02 | 1.04 |
| 28 x 1.5 x 900, 8 | 1 | 63,724 | -0.13 | 0.15 | 0.00 | 0.00 | 0.35 | -0.01 | 0.69 |
| 28 x 1.5 x 900, 8 | 2 | 37,890 | -0.12 | 0.16 | 0.00 | -0.01 | 0.35 | -0.01 | 0.63 |
| 28 x 1.5 x 900, 8 | 4 | 23,629 | -0.13 | 0.14 | 0.00 | -0.03 | 0.31 | -0.01 | 0.60 |
| 28 x 1.5 x 900, 8 | 6 | 20,584 | -0.14 | 0.17 | 0.00 | -0.06 | 0.34 | -0.01 | 0.60 |
| 40 x 6 x 900, 12 | 1 | 16,881 | -0.25 | 0.42 | 0.00 | -0.02 | 0.94 | -0.19 | 1.53 |
| 40 x 6 x 900, 12 | 2 | 10,182 | -0.26 | 0.42 | 0.00 | -0.05 | 0.93 | -0.17 | 1.55 |
| 40 x 6 x 900, 12 | 4 | 6,747 | -0.30 | 0.58 | 0.01 | -0.21 | 1.06 | -0.16 | 1.53 |
| 40 x 6 x 900, 12 | 6 | 6,287 | -0.36 | 0.46 | 0.00 | -0.30 | 0.90 | -0.17 | 1.57 |
| 15 x 1 x 6000, 10 | 4 | 140,863 | -0.04 | 0.20 | 0.00 | -0.09 | 0.49 | -0.02 | 1.02 |
| 28 x 1.5 x 6000, 10 | 4 | 116,366 | -0.03 | 0.14 | 0.00 | -0.04 | 0.32 | -0.01 | 0.67 |

The deflection is 0.1 to 0.25% low with equal sides too, because beam theory lets the held end change its section. Four was chosen because the worst elements get flatter with more: at four their lowest SICN was 0.11 to 0.15 in these short tubes, at six 0.07 to 0.13. The twist also gets worse, though slowly. Two pipes with a bend of 90 degrees, held at one end and pushed at the other, moved by the same amount within 0.05% with a factor of 4 as with equal sides, with 45 and 51% of the nodes. The largest stress in the bend, a single value at a node, was 273 against 260 MPa and 101 against 103 MPa.

**Tubes of 6,000 mm** with a limit of 166,666 nodes, in WebAssembly. Before, 31 of these 50 meshes were tried: 26 were refused, at least one for every tube, three had no answer after 400 seconds on a busy machine, and the two that worked, 20 x 2 at 10 and 20 mm, needed larger elements. Each entry has the nodes, the factor along the tube and, if it is not one, the factor on all sizes:

| Tube in mm | 2 mm | 5 mm | 10 mm | 20 mm | 40 mm |
| --- | --- | --- | --- | --- | --- |
| 8 x 1 | 145,550; 4 | 143,423; 4 | 101,671; 4 | 91,201; 4 | 139,044; 2.5 |
| 10 x 1 | 138,705; 4; 1.05 | 116,656; 4 | 117,619; 4 | 117,619; 4; 0.50 | 117,619; 4; 0.25 |
| 10 x 2 | 144,288; 4; 1.05 | 118,310; 4 | 87,460; 4 | 61,941; 4 | 103,677; 2.3 |
| 12 x 1.5 | 150,122; 4; 1.10 | 94,630; 4 | 97,699; 4 | 130,082; 1.8 | 130,622; 1.7 |
| 15 x 1 | 128,567; 4; 1.29 | 152,931; 4 | 139,706; 4 | 154,811; 2.2 | 152,821; 2.2; 0.50 |
| 18 x 1 | 104,258; 4; 1.67 | 163,346; 4 | 153,374; 4; 1.05 | 84,151; 4 | 84,151; 4; 0.50 |
| 20 x 2 | 106,058; 4; 1.67 | 100,873; 2.2 | 98,506; 2.3 | 97,919; 2.3 | 98,550; 2.4; 0.50 |
| 22 x 1 | 123,291; 4; 1.67 | 153,630; 4; 1.13 | 166,510; 4; 1.12 | 94,794; 4 | 94,794; 4; 0.50 |
| 22 x 1.5 | 121,292; 4; 1.67 | 79,097; 4 | 94,122; 4 | 82,389; 4 | 82,389; 4; 0.50 |
| 28 x 1.5 | 144,980; 4; 1.92 | 97,533; 4 | 114,880; 4 | 108,758; 4 | 108,758; 4; 0.50 |

The volume is within 0.03% at 2, 5 and 10 mm, with at most one straight edge. At 20 and 40 mm it is up to 0.7% off, because in half of the tubes 76 to 563 edges had to stay straight. The largest is 15 x 1. Tubes of the same length with bends, a flange, a branch or a hole across them also work at 5 and 10 mm. The volume of 65 other meshes of long parts that needed larger elements before is as good or better now, with no more straight edges, and in 59 of them no element is wider than asked for. Nine short or wide ones are the same as before.

One mesh took up to 21 seconds of computing at 2, 5 and 10 mm, on a busy machine. At 20 and 40 mm it was up to 83 and 113 seconds, where the size is halved or many edges stay straight at first.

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
- **Tubes with a wall much thinner than the elements** can be refused, because inner and outer surface would cross. Of 78 long or thin parts, up to 1,200 times as long as wide, at sizes of 5, 10, 20 and 40 mm with a limit of 166,666 nodes, 310 of 312 meshes worked. The two others were tubes with walls of 0.2 and 0.5 mm at 40 mm. No edge was longer than 1.8 times the size asked for. Square bars of 2 and 3 mm that are 6,000 mm long work at all seven sizes tried from 2 to 12 mm.
- **Thin pipes 210 to 750 times as long as wide** are refused with the node limit. That was so at every size tried for pipes 6,000 mm long, 8 to 28 mm wide, with walls of 1 or 1.5 mm, and for one of 10 by 2 mm. The thin wall keeps the number of nodes high, and with much larger elements the pipe loses its shape. A pipe of 15 by 1 mm at 5 mm works without the limit, with 541,876 nodes. The refusal names the limit and what was wrong with the last mesh, if anything but its size was. It takes 24 to 105 seconds of processor time in WebAssembly on a busy machine, longest for the pipes 8 and 10 mm wide.
- **Long tubes made coarser for the node limit** can have hundreds of edges that stay straight, and up to 0.9% too much volume. A tube of 20 by 2 by 6,000 mm asked for at 10 mm has 925 of them and 0.92% too much. It is similar without a limit for sizes far above the wall: a tube of 25 by 1.5 by 3,000 mm at 40 mm has 344 of them and 0.58% too much. After a thousand elements that can not be kept from folding, with hardly one that could, the mesher stops trying.
- **Tubes with a wall much thinner than the elements** can be refused, because inner and outer surface would cross. Longer elements need a straight piece at least six times as long as wide, so they do not help a short wide tube: with a wall of 0.2 mm and 100 x 200 mm it is refused at 50 mm, and with 0.5 mm and 200 x 30 mm at 50 and 100 mm. Without a node limit nothing is made longer or smaller, so a tube of 22 x 1 mm at 40 mm is refused then.
- **Shape of the longer elements.** The lowest SICN of a mesh with longer elements was 0.06 to 0.16, against 0.25 to 0.38 with equal sides. The app warns below 0.2, so it would for each of them, and it refuses below 0.05. Nothing here makes sure that this is never reached.
- **Edges that stay straight in thin tubes at large sizes.** With 6,000 mm of length and a wall of 1 or 1.5 mm, up to 563 edges stayed straight at 20 and 40 mm, and up to 0.7% of volume was added. The result says which. Longer elements are not the reason: a tube of 15 x 1 x 300 mm with equal sides has 64 of them at 20 mm and is 0.71% off.
- **Long tubes with a hole across them** take long. The kernel divides such a tube into 580,000 needles before the first element is made. A tube of 15 x 1 x 6,000 mm with one hole took 84 to 151 seconds of computing and up to 540 MB in WebAssembly, against about 10 seconds and 69 MB without the hole. A tee took 61 seconds and 358 MB.
- **Curved pipes and tapered bars** get no longer elements in the bend or along the taper, only in straight pieces.
- **A coarser size can give more elements on a thin wall.** The wall asks for elements three times as long as it is thick, and each triangle asks for that over its own area, but only as far as that length reaches. Large triangles cover the wall without a gap. Between small ones, at a size near what the wall asks for, the elements grow a little. A tube of 33.7 by 2.6 by 6,000 mm has 211,527 nodes at 16.85 mm and 150,260 at 8.4 mm. With three quarters of the reach it had 10% fewer at 16.85 mm in a native build, and 16 straight edges in place of 9. With half of it, it had 22% fewer and 22 straight edges, but a plate 1.5 mm thick had edges longer than its wall allows. So the reach was left as it is.
- **Slots much narrower than the elements** can be refused, because the kernel's triangulation is not closed there or the surface would cross itself. In a block 130 mm wide with a curved slot of 0.25, 0.5, 1 or 2 mm, the sizes from 4 to 10 mm all worked. Of those from 12 to 30 mm, eight of 20 were refused, all with the two narrowest slots. Whether one size works says little about the next.
- **A mesh much coarser than the node limit allows** can come out of the search, if the sizes in between do not work. A pipe tee with a fillet has 21,332 nodes with a limit of 166,666, when asked for 0.012 mm. Asked for 0.9 to 2 mm it is refused, with a limit of 166,666 nodes as without one, because a node there is up to 0.0005 mm off its face.
- **Sizes much too small** are refused without a node limit. Seven parts at sizes of 0.05 to 0.0000001 mm took up to 1.3 seconds and 20 MB in WebAssembly, but one of them, a torus, at 0.05 mm 4.9 seconds and 213 MB, because its area alone does not show it. With one the elements are made larger until the mesh fits. That took 5 to 20 seconds and at most 122 MB for the same parts, and up to 30 seconds and 227 MB for others at a billionth of a millimetre, all on a busy machine. A request for 100 million elements around a circle took up to 19 seconds and 229 MB without a node limit and up to 106 seconds and 121 MB with one. For absurdly small sizes, such as 1e-100 mm, the 64 tries are not enough, and there is an error in place of a mesh.
- **Checking and repairing** open or invalid solids, which Gmsh does today with the OpenCASCADE inside it.
