# Working agreements

Complete the requested work. Infer scope from context, make reasonable
implementation choices, and continue until finished or genuinely blocked.
Keep investigation-only requests read-only.

An explicit request or prior approval authorizes that action. Do not ask
again. Ask only when consequential ambiguity remains or an additional action
falls outside the authorized scope. Complete independent work while waiting.

Follow repository conventions. Keep changes focused. Preserve units,
tolerances, defaults, formats, and public contracts unless changes are
required. Label approximations and flag breaking changes or new dependencies.

Run required checks and tests proportional to the change. Add regression
coverage for bug fixes. Do not weaken assertions or bypass protections.
Attempt routine recovery from missing tools or Git refs before reporting a
blocker. Distinguish local validation from production verification.

Keep secrets, private instructions, and identifying information out of shared
artifacts. Inspect staged content and metadata before committing. Use the
approved repository Git identity.

## Delivery

- Use a branch and a ready-for-review pull request for repository changes.
- A merge request authorizes the identified pull request’s merge and its
  existing automatic deployment. Mention that consequence and proceed
  without another confirmation.
- Before merging, verify the current head, mergeability, reviews, and required
  checks. Wait for pending checks. Existing approval remains valid for the
  authorized change.
- Bypassing CI requires explicit authorization for the specific pull request.
  Disclose affected checks and risks; preserve review requirements.
- Standalone production deployments and manual migrations require
  authorization. An explicit request to perform them is sufficient.
- Resolve the target repository, environment, and account from configuration
  and context. Ask only if the target remains ambiguous.

Report the outcome briefly, followed by verification, actual blockers, and
relevant links. Never claim an unverified result passed.

---

# Repository instructions

## Project

OpenFEA is a pnpm monorepo for a local-first browser CAD/CAE workspace. The production path is the React/Vite web app plus a Cloudflare Worker that serves static assets and consent-gated encrypted recovery backups; geometry import, meshing, solving, results, and reports run in the browser.

## Enforced boundaries

- `packages/*` are emitted TypeScript packages whose exports point at `dist`. Build them before typechecking or building consumers. The root `build:core` script and CI encode the required dependency order.
- `packages/kernel` is a dependency-free Rust crate with TypeScript bindings. Its compiled WebAssembly is committed in `src/generated`, so only changes to `packages/kernel/src/*.rs` need a Rust toolchain. After such a change run `pnpm --filter @openfea/kernel build:wasm` and commit the result; the `kernel` job in `ci.yml` runs `lint:rust`, `test:rust` and `verify:wasm`, which fails when the committed bytes do not match the sources. See `docs/architecture/numerical-kernel.md`.
- `libs/openfea-cad` reads STEP files with Remus, compiled from Rust at a pinned commit; its WebAssembly is committed too. The file holds our mesher too. After a change to its Rust sources or its `Cargo.toml`, to `libs/openfea-mesher/crates`, or to `libs/Cargo.toml`, `libs/Cargo.lock` or `libs/rust-toolchain.toml`, run `pnpm --filter @openfea/cad build:wasm` (about five minutes) and commit the result; the `cad` job in `ci.yml` checks the bytes when anything there changed. The STEP reader is on trial behind a switch and may only be used for files where it finds the same bodies and faces, in the same order, as OpenCASCADE. See `docs/architecture/step-reader.md`.
- `libs/openfea-mesher` is the finite-element mesher in Rust. It makes every mesh of the bracket sample and of STEP files in the app (`workers/ownMesher.ts`), and what it refuses gets no mesh but a sentence that says why (`refusals.ts`). Gmsh is a development dependency and the reference of the tests: import it only through `@openfea/mesh-intake/gmsh`, and never in code that ships (`scripts/cloud-retirement-guard.test.mjs`). Projects keep faces by number, so a mesh may only name its faces where `@openfea/cad/agreement` proves that they are the same. Its crates and `libs/openfea-cad` are one Cargo workspace, `libs/Cargo.toml`, so both use one commit of Remus and one `Cargo.lock`. Keep every crate of it inside `libs`: one outside gets its full path into the bytes of `cad.wasm`, which then differ in every checkout. Only `crates/mesher/src/remus.rs` may name Remus, and `crates/tetra` may not depend on a kernel. Do not read, copy or translate the source of another mesher; work from published papers and cite them. The `mesher` job in `ci.yml` runs its checks when it or `libs/openfea-cad` changed. Its accuracy checks also run when something they solve with changed (`accuracy/solved-with.txt`; a test compares that list with their imports). `accuracy/` solves on the meshes of the committed `cad.wasm` and compares with theory; it takes over a minute, so it is not part of `pnpm test` (`pnpm --filter @openfea/mesher test:accuracy`). See `docs/architecture/mesher.md`.
- `packages/engine` is the mesher and the solver as one package that other apps pin to a commit, so its built files are committed. It is built from `libs/openfea-engine` over the same sources as the app. After a change that reaches it (also in `packages/core`, `packages/solver-cpu`, `packages/kernel` or a lib on the way to a static result) run `pnpm build:core && pnpm --filter @openfea/engine-source build:js`, or `build` after a change to Rust sources of `libs`, and commit `packages/engine/lib`; the `engine` job in `ci.yml` rebuilds and compares. Its README is a public contract: it says what counts as a break. Add no dependency to it and nothing that loads, starts a worker or needs the page. See `libs/openfea-engine/README.md`.
- `pnpm build:cloudflare` builds only the core packages and `apps/openfea-web`. `scripts/verify-cloudflare-config.mjs`, run by CI, rejects retired solver/container bindings from the production config, validates the one-off Durable Object deletion migration and the append-only production migration history, and verifies the Worker asset, encrypted-backup, and backup-quota Durable Object bindings.
- There is no general architecture-boundary linter. Package manifests, TypeScript resolution, the production build, and the Cloudflare verifier are the machine-enforced boundaries; do not claim stronger separation than they provide.

## Setup and CI verification

Run commands from the repository root. Install with `pnpm install --frozen-lockfile` (requires registry access; defined by CI, not run during the 2026-08-11 audit).

`.github/workflows/ci.yml` is the verification contract. Run its commands in this order before pushing:

```sh
pnpm --filter @openfea/core build
pnpm --filter @openfea/examples build
pnpm --filter @openfea/solver-cpu build
pnpm --filter "./packages/*" --if-present test
node scripts/verify-cloudflare-config.mjs
pnpm typecheck
pnpm lint
pnpm test
pnpm verify:step-selection-browser
pnpm verify:project-results-browser
pnpm build:cloudflare
pnpm exec vitest run scripts/cloud-retirement-guard.test.mjs
pnpm --filter @openfea/web check:bundle
VITE_BROWSER_PROOF=1 pnpm --filter @openfea/web build
pnpm verify:wasm-mesh-browser
pnpm verify:offline-pwa
```

The last three run in CI's separate `browser-proof` job. The proof build includes the URL mesh harness, so rebuild normally (`pnpm build:cloudflare`) before any deploy or bundle check.

`packages/viewer` was removed (plan 036 item 0.10); the app's solver-surface render path is guarded by `apps/openfea-web/src/components/solverSurfaceRenderParity.test.ts`. `packages/solver-webgpu` was removed in December 2026 (see `docs/core/ROADMAP.md`). The pinned `fleet-ci.yml` still runs `pnpm --filter @openfea/viewer build` and `pnpm --filter @openfea/solver-webgpu build`, which now match no project and exit 0; drop those lines in a later `fleet-ci.yml` PR and re-pin `ci.yml` to its squash commit, per the pinning invariant below.

`verify:step-selection-browser` requires Chrome or Chromium and free local ports 5198 and 9336; set `CHROME_BIN` when auto-detection cannot find the browser. The cloud-retirement guard re-run and the bundle check read `apps/openfea-web/dist`, so they must follow `build:cloudflare` (`pnpm test` skips the guard's bundle scan when `dist` is absent).

`verify:project-results-browser` checks history invalidation and portable dynamic cases in Chrome with software WebGL, using local ports 5199 and 9337. It starts with `scripts/layout-check.mjs`, which measures targets, overlaps, contrast and focus rings at 1440, 1024 and 390 px; add `--layout-only` to run only that. A fault that has to stay for now goes in its `KNOWN_FAULTS`, and an entry whose fault is gone fails until it is removed. The browser-proof job uses 5196 and 9333 for `verify:wasm-mesh-browser` and 5200 and 9334 for `verify:offline-pwa`; every verifier accepts `PORT` and `CDP_PORT` overrides.

`pnpm lint` runs ESLint (`eslint.config.mjs`, type-aware via `typescript-eslint`) over `apps/openfea-web` (src and worker), `packages/*` and `libs/*`. The rule set is deliberately small: `no-floating-promises`, `no-misused-promises`, `eqeqeq` (`== null` allowed), and React hooks rules for the web app (`exhaustive-deps` warns). The `packages/*` lint scripts run ESLint on their own package. `libs/tsconfig.json` and `packages/*/tests/tsconfig.json` exist so the project service can type those files. `pnpm typecheck` also runs `tsc -p libs/tsconfig.typecheck.json`, which extends `libs/tsconfig.json` and typechecks every lib source and test file (add an `exclude` there only for a file with known type drift, and remove it once fixed). Lint needs the core packages built, like `pnpm typecheck`.

Do not use `deploy:*` as verification commands. They require credentials and mutate production; run them only when the task explicitly requires that operation.

## Non-obvious invariants

- STEP source geometry and exported STEP data stay analytic. `stepDisplayTessellation.ts` controls display-only detailed/balanced meshes; changing visual tessellation must not replace or rewrite the exact STEP source.
- Supports, loads, and named selections persist B-rep face IDs and fingerprints. Both display LODs must map picks to the same identities across model scales; `pnpm verify:step-selection-browser` enforces this in real Chrome.
- Coordinate systems are explicit. Core models accept `m-N-s-Pa` or `mm-N-s-MPa`, while display geometry may use a different coordinate space. Preserve `coordinateSystem.solverUnits` and `renderCoordinateSpace`; use the existing `@openfea/units` and mesh-intake conversion paths instead of inferring units from magnitudes.
- Computed production fields must remain tied to the solver surface mesh. `packages/core` validates field length/alignment and provenance; preview, estimate, benchmark, legacy, and computed FEA tiers must not be relabeled as one another.
- Load a lazy chunk only with `loadModule(() => import("..."))` (`apps/openfea-web/src/lib/loadModule.ts`); a test rejects a bare `import()`. Chrome can abort script requests of a healthy page, and `React.lazy` keeps a rejection until the page reloads. `public/startup-recovery.js` covers the entry script and must stay ahead of it in `index.html`. The `recovery` proof of `pnpm verify:wasm-mesh-browser` injects the aborts. See `docs/architecture/module-load-failures.md`.
- The production web build intentionally rewrites the emitted raw `cad.wasm` into a gzip asset (`cadWasmAsset.ts`), then generates the service-worker precache. Keep that build ordering; the Vite plugins and final bundle-budget command enforce the per-asset and precache limits.
- `.github/workflows/ci.yml` must pin `fleet-ci.yml` to a commit main already contains. Change `fleet-ci.yml` in one PR, then re-pin `ci.yml` to its squash commit in a second; a pin to a PR branch commit breaks every CI run once GitHub deletes that branch at merge. `scripts/test-direct-fleet.py` fails such a pin.
- The Worker owns `/api/project-backups`, `/api/glimpse/usage`, and `/health`; there is no separate API server. `/` also runs through it before the static assets: Cloudflare's bot check is answered with a form, so a reload can repeat a POST to `/`, which static assets refuse with 405. The Worker answers that POST with a 303 to the same address. Keep `/` in `run_worker_first`. Keep browser solves local and use `verify-cloudflare-config` after changing Wrangler files or deploy scripts. A daily cron trigger (`17 3 * * *`) sweeps the backup bucket and deletes objects past their 30-day expiry, because request-time expiry only runs when an expired backup is read. Backup uploads share a global per-UTC-day byte cap (`PROJECT_BACKUP_DAILY_CAP_BYTES`, default 10 GiB) kept in the `ProjectBackupDailyQuota` Durable Object: the Worker reserves the declared `Content-Length` before streaming to R2, releases it on failure, and answers 507 with `Retry-After` until 00:00 UTC once the cap is reached. A bad cap value disables uploads (503) rather than guessing. `wrangler.jsonc` carries the append-only Durable Object migration history (v3/v4 retired container, v5 quota ledger); append new tags only, and apply a new tag with `wrangler deploy` because version uploads refuse pending migrations.
