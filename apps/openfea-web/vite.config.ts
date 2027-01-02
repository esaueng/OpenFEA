import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import { cadWasmAsset } from "./cadWasmAsset";
import { kernelWasmAsset } from "./kernelWasmAsset";
import { troikaFallbackFonts } from "./troikaFallbackFonts";
import { workerEntries } from "./workerEntries";
import { VitePWA } from "vite-plugin-pwa";
import { DONT_CACHE_BUST_URLS, MAX_PRECACHE_FILE_BYTES, PRECACHE_GLOB_PATTERNS, SERVER_NAVIGATION_DENYLIST, SW_FORCE_REFRESH_SCRIPT } from "./src/lib/offlinePrecache";

// In-browser meshing is the production default (plan A-M4). VITE_WASM_MESHING=0
// makes a build without the mesh worker.
const wasmMeshingDisabled = process.env.VITE_WASM_MESHING === "0";

// When VITE_WASM_MESHING=0, swap the mesh worker client for a stub.
// Rollup resolves dynamically imported modules before tree-shaking, so even
// statically dead `import("./meshWorkerClient")` call sites make meshWorker an
// entry of the build.
function stubMeshWorkerClientWhenDisabled(): PluginOption {
  if (!wasmMeshingDisabled) return null;
  const clientStubPath = fileURLToPath(new URL("./src/workers/meshWorkerClient.disabled.ts", import.meta.url));
  return {
    name: "openfea:stub-mesh-worker-client-when-flag-off",
    enforce: "pre",
    resolveId(source) {
      if (source.endsWith("/meshWorkerClient") || source.endsWith("/meshWorkerClient.ts")) {
        return clientStubPath;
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

// Cloudflare takes no static asset above 25 MiB.
function deployAssetLimit(): PluginOption {
  return {
    name: "openfea:deploy-asset-limit",
    apply: "build",
    closeBundle() {
      const assetsDir = fileURLToPath(new URL("./dist/assets", import.meta.url));
      if (!existsSync(assetsDir)) return; // Not a build of the app.
      for (const name of readdirSync(assetsDir)) {
        const size = statSync(join(assetsDir, name)).size;
        if (size > MAX_PRECACHE_FILE_BYTES) {
          throw new Error(`Deploy asset ${name} is ${(size / 1024 / 1024).toFixed(1)} MiB, above the Cloudflare 25 MiB per-asset cap.`);
        }
      }
    }
  };
}

// Offline asset caching (plan Workstream C): precache EVERYTHING — app
// shell, every JS/CSS chunk (lazy meshWorker/solveWorker chunks included,
// so offline-first-use works), our reader and mesher, and the occt wasm. The
// big downloads happen in the service worker's install step, in the background,
// without blocking the app; the UI only claims "Works offline" once that install
// completed (see lib/offlineStatus.ts).
function offlineAssetCaching(): PluginOption {
  return VitePWA({
    registerType: "autoUpdate",
    // Registration lives in src/lib/registerOfflineCaching.ts (prod only,
    // via virtual:pwa-register) so the indicator can track install state.
    injectRegister: null,
    // The icon is already precached via the png glob; injecting it again
    // from the manifest would duplicate the entry.
    includeManifestIcons: false,
    manifest: {
      name: "OpenFEA",
      short_name: "OpenFEA",
      description: "Local-first browser CAD and finite element analysis for static, dynamic, modal, and thermal studies.",
      start_url: "/",
      display: "standalone",
      background_color: "#17191b",
      theme_color: "#17191b",
      icons: [{ src: "/openfea-logo.png", sizes: "512x512", type: "image/png" }]
    },
    workbox: {
      importScripts: [SW_FORCE_REFRESH_SCRIPT],
      globPatterns: PRECACHE_GLOB_PATTERNS,
      dontCacheBustURLsMatching: DONT_CACHE_BUST_URLS,
      maximumFileSizeToCacheInBytes: MAX_PRECACHE_FILE_BYTES,
      navigateFallback: "index.html",
      navigateFallbackDenylist: SERVER_NAVIGATION_DENYLIST,
      cleanupOutdatedCaches: true
      // No runtime caching: the 3D viewer's labels use a self-hosted,
      // precached Archivo face and SceneLabelText keeps their text inside its
      // glyph coverage, so troika never fetches fallback fonts from a CDN.
    }
  });
}

export default defineConfig({
  plugins: [react(), workerEntries(), kernelWasmAsset(), cadWasmAsset(), troikaFallbackFonts(), stubJsPdfHtmlDependencies(), stubMeshWorkerClientWhenDisabled(), deployAssetLimit(), offlineAssetCaching()],
  build: {
    modulePreload: false,
    rolldownOptions: {
      // Rolldown would merge shared chunks into the workspace chunk and push it
      // past the raw budget for a lazy chunk.
      experimental: { chunkOptimization: false },
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react-vendor",
              test: (id) => id.includes("/node_modules/.pnpm/react@")
                || id.includes("/node_modules/.pnpm/react-dom@")
                || id.includes("/node_modules/.pnpm/scheduler@"),
              priority: 30
            },
            // The glue alone: the file that only needs the address of the .wasm must not load it.
            { name: "cad-import", test: /occt-import-js\.js$/, priority: 25 },
            {
              // Small files of the start page that the workspace or a worker
              // uses too. A chunk for each would add to the first download.
              name: "start-shared",
              test: /vite\/preload-helper|\/(analysisTypes|diagnosticSink|geometryFormats|loadModule|resultVolume|sampleOptions|studyTypeLabels)\.ts$/
            },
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
