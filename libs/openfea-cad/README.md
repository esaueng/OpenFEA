# @openfea/cad

Reads STEP files with [Remus](https://github.com/esaueng/remus), Esau
Engineering's geometry kernel, and returns triangles per B-rep face for the 3D
view and for picking faces. A small Rust crate calls Remus; both are compiled
to one WebAssembly file, which is committed, so web development needs no Rust.

It is on trial beside OpenCASCADE. See
[STEP reader](../../docs/architecture/step-reader.md) for how the app compares
the two and what is missing before OpenCASCADE can go.

## Contract

- All of a file is read, or none of it. A file with a body that is not a closed
  solid, or whose triangles leave a gap, is refused with a code and a reason.
- Bodies and faces come in the order OpenCASCADE gives them. Projects keep the
  faces of supports and loads by number (`step-face-<k>`), so the order is part
  of the file format. `src/cad.test.ts` checks it on every part of this
  repository, and `src/agreement.ts` checks it in the app. The
  order can still differ when the solids of one product are spread over several
  representations; only the check in the app sees that.
- A body has the name of its product, or else its own. Several bodies of one
  product have no name, as with OpenCASCADE.
- Lengths are in millimetres, whatever the unit of the file.
- Triangles are for display. The mesher reads the exact STEP file. `surfaces`
  tells which faces are flat or lie on a cylinder, with the exact axis.

## Use

```ts
import { createCadReader } from "@openfea/cad";

const reader = await createCadReader(wasmBytes); // "@openfea/cad/cad.wasm"
const bodies = reader.readStep(stepBytes, { chordRatio: 0.0001, angle: 0.12 });
```

`reader.meshStep(stepBytes, { size: 5, maxNodes: 100_000 })` meshes a file with
one body with [our own mesher](../openfea-mesher). Its faces have the numbers of
`readStep`. With `bodies` it meshes files with several, and can join those that
overlap.

`reader.checkStep(stepBytes, { triangles: false })` says whether the file holds
closed solids, and counts loose and unreadable faces, open edges, and solids
that are inside out or only some of whose faces are. It throws a `CadRefusal`
where it can not tell.

`reader.repairStep(stepBytes)` closes the gaps, turns solids round that are
inside out, and writes a new STEP file with
exact faces. `doubts` says what of it is a guess.

Calls block the calling thread; run them in a worker.

`createArenaMesher(wasmBytes)` has only `meshArena`, for a body of Remus in the
bytes of its `serializeSolids`. It also works with the file built without the
feature `step`, which is a quarter of the size: the `mesher.wasm` of
[`packages/engine`](../../packages/engine).

## Change the Rust sources, or the version of Remus

`../Cargo.toml` pins one commit of Remus. The first build downloads its history.

```sh
pnpm --filter @openfea/cad lint:rust
pnpm --filter @openfea/cad build:wasm
pnpm exec vitest run libs/openfea-cad
```

`build:wasm` rewrites `src/generated`; commit it with the sources, also after a
change in `libs/openfea-mesher/crates`, which is part of the same file. The same
sources are in `packages/engine`, so run its build too
(`pnpm --filter @openfea/engine-source build`). The `cad`
job in CI builds the same commit again and fails when the bytes differ.

The script compiles Remus for a small file and the mesher for speed, because every
install stores the file for use offline.

`stubs/getrandom` replaces one dependency. Remus can only be built with its 3MF
reader, whose ZIP library needs random numbers for encryption, and in a browser
those come from `wasm-bindgen`. This package never encrypts.
