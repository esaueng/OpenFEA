import type { PluginOption } from "vite";

// Emscripten starts its pthreads by importing its own module again, from a
// Worker whose options Vite cannot infer statically.
//
// A build ships the module as one file that starts its threads from itself.
// The meshing worker, the validation worker and the pthreads all load that
// file; bundled into each of them it would ship three times. The dev server
// keeps the module in the graph and only gets a URL for the pthread entry.
//
// The dev server serves node_modules files with a version query
// (gmsh-core.mjs?v=<hash>), so match on the path without its query; otherwise
// vite:worker-import-meta-url rejects the upstream non-static workerOptions and
// every dev mesh fails. Asset-style imports of the same file (the ?url this
// plugin adds, ?raw, ?worker) are not the module itself and stay untouched.
const MODULE_CACHE_QUERY_KEYS = new Set(["v", "t", "import"]);
const UPSTREAM_PTHREAD = 'new Worker(new URL("gmsh-core.mjs",import.meta.url),workerOptions)';

export function isGmshPthreadEntry(id: string): boolean {
  const [path = "", query = ""] = id.split("?", 2);
  if (!path.replaceAll("\\", "/").endsWith("/@loumalouomega/gmsh-wasm/dist/gmsh-core.mjs")) return false;
  return [...new URLSearchParams(query).keys()].every((key) => MODULE_CACHE_QUERY_KEYS.has(key));
}

export function gmshPthreadAsset(): PluginOption {
  let building = false;
  return {
    name: "openfea:gmsh-pthread-asset",
    enforce: "pre",
    configResolved(config) {
      building = config.command === "build";
    },
    transform(code, id) {
      if (!isGmshPthreadEntry(id)) return null;
      if (code.split(UPSTREAM_PTHREAD).length !== 2) {
        throw new Error("Gmsh pthread entry changed; review its browser packaging before upgrading.");
      }
      if (!building) {
        return {
          code: 'import openfeaPthreadUrl from "./gmsh-core.mjs?url";\n' + code.replace(
            UPSTREAM_PTHREAD, 'new Worker(new URL(openfeaPthreadUrl,import.meta.url),workerOptions)'
          ),
          map: null
        };
      }
      const module = this.emitFile({
        type: "asset",
        name: "gmsh-core.mjs",
        source: code.replace(UPSTREAM_PTHREAD, "new Worker(import.meta.url,workerOptions)")
      });
      return {
        // The .wasm import emits the binary that compressGmshWasmForDeploy packs.
        code: `import wasmUrl from "./gmsh-core.wasm?url";
export default async (options) => {
  const { default: createModule } = await import(/* @vite-ignore */ import.meta.ROLLUP_FILE_URL_${module});
  return createModule({ locateFile: (name) => (name.endsWith(".wasm") ? wasmUrl : name), ...options });
};
`,
        map: null
      };
    }
  };
}
