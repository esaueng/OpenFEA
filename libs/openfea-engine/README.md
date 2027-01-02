# The sources of `@openfea/engine`

[`packages/engine`](../../packages/engine) is the mesher and the solver of
OpenFEA as one package for other apps. Its files are built from here and
committed, so that an app can pin a commit. What the package promises is in
[its README](../../packages/engine/README.md), and what its types mean in
`src/api.ts`. The OpenFEA app does not use the package. It uses the sources
below it.

## One path with the app

A study takes the same way as in the app. Only what is at both ends is new.

| Step | Code |
| --- | --- |
| Arena document to mesh | `createArenaMesher` of `@openfea/cad`, over the Rust that `cad.wasm` has too |
| Mesh to model | `intakeOwnMesh`, `enforceWasmMeshQualityGate` and `coreMeshModelFromVolumeMesh` of `@openfea/mesh-intake` |
| Study to result | `trySolveOpenFeaCoreStudy` of `@openfea/core-adapter` |

`src/mesher.ts` and `src/solver.ts` check what comes in, turn refusals into
errors with a code and a sentence, and give the answer as plain arrays. `src/study.ts`
writes the study of the caller as a study of the app. `src/estimate.ts` estimates
the memory. The constants in it were measured, and the README of the package has
the figures.

## No file is swapped

No module is replaced at build time. Where the package needs something else than
the app, the sources have an entry for it:

- **The compiled kernel.** `packages/kernel` has its code embedded as text. With
  the import condition `openfea-host` it has none and waits for
  `setKernelModule`. It then does not ask the device for its memory either, but takes
  `setKernelMemoryBudget`. Both are in the `imports` of its `package.json`, and
  `scripts/build.mjs` sets the condition. A solve without the module throws, so
  a build without the condition or the call fails the proof or the budget.
- **The mesher.** The feature `step` of the crate `openfea-cad` has all that
  reads STEP files. `mesher.wasm` is the crate without it, and with `mesher`.
- **The schemas.** `zod` is not in the package. The code on the way to a result
  imports only types of the schemas, and `sideEffects: false` of
  `@openfea/schema` and `@openfea/study-core` lets the build leave the rest out.
  The build fails if a file from outside `packages` and `libs` gets in.

## Build

```sh
pnpm build:core
pnpm --filter @openfea/engine-source build      # all, with Rust; about three minutes
pnpm --filter @openfea/engine-source build:js   # keeps mesher.wasm, without Rust
```

Commit `packages/engine/lib` with the sources. **Every change that reaches the
package needs this**, also one in `packages/core`, `packages/solver-cpu` or
`packages/kernel`. `check` and `check:js` build again and fail if a file differs.

The build also fails if

- the code uses a global name that is not on the list in `scripts/build.mjs`, which
  has no `fetch`, worker, page, clock, `eval` or `Function`, or has an `import()`;
- a crate in `mesher.wasm` is missing in `THIRD_PARTY_NOTICES.md` of the package;
- a file is above its budget: 950 kB for `index.js` (220 kB compressed), 3,200 kB
  for `mesher.wasm` (1,130 kB), 350 kB for `solver.wasm` (125 kB) and 30 kB for
  `index.d.ts` (9 kB).

Each WebAssembly file ends with a section `openfea-engine`, which says which file
it is and the SHA-256 of its code. `index.js` has the same hashes and refuses any
other file, also one that is compiled already. `index.js` is not minified, so
that a stack trace of another app can be read.

## Proof

```sh
pnpm --filter @openfea/engine-source proof       # Node and Chrome
pnpm --filter @openfea/engine-source proof:app   # against the app; about four minutes
```

Both pack the package and install it in an empty project in the folder for
temporary files, with install scripts off.

`proof/cases.mjs` uses nothing but the public API. In the browser it runs in a
worker of a page that allows only its own files and `'wasm-unsafe-eval'`, and
that is not cross-origin isolated. It checks a beam in four units against theory,
the stress at a hole against the published factor at two sizes, every face of a
body with fillets, a body with closed cavities, the supports and loads, and each
error that can be had from outside. Then it compares the meshes of the places it
ran in byte by byte, and the numbers within a millionth.

The published factor of the hole is a fit, and fine meshes settle 1.4% above it
(`KT_MARGIN` in `../openfea-mesher/accuracy/parts.ts`). So a finer mesh can come
out a little further from the factor and still be better. The check allows 0.3
points for that.

`proof/*.proof.ts` compares with the app: the mesh of every single body of the
qualification list at each of its sizes with that of `cad.wasm`, and three
studies with the way of the app, number by number.

The errors that cannot be had from outside, such as a mesher that breaks down,
are tested in `src/*.test.ts` with `pnpm test`.

The job `engine` in `ci.yml` runs `check:js` always, `check` when Rust sources
changed, and both proofs when the package or its sources changed.

By hand there is more:

```sh
# Other browsers, from a playwright-core that is installed elsewhere
PLAYWRIGHT=/path/to/playwright-core node proof/run.mjs node webkit firefox
# Large solves, for the table in the README of the package
node proof/run.mjs --large node chromium
# The package as GitHub gives it
node proof/run.mjs --from "github:esaueng/OpenFEA#<commit>&path:/packages/engine"
```
