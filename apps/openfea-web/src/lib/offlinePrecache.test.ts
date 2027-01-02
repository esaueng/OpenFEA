// Precache-entry derivation for the offline service worker (Workstream C).
// The dist listing mirrors a real build.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  DONT_CACHE_BUST_URLS,
  MAX_PRECACHE_FILE_BYTES,
  PRECACHE_GLOB_PATTERNS,
  SERVER_NAVIGATION_DENYLIST,
  SW_FORCE_REFRESH_SCRIPT,
  auditPrecacheManifest,
  requiredOfflineUrls
} from "./offlinePrecache";

const DEFAULT_DIST = [
  "index.html",
  "openfea-logo.png",
  "_headers",
  "manifest.webmanifest",
  "sw.js",
  "workbox-835c8c05.js",
  "assets/index-BE098Mki.js",
  "assets/index-DPJAkoKU.css",
  "assets/meshWorker-CFH3q_LL.js",
  "assets/solveWorker-CYDTlGYD.js",
  "assets/occt-import-js-BhHfLpto.wasm",
  "assets/openfea-cad-B2x9Yk3q.wasm.gz",
  "assets/static-analysis-CM2D4-im.png",
  "assets/IBMPlexSans-Regular-Di2H3.ttf"
];

describe("requiredOfflineUrls", () => {
  test("requires app shell, every JS/CSS chunk, and all wasm payloads", () => {
    const required = requiredOfflineUrls(DEFAULT_DIST);
    expect(required).toContain("index.html");
    expect(required).toContain("assets/index-BE098Mki.js");
    expect(required).toContain("assets/index-DPJAkoKU.css");
    // Lazy worker chunks: offline-first-use must work.
    expect(required).toContain("assets/meshWorker-CFH3q_LL.js");
    expect(required).toContain("assets/solveWorker-CYDTlGYD.js");
    // Wasm assets: the honesty requirement — no "offline ready" without them.
    expect(required).toContain("assets/occt-import-js-BhHfLpto.wasm");
    expect(required).toContain("assets/openfea-cad-B2x9Yk3q.wasm.gz");
    // Start-screen imagery renders offline too.
    expect(required).toContain("openfea-logo.png");
    expect(required).toContain("assets/static-analysis-CM2D4-im.png");
    // On-demand report typography remains available after the app is installed.
    expect(required).toContain("assets/IBMPlexSans-Regular-Di2H3.ttf");
  });

  test("never requires the service worker machinery or _headers", () => {
    const required = requiredOfflineUrls([...DEFAULT_DIST, "registerSW.js"]);
    expect(required).not.toContain("sw.js");
    expect(required).not.toContain("workbox-835c8c05.js");
    expect(required).not.toContain("registerSW.js");
    expect(required).not.toContain("_headers");
  });
});

describe("auditPrecacheManifest", () => {
  const fullManifest = requiredOfflineUrls(DEFAULT_DIST);

  test("passes when the manifest covers everything required", () => {
    const audit = auditPrecacheManifest(fullManifest, DEFAULT_DIST);
    expect(audit).toEqual({ ok: true, missing: [], forbidden: [] });
  });

  test("normalizes leading slashes and cache-bust query params", () => {
    const audit = auditPrecacheManifest(
      fullManifest.map((url) => `/${url}?__WB_REVISION__=abc123`),
      DEFAULT_DIST
    );
    expect(audit.ok).toBe(true);
  });

  test("fails when our reader and mesher are missing from the manifest", () => {
    const audit = auditPrecacheManifest(fullManifest.filter((url) => !url.includes("openfea-cad")), DEFAULT_DIST);
    expect(audit.ok).toBe(false);
    expect(audit.missing).toEqual(["assets/openfea-cad-B2x9Yk3q.wasm.gz"]);
  });

  test("fails when a lazy worker chunk is missing from the manifest", () => {
    const withoutWorker = fullManifest.filter((url) => !url.includes("meshWorker"));
    const audit = auditPrecacheManifest(withoutWorker, DEFAULT_DIST);
    expect(audit.ok).toBe(false);
    expect(audit.missing).toEqual(["assets/meshWorker-CFH3q_LL.js"]);
  });

  test.each(["assets/gmsh-core-HGUso1mk.wasm.gz", "assets/gmsh-core-pthread.mjs", "assets/gmsh-wasm.json"])("fails when %s of Gmsh is precached or in the build", (file) => {
    for (const audit of [auditPrecacheManifest([...fullManifest, file], DEFAULT_DIST), auditPrecacheManifest(fullManifest, [...DEFAULT_DIST, file])]) {
      expect(audit).toMatchObject({ ok: false, forbidden: [file] });
    }
  });
});

describe("workbox settings", () => {
  test.each(["/health", "/health?probe=monitor", "/healthz", "/healthz?probe=monitor", "/api", "/api?probe=monitor", "/api/project-backups/example", "/api/glimpse/usage"])(
    "keeps server navigation %s out of the app-shell fallback",
    (path) => expect(SERVER_NAVIGATION_DENYLIST.some((pattern) => pattern.test(path))).toBe(true)
  );

  test.each(["/", "/?meshProof=run", "/?project=example", "/healthcare", "/healthz-other", "/apiary"])(
    "preserves app navigation %s",
    (path) => expect(SERVER_NAVIGATION_DENYLIST.some((pattern) => pattern.test(path))).toBe(false)
  );

  test("header changes force a service-worker update", () => {
    expect(PRECACHE_GLOB_PATTERNS).toContain("_headers");
    expect(PRECACHE_GLOB_PATTERNS[0]).toContain("ttf");
    // UI typeface: offline readiness must include the WOFF2 faces or the app
    // shell swaps to system-ui the moment the network drops.
    expect(PRECACHE_GLOB_PATTERNS[0]).toContain("woff2");
    // The viewer's scene-label face is WOFF (troika cannot read WOFF2); without it the
    // labels fell back to a runtime CDN font that is missing offline.
    expect(PRECACHE_GLOB_PATTERNS[0]).toMatch(/[{,]woff[,}]/);
  });

  test("service-worker updates import the stale-client refresh hook", () => {
    expect(SW_FORCE_REFRESH_SCRIPT).toBe("sw-force-refresh.js");
  });

  test("each activated service-worker build gets a fresh client-refresh version", () => {
    const refreshSource = readFileSync(new URL("../../public/sw-force-refresh.js", import.meta.url), "utf8");
    expect(refreshSource).toContain("String(Date.now())");
    expect(refreshSource).not.toMatch(/refreshVersion\s*=\s*["']\d{4}-\d{2}-\d{2}/);
  });

  test("size cap is the one of a Cloudflare asset", () => {
    expect(MAX_PRECACHE_FILE_BYTES).toBe(25 * 1024 * 1024);
  });

  test("hash-named assets are URL-versioned", () => {
    expect(DONT_CACHE_BUST_URLS.test("assets/openfea-cad-B2x9Yk3q.wasm.gz")).toBe(true);
    expect(DONT_CACHE_BUST_URLS.test("assets/index-BE098Mki.js")).toBe(true);
    expect(DONT_CACHE_BUST_URLS.test("index.html")).toBe(false);
  });
});
