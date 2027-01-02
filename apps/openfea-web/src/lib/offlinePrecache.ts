// Offline asset caching (plan Workstream C): everything the app needs runs
// in-browser already, so offline support is purely an ASSET problem — the
// service worker must precache the app shell, every JS/CSS chunk (lazy
// worker chunks included: a user who goes offline before their first mesh
// still needs meshWorker and the mesher), and the wasm payloads:
//
// - occt-import-js: shipped raw (assets/occt-import-js-<hash>.wasm, ~7.4 MiB).
// - Remus STEP reader and our own mesher: shipped as one file,
//   assets/openfea-cad-<hash>.wasm.gz, ~3.5 MiB (cadWasmAsset.ts).
//
// This module is pure and shared between vite.config.ts (Workbox glob
// options) and unit tests (precache-entry derivation), so the "what must be
// cached for the app to honestly claim offline readiness" policy lives in
// exactly one place. scripts/verify-offline-pwa.mjs re-asserts the same
// policy against the real dist/sw.js and then proves it in a headless
// browser with the network gone.

/**
 * Dist files the service worker precaches (relative to dist/). `_headers` is
 * intentionally included even though it is not an offline runtime asset: its
 * revision forces installed service workers to update after CSP/header-only
 * deploys, so they do not keep serving a cached app shell with stale headers.
 * No "webmanifest": vite-plugin-pwa injects manifest.webmanifest itself, so
 * globbing it too would duplicate the entry.
 */
export const PRECACHE_GLOB_PATTERNS = ["**/*.{js,mjs,css,html,png,ttf,woff,woff2,wasm,gz,json}", "_headers"];

/**
 * Extra script imported by the generated Workbox service worker. It reloads
 * already-open clients once a new SW activates, which moves stale tabs off an
 * old cached app-shell response and onto the current CSP/header set.
 */
export const SW_FORCE_REFRESH_SCRIPT = "sw-force-refresh.js";

/** Worker responses must reach the network instead of the cached app shell.
 * Workbox matches these expressions against pathname + search.
 */
export const SERVER_NAVIGATION_DENYLIST = [/^\/healthz?(?:\?|$)/, /^\/api(?:\/|\?|$)/];

/** The names of these files have a hash, so their URL says which version they are. */
export const DONT_CACHE_BUST_URLS = /^assets\//;

/**
 * Workbox refuses to precache files above 2 MiB by default; the mesher has
 * ~3.5 MiB and occt ~7.4 MiB. Anything deployable at all must fit the
 * Cloudflare static-asset cap (25 MiB/file, enforced at build time in
 * vite.config.ts), so align the precache limit with it.
 */
export const MAX_PRECACHE_FILE_BYTES = 25 * 1024 * 1024;

/** Gmsh made the meshes until January 2027. It is a tool of the tests now, and none of it may ship. */
const GMSH_FILE_PATTERN = /gmsh/i;
const COMPRESSED_WASM_PATTERN = /\.wasm\.gz$/;

/** Generated service-worker machinery is never part of its own precache. */
const SERVICE_WORKER_FILE_PATTERN = /(^|\/)(sw\.js|workbox-[^/]*\.js|registerSW\.js)$/;

function normalizeUrl(url: string): string {
  const withoutLeadingSlash = url.replace(/^\.?\//, "");
  const queryIndex = withoutLeadingSlash.indexOf("?");
  return queryIndex === -1 ? withoutLeadingSlash : withoutLeadingSlash.slice(0, queryIndex);
}

/**
 * Given a dist file listing (paths relative to dist/), derive every URL that
 * MUST be in the service-worker precache manifest for the app to genuinely
 * work with no network.
 */
export function requiredOfflineUrls(distFiles: string[]): string[] {
  return distFiles
    .map(normalizeUrl)
    .filter((file) => {
      if (SERVICE_WORKER_FILE_PATTERN.test(file)) return false;
      return /\.(js|mjs|css|html|png|ttf|wasm|webmanifest)$/.test(file) || COMPRESSED_WASM_PATTERN.test(file);
    })
    .sort();
}

export interface PrecacheAudit {
  ok: boolean;
  /** Required for offline use but absent from the precache manifest. */
  missing: string[];
  /** Files of Gmsh, in the build or precached. */
  forbidden: string[];
}

/**
 * Audit a service-worker precache manifest (URLs from dist/sw.js) against the
 * actual dist listing. This is the build-time honesty gate: "Works offline"
 * in the UI is keyed off SW activation, which Workbox only reaches after
 * fetching every manifest entry — so the manifest itself must cover
 * everything the app can lazily load.
 */
export function auditPrecacheManifest(precachedUrls: string[], distFiles: string[]): PrecacheAudit {
  const precached = new Set(precachedUrls.map(normalizeUrl));
  const missing = requiredOfflineUrls(distFiles).filter((url) => !precached.has(url));
  const forbidden = [...new Set([...precached, ...distFiles.map(normalizeUrl)])].filter((url) => GMSH_FILE_PATTERN.test(url)).sort();
  return { ok: missing.length === 0 && forbidden.length === 0, missing, forbidden };
}
