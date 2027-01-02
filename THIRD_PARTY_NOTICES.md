# Third-Party Notices

This file summarizes third-party license notices for OpenFEA runtime tools,
CAD import components, and generated or transitive dependency notices. It does
not change the license of OpenFEA source code.

## OpenFEA

- OpenFEA source code: Apache License 2.0
- Copyright 2026 Esau Engineering

## CAD Import Libraries

### occt-import-js / Open CASCADE Technology

- Purpose: Browser or Node CAD import support for BREP/STEP/IGES workflows, if present in this repository's dependency files.
- License: `occt-import-js` is LGPL-2.1; Open CASCADE Technology 6.7.0 and later is LGPL-2.1 with the OCCT exception.
- Notes:
  - These components are not relicensed under Apache-2.0.
  - Preserve copyright and license notices.
  - Ensure users can receive, inspect, and replace or modify LGPL-covered components as required by the applicable LGPL terms.

### Remus

- Purpose: reads, checks, repairs and meshes STEP parts. Reading them for the 3D
  view is on trial. Compiled into
  `libs/openfea-cad/src/generated/cad.wasm` and, without the STEP reader, into
  `packages/engine/lib/mesher.wasm`, whose package has notices of its own. The hash in
  `libs/openfea-mesher/crates/tetra/src/math.rs` follows its `remus-math` crate.
- Source: https://github.com/esaueng/remus, at the commit in
  `libs/Cargo.toml`.
- From its NOTICE file: "This product includes software developed by the
  brepkit contributors. This distribution contains modifications maintained by
  Esau Engineering. [...] This product includes modified portions of Truck's
  truck-geometry package, developed by the Truck contributors
  (https://github.com/ricosjp/truck), distributed under the Apache License,
  Version 2.0."
- License: Apache-2.0. The Rust crates compiled with it are under MIT,
  Apache-2.0 or similar permissive licenses; `libs/Cargo.lock`
  lists them.

## Development Tools That Are Not Shipped

The OpenFEA web application does not contain the components of this section. The
tests run them as a reference to compare with, and they are installed from the
npm registry for development only. Builds of the web application until January
2027 did contain them; [`docs/licensing-gmsh-wasm.md`](docs/licensing-gmsh-wasm.md)
has the terms and the sources for those.

### Gmsh

- Purpose: finite-element mesh generation, as a reference in tests.
- Authors: Christophe Geuzaine and Jean-François Remacle, https://gmsh.info
- License: GPL-2.0-or-later (with a linking exception for Netgen, METIS,
  OpenCASCADE and ParaView). A separate commercial license is available from
  the Gmsh authors.

### @loumalouomega/gmsh-wasm

- Purpose: WebAssembly packaging of the Gmsh C API (geometry + meshing, no
  GUI).
- Copyright (C) 2026 Vicente Mataix Ferrándiz and gmsh-wasm contributors.
- Source: https://github.com/loumalouomega/GMSH-JS
- License: GPL-2.0-or-later (inherited from Gmsh, which is statically linked
  into its `.wasm`).

### OpenCASCADE Technology (statically linked inside gmsh-wasm)

- Purpose: CAD geometry kernel (`occ`) compiled into `gmsh-core.wasm`.
- Source: https://dev.opencascade.org
- License: LGPL-2.1 with the OCCT exception.

## JavaScript and TypeScript Dependencies

### jsPDF / jspdf-autotable

- Purpose: Client-side generation and tabular layout of OpenFEA simulation reports.
- License: MIT.
- Source: https://github.com/parallax/jsPDF and https://github.com/simonbengtsson/jsPDF-AutoTable

### Archivo

- Purpose: App UI typeface (variable-weight WOFF2 Latin subset packaged by
  `@fontsource-variable/archivo` 6.0.1) and the labels of the 3D view (WOFF Latin
  subset, weight 500, packaged by `@fontsource/archivo` 5.3.1), both in
  `apps/openfea-web/src/assets/fonts/`. Embedded report typography (Regular and
  SemiBold TTF in `apps/openfea-web/src/report/fonts/`): the weights 400 and 600
  at normal width, taken with fontTools 4 from the variable font of Google Fonts,
  version 2.001, without its layout features and hinting.
- Copyright: Copyright 2020 The Archivo Project Authors.
- License: SIL Open Font License 1.1
  (`apps/openfea-web/src/assets/fonts/LICENSE-Archivo.txt`, and beside the report fonts).
- Source: https://github.com/Omnibus-Type/Archivo; subsets from
  https://github.com/fontsource/fontsource

### IBM Plex Sans

- Purpose: Embedded report typography for Greek and Cyrillic text, which Archivo
  does not have (Regular and SemiBold TTF in `apps/openfea-web/src/report/fonts/`).
- Copyright: Copyright 2017 IBM Corp.
- License: SIL Open Font License 1.1
  (`apps/openfea-web/src/report/fonts/LICENSE-IBM-Plex-Sans.txt`).
- Source: https://github.com/IBM/plex

OpenFEA workspace packages declare their own source code as Apache-2.0, but
package dependencies and transitive dependencies are licensed separately by
their respective authors. Generated dependency notice reports should be
regenerated from the lockfile when dependencies change.

To regenerate a pnpm dependency license report from the current lockfile:

```bash
pnpm install
pnpm licenses list --json > THIRD_PARTY_LICENSES.json
```

If `pnpm licenses list` is unavailable or cannot read the local pnpm store for
this workspace, use a dedicated dependency license scanner in CI and publish or
archive its generated notices alongside release artifacts.
