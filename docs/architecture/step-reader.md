# STEP reader: Remus beside OpenCASCADE

Date: 2026-12-25. Status: on trial, off by default.

## Decision

OpenFEA is to run on Esau Engineering's own software, without OpenCASCADE and Gmsh. The order is:

1. Read STEP files for the 3D view and for picking faces with Remus, behind a switch. This is what is built here.
2. Mesh the surface of a part on Remus geometry.
3. Fill it with tetrahedra. Both are in `libs/openfea-mesher`. The app meshes parts with one body with it. See [Mesher](mesher.md).
4. Remove `occt-import-js` and `gmsh-wasm` from the app once the results match. Gmsh stays as a test reference that is not shipped.

React, three.js and jsPDF stay. They are not engineering tools, and writing them again would improve no result.

## How the switch works

The project menu has **Read STEP files with**: OpenCASCADE (default) or Remus (trial). The choice is kept in the browser and takes effect when the page is loaded again.

With Remus chosen, both kernels read each file, in two workers at the same time. The bodies of Remus are used only if `stepReaderDifference` (`libs/openfea-cad/src/agreement.ts`) finds the same number of bodies, and in each the same faces in the same order. Two faces are the same if area (1%), centre (0.5% of the face's size), size (2%), mean normal (0.02) and height over the centre (1% of the size) agree. The height tells the outside of a tube from its inside. A face also has to fit its own number better than any other, because thin sheets on top of each other are within all of these. If anything differs, or Remus refuses the file, OpenCASCADE's bodies are used and the menu gives the reason.

The comparison is there because projects store the faces of supports and loads by number. A reader that counts faces in another way would move a load to another face without a word.

The app also derives things from the triangles, and those may not change with the reader either. `stepReaderCheck.ts` compares them and keeps OpenCASCADE when one differs:

- **Holes and rounded sides.** Bearing loads, picking of holes and the warning about free motion need their axis and radius. Remus gives the exact ones with the faces (`CadBody.surfaces`), so the app does not have to fit them to triangles. The warning also needs the rim of a round face, which `partShape.ts` takes from the edges at its border: Remus puts corners inside the face too.
- **Element size.** It follows the curvature and the thickness of the part, both measured on the triangles. It may differ by 5%, for the whole part and for each body alone, because beside a payload only one body is meshed. OpenCASCADE alone moves it by up to 10% between the two display meshes.
- **Number of triangles.** At most 50,000, or four times those of OpenCASCADE. Remus makes up to 230 times as many on some curved faces with trimmed edges, and the view would stutter.

On the 93 STEP files the reader was tried on (30 parts of this repository and 63 test files of Remus), Remus is used for 68 at the detailed display setting and for 72 at the balanced one. Twelve of the others have too many triangles at the detailed setting.

Files from other CAD systems are harder. Of the 55 test files that come with `occt-import-js`, 44 hold solids. Remus is used for 27 of them. For the other 17, Remus refuses the file (unknown surface types, edges that miss their curves by more than it allows, accuracies that differ within a file), leaves gaps between triangles, finds another face, or makes too many triangles.

The view and the faces to pick are made at different times and count the same triangles. `stepReader.ts` therefore never changes the reader of a file while the page is open.

The reader, our mesher and the check for closed solids are one file of 5.4 MB of WebAssembly, 1.9 MB compressed, against 7.6 MB and 3.1 MB for `occt-import-js`. A build ships it compressed (`cadWasmAsset.ts`), and every install stores it for use offline.

## What Remus does not replace yet

- **Meshing of what our own mesher can not do yet**, such as bodies that overlap. Gmsh then reads the STEP file itself, with the OpenCASCADE inside it. See [What still needs Gmsh](mesher.md#what-still-needs-gmsh).
- **Closing the gaps** of open parts, which runs in Gmsh as long as `cad.wasm` has no room for ours. Whether a part is a closed solid is asked of ours first, and of Gmsh only for files that ours refuses. See [Checking and repairing](mesher.md#checking-and-repairing).
- **Files with bodies of another kind than closed exact solids**: sheets, open shells, loose faces, faceted, tessellated and CSG solids. Remus passes over some of these without an error, so `src/contents.rs` looks for them first and refuses the file. It lets datum axes and points pass, and triangles that are a copy of a solid in the file.
- **Files with several `DATA` sections.** Refused too.
- **The order of the bodies in some files.** OpenCASCADE follows the lists in the file and Remus the numbers of the entities. A file whose representation lists its solids out of order is refused. Solids of one part spread over several representations or occurrences can still come in another order. Today only the comparison with OpenCASCADE sees that, so Remus has to keep the order itself before OpenCASCADE goes.
- **Curved faces with trimmed edges**, which get far too many triangles.

## Before OpenCASCADE can go

The comparison needs OpenCASCADE. To drop it, the trial has to show no difference on real files over some time, and the files that Remus refuses need an answer of their own.
