# STEP reader: Remus beside OpenCASCADE

Date: 2026-12-25. Status: on trial, off by default.

## Decision

OpenFEA is to run on Esau Engineering's own software, without OpenCASCADE and Gmsh. The order is:

1. Read STEP files for the 3D view and for picking faces with Remus, behind a switch. This is what is built here.
2. Mesh the surface of a part on Remus geometry.
3. Fill it with tetrahedra.
4. Remove `occt-import-js` and `gmsh-wasm` from the app once the results match. Gmsh stays as a test reference that is not shipped.

React, three.js and jsPDF stay. They are not engineering tools, and writing them again would improve no result.

## How the switch works

The project menu has **Read STEP files with**: OpenCASCADE (default) or Remus (trial). The choice is kept in the browser and takes effect when the page is loaded again.

With Remus chosen, both kernels read each file, in two workers at the same time. The bodies of Remus are used only if `stepReaderDifference` (`libs/openfea-cad/src/agreement.ts`) finds the same number of bodies, and in each the same faces in the same order. Two faces are the same if area (1%), centre (0.5% of the face's size), mean normal (0.02) and height over the centre (1% of the size) agree. The height tells the outside of a tube from its inside. If anything differs, or Remus refuses the file, OpenCASCADE's bodies are used and the menu gives the reason.

The comparison is there because projects store the faces of supports and loads by number. A reader that counts faces in another way would move a load to another face without a word.

The view and the faces to pick are made at different times and count the same triangles. `stepReader.ts` therefore never changes the reader of a file while the page is open.

The reader is 3 MB of WebAssembly, 1.1 MB compressed, against 7.6 MB and 3.1 MB for `occt-import-js`. A build ships it compressed (`cadWasmAsset.ts`), and every install stores it for use offline.

## What Remus does not replace yet

- **Meshing.** Gmsh reads the STEP file itself, with the OpenCASCADE inside it.
- **Checking and repairing** open or invalid solids, which also runs in Gmsh.
- **Files with sheet bodies or open shells.** Remus refuses them.

## Before OpenCASCADE can go

The comparison needs OpenCASCADE. To drop it, the trial has to show no difference on real files over some time, and the files that Remus refuses need an answer of their own.
