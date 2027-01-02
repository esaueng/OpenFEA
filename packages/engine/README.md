# @openfea/engine

The mesher and the solver of OpenFEA as one package, for apps that hold their
parts as bodies of [Remus](https://github.com/esaueng/remus). A body goes in, a
mesh of ten-node tetrahedra comes out, and with supports and loads on its faces
the stresses and displacements.

- No dependencies. ES modules, type declarations and two WebAssembly files.
- One thread, no shared memory. The page needs `'wasm-unsafe-eval'` in its
  Content-Security-Policy and nothing else.
- It loads nothing by itself: no `fetch`, no workers, no DOM. The app loads the
  two files and passes them in.
- The same numbers as the OpenFEA app for the same mesh and the same study,
  because it is built from the same code. The app may choose another mesh.

## Install

Pin a commit of OpenFEA. All files are in that commit, so nothing is built on
install and install scripts can stay off.

```json
{
  "dependencies": {
    "@openfea/engine": "github:esaueng/OpenFEA#<commit>&path:/packages/engine"
  }
}
```

## Example

Both calls block, the solve for seconds. So run them in a worker. This one
solves a beam that is fixed at one end and pushed down at the other.

```ts
// simulate.worker.ts
import { createMesher, createSolver, EngineError, estimateSolve, transferables } from "@openfea/engine";
import type { LengthUnit, StaticStudy } from "@openfea/engine";
// This is how Vite gives the address of a file. Other bundlers have their own way.
import mesherUrl from "@openfea/engine/mesher.wasm?url";
import solverUrl from "@openfea/engine/solver.wasm?url";

const load = async (url: string) => WebAssembly.compile(await (await fetch(url)).arrayBuffer());
const mesher = load(mesherUrl).then(createMesher);
const solver = load(solverUrl).then(createSolver);

const study: StaticStudy = {
  type: "static",
  material: { youngsModulusMPa: 200_000, poissonsRatio: 0.29, yieldStrengthMPa: 250 },
  supports: [{ type: "fixed", faces: [4] }],
  loads: [{ type: "force", faces: [5], forceN: [0, 0, -1000] }]
};

self.onmessage = async ({ data }: MessageEvent<{ arena: Uint8Array; unit: LengthUnit }>) => {
  try {
    const mesh = (await mesher).mesh({ arena: data.arena, unit: data.unit }, { sizeMm: 10 });
    const { unknowns, memoryBytes } = estimateSolve(mesh);
    self.postMessage({ kind: "estimate", unknowns, memoryBytes });

    const result = (await solver).solve(mesh, study, {
      onProgress: (progress) => self.postMessage({ kind: "progress", progress })
    });
    self.postMessage({ kind: "result", result }, { transfer: transferables(result) });
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
    const { code, message, details } = error;
    self.postMessage({ kind: "error", code, message, details });
  }
};
```

`data.arena` is what `serializeSolids` of Remus returns for one solid. For a
steel beam of 200 x 20 x 20 mm the result has a `summary.maxDisplacementMm.value`
of 1.00, where beam theory with shear gives 1.008, and a
`summary.reactionForceN` of `[0, 0, 1000]` up to rounding.

All types are in `lib/index.d.ts`, with a comment on each field.

## Faces

A face is a whole number from 0: its place in the list that `solidFaces` of
Remus gives for the solid. Each boundary triangle of the mesh and each triangle
of a result says which face it lies on. If a face of the body has no triangle,
there is no mesh but the error `face-not-meshed`.

## Units

| What | Unit |
| --- | --- |
| Numbers in the arena document | `mm`, `cm`, `m` or `inch`, as `unit` says |
| Lengths in the API, nodes of the mesh, displacements | mm |
| Forces | N |
| Stress, pressure, Young's modulus | MPa |
| Stiffness of an elastic support | N/mm³ |
| Mass, density | kg, kg/m³ |

Names of fields with a unit end in it, such as `sizeMm`. The body is never
scaled. It is meshed in its own unit, and only the nodes of the finished mesh
are converted. Axes are those of the body.

No number in a mesh or a result is ever NaN or infinite. So none is lost in JSON,
if you write the typed arrays as lists. `solve` takes a mesh with typed arrays
only.

`safetyFactor` is the yield strength by the von Mises stress, kept between 0.01
and 10,000. Where there is no stress it is 10,000, which means "no stress worth a
number". The same holds for `summary.minSafetyFactor`.

## The body

One closed solid. Cavities that are closed off inside it are fine: their walls
are faces like all others and can carry a pressure. Several solids in one
document are refused.

## The mesh

The mesh says how good it is, and an app should show that with the result:

- `minSicn` is the shape of the worst element with its curved edges, and 1 is
  the best. Below 0.05 there is no mesh but the error `mesh-quality`. Below 0.2
  there is a warning.
- `coarsened` is set if all elements had to be larger to keep to `maxNodes`.
- `stretched` is set if they had to be longer along a long part. `twist` and
  `walls` say how much too stiff that makes the part, 0.02 for 2%. `panel` only
  matters for buckling. What they can not tell is in
  [the document of the mesher](https://github.com/esaueng/OpenFEA/blob/main/docs/architecture/mesher.md#long-thin-parts).

A mesh is plain data. It can be stored and solved again with other supports and
loads, as long as `mesh.engine` is `engineInfo.id`. A mesh of another version, or
one that was changed or damaged since, is refused with `wrong-mesh`: it carries a
checksum.

## Size, memory and time

`estimateSolve(mesh, limits)` takes no time. It tells the unknowns (three per
node), the memory and whether that is within the limits. `solve` checks the same
before it starts. If the model is too large, `details.limit` of the error says
what would fit: `maxNodes`, which as an option of the mesh makes it fit, and
`sizeFactor`, an estimate of how much larger the elements have to be. `maxNodes`
is 0 if the limits leave no room for even one element.

| Limit | Default | |
| --- | --- | --- |
| `maxNodes` of the mesh | 100,000 | |
| `maxUnknowns` | 300,000 | Never more than 1,000,000 |
| `maxMemoryBytes` | 2 GiB | Compared with the estimate |

The package does not ask the browser how much memory there is. On a phone or
tablet pass lower limits. If the browser gives less than was asked for, the error
is `not-enough-memory`, or a slower method is used and a warning says so.

Solves of a compact part in seconds, in one thread of a desktop computer. The
browsers ran it in a worker of a page with the rules above, without cross-origin
isolation:

| Unknowns | Node 22 | Chromium 156 | Firefox 162 | WebKit 27 | Memory of Node |
| --- | --- | --- | --- | --- | --- |
| 110,694 | 3.1 | 2.5 | 2.3 | 2.1 | 0.7 GB |
| 243,603 | 6.7 | 5.2 | 4.9 | 4.2 | 1.3 GB |
| 480,369 | 15 | | | | 2.5 GB |

The last one is above the default limits.

## Progress and stopping

The solver calls `onProgress` in its own thread. The solution of the equations
is told in many small steps. Before and after it there are long steps without a
call: putting the matrix together and working out the stresses each take a
quarter to nearly a half of the time. The mesher tells no progress.

A message can not reach a worker that is busy. So `shouldStop` is for what can
be known inside it, such as a time limit. To stop because the user wants to,
terminate the worker and start a new one. Keep the two compiled modules
(`WebAssembly.Module`) on the page and post them to the new worker, so that
nothing is loaded or compiled twice.

## Errors

Nothing is left out or made up without saying so. What can not be done is thrown
as an `EngineError` with a `code`, a `message` for the user and `details`. An
error that is posted from a worker loses its class, so post these three fields.

| Code | When | `details` |
| --- | --- | --- |
| `wrong-wasm` | The file is not the one of this version, or the page does not allow WebAssembly | `cause` |
| `invalid-mesh-options` | The unit, a size or a limit makes no sense | `path`, such as `faceSizes[0].sizeMm` |
| `unreadable-body` | The arena document can not be read | `cause` |
| `unsupported-body` | Not one closed solid, or a shape the mesher does not take | `cause` |
| `mesh-failed` | No usable mesh at this size | `cause` |
| `mesh-too-large` | No mesh within `maxNodes` | `cause` |
| `mesh-quality` | The worst element is below 0.05 | `minSicn`, `leastSicn` |
| `face-not-meshed` | A face has no triangle | `faces` |
| `mesher-fault` | The mesher broke down. The next call starts afresh | `cause` |
| `wrong-mesh` | Not a mesh of this version, or a damaged one | `cause` |
| `invalid-study` | A value makes no sense, such as a symmetry on a face that is not flat | `path`, `faces` |
| `missing-material-value` | A value of the material is needed and not there | `path`, `property` |
| `unknown-face` | The body has no face with this number | `path`, `faces` |
| `no-support`, `no-load` | There is none, or none that does anything. A support that moves the body by a distance counts as a load | |
| `unheld` | The loads push the body in a direction in which nothing holds it | |
| `invalid-solve-options` | A limit makes no sense | `path` |
| `too-many-unknowns` | More than `maxUnknowns` | `unknowns`, `memoryBytes`, `limit` |
| `not-enough-memory` | More than `maxMemoryBytes`, or than the browser gave | `unknowns`, `memoryBytes`, `limit`, `cause` |
| `stopped` | `shouldStop` returned true | |
| `not-converged` | The solver did not reach its accuracy | `cause` |
| `solver-fault` | The solver broke down, or its result did not pass its checks | `cause` |

What does not stop the work is in `warnings` of the mesh and the result, with a
code and a sentence each. What `onProgress` or `shouldStop` throws ends the solve
and comes back as it is.

## What it does not do

- One solid body of one material, linear and static: small displacements, no
  yielding. Above the yield strength the stresses are not real, and the safety
  factor says so by being below 1.
- No contact, temperature, vibration or buckling.
- At a sharp inner corner and at the rim of a fixed face the stress grows with
  every finer mesh. `maxVonMisesMPa` says where it is and on which face.
- The mesher does not take every body. What it refuses gets an error and never a
  mesh that only looks right.
- The version of Remus in `mesher.wasm` (`engineInfo.remusCommit`) can differ
  from the app's. A body with something it does not know is `unreadable-body`.

## Versions

`engineInfo` has the version, the commit of Remus and an `id`. Every mesh and
result carries that id. Store it with a result to see later that it is out of
date. The id is the SHA-256 of `index.js` and the two WebAssembly files, one
after the other, with the word `@id@` where the id stands in `index.js`.

For the same id, body and settings:

- the **mesh** has the same bytes everywhere, because WebAssembly computes it;
- the **result** has the same bytes in the same version of the same browser.
  Elsewhere the numbers can differ by rounding, because JavaScript leaves the
  last digit of functions such as `Math.hypot` to the browser. The difference is
  below a millionth of the largest value. In the browsers of the table above
  there was none at all.

The package is pinned by commit, and nothing is published to a registry. Its
version follows semantic versioning. While it is below 1.0, a break raises the
second number.

A break is:

- a field, function or code that is removed, renamed or gets another meaning,
  unit or order, and a new field that has to be passed in;
- a lower default limit, or an error where there was a result before, unless
  that result was wrong;
- a higher demand on the page, such as threads or another rule in its
  Content-Security-Policy.

No break, so an app has to expect it:

- new kinds of study, support and load, new optional fields, and new codes of
  errors and warnings. Treat a code that you do not know by its `message`;
- other numbers within the accuracy of the method, other node numbers and other
  meshes. They come with a new `id`, and the changes are described;
- other sizes of the files. The build fails above these, in kB and compressed:
  `index.js` 220, `mesher.wasm` 1,130, `solver.wasm` 125.

## License

Apache-2.0. `THIRD_PARTY_NOTICES.md` names what is compiled in.
