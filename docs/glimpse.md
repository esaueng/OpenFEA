# Glimpse integration

OpenFEA uses its own `GLIMPSE` service binding and fixed app entrypoint in [Glimpse](https://github.com/esaueng/glimpse). See the service's [setup](https://github.com/esaueng/glimpse/blob/main/docs/SETUP.md) and [privacy/consent review](https://github.com/esaueng/glimpse/blob/main/docs/PRIVACY.md).

## Collection and controls

Basic statistics count requests to the encrypted backup API, HTTP 5xx failures and response time buckets. Health probes, static assets, unknown routes, retired cloud solves and analytics relays do not count. Since exports and solves run locally, those appear only under Optional analytics; backend API totals are not visitor counts.

Basic statistics also count **app opens** (`workspace_session`). Once per page load, when the page is first visible, the app sends an empty POST to its own `/api/glimpse/workspace-session`, without a body, credentials or referrer. It needs no opt-in, reads and stores nothing in the browser, and is not sent with DNT/GPC. The client sends it only on `fea.esau.app`, so previews, self-hosted copies and local development count nothing. The Worker checks the hostname again, accepts only same-origin requests without a query or body, ignores a request with DNT/GPC, and hands Glimpse a fixed value. The count includes reloads, does not tell people apart, and is not a number of visitors. The start page and the project menu say so and link here, and the Storage dialog repeats it. A browser that reopens a project skips the start page. `GLIMPSE_BASIC_ENABLED` switches it off with the other Basic statistics.

Optional analytics default off. Consent is an explicit checkbox at **Storage in the project menu → Optional usage analytics**. The choice is per browser and app origin, never synced to an account or across apps. The new versioned `granted-v2` preference is not a visitor identifier. Older default-on analytics choices do not grant Glimpse consent. Withdrawal stops future sends immediately, aborts pending requests, and follows cross-tab storage changes. DNT/GPC suppress collection. Already received aggregates cannot be attributed or removed; no per-person history exists. If browser storage blocks withdrawal, the current page stops collection and explains how to clear the older saved grant.

The browser sends exactly `event` and a fixed `bucket`, omitting credentials and referrer. The Worker relay accepts only same-origin, bounded POST JSON, rejects extra keys, and forwards a freshly constructed metric over the app's service binding. Glimpse immediately increments daily aggregate counters; it has no raw event store. Neither payload contains model contents, geometry, filenames, project names, emails, URLs, error text/stacks, IP, user agent, accounts, sessions, device or visitor identifiers. Feature actions and workflow steps are independent counts, not individual sequences. Backend and optional levels stay separate. Optional totals represent **opted-in users only**.

`worker/glimpse.ts` is the relay/backend allowlist; `src/analytics.ts` is the client. Fixed durations are `<100 ms`, `100 ms–1 s`, `1–10 s`, `10–60 s`, `≥60 s`; exact timings are never sent. A constant app-wide rate-limit key bounds optional ingress without fingerprinting/IP keys. This can drop valid events and cannot prevent a custom client from spoofing allowed counts. Metrics are best effort, not billing or business records.

## Configuration and rollout

Production enables `GLIMPSE_BASIC_ENABLED` and `GLIMPSE_USAGE_ENABLED` with the fixed `OpenFEAIngest` service binding. Enabling the deployment switches does not grant browser consent. The two switches are independent; the Optional switch additionally requires the browser's explicit opt-in. Missing/unavailable collectors do not affect app operations. Self-hosted/static configurations stay unconfigured unless deliberately connected to a separately protected service.

Deploy and configure the Glimpse Worker/D1/Access application first; then deploy this integration with its service binding. Confirm the intended audience, jurisdictions, lawful basis where relevant, notices and metadata retention before enabling Basic. Optional remains opt-in even if a jurisdiction offers an analytics exemption. Cookieless does not automatically mean consent-free. Edge/Access/existing app security logs still need separate review: the network necessarily processes IP and headers, although analytics stores neither. Dashboard authentication uses its own Access identity/cookies, not analytics identifiers.

Production collection activation is authorized. Browser choices remain independent and opt-in. Roll back by setting both deployment switches to false and redeploying; users may withdraw independently through the same UI.

## Validation

Regression tests cover new-browser/legacy defaults, explicit opt-in, payload minimization, no cookies/referrer, immediate and cross-tab withdrawal, blocked storage, DNT/GPC, strict relay validation, streamed-body size enforcement, rate limits, kill switches and failure isolation. See the PR for the exact commands/results and any browser/CI limitations. Local tests and synthetic dashboard data do not prove production delivery, Access configuration or consent compliance for the eventual deployment.


## Expanded diagnostics (v2)

The updated notice requires a fresh browser choice; `granted-v1` is no longer a
valid grant. All expanded statistics require opt-in. Fixed diagnostic codes,
feature categories, size/part ranges and operation timing buckets are validated
by the mirrored `glimpseContract.ts` vocabulary in the client, relay and service.
Raw errors, stacks, names, content, geometry and identifiers are never forwarded.
Report counters live only in the current opted-in page, without time/order/IDs.
Withdrawal clears them and aborts sends. The user may explicitly download a
bounded JSON report, review it, then share it themselves. No automatic upload.
The Glimpse owner can inspect a strict report locally, using a file or pasted JSON.

The complete [measurement definitions and limits](https://github.com/esaueng/glimpse/blob/codex/diagnostics-overhaul/docs/EXPANDED-ANALYTICS.md)
explain repeatable observations versus account/project stocks and the consent
review. Size observations are not unique projects, parts are not a per-part
inventory, and diagnostic signals are not distinct bugs. No unique anonymous
user count or cross-app identity exists. Delivery is best effort and can drop
counts; reports' page-local counts need not equal delivered service counts.

### Diagnostic codes

Each code is sent as `{event, bucket: "none"}` through the same opt-in path as
every other expanded statistic (v2 grant, DNT/GPC suppression, withdrawal, page
report caps, at most four in-flight sends, the relay's app-wide rate limit). The
app decides locally whether a failure matches; messages, stacks, URLs, file and
worker names, GPU/adapter/driver names, memory sizes and durations never leave
the page.

| Code | Trigger in OpenFEA |
| --- | --- |
| `error_runtime` | Uncaught error or unhandled rejection on the page |
| `error_import`, `error_export`, `error_mesh`, `error_solver`, `error_storage`, `error_cloud_save`, `error_cloud_load` | Explicit failure sites (`trackDetail`) in `src/state/` and `cloudBackup.ts` |
| `error_unresponsive` | Main thread blocked for 5 s or more: one count per Long Task entry of at least 5 s (`PerformanceObserver`, `analytics.ts`). The observer runs only while optional analytics is enabled. Browsers without the Long Tasks API (currently non-Chromium) are not observed, so these counts cover Chromium-based browsers only |
| `error_gpu_lost` | The viewer's WebGL context is lost, excluding three.js `forceContextLoss()` teardown and detached canvases (`watchWebGlContextLoss`, `CadViewer.tsx`) |
| `error_out_of_memory` | Allocation failure at the meshing/solver sites: a mesh or solve failure reply whose error class and message show a typed-array/ArrayBuffer, wasm-heap or `bad_alloc` failure. `isAllocationFailure` (`diagnosticSink.ts`) classifies on the main thread; the text is never sent |
| `error_worker` | An `error` event from the solve, mesh, performance, STEP-display or validation worker (unexpected failure or termination); deliberate cancellation and timeouts are not counted |

Worker clients and the viewer report these three codes through
`diagnosticSink.ts`, which `analytics.ts` connects to its consent-gated sender
on the main thread. Inside Web Workers no sender is registered, so reports there
are no-ops and analytics is not bundled into worker code.

`error_unresponsive`, `error_gpu_lost`, `error_out_of_memory` and `error_worker`
follow the Glimpse privacy review approved on 13 November 2026 and fall within
the existing v2 description ("fixed codes at explicit failure sites"), so the
consent version and notice are unchanged. One failure can produce several codes
(for example `error_worker` and `error_solver`). An older Glimpse that does not
accept a code yet rejects it at its RPC boundary; the relay drops that collector
failure and still answers 204, and the client never retries, so the app is
unaffected.

### Which mesher made a mesh

The downloaded report also counts who made each mesh, as `{event: "mesh_maker",
bucket}`. The code is `openfea`. A mesh that was refused is not counted. Gmsh made
some of the meshes until January 2027, and reports from before can have one of
these codes, which stay on the list so that such a report still opens:

| Code | Why Gmsh made the mesh |
| --- | --- |
| `gmsh_units` | The part is not in millimetres, and ours was not asked |
| `gmsh_several_bodies`, `gmsh_local_sizes`, `gmsh_connections` | The same, for these |
| `gmsh_unmeshed`, `gmsh_unsupported`, `gmsh_too_large` | Ours refused the part |
| `gmsh_not_solid`, `gmsh_not_closed`, `gmsh_no_solids`, `gmsh_unreadable`, `gmsh_unmeasurable`, `gmsh_untriangulated` | Ours could not use the file |
| `gmsh_flat_elements`, `gmsh_timeout`, `gmsh_stopped` | Its elements were too flat, its time ran out, or it broke down |
| `gmsh_other` | Any reason without a code of its own |

These counts are in the report alone, under the same opt-in. The app does not
send them and the relay refuses them (`expandedMetric`), so the consent text is
unchanged. Sending them needs a Glimpse privacy review first. The words of a
reason, and names, faces and sizes, are never in the report: `parseReport`
rejects everything that is not on the list. Glimpse has no `MESH_MAKERS` in its
copy of `glimpseContract.ts`. It opens such a report, leaves these rows out and
says how many it left out. Showing them there needs a change of its own, with
that review.

OpenFEA has no registered cloud-account system or server-side project inventory.
Do not manufacture cloud accounts or storage totals from encrypted backup tokens.
Local project-file saves supply coarse file-size/body-count observations; encrypted
backup uploads/downloads supply transfer-size observations. Repeated operations
count again. Meshing/solver/export/import failures have fixed categories without
raw messages. DNT/GPC suppresses browser sends while retaining a visible stored
grant that the user can revoke. No new app database/migration is required; deploy
the expanded Glimpse service before enabling this app's optional collection.

Local v2 verification: five package builds and 269 package tests passed;
Cloudflare config, typecheck, 1,520 root tests, production build and bundle
budgets passed. Final focused analytics/relay/storage checks: 31 passed. Isolated
real-Chrome STEP-selection and project-results probes passed after permitting
the browser test process to bind its local debugging port. Hosted checks and
production event delivery are separate; activation requires a live delivery check.

## Optional web visits

**Count visits** is a separate, default-off choice on each hosted origin. A prior usage grant never enables it.
With permission, the visible app sends one fixed pageview (`/`) per page load to
`https://glimpse.esau.app/t/event`. The public site key selects the site. The request omits
cookies, credentials and referrer. The real path, query, fragment and project data stay local.
Glimpse uses a daily per-site hash of the network address and user agent to count visitors
and visits, and aggregates country and browser/device totals. No visitor identifier is stored
on the device. The server deletes the code in the first hour of the next UTC day and keeps
aggregate web totals for 25 months. Do Not Track and Global Privacy Control suppress sends. Revoking the choice
cancels pending requests, including from other tabs. Existing totals cannot be withdrawn.
Previews and self-hosted copies send nothing. The Visits policy and pause switch in Glimpse
control acceptance separately from the app's service binding.
