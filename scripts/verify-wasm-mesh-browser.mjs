// Browser proof for in-browser meshing (plan A-M2/A-M3): drives real headless
// Chrome via CDP, loads the built app with ?meshProof=1 (A-M2, the bracket
// sample with our own mesher) or ?meshProof=step (A-M3 STEP end-to-end: face
// registry -> attribution -> byFace mapping -> in-browser solve), captures
// console output, and polls window.__openfeaMeshProof for evidence.
// The STEP proof reports mapping modes + reaction-vs-applied load. Our own
// mesher makes all of these meshes.
//
// Usage (manual; needs Node >= 22 for global WebSocket, plus Chrome).
// Wasm meshing is the production default (A-M4), so a plain build carries it:
//   VITE_BROWSER_PROOF=1 pnpm --filter @openfea/web build
//   pnpm --filter @openfea/web preview --port 5199 &
//   "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
//     --headless=new --disable-gpu --no-first-run \
//     --user-data-dir=/tmp/openfea-meshproof-profile \
//     --remote-debugging-port=9333 about:blank &
//   node scripts/verify-wasm-mesh-browser.mjs            # bracket proof
//   PROOF=step node scripts/verify-wasm-mesh-browser.mjs # STEP proof
//   PROOF=run node scripts/verify-wasm-mesh-browser.mjs  # mesh-then-solve run proof (A-M4)
//   PROOF=localsizing node scripts/verify-wasm-mesh-browser.mjs # local sizing proof (plan 036 R2.2)
//
// Exit codes: 0 proof ok, 1 harness reported failure, 2 timeout.
import { stepProofFaults } from "./step-proof-gate.mjs";

const DEBUG_PORT = Number(process.env.CDP_PORT ?? 9333);
const PROOF_MODE = ["step", "run", "localsizing"].includes(process.env.PROOF) ? process.env.PROOF : "bracket";
const PAGE_URL = process.env.PAGE_URL
  ?? (PROOF_MODE === "step"
    ? "http://localhost:5199/?meshProof=step"
    : PROOF_MODE === "run"
      ? "http://localhost:5199/?meshProof=run"
      : PROOF_MODE === "localsizing"
        ? "http://localhost:5199/?meshProof=localsizing"
        : "http://localhost:5199/?meshProof=1");
const RESULT_FIELD = {
  step: "lastStepResult",
  run: "lastRunResult",
  localsizing: "lastLocalSizingResult",
  bracket: "lastResult"
}[PROOF_MODE];
const TIMEOUT_MS = Number(process.env.PROOF_TIMEOUT_MS ?? 180_000);

async function getTargets() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`);
      return await response.json();
    } catch {
      await sleep(500);
    }
  }
  throw new Error("Chrome DevTools endpoint never came up.");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const targets = await getTargets();
const page = targets.find((target) => target.type === "page");
if (!page) throw new Error(`No page target: ${JSON.stringify(targets)}`);

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});

let nextId = 1;
const pending = new Map();
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
    return;
  }
  if (message.method === "Runtime.consoleAPICalled") {
    const text = message.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" ");
    console.log(`[console.${message.params.type}] ${text.slice(0, 400)}`);
  }
  if (message.method === "Runtime.exceptionThrown") {
    console.log(`[pageerror] ${JSON.stringify(message.params.exceptionDetails).slice(0, 600)}`);
  }
};

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

await send("Runtime.enable");
await send("Page.enable");
await send("Page.navigate", { url: PAGE_URL });

const started = Date.now();
let result = null;
while (Date.now() - started < TIMEOUT_MS) {
  const evaluated = await send("Runtime.evaluate", {
    expression: `window.__openfeaMeshProof && window.__openfeaMeshProof.${RESULT_FIELD} ? JSON.stringify(window.__openfeaMeshProof.${RESULT_FIELD}) : (window.__openfeaMeshProof ? 'HARNESS_LOADED' : 'NO_HARNESS')`,
    returnByValue: true
  });
  const value = evaluated.result?.result?.value;
  if (typeof value === "string" && value.startsWith("{")) {
    result = JSON.parse(value);
    break;
  }
  await sleep(1000);
}

if (!result) {
  console.log("MESHPROOF TIMEOUT — no result within budget");
  process.exit(2);
}
console.log(`MESHPROOF RESULT (${PROOF_MODE}):`);
console.log(JSON.stringify(result, null, 2));
// The bracket sample: a mesh by our own mesher that names all of its 17 faces.
if (PROOF_MODE === "bracket" && result.ok && (result.mesher !== "openfea" || result.faceIds.length !== 17 || !result.faceIds.every((id) => id.startsWith("face-")))) {
  console.log("BRACKETPROOF GATE FAILED: not meshed by our own mesher, or faces without a name.");
  process.exit(1);
}
// A-M3 STEP proof: a mesh by our own mesher, a support and a load that act on
// their own faces by face id, and a solve with reaction ~= applied load are
// part of the pass criteria.
const stepFaults = PROOF_MODE === "step" && result.ok ? stepProofFaults(result) : [];
if (stepFaults.length) {
  console.log(`STEPPROOF GATE FAILED: ${stepFaults.join("; ")}.`);
  process.exit(1);
}
// A-M4 run proof: a study with NO stored artifact must mesh (real phase
// events), then solve, and the results must be labeled as a local solve.
const runGateFailed = PROOF_MODE === "run" && result.ok
  && (!result.sawMeshingEvents || !result.sawSolveEvents || !result.completed
    || !result.meshedStudyStoredArtifact || result.results?.labeledLocal !== true);
if (runGateFailed) {
  console.log("RUNPROOF GATE FAILED: missing meshing/solve events, no stored artifact, or results not labeled local.");
  process.exit(1);
}
// Plan 036 R2.2 local sizing proof: the bore-wall rule reached our own mesher,
// refined the bore and not the ends, passed the preflight, and added about as
// many nodes as the estimate says (localSizingProof.ts).
if (PROOF_MODE === "localsizing" && result.ok && result.gatePassed !== true) {
  console.log(`LOCALSIZINGPROOF GATE FAILED: ${result.faults?.join("; ")}.`);
  process.exit(1);
}
process.exit(result.ok ? 0 : 1);
