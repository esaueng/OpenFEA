# @openfea/mesher

Meshes an exact solid for the analysis: triangles with every node on the exact
faces and edges, filled with ten-node tetrahedra. Two Rust crates of our own,
without OpenCASCADE and Gmsh.

The app does not use it yet. See [Mesher](../../docs/architecture/mesher.md)
for the method, how accurate it is, and what is missing.

## Crates

- `crates/tetra` (`openfea-tetra`) fills a closed triangle surface. It knows
  nothing of CAD.
- `crates/mesher` (`openfea-mesher`) makes the surface mesh, has it filled and
  bends the elements onto the exact faces. It asks for the part through the
  traits in `src/part.rs`. Only `src/remus.rs` names
  [Remus](https://github.com/esaueng/remus); another kernel needs one more file
  like it. A test keeps it that way.

## Contract

- The result is a mesh that passed every check, or an error with the reason.
- The nodes of a ten-node element come in the order of `@openfea/core`: the
  corners, then the middles of the edges 01, 12, 02, 03, 13 and 23. The corners
  of a boundary triangle turn counter-clockwise seen from outside.
- Each boundary triangle has the number of its face.
- Single faces can have a size of their own (`mesh_solid_with`,
  `mesh_quadratic_with`). The result says for each one whether it was applied,
  or why not, and they are the last to give way to `max_nodes`. Without them the
  mesh is the same to the last bit.
- Several parts can be meshed in one call (`mesh_several_with`), with one
  `max_nodes` for all. They share no nodes. `openfea-cad` chooses the bodies of a
  file, joins those that it is asked to, and says for each face from which faces
  of the file it comes, or refuses.
- `max_nodes` is kept by making elements longer along the straight pieces of a
  long part, and all larger where that is not enough. The result says by how
  much, and which edges had to stay straight. It also says how much too stiff
  in twist the longer elements make a straight piece (`Stretching::twist`),
  which a caller has to show for thin open sections, and how much too stiff the
  walls are where they bend across it (`Stretching::walls`), which a caller has
  to show where something presses on them, and how long the elements are for the
  width of the walls (`Stretching::panel`), which a caller has to show with a
  buckling analysis.
- The same file gives the same mesh on every run. An ordinary native build and
  the WebAssembly build round sines and cosines differently and make different
  meshes. [Mesher](../../docs/architecture/mesher.md#accuracy) says which native
  build makes the same ones.

## Work on it

`../openfea-cad/Cargo.toml` is the root of the Cargo workspace for both
libraries, so there is one version of Remus and one `Cargo.lock`. Run Cargo from
that folder.

```sh
pnpm --filter @openfea/mesher lint:rust
pnpm --filter @openfea/mesher test:rust
pnpm --filter @openfea/mesher test:qualification
cd libs/openfea-cad && cargo run --release -p openfea-mesher --example mesh_step -- --size 5 part.step
```

The last but one meshes every part of `qualification/list.json`, which the mesher
has to pass before it may take the place of Gmsh. A new body in
`qualification/bodies` or a new STEP fixture has to go on that list. See
[Qualification list](../../docs/architecture/mesher.md#qualification-list).

The feature `mesher` of `openfea-cad` adds a call that meshes a STEP file. It is
off, and the committed `cad.wasm` is built without it. To try the mesher in a
browser, build a file of its own:

```sh
node libs/openfea-cad/scripts/build-wasm.mjs --mesher /tmp/cad-mesher.wasm
```

It meshes several bodies of a file apart. `--joining` after that adds the feature
`joining`, which joins bodies first and makes the file more than twice as large.
`--mesher-works` builds it without optimisation and meshes a few bodies with it,
as CI does with and without `--joining`. `build:wasm` below has both features.

`accuracy/` solves the validation cases of the app on meshes of the WebAssembly
build and compares them with theory:

```sh
pnpm build:core
pnpm --filter @openfea/mesher build:wasm
pnpm --filter @openfea/mesher test:accuracy
```
