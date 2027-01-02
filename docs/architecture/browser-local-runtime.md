# Browser-local runtime boundary

The production web application owns project editing, meshing, solving, result persistence, and reporting in the browser. These operations must not probe an undeployed server route before using their local implementation.

## Retired route inventory

| Retired browser route | Browser-local owner | Characterization |
| --- | --- | --- |
| `POST /api/sample-project/load` | `createLocalSampleProject` | sample and analysis-type fixtures in `lib/api.test.ts` |
| `POST /api/projects` | `createLocalBlankProject` | blank-project coverage in `lib/api.test.ts` and `localProjectFactory.test.ts` |
| `POST /api/projects/import` | `openLocalProjectPayload` | import and migration coverage in `lib/api.test.ts` and `projectFile.test.ts` |
| `POST /api/projects/:id/uploads` | `createLocalUploadResponse` plus STEP/STL browser inspection | upload, cancellation, STEP, STL, and worker coverage in `lib/api.test.ts` and worker tests |
| `PUT /api/projects/:id` | immutable local project update | rename coverage in `lib/api.test.ts` |
| `POST /api/studies/:id/mesh` | our own mesher, or explicit preset estimate for geometry without a solid | mesh, quality rejection, repair, and convergence coverage in `lib/api.test.ts` and `lib/wasmMeshing.test.ts`; what is asked and said in `lib/stepPartMesh.test.ts` |
| `POST /api/studies/:id/materials` | local study mutation | material/process coverage in `lib/api.test.ts` |
| `POST /api/studies/:id/supports` | local study mutation | support coverage in `lib/api.test.ts` |
| `PUT /api/studies/:id` | local study mutation | study-update coverage in `lib/api.test.ts` |
| `POST /api/studies/:id/loads` | local study mutation | structural and advanced-load coverage in `lib/api.test.ts` |
| `POST /api/studies/:id/runs` | local solve worker | static, dynamic, modal, cancellation, progress, and persistence coverage in `lib/api.test.ts` and worker tests |
| `GET /api/runs/:id/results` | memory cache and IndexedDB result store | completion/reload coverage in `lib/api.test.ts` and `lib/localResultsStore.test.ts` |
| `POST /api/runs/:id/cancel` | local run record and worker cancellation | terminal-event coverage in `lib/api.test.ts` |
| `GET /api/runs/:id/stream` | local event subscription | progress/completion/error coverage in `lib/api.test.ts` |

Unknown and historical run identifiers fail with an explicit local-history message. They are never sent to a retired API.

## Light copies of runs

The result store keeps the full results a project shows, which are those of the last run of each study. So that an earlier run can still be compared, every computed run also leaves a light copy in a database of its own, `openfea-run-copies` (`lib/runCopyStore.ts`). It is separate because a new version of the result database would lock out tabs that still run an earlier version of the app.

- `copies` holds one record per run of about 14 kB: the setup it was solved with, without its mesh and with the contents of CAD files reduced to a digest, and the summary of each load case, combination and envelope. A comparison judges the run by these. Results that came with a project file leave a copy when a run here replaces them, under the key their full results were stored by: a file can name any run, so its run id is not trusted.
- `pictures` holds the solved surface once per run (36 bytes a node, 44 with the distances to a sharp corner and a held edge) and one record per case (16 bytes a node): von Mises stress and displacement vectors, the temperature, or the first shape of a vibration or buckling analysis. The safety factor is stored only where it is not the strength over the stress. A run over time keeps the moment of its highest stress. Nothing inside the part is kept.

Pictures are in single precision, about seven digits. Every figure in words comes from the summaries, which are in double precision.

Pictures are the first to go when room is needed:

- The pictures of one project may take 64 MiB. Beyond that the oldest go. A run whose own cases do not fit keeps the envelope and the cases with the highest stress.
- When the browser refuses a write for lack of room, the oldest pictures of any project go before a saved project or full results lose anything. It starts with 32 MiB and frees twice as much each time that is not enough. A picture never takes room from those two.
- The figures of a run stay when its picture goes.

A copy stays while a project in the library lists its run (`runIds` of the library entry) and goes with the last one that does. That includes the runs of a deleted study which undo can still bring back. Copies that no project lists are removed after a day, and none are removed while the library cannot be read. An earlier version of the app saves a project without this list, so copies from before such a save stay as well. Without storage, as in some private windows, a comparison has the open results and the figures in the project's run history.

Copies are neither in project files nor in encrypted backups. A project opened from a file offers a comparison of the results in the file with their picture, and of its other runs by the figures in `runHistory`.

The history knows only the highest values of the whole part. Where one side of a comparison has no more than that, both are taken by those values, so a sharp corner that the answer leaves out counts in both.

## Retained Worker route

`/api/project-backups/*` remains a production Cloudflare Worker boundary for opt-in encrypted recovery. It is deliberately isolated in `cloudBackup.ts`; project contents are encrypted before upload, and the normal local workflow does not depend on it.

## Guard

Production browser source may contain `/api/` only in the encrypted-backup module. Route-contract tests and repository search enforce that the local workflow does not regain a server-first fallback.
