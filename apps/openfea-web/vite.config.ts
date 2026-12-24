import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { defineConfig, type PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import { gmshPthreadAsset } from "./gmshPthreadAsset";
import { kernelWasmAsset } from "./kernelWasmAsset";
import { troikaFallbackFonts } from "./troikaFallbackFonts";
import { VitePWA } from "vite-plugin-pwa";
import { DONT_CACHE_BUST_URLS, MAX_PRECACHE_FILE_BYTES, PRECACHE_GLOB_IGNORES, PRECACHE_GLOB_PATTERNS, SERVER_NAVIGATION_DENYLIST, SW_FORCE_REFRESH_SCRIPT } from "./src/lib/offlinePrecache";

// In-browser wasm meshing is the production default (plan A-M4). Builds carry
// gmsh-wasm unless explicitly opted out with VITE_WASM_MESHING=0 — the escape
// hatch for size-constrained deploys stays byte-clean (zero gmsh assets).
const wasmMeshingDisabled = process.env.VITE_WASM_MESHING === "0";

// When VITE_WASM_MESHING=0, swap the mesh worker client for a stub.
// Rollup resolves dynamically imported modules before tree-shaking, so even
// statically dead `import("./meshWorkerClient")` call sites trigger vite's
// worker sub-build, which emits the meshWorker chunk plus the ~44 MB
// gmsh-core.wasm asset into dist.
function stubMeshWorkerClientWhenDisabled(): PluginOption {
  if (!wasmMeshingDisabled) return null;
  const clientStubPath = fileURLToPath(new URL("./src/workers/meshWorkerClient.disabled.ts", import.meta.url));
  const gmshStubPath = fileURLToPath(new URL("./src/workers/gmshWasm.disabled.ts", import.meta.url));
  return {
    name: "openfea:stub-mesh-worker-client-when-flag-off",
    enforce: "pre",
    resolveId(source) {
      if (source.endsWith("/meshWorkerClient") || source.endsWith("/meshWorkerClient.ts")) {
        return clientStubPath;
      }
      // The Emscripten glue emits gmsh-core.wasm on transform, so the package
      // itself must be stubbed too (it is only ever loaded via dynamic import
      // from @openfea/mesh-intake's wasmMesher).
      if (source === "@loumalouomega/gmsh-wasm") {
        return gmshStubPath;
      }
      return null;
    }
  };
}

// jsPDF declares html2canvas, canvg, and dompurify as optionalDependencies and
// imports them statically in its ESM build, so Rollup bundles all three even
// though nothing here calls doc.html() (report/reportPdf.ts draws with
// text/rect/addImage/autoTable and outputs an arraybuffer). Aliasing them to a
// throwing stub drops ~110 kB gzip of unreachable code and removes the app's
// only dompurify exposure. The stub throws if html() is ever wired up, so the
// omission cannot fail silently.
const JSPDF_HTML_ONLY_DEPENDENCIES = new Set(["html2canvas", "canvg", "dompurify"]);

function stubJsPdfHtmlDependencies(): PluginOption {
  const stubPath = fileURLToPath(new URL("./src/report/jspdfHtml.disabled.ts", import.meta.url));
  return {
    name: "openfea:stub-jspdf-html-dependencies",
    enforce: "pre",
    resolveId(source) {
      return JSPDF_HTML_ONLY_DEPENDENCIES.has(source) ? stubPath : null;
    }
  };
}

// Cloudflare Workers static assets cap out at 25 MiB per file, but
// gmsh-core.wasm is ~44 MB. Default builds therefore never ship the raw
// .wasm: this plugin post-processes dist, gzip-compressing the emitted asset
// (~44 MB -> ~11 MB, under the cap), deleting the raw file, and writing a
// tiny stable-named manifest (assets/gmsh-wasm.json) pointing at the hashed
// .wasm.gz. The mesh worker fetches the manifest, streams the .gz through
// DecompressionStream("gzip"), and hands the bytes to the Emscripten factory
// as `wasmBinary` (see src/workers/gmshWasmBinary.ts). In dev the raw .wasm
// is served straight from node_modules — no manifest, no compression.
function compressGmshWasmForDeploy(): PluginOption {
  if (wasmMeshingDisabled) return null;
  return {
    name: "openfea:compress-gmsh-wasm-for-deploy",
    apply: "build",
    closeBundle() {
      const assetsDir = fileURLToPath(new URL("./dist/assets", import.meta.url));
      let entries: string[];
      try {
        entries = readdirSync(assetsDir);
      } catch {
        return; // No assets emitted (e.g. non-app build target).
      }
      const wasmNames = entries.filter((name) => /^gmsh-core.*\.wasm$/.test(name));
      if (!wasmNames.length) {
        // closeBundle can run more than once per build (vite-plugin-pwa's
        // service-worker generation shares the hook); once the raw wasm has
        // been swapped for .wasm.gz + manifest this pass is a no-op.
        const alreadyCompressed = entries.some((name) => /^gmsh-core.*\.wasm\.gz$/.test(name)) && entries.includes("gmsh-wasm.json");
        if (alreadyCompressed) return;
        throw new Error(
          "compressGmshWasmForDeploy: expected a gmsh-core*.wasm asset in dist/assets (wasm meshing is enabled) but found none."
        );
      }
      for (const name of wasmNames) {
        const rawPath = join(assetsDir, name);
        const raw = readFileSync(rawPath);
        const compressed = gzipSync(raw, { level: 9 });
        const gzName = `${name}.gz`;
        writeFileSync(join(assetsDir, gzName), compressed);
        rmSync(rawPath);
        writeFileSync(
          join(assetsDir, "gmsh-wasm.json"),
          JSON.stringify({ wasm: `/assets/${gzName}`, encoding: "gzip", rawBytes: raw.byteLength, gzipBytes: compressed.byteLength })
        );
        const rawMiB = (raw.byteLength / 1024 / 1024).toFixed(1);
        const gzMiB = (compressed.byteLength / 1024 / 1024).toFixed(1);
        console.log(`[openfea] gmsh wasm deploy asset: ${name} ${rawMiB} MiB -> ${gzName} ${gzMiB} MiB (Cloudflare 25 MiB/file cap)`);
        if (compressed.byteLength > 25 * 1024 * 1024) {
          throw new Error(`compressGmshWasmForDeploy: ${gzName} is ${gzMiB} MiB, above the Cloudflare 25 MiB per-asset cap.`);
        }
      }
      // Belt and braces: nothing else in dist may breach the per-asset cap.
      for (const name of readdirSync(assetsDir)) {
        const size = statSync(join(assetsDir, name)).size;
        if (size > 25 * 1024 * 1024) {
          throw new Error(`Deploy asset ${name} is ${(size / 1024 / 1024).toFixed(1)} MiB, above the Cloudflare 25 MiB per-asset cap.`);
        }
      }
    }
  };
}

// Offline asset caching (plan Workstream C): precache EVERYTHING — app
// shell, every JS/CSS chunk (lazy meshWorker/solveWorker chunks included,
// so offline-first-use works), the gmsh .wasm.gz + its stable manifest, and
// the occt wasm. The big downloads happen in the service worker's install
// step, in the background, without blocking the app; the UI only claims
// "Offline-ready" once that install completed (see lib/offlineStatus.ts).
//
// Ordering trap, solved explicitly: compressGmshWasmForDeploy rewrites
// dist/assets in closeBundle (raw gmsh-core-<hash>.wasm -> .wasm.gz +
// gmsh-wasm.json). vite-plugin-pwa also globs dist in ITS closeBundle, so
// the SW generation must run after the compression:
// - vite-plugin-pwa's build plugin is enforce:"post" while the compress
//   plugin is unenforced, which already orders the sequential closeBundle
//   hooks compress-first;
// - integration.closeBundleOrder:"post" pins that even if plugin ordering
//   ever changes;
// - PRECACHE_GLOB_IGNORES excludes the raw wasm so a regression would show
//   up as a missing .gz entry in scripts/verify-offline-pwa.mjs's manifest
//   audit rather than as a silently broken deploy.
function offlineAssetCaching(): PluginOption {
  return VitePWA({
    registerType: "autoUpdate",
    // Registration lives in src/lib/registerOfflineCaching.ts (prod only,
    // via virtual:pwa-register) so the indicator can track install state.
    injectRegister: null,
    integration: { closeBundleOrder: "post" },
    // The icon is already precached via the png glob; injecting it again
    // from the manifest would duplicate the entry.
    includeManifestIcons: false,
    manifest: {
      name: "OpenFEA",
      short_name: "OpenFEA",
      description: "Local-first browser CAD and finite element analysis for static, dynamic, modal, and thermal studies.",
      start_url: "/",
      display: "standalone",
      background_color: "#0b0f14",
      theme_color: "#0b0f14",
      icons: [{ src: "/openfea-logo.png", sizes: "512x512", type: "image/png" }]
    },
    workbox: {
      importScripts: [SW_FORCE_REFRESH_SCRIPT],
      globPatterns: PRECACHE_GLOB_PATTERNS,
      globIgnores: PRECACHE_GLOB_IGNORES,
      dontCacheBustURLsMatching: DONT_CACHE_BUST_URLS,
      maximumFileSizeToCacheInBytes: MAX_PRECACHE_FILE_BYTES,
      navigateFallback: "index.html",
      navigateFallbackDenylist: SERVER_NAVIGATION_DENYLIST,
      cleanupOutdatedCaches: true
      // No runtime caching: the 3D viewer's labels use a self-hosted,
      // precached Plex face and SceneLabelText keeps their text inside its
      // glyph coverage, so troika never fetches fallback fonts from a CDN.
    }
  });
}

export default defineConfig({
  plugins: [react(), kernelWasmAsset(), wasmMeshingDisabled ? null : gmshPthreadAsset(), troikaFallbackFonts(), stubJsPdfHtmlDependencies(), stubMeshWorkerClientWhenDisabled(), compressGmshWasmForDeploy(), offlineAssetCaching()],
  worker: {
    format: "es",
    // Worker sub-builds resolve their own imports, including nested worker
    // clients and the mesher package. Keep opt-out stubs active there too.
    plugins: () => [kernelWasmAsset(), stubMeshWorkerClientWhenDisabled(), ...(wasmMeshingDisabled ? [] : [gmshPthreadAsset()])],
    // Keep schema parsing in a shared module chunk so each worker entry stays
    // within the existing parse/compile budget as the schema library grows.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: "worker-schema", test: (id) => id.includes("/node_modules/.pnpm/zod@"), priority: 20 }]
        }
      }
    }
  },
  optimizeDeps: {
    // Keep the Emscripten glue out of dev pre-bundling: esbuild would inline
    // it under /node_modules/.vite/deps, where its import.meta.url-relative
    // gmsh-core.wasm fetch resolves to a URL the dev server answers with the
    // SPA fallback (index.html), aborting every dev mesh with a wasm
    // CompileError. Served un-bundled, the relative .wasm resolves to the
    // real file in node_modules.
    exclude: ["@loumalouomega/gmsh-wasm"]
  },
  build: {
    modulePreload: false,
    rolldownOptions: {
      // Keep Rolldown's chunk merging off. It used to be disabled implicitly:
      // the gmsh Emscripten glue (gmsh-core.mjs) has a top-level await, and
      // while the main build bundled a copy of it, Rolldown skipped these
      // optimizations for the whole graph. With the glue now worker-only, the
      // optimizer would fold the shared solver/results chunks into the
      // workspace chunk and push it past the lazy-chunk raw budget. The
      // VITE_BROWSER_PROOF build (mesh harness, gmsh on the main thread)
      // gets the same layout either way.
      experimental: { chunkOptimization: false },
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react-vendor",
              test: (id) => id.includes("vite/preload-helper")
                // On its own it would be one more file that the start of the app needs.
                || id.includes("/src/lib/loadModule")
                || id.includes("/node_modules/.pnpm/react@")
                || id.includes("/node_modules/.pnpm/react-dom@")
                || id.includes("/node_modules/.pnpm/scheduler@"),
              priority: 30
            },
            { name: "cad-import", test: /occt-import-js/, priority: 25 },
            {
              // Rolldown's maxSize splits the viewer dependency graph into
              // stable parse/compile tasks below the 500 KiB raw budget.
              name: "viewer-three",
              test: (id) => id.includes("@react-three")
                || id.includes("/node_modules/.pnpm/three@")
                || id.includes("three/examples"),
              maxSize: 400 * 1024,
              priority: 20
            }
          ]
        }
      }
    }
  },
  preview: { headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" } },
  server: {
    headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" },
    port: 5173
  }
});
