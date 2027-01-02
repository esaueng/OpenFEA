// Runs the proof in a worker of a page that allows nothing but this.
import { prove } from "./cases.mjs";
import { measure } from "./large.mjs";

const bytes = async (path) => {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

/** The rules have to hold here too, or the proof would prove less than it says. */
function checkRules() {
  let allowed = true;
  try {
    new Function("return 1")();
  } catch {
    allowed = false;
  }
  if (allowed) throw new Error("the page allows code from strings");
  if (globalThis.crossOriginIsolated !== false) throw new Error("the page is isolated");
}

self.onmessage = async ({ data }) => {
  try {
    checkRules();
    const [mesher, solver, list] = await Promise.all(["/mesher.wasm", "/solver.wasm", "/bodies/bodies.json"].map(bytes));
    const files = { mesher, solver, bodies: JSON.parse(new TextDecoder().decode(list)), arena: (name) => bytes(`/bodies/${name}.arena.json`) };
    self.postMessage({ measured: await (data === "large" ? measure(files) : prove(files)) });
  } catch (error) {
    self.postMessage({ error: `${error?.message}\n${error?.stack}` });
  }
};
