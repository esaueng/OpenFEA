// Real-Chrome regression for STEP selection identity across detailed viewport
// and lightweight playback tessellation. The in-app harness generates exact
// analytic cylinders at 1, 25, and 500 mm, raycasts the cylindrical wall and
// top face, assigns a support/load, and checks both display LODs preserve the
// same B-rep face IDs and fingerprints.
//
// Multi-pick (plan 036 R1.2): at each LOD the wall and top hits go through the
// viewer's pick seam as Ctrl-click and Cmd-click, are saved as one named
// selection reused by a support and a load, and the wall is Ctrl-clicked off
// again. Both LODs must select the same two B-rep identities and persist the
// same named selection (face IDs and per-face fingerprints).
//
// Other ways to pick: a click on a bent result, a face behind the clicked one
// and a face that is not in sight give the same face ID and fingerprint as a
// plain click on that face, at both LODs.
//
// All of it runs twice: with OpenCASCADE, which reads STEP files by default, and
// with Remus on trial. The faces have to be the same.
//
// Usage (Node >= 22, Chrome installed):
//   pnpm verify:step-selection-browser
//
// Env: PORT (5198), CDP_PORT (9336), CHROME_BIN, PROOF_TIMEOUT_MS (120000).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT ?? 5198);
const CDP_PORT = Number(process.env.CDP_PORT ?? 9336);
const TIMEOUT_MS = Number(process.env.PROOF_TIMEOUT_MS ?? 120_000);
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const profileDir = mkdtempSync(join(tmpdir(), "openfea-step-selection-"));
const children = [];

function chromeBinary() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (existsSync(macChrome)) return macChrome;
  for (const candidate of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    const resolved = spawnSync("which", [candidate], { encoding: "utf8" });
    if (resolved.status === 0 && resolved.stdout.trim()) return resolved.stdout.trim();
  }
  throw new Error("Chrome was not found. Set CHROME_BIN to a Chrome or Chromium executable.");
}

function spawnChild(command, args, options = {}) {
  if (process.platform === "win32" && /msedge\.exe$/i.test(command)) args = [...args, "--edge-skip-compat-layer-relaunch"];
  // Windows cannot spawn pnpm.cmd directly without a shell. Run the pnpm
  // entry point inherited from the parent pnpm script with this Node runtime.
  if (process.platform === "win32" && command === "pnpm" && process.env.npm_execpath) {
    args = [process.env.npm_execpath, ...args];
    command = process.execPath;
  }
  const child = spawn(command, args, { detached: true, stdio: "ignore", ...options });
  children.push(child);
  return child;
}

function killChild(child) {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // Already stopped.
    }
  }
}

function cleanup() {
  for (const child of children) killChild(child);
  rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(2));

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(label, probe, timeoutMs = 30_000, intervalMs = 250) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await probe().catch(() => null);
    if (value) return value;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function connectCdp() {
  const target = await waitFor("Chrome DevTools endpoint", async () => {
    const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
    const targets = await response.json();
    return targets.find((candidate) => candidate.type === "page") ?? null;
  });
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let nextId = 1;
  const pending = new Map();
  const handlers = new Map();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
      return;
    }
    const handler = handlers.get(message.method);
    if (typeof handler === "function") handler(message.params);
  };
  return {
    send(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    on(method, handler) {
      handlers.set(method, handler);
    }
  };
}

async function evaluate(cdp, expression) {
  const response = await cdp.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (response.result?.exceptionDetails) {
    throw new Error(JSON.stringify(response.result.exceptionDetails).slice(0, 800));
  }
  return response.result?.result?.value;
}

/** The faces the proof picked, once all of it holds. */
async function provenIdentities(cdp, reader, consoleErrors, pageErrors) {
  const result = await waitFor(
    "STEP selection proof",
    async () => {
      const value = await evaluate(
        cdp,
        `location.search.endsWith("${reader}") && window.__openfeaStepSelectionProof?.lastResult ? JSON.stringify(window.__openfeaStepSelectionProof.lastResult) : null`
      );
      return value ? JSON.parse(value) : null;
    },
    TIMEOUT_MS,
    500
  );
  const page = await evaluate(
    cdp,
    `JSON.stringify({
      title: document.title,
      proofVisible: Boolean(document.getElementById("openfea-step-selection-proof")),
      frameworkOverlay: Boolean(document.querySelector("vite-error-overlay, #vite-plugin-checker-error-overlay"))
    })`
  ).then(JSON.parse);

  console.log(`STEP SELECTION BROWSER RESULT WITH ${reader}:`);
  console.log(JSON.stringify({ result, page, consoleErrors, pageErrors }, null, 2));

  const gates = [];
  if (!result.ok) gates.push(...result.failures);
  if (result.reader !== reader) gates.push(`the page read with ${result.reader}, expected ${reader}`);
  if (result.scales?.length !== 3) gates.push(`expected 3 model scales, received ${result.scales?.length ?? 0}`);
  for (const scale of result.scales ?? []) {
    for (const lod of ["detailed", "balanced"]) {
      const multiPick = scale[lod]?.multiPick;
      const expected = [scale.supportFaceId, scale.loadFaceId];
      if (JSON.stringify(multiPick?.faceIds) !== JSON.stringify(expected)) {
        gates.push(`${scale.diameterMm} mm ${lod} multi-pick selected ${JSON.stringify(multiPick?.faceIds)}, expected ${JSON.stringify(expected)}`);
      }
      if (JSON.stringify(multiPick?.namedSelection?.faceIds) !== JSON.stringify(expected)) {
        gates.push(`${scale.diameterMm} mm ${lod} named selection kept ${JSON.stringify(multiPick?.namedSelection?.faceIds)}`);
      }
      const fingerprints = [scale[lod]?.wall?.fingerprint, scale[lod]?.top?.fingerprint];
      if (JSON.stringify(multiPick?.namedSelection?.faceFingerprints) !== JSON.stringify(fingerprints)) {
        gates.push(`${scale.diameterMm} mm ${lod} named selection fingerprints did not match the picked faces`);
      }
      const { wall, top, bottom, otherPicks, besideRim } = scale[lod] ?? {};
      if (!besideRim || besideRim.wall !== wall?.faceId || besideRim.flat !== top?.faceId) {
        gates.push(`${scale.diameterMm} mm ${lod} clicks beside the rim picked ${JSON.stringify(besideRim)}, expected the wall ${wall?.faceId} and the top ${top?.faceId}`);
      }
      for (const [way, plain] of Object.entries({ wallOnResult: wall, topOnResult: top, behindTop: bottom, behindTopOnResult: bottom, notInSight: bottom })) {
        if (!plain?.faceId || JSON.stringify(otherPicks?.[way]) !== JSON.stringify(plain)) {
          gates.push(`${scale.diameterMm} mm ${lod} ${way} picked ${JSON.stringify(otherPicks?.[way])}, a plain click picks ${JSON.stringify(plain)}`);
        }
      }
    }
    if (JSON.stringify(scale.detailed?.multiPick) !== JSON.stringify(scale.balanced?.multiPick)) {
      gates.push(`${scale.diameterMm} mm multi-pick differed between detailed and playback LODs`);
    }
  }
  const { hole } = result;
  for (const lod of ["detailed", "balanced"]) {
    if (!hole || hole[lod].wall !== hole.wallId || !hole.flatIds.includes(hole[lod].flat) || hole[lod].flat !== hole.detailed.flat) {
      gates.push(`${lod} clicks beside the rim of a hole picked ${JSON.stringify(hole?.[lod])}, expected the wall ${hole?.wallId} and the face around the hole`);
    }
  }
  if (!page.title.startsWith("STEPSELECTION OK")) gates.push(`unexpected page title: ${page.title}`);
  if (!page.proofVisible) gates.push("proof result was not rendered into the page");
  if (page.frameworkOverlay) gates.push("Vite framework error overlay was visible");
  if (consoleErrors.length) gates.push(`browser console errors: ${consoleErrors.join(" | ")}`);
  if (pageErrors.length) gates.push(`uncaught page errors: ${pageErrors.join(" | ")}`);
  if (gates.length) throw new Error(`${reader}: ${gates.join(" | ")}`);
  return result.scales.map(({ diameterMm, detailed: { wall, top, bottom } }) => ({ diameterMm, wall, top, bottom }));
}

async function run() {
  spawnChild(
    "pnpm",
    // Vite's lock also counts a server that was just killed. The port is this script's own, so it may run beside others.
    ["--filter", "@openfea/web", "exec", "vite", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort", "--bypass-lock"],
    { cwd: repoRoot }
  );
  await waitFor("Vite server", async () => (await fetch(`http://127.0.0.1:${PORT}/`)).ok);

  spawnChild(chromeBinary(), [
    "--headless=new",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${CDP_PORT}`,
    "about:blank"
  ]);
  const cdp = await connectCdp();
  const consoleErrors = [];
  const pageErrors = [];
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  cdp.on("Runtime.consoleAPICalled", (params) => {
    if (params.type !== "error") return;
    consoleErrors.push(params.args.map((argument) => argument.value ?? argument.description ?? "").join(" "));
  });
  cdp.on("Runtime.exceptionThrown", (params) => {
    pageErrors.push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? "Unknown page error");
  });

  const identities = [];
  for (const reader of ["opencascade", "remus"]) {
    const { identifier } = (await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem("opencae.step.reader", "${reader}")` })).result;
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${PORT}/?stepSelectionProof=${reader}` });
    identities.push(await provenIdentities(cdp, reader, consoleErrors, pageErrors));
    await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
  const [openCascade, remus] = identities.map((faces) => JSON.stringify(faces));
  if (openCascade !== remus) throw new Error(`Remus gave other faces: ${remus}, expected ${openCascade}`);
  await cdp.send("Browser.close");
  await sleep(1000);
}

try {
  await run();
  console.log("STEPSELECTION OK: wall support and top-face load remained mapped across 1, 25, and 500 mm detailed/playback meshes; Ctrl/Cmd multi-pick of wall + top kept both B-rep identities and fingerprints at both LODs; picks on a bent result, behind another face and out of sight gave the same faces as plain clicks; clicks beside the rim of a cylinder and of a hole took the face seen there; Remus gave the same faces as OpenCASCADE.");
  process.exit(0);
} catch (error) {
  console.error(`STEPSELECTION FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(String(error instanceof Error ? error.message : error).startsWith("Timed out") ? 2 : 1);
}
