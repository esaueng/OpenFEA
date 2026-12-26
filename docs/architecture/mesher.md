# Mesher: our own beside Gmsh

Date: 2026-12-26. Status: works on files with one body, not used by the app.

## Decision

OpenFEA is to run without OpenCASCADE and Gmsh ([STEP reader](step-reader.md) has the order of steps). This is the replacement for the mesher in Gmsh.

- **It lives here and not in the geometry kernel.** A kernel makes triangles to look at. What an analysis needs from a mesh is another matter, and the kernel may be replaced. The mesher therefore asks for a part through a few traits (`crates/mesher/src/part.rs`): faces and edges with stable numbers, the nearest point on a face with its normal and curvature, points on an edge, a closed triangulation and the volume. Only `remus.rs` beside it names Remus. The crate that fills the inside knows no kernel at all.
- **No code of another mesher was read or used.** Every method comes from a published paper named in the module that uses it.
- **A mesh is returned only if it passed every check.** Otherwise there is an error with the reason.

The code was written as a prototype in the Remus repository and moved here with its tests. The vector arithmetic of `crates/tetra/src/math.rs` follows `remus-math`, so the move changed no byte of the 144 meshes described below.

## Method

1. **Start** from the kernel's closed triangulation, where neighbouring faces already share their nodes. Working on it, and not in the plane of each face's parameters, means that seams, poles and trimmed faces need no special treatment.
2. **Element size.** The requested size, made smaller by the curvature of faces and edges (12 elements around a circle), thin walls, narrow strips and short edges, down to a fifth of the requested size. It grows by at most 0.7 per unit of distance (Persson, 2006).
3. **Surface.** Edges of the part are divided first. Then triangle edges are split, merged, swapped and smoothed until they have the wanted size (Botsch and Kobbelt, 2004), and every new node is put on the exact face.
4. **Inside.** A Delaunay mesh of the surface nodes, in which missing edges and triangles are recovered, then new nodes from the surface inwards (Rebay, 1993), then flips and smoothing for quality. The surface stays exactly as it was.
5. **Ten nodes.** Middle nodes go onto the exact face. For each element a bound on its Jacobian determinant proves that it does not fold (Johnen, Remacle and Geuzaine, 2013). Where it would, the edge stays straight, and the result says which edges and by how much.
6. **Node limit.** If the mesh has more nodes than allowed, all elements are made larger until it fits, and the result says by how much.

The checks: the surface is closed, does not cross itself, lies on the exact faces and faces outwards; no element is inverted; the volume of the ten-node mesh is within 1% of the exact one.

## Accuracy

Measured with the native build on the parts of this repository and the test files of Remus, at sizes 12 and 5 mm. Gmsh stands for what the app does today, with the same size and 12 elements around a circle.

- **Validity.** All 144 meshes of 72 files are valid, checked by a separate program. Twelve files hold a part that another one holds too, so these are 60 parts. The volume is at most 0.40% off, on a small cone on a hemisphere.
- **Number of elements.** 1.24 times that of Gmsh in the median of 27 parts at both sizes. More than 4 times on a thin sheet, a thin shell and a hemisphere with a cone. There the energy of Gmsh's coarser meshes is 18% and 34% off for the first two, against 4% and 7%.
- **Worst element.** Better than Gmsh's in 50 of 54 meshes (SICN, median 0.48 over all 144). The lowest value, 0.004, is at a slot 0.01 mm wide. Gmsh leaves out three of the eleven faces of that block.
- **Error of the solution**, as a multiple of Gmsh's at the same number of nodes, averaged over several sizes:

| Case | Error in | Ratio |
| --- | --- | --- |
| Block with slot, bent and opened | energy | 1.14, 0.83 |
| Long bar | energy | 1.59 |
| Thin sheet | energy | 0.78 |
| Thin shell | energy | 1.07 |
| Bracket with gusset | energy | 0.94 |
| Filleted block, clamped and pulled | energy | 0.93, 0.54 |
| Tray, and its ridge | energy | 0.89, 0.87 |
| Strip with hole | energy | 0.82 |
| Plate with hole | hoop stress, mean and largest | 0.95, 1.02 |
| Thick tube under pressure | hoop stress, mean | 0.66 |

It is about as accurate as Gmsh. The bar is worse, though its ratio is rough, because the error of Gmsh does not fall steadily there. The meshes are coarser than those of the prototype before its defaults were changed, which had the better ratios on plates with a hole.

## In the browser

The feature `mesher` of `openfea-cad` adds one call, `cad_mesh_step`: a STEP file, a size and options in, the mesh out. It is off, and the committed `cad.wasm` is built without it. With it the file grows from 3.11 MB to 4.88 MB, and from 1.11 MB to 1.78 MB compressed. About half of that is the exact volume, which Remus works out in a crate of its own that nothing else needs.

Times of one mesh in a worker of headless Chromium, in seconds, as processor time of the worker. The machine was busy with other work, so the time on the clock is not exact. The median of three runs, but one run for the three parts at the end, which had to be made coarser to fit the node limit of 166,666.

| Part, size in mm | Ours: time | nodes | Gmsh: time | nodes |
| --- | --- | --- | --- | --- |
| Seed holder tray, 12 | 3.9 | 25,005 | 3.8 | 23,938 |
| Seed holder tray, 5 | 5.3 | 48,150 | 6.6 | 49,773 |
| Bracket with gusset, 12 | 0.12 | 1,451 | 0.65 | 1,758 |
| Bracket with gusset, 5 | 0.41 | 13,120 | 0.98 | 10,114 |
| Plate with holes, 12 | 0.24 | 3,535 | 1.0 | 4,086 |
| Plate with holes, 5 | 0.32 | 6,911 | 0.87 | 6,204 |
| Block with slot, 12 | 0.41 | 4,598 | 5.2 | 2,481 |
| Block with slot, 5 | 0.44 | 9,140 | 13.6 | 3,937 |
| Seed holder tray, 2 | 18 | 142,108 | 24 | 136,986 |
| Block with slot, 1 | 10 | 140,141 | 35 | 55,037 |
| Scale platform, 3 | 10.5 | 134,482 | 4.4 | 91,445 |

Gmsh tries the block with the slot again and again until a mesh is good enough. It uses threads of its own beside the worker, which are not in the table. Its times do not include finding the face of each triangle, which the app does afterwards and our mesher does not need.

The WebAssembly memory grew to at most 72 MB with ours. Each Gmsh module starts with 64 MB, and the app makes a new one for each try, up to ten for the block. The process of the page reached 235 MB with ours and 733 MB with Gmsh.

- **The meshes are not those of the native build.** WebAssembly brings its own sine and cosine, whose last digit differs. Only 20 of the 144 meshes are the same; most have within 5% as many elements, but the extremes are 32% fewer and 41% more. All 144 are valid by the same separate program, the same parts are refused, the median worst element is the same (0.48), and the largest volume error is 0.46%. A native build with the same mathematics library gave the same bytes as WebAssembly on the four meshes tried. Differences between browsers are therefore not expected, but only Chromium was tried.
- **A third of the time goes into one operation.** The vector arithmetic multiplies and adds with one rounding (`mul_add`), which WebAssembly has to imitate. With the faster imitation of Remus the tray at 12 mm takes about 14% less time with the same bytes. With two roundings it takes about 41% less, but the meshes change.

## Solving

Three parts were meshed by the WebAssembly build and solved through the adapter and the solver the app uses. The node order and the turning of all 5,414 boundary triangles are those of `packages/core`, the reaction is the applied 500 N, and all 29 faces have the numbers the app finds with its own comparison. Largest displacement in mm:

| Part, size in mm | Ours | Gmsh |
| --- | --- | --- |
| Box with bore, 6 | 0.008716 | 0.008692 |
| Bracket with gusset, 5 | 0.0002167 | 0.0002160 |
| Plate with holes, 5 | 0.40679 | 0.40625 |

## What is missing

- **Files with several bodies.** Touching bodies have to share the nodes where they touch.
- **Finer elements at chosen places**, and the presets of the app.
- **Two test files are refused** although they hold a solid: `openzcad_e_nurbs_fillet_plate`, whose edges are 0.9 mm off a face, and `shapr_untrimmed_nurbs_domain`, whose surface crosses itself.
- **A solid in separate pieces** is refused, because a support on one does not hold the other. With `separate_lumps` it is meshed.
- **Edges that stay straight.** Up to 244 in the seed holder tray, whose pocket walls touch at an angle of zero, and 151 in all meshes of the other files together.
- **Checking and repairing** open or invalid solids, which Gmsh does today with the OpenCASCADE inside it.
