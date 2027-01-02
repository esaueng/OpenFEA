# OpenFEA

[![CI](https://github.com/esaueng/OpenFEA/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/esaueng/OpenFEA/actions/workflows/ci.yml)
[![Production health](https://github.com/esaueng/OpenFEA/actions/workflows/production-health.yml/badge.svg?branch=main)](https://github.com/esaueng/OpenFEA/actions/workflows/production-health.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)

**Local-first browser CAD and finite element analysis for static, dynamic, modal, and thermal studies.**

Import CAD or create an analytic STEP part, assign materials and boundary conditions, mesh and solve in your browser, then inspect and share the results. OpenFEA Core runs locally; no cloud solver or account is required.

[Open the app](https://fea.esau.app) · [User guide](docs/user-guide/README.md) · [Validation](docs/validation/README.md) · [Local development](docs/local-development/README.md)

> OpenFEA is an engineering preview. Results are development-oriented analysis outputs, not certified analysis. Review the assumptions, material data, mesh quality, and validation evidence for each study.

## What you can do

| Area | Capabilities |
| --- | --- |
| Studies | Static stress, linear or with yielding and contact that opens; linear buckling; natural frequencies; frequency response; transient dynamics; steady-state heat with convection, and the thermal stress it causes. Several studies per project. |
| Geometry | STEP/STP import, STL and OBJ for viewing only; analytic parametric STEP parts; bracket, beam, cantilever, and column samples; face selection, dimensions, orientation, and open sections. |
| Materials and boundaries | Starter and project-specific materials, additive-manufacturing print settings, structural and elastic supports, fixed temperatures, convection, and heat loads. Every field takes typed units (`5 kN`, `2 in`). |
| Structural loads | Force, pressure, bearing load, surface traction, body force, remote force, payload mass, temperature, and static equivalent bolt preload. Load cases, static combinations, and envelopes. |
| Meshing | Browser WebAssembly volume meshing, presets or a typed element size, local sizes per face, and a mesh check for static stress. Bodies can be tied, fused, or left in contact, with or without friction. |
| Results | Stress, movement, safety factor, contact pressure, permanent strain, buckling factors, natural frequencies and their shapes, response curves, temperature, and heat flux as applicable, on the surface and on section cuts. A result-quality card says how far to trust them, and a run history shows what changed. |
| Sharing | Portable `.openfea.json` projects with geometry and saved results, an offline HTML result viewer, selected-state CSV/VTU, and PDF reports. |

The [user guide](docs/user-guide/README.md) explains each workflow and its limits, including contact with small sliding, equivalent bolt preload, and the size limits of browser solves.

## Quick start

Use Node.js 22 and the pnpm version pinned in `package.json`. From the repository root:

```bash
pnpm install --frozen-lockfile
pnpm build:core
pnpm --filter @openfea/web dev
```

Open [localhost:5173](http://localhost:5173), open one of the **Samples** and press **Run simulation** to solve a prepared study, or choose a STEP file of your own. OpenFEA Core packages live in this monorepo under `packages/*`; no sibling checkout is needed.

The full product runs in the web app; `pnpm dev` is shorthand for the last command above. See [local development](docs/local-development/README.md).

## Local storage and privacy

- Geometry processing, meshing, solving, result inspection, and reports run in the browser. Workspace state uses localStorage and IndexedDB; **Save project** writes a portable `.openfea.json` file.
- Once the start page says **Works offline**, the app's service worker has cached the app and analysis assets for offline use.
- If browser autosave runs out of space, OpenFEA asks before uploading a recovery snapshot. It encrypts the snapshot in the browser; the server stores ciphertext without the decryption key. Recovery backups expire after 30 days, and all users share a daily upload cap (10 GiB per UTC day by default). Saving a local file remains available.
- Production counts API requests and how often the app is opened, as daily totals in Glimpse; DNT/GPC turn off the count of opens. Further browser usage analytics require an explicit opt-in under **Storage → Optional usage analytics** and remain off until granted. Withdrawal stops future collection; DNT/GPC suppress browser sends. Metrics use fixed categories and coarse buckets without model contents, filenames, project names, or visitor identifiers. See [Glimpse collection and controls](docs/glimpse.md) for payload limits and deployment/verification details.
- **Storage → Count visits** is separate and off by default. With permission, the app sends a fixed `/` pageview without cookies, a project path or a referrer. Glimpse uses your IP address and browser information to make a temporary code for this site and UTC day. It deletes the code in the first hour of the next day and keeps visit totals for 25 months. Turn off Count visits to stop sending.

## Development and verification

Build Core packages before typechecking consumers because package exports resolve to emitted `dist` files. The main checks are:

```bash
pnpm build:core
pnpm --filter "./packages/*" --if-present test
node scripts/verify-cloudflare-config.mjs
pnpm typecheck
pnpm test
pnpm verify:step-selection-browser
pnpm verify:project-results-browser
pnpm build:cloudflare
pnpm --filter @openfea/web check:bundle
```

The in-browser mesh and offline PWA proofs (`pnpm verify:wasm-mesh-browser`, `pnpm verify:offline-pwa`) need a separate build made with `VITE_BROWSER_PROOF=1 pnpm --filter @openfea/web build`. This opt-in verification artifact includes the URL-driven mesh harness; normal release builds remove it. CI runs both proofs on their own proof build; `verify-100k-solve` and `pnpm verify:perf` stay manual. The threaded solver requires the checked-in COOP/COEP headers on both the app shell and workers; Vite development and preview serve the same isolation headers. Rebuild normally before deploying.

The browser checks require Chrome or Chromium; set `CHROME_BIN` if auto-detection cannot find it. STEP selection uses ports 5198/9336, project/results checks use 5199/9337, the mesh proofs use 5196/9333 and the offline proof uses 5200/9334. The bundle check must follow the production build. [CI](.github/workflows/ci.yml) delegates to the pinned [fleet workflow](.github/workflows/fleet-ci.yml); it also enforces runner isolation and routing policy.

`pnpm build` and `pnpm build:cloudflare` both build Core and the production web app. `pnpm verify:perf` builds and checks web performance.

## Production hosting

The production app is [fea.esau.app](https://fea.esau.app). A Cloudflare Worker serves static assets, encrypted recovery backups, the analytics relay, and health routes. Simulation jobs stay in the browser. The production build compresses the WASM of the STEP reader and mesher before generating the service-worker precache and checking bundle budgets.

For an authorized production deployment:

```bash
pnpm deploy:cloudflare
```

This verifies the configuration, builds the app, and deploys with [wrangler.jsonc](wrangler.jsonc). For Cloudflare Builds, use:

```text
Build command: pnpm run build
Deploy command: npx wrangler deploy
```

Non-production branch builds use `npx wrangler preview`. The checked-in `previews` block disables analytics and omits production service, R2, rate-limiter and Durable Object bindings. Browser-local modeling and simulation remain available; encrypted cloud recovery returns unavailable on previews. Preview resource isolation is enforced by `verify:cloudflare-config`.

`pnpm deploy:cloudflare` is also a supported deploy command. Do not use `npx wrangler versions upload` for the production Worker: version uploads cannot apply a pending Durable Object migration. `wrangler.jsonc` carries the append-only migration history (the retired container class and the `v5-project-backup-daily-quota` backup quota ledger); the first `wrangler deploy` after a new tag applies it. The separate `deploy:cloudflare:static` target is non-production and omits the production domain. See [local development](docs/local-development/README.md) and [cloud retirement](docs/cloud-retirement.md) for deployment commands and the one-off retired Durable Object cleanup procedure.

## Production Uptime

| Endpoint | Purpose |
| --- | --- |
| [`GET /health`](https://fea.esau.app/health) | Release contract: expected Worker/service identities and `solverRuntime: "browser-openfea-core"`. The [production-health workflow](.github/workflows/production-health.yml) checks it every 30 minutes. |
| [`GET /healthz`](https://fea.esau.app/healthz) or `HEAD /healthz` | Public Worker liveness without storage or upstream requests. Returns HTTP 200, JSON `status: "ok"` for GET, and `Cache-Control: no-store`; other methods return 405. |

Neither endpoint verifies browser geometry or solver execution. Retired cloud solve routes return HTTP 410. The service worker leaves health and `/api` navigations to the network, and refreshes only workspace tabs when an update activates.

Cloudflare Access, WAF, and bot checks run before the Worker. The production Browser Integrity Check exception is scoped to HTTPS on `fea.esau.app`: GET/HEAD `/healthz`, plus GET `/health` without a query string. Verify automated checks from the monitor's network with `node scripts/check-production-health.mjs`; a browser-signature denial is separate from Worker health.

## Repository layout

| Path | Role |
| --- | --- |
| `apps/openfea-web` | Production React/Vite workspace and Cloudflare Worker. |
| `packages/*` | OpenFEA Core model, examples, CPU solver, and numerical kernel. |
| [`packages/engine`](packages/engine) | The mesher and the solver as one package for other apps, built from `libs/openfea-engine`. |
| `libs/*` | Schema, units, materials, samples, CAD/STEP and mesh intake, study validation, solve pipeline, and Core adapter. |
| `examples/*`, `docs/*` | Sample fixtures, user documentation, architecture, and validation evidence. |

CAD topology references remain the source of truth for supports, loads, connections, and named selections. Meshes are generated artifacts; results and reports belong to their study run. Computed FEA, preview estimates, benchmarks, and historical cloud results retain distinct provenance. See [architecture](docs/architecture/README.md).

## Compatibility

New project downloads use `.openfea.json` and the `openfea-local-project` envelope. Existing `.opencae` / `.opencae.json` projects and browser autosaves remain readable. Packages and workspace paths use `@openfea/*` and `openfea-*`.

Some storage keys, Core schema/provenance identifiers, backup headers, the `opencae-project-backups` bucket, and archived fixtures retain their original identifiers for compatibility. Renaming infrastructure requires a separate migration.

## Documentation

- [User guide](docs/user-guide/README.md)
- [Architecture](docs/architecture/README.md)
- [Local development](docs/local-development/README.md)
- [Project file format](docs/file-format/README.md)
- [Validation](docs/validation/README.md)
- [Analytics and privacy](docs/glimpse.md)
- [Cloud retirement](docs/cloud-retirement.md)

## License

OpenFEA source code is licensed under [Apache-2.0](LICENSE). Separately licensed third-party components, including OCCT/occt-import-js, retain their own licenses; see [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Copyright 2026 Esau Engineering. The OpenFEA name and logo are trademarks of Esau Engineering.
