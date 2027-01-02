# Licensing: gmsh-wasm and the OpenFEA web bundle

Status since January 2027, with
[pull request #300](https://github.com/esaueng/OpenFEA/pull/300): the web
application no longer contains Gmsh. This page says what that changes, and keeps
what applies to the builds that did contain it.

## Now

OpenFEA makes its meshes with its own mesher (Apache-2.0, see
[Mesher](architecture/mesher.md)).
[`@loumalouomega/gmsh-wasm`](https://github.com/loumalouomega/GMSH-JS), a
WebAssembly build of [Gmsh](https://gmsh.info) (GPL-2.0-or-later) with
[OpenCASCADE Technology](https://dev.opencascade.org) (LGPL-2.1 with exception)
statically linked inside the `.wasm`, is a development dependency. The tests run
it to compare with.

- No Gmsh file, and no code that links against it, is in a build of the web
  application. `scripts/cloud-retirement-guard.test.mjs` fails when one of the
  sources imports it or when a build contains it.
- This repository holds no copy of Gmsh. `pnpm install` takes it from the npm
  registry for whoever wants to run the tests.
- So the reason for which the combined bundle was distributed under
  GPLv3-compatible terms is gone. OpenFEA's own source code is under
  **Apache-2.0**, as before. Other components of the bundle keep their own
  licenses, among them `occt-import-js` (LGPL-2.1). See
  [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).
- The root `LICENSE` file is unchanged; licensing text there is reviewed by the
  project owner personally.

## Builds that contained Gmsh

Decision of 2026-07-06 (owner decision: stay open source). From then until pull
request #300 in January 2027 every default build of the web application shipped
gmsh-wasm to the browser. That is distribution of the Gmsh and OCCT object code
and of the JS glue that links against it. So the combined bundle, the
application together with gmsh-wasm, was distributed under **GPLv3-compatible
terms**: Apache-2.0 is GPLv3-compatible, and the "GPL-2.0-or-later" grant of
Gmsh lets the combination be conveyed under GPLv3. These terms still apply to
those builds.

Until mid-2026 Gmsh ran only on a server, as a separate executable started as a
subprocess. It was never conveyed to users then.

### Source availability

The GPL requires that recipients of such a bundle can obtain the corresponding
source:

- OpenFEA application source: this public repository
  (https://github.com/esaueng/OpenFEA).
- gmsh-wasm source and build scripts (including the pinned Gmsh and OCCT
  sources and the Emscripten build configuration used to produce
  `gmsh-core.wasm`): https://github.com/loumalouomega/GMSH-JS
- Gmsh upstream source: https://gmsh.info / https://gitlab.onelab.info/gmsh/gmsh
- OpenCASCADE Technology upstream source: https://dev.opencascade.org

The exact gmsh-wasm version shipped is pinned in the `pnpm-lock.yaml` of the
commit a bundle was built from, so its source is recoverable from the repository
history.

## The build without a mesher

`VITE_WASM_MESHING=0` still builds an application that cannot mesh. It used to be
the way to a bundle without GPL-licensed code. The default build has none either
now.
