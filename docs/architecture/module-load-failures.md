# Aborted module loads

Investigated on 2026-12-24 with Chrome for Testing 159.0.8154.112 on Linux.

## Symptom

An import fails with `TypeError: Failed to fetch dynamically imported module`, or the page stays blank. Over the DevTools protocol, one to five script requests of the page end with `net::ERR_ABORTED` (`canceled: true`) in the same millisecond. The files around them arrive from the service worker with status 200.

## Cause

Chrome cancels script requests of a healthy page. It is a fault of the browser that shows on a busy machine; neither our code nor the generated service worker cancels anything.

A captured failure shows it. Times are milliseconds since Chrome was started:

| Time | Event |
| --- | --- |
| 2562 | The service worker is activated and stays so |
| 9757 | The page commits its navigation. No other navigation follows |
| 9786 | The entry script's static imports are requested, `resultVolume` among them |
| 9798 | Two of them have arrived from the service worker. The next four are requested |
| 9800 | `resultVolume` fails with `net::ERR_ABORTED`, without a response |
| 9801-9814 | The four that were requested after it arrive |

The static imports of the entry were still loading, so no module of the app had run on that page.

What was ruled out, each with the old build:

| Suspect | Evidence against it |
| --- | --- |
| Reload by `sw-force-refresh.js` or by the plugin's `autoUpdate` | No navigation around the failure; the worker was activated seconds before |
| Idle stop of the service worker | The worker is running, and stops 30 s after its last request |
| Preview server, HTTP cache | The files come from the service worker's cache |
| Leftover threads or memory of the page before, as a requirement | It also hit a plain load of `/` in a profile that never meshed or solved, and pages with the back/forward cache off, where Chrome discards the page before |
| `BackForwardCache`, `BackgroundResourceFetch`, `ServiceWorkerAutoPreload` | It still happens with each of them turned off by `--disable-features` |

Three things are not known:

- The line in Chromium that cancels the requests. A page of a few modules and a ten-line service worker, without any OpenFEA code, did not reproduce it in 917 navigations, so there is no small case to report upstream yet.
- Whether the service worker is needed. Every failure was on a page that it controls, but 100 rounds that bypassed it without a failure do not prove much: the rounds with it that ran at the same time failed twice in 114.
- Why `localsizing` stands out. `run` and `/` were hit too.

The rate depends on the load. With the old build, Chrome cancelled requests in 2 of 50 rounds of the four proofs with the offline proof beside them. One of the two pages stayed blank; the other recovered by itself, because the parser requested the entry again. With Chrome pinned to one core as well, it was 11 of 210 rounds, some of them with a lighter load because the offline proof beside them stopped early.

## What a user loses without a retry

- A lazy chunk: `React.lazy` keeps the rejection, so `AppErrorBoundary` replaces the app until the page is reloaded. The tables under the part and two dialogs are different: `components/LazyPart.tsx` puts a message with **Try again** in their place, also when the retry below fails.
- A file of the entry script: the page stays blank. `AppErrorBoundary` is itself in those files.

## What the app does

Chrome requests a failed module again when the same URL is imported a second time, and also a static import of it that failed, at any depth. This was measured in Chrome 159 by counting the requests at a server. A module that threw while it ran is not run again. The retry therefore imports the same URL; a query such as `?retry=1` would create a second instance of the module.

- `src/lib/loadModule.ts` wraps every `import()` of the app and tries once more. `loadModule.test.ts` rejects a bare `import()`.
- `public/startup-recovery.js` listens for the `error` event of the entry script and imports it once more. When that fails too, it shows a message with a reload button. It is a separate classic script because it has to work when the bundle does not, and because the content security policy allows no inline script.

Both write a warning to the console, and the browser proofs print the console, so the fault stays visible in their output.

Not covered: `startup-recovery.js` being aborted together with the entry script, and the entry file of a Web Worker. A failed worker is discarded and the next attempt starts a new one.

Firefox and Safari were not tested. In a browser that keeps a failed module, the second import fails as the first did and the user is where they were before this change.

## Tests

- `pnpm verify:wasm-mesh-browser` ends with the `recovery` proof (`scripts/verify-module-recovery-browser.mjs`). It aborts a lazy chunk, a static import of it and a static import of the entry in real Chrome. All four cases fail on the build from before the change.
- The mesh proofs before it inject nothing and do not retry on their own.

With the retry, 100 of 100 rounds of `verify:wasm-mesh-browser` passed with `verify:offline-pwa` beside them. Chrome did not cancel a request in any of them, so they show that nothing broke, not that the retry works. That was seen in a further 132 rounds pinned to one core: Chrome cancelled five files at once in one of them, the app loaded them again, and all 132 passed.

To reproduce the fault, start Chrome pinned to one core (`taskset -c 1`), load `?meshProof=1`, `step`, `run` and `localsizing` in a new profile, and run `pnpm verify:offline-pwa` beside it.
