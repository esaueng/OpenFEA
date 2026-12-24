// Deploy-time serving strategy for the ~44 MB gmsh-core.wasm (plan A-M4).
//
// Cloudflare Workers static assets cap out at 25 MiB per file, so production
// builds ship the module gzip-precompressed (~11 MB) plus a tiny stable-named
// manifest (assets/gmsh-wasm.json, written by the compressGmshWasmForDeploy
// vite plugin). This module resolves the Emscripten Module options for each
// gmsh instantiation:
//
// - Manifest found (production build): fetch the hashed .wasm.gz, stream it
//   through DecompressionStream("gzip"), and return { wasmBinary }. Any
//   failure past this point is FATAL — the raw .wasm does not exist in the
//   deploy, so falling back to the glue's own fetch would just 404 later
//   with a far more confusing error.
// - Manifest missing (vite dev server / node): return {} so the Emscripten
//   glue loads the raw .wasm itself (served from node_modules in dev).
//   Production builds never take this path: they ship no raw .wasm, so an
//   unreachable or missing manifest is reported as a clear error instead.
//
// The decompressed bytes are memoized per worker so repeated meshes (fresh
// gmsh module per mesh — see @openfea/mesh-intake's loadGmshWasm) pay the
// fetch + gunzip once; the browser HTTP cache holds the .gz across workers.

const MANIFEST_PATH = "assets/gmsh-wasm.json";

let cachedWasmBinaryPromise: Promise<ArrayBuffer | null> | null = null;

export async function gmshWasmModuleOptions(): Promise<Record<string, unknown>> {
  cachedWasmBinaryPromise ??= loadCompressedWasmBinary().catch((error) => {
    cachedWasmBinaryPromise = null; // Allow retry on transient network failures.
    throw error;
  });
  const wasmBinary = await cachedWasmBinaryPromise;
  return wasmBinary ? { wasmBinary } : {};
}

async function loadCompressedWasmBinary(): Promise<ArrayBuffer | null> {
  const production = import.meta.env?.PROD === true;
  const base = (import.meta.env?.BASE_URL as string | undefined) ?? "/";
  const manifestUrl = new URL(`${base.endsWith("/") ? base : `${base}/`}${MANIFEST_PATH}`, self.location.href);
  let manifestResponse: Response;
  try {
    manifestResponse = await fetch(manifestUrl, { credentials: "same-origin" });
  } catch (error) {
    if (production) {
      throw new Error(
        `The mesher could not be loaded (${manifestUrl.pathname}): ${error instanceof Error ? error.message : String(error)}. ` +
          "Check the connection and reload the page."
      );
    }
    return null; // No server to ask (tests) — let the glue use its default loader.
  }
  if (!manifestResponse.ok) {
    if (production) {
      throw new Error(`The mesher could not be loaded (${manifestUrl.pathname}: HTTP ${manifestResponse.status}). Reload the page. If that does not help, the site is broken or out of date.`);
    }
    return null; // Dev server: raw .wasm is served directly.
  }
  // The vite dev server answers unknown paths with index.html + HTTP 200 (SPA
  // fallback), so a missing manifest must be detected by content type, not
  // status — otherwise .json() throws and dev meshing dies before it starts.
  if (!(manifestResponse.headers.get("content-type") ?? "").includes("json")) {
    if (production) {
      throw new Error(`The mesher could not be loaded (${manifestUrl.pathname} is not JSON). Reload the page. If that does not help, the site is broken or out of date.`);
    }
    return null;
  }
  const manifest = (await manifestResponse.json()) as { wasm?: string; encoding?: string };
  if (!manifest.wasm) {
    throw new Error("The mesher could not be loaded (gmsh-wasm.json names no file). Reload the page. If that does not help, the site is broken or out of date.");
  }
  if (manifest.encoding !== "gzip") {
    throw new Error(`The mesher could not be loaded (unknown encoding ${manifest.encoding}). Reload the page. If that does not help, the site is broken or out of date.`);
  }
  const wasmUrl = new URL(manifest.wasm, self.location.href);
  const response = await fetch(wasmUrl, { credentials: "same-origin" });
  if (!response.ok) {
    throw new Error(`The mesher could not be loaded (${wasmUrl.pathname}: HTTP ${response.status}). Reload the page. If that does not help, the site is broken or out of date.`);
  }
  const bytes = await response.arrayBuffer();
  const magic = new Uint8Array(bytes.slice(0, 4));
  // Some static hosts serve `.gz` files with `Content-Encoding: gzip` (e.g.
  // sirv behind `vite preview`), in which case the browser already
  // transparently decoded the body to raw wasm ("\\0asm"); others (Cloudflare
  // static assets) hand back the gzip bytes as-is ("\\x1f\\x8b"). Sniff the
  // magic instead of trusting headers so both deploys work.
  if (magic[0] === 0x00 && magic[1] === 0x61 && magic[2] === 0x73 && magic[3] === 0x6d) {
    return bytes;
  }
  if (magic[0] === 0x1f && magic[1] === 0x8b) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("This browser is too old to load the mesher. Update it, or use another one.");
    }
    const decompressed = new Response(bytes).body!.pipeThrough(new DecompressionStream("gzip"));
    return new Response(decompressed).arrayBuffer();
  }
  throw new Error(`The mesher could not be loaded (${wasmUrl.pathname} is not a program). Reload the page. If that does not help, the site is broken or out of date.`);
}
