// Offline PWA proof (plan Workstream C): the app must GENUINELY work with no
// network. Two-part evidence, one self-contained run:
//
// 1. Dist audit — parse the Workbox precache manifest out of dist/sw.js and
//    assert it covers every JS/CSS chunk, the app shell, and the wasm assets
//    (openfea-cad-<hash>.wasm.gz + occt wasm), and that no file of Gmsh is in
//    the build. It meshed for the app until January 2027.
// 2. Browser proof — spawn `vite preview` + headless Chrome, load the app
//    once online, wait for the service worker to activate (= full precache,
//    wasm included) and for the footer to say "Works offline". The cache holds
//    a file of Gmsh from an older version before that, and has to lose it.
//    Verify that
//    health/API navigations still reach the fixture origin as uncached JSON,
//    rather than the service-worker app shell. Then put a web page in the
//    place of the stored openfea-cad-<hash>.wasm.gz: with the server a STEP part
//    still has to be meshed, without it the user has to read why not. Put the
//    good copy back. KILL the
//    server, force CDP network emulation offline, reload ?meshProof=run and
//    run the bracket study end-to-end (wasm mesh -> local solve), then
//    ?meshProof=step, a STEP part that our own mesher meshes, and
//    ?meshProof=localsizing, the same with finer elements on a face, while
//    logging every network event. Pass requires zero successful fetches from
//    the network (every response served by the SW) and the solve's reaction
//    matching the 1,000 N the bracket sample applies.
//
// Usage (Node >= 22 for global WebSocket + fetch; Chrome installed):
//   VITE_BROWSER_PROOF=1 pnpm --filter @openfea/web build
//   node scripts/verify-offline-pwa.mjs
// Env: PORT (5200), CDP_PORT (9334), CHROME_BIN, PROOF_TIMEOUT_MS (240000).
// The default ports differ from every other browser verifier so proofs can run side by side.
// Exit codes: 0 proof ok, 1 gate failed, 2 timeout.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT ?? 5200);
const CDP_PORT = Number(process.env.CDP_PORT ?? 9334);
const TIMEOUT_MS = Number(process.env.PROOF_TIMEOUT_MS ?? 240_000);
// The load of the bracket sample (apps/openfea-web/src/sampleStudies.ts).
const APPLIED_NEWTONS = 1_000;

const CAD_WASM = /(^|\/)openfea-cad-[^/]*\.wasm\.gz$/;
/** Takes the place of the mesh worker in a build with VITE_WASM_MESHING=0. */
const MESHING_IS_OFF = /(^|\/)meshWorkerClient\.disabled-[^/]*\.js$/;
/** What somebody reads who has no good copy of it and no connection (cadWasmBinary.ts). */
const NO_CAD_WASM = "The STEP reader and mesher could not be loaded (no answer). Check the connection, then reload the page and try again.";
const GMSH_FILE = /gmsh/i;
/** What an installed older version kept for meshing. */
const OLD_GMSH_FILE = "/assets/gmsh-core-HGUso1mk.wasm.gz";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const distDir = join(repoRoot, "apps/openfea-web/dist");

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

function fail(message) {
  console.error(`OFFLINEPROOF FAIL: ${message}`);
  process.exitCode = 1;
}

function listDistFiles(dir, base = dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...listDistFiles(path, base));
    else files.push(relative(base, path));
  }
  return files;
}

// ── Phase 1: dist audit (closeBundle ordering trap) ────────────────────────
function auditDist() {
  const swSource = readFileSync(join(distDir, "sw.js"), "utf8");
  const manifestMatch = swSource.match(/precacheAndRoute\((\[.*?\])\s*,/s);
  if (!manifestMatch) throw new Error("dist/sw.js has no precacheAndRoute([...]) manifest.");
  const entries = JSON.parse(manifestMatch[1].replace(/([{,])(\w+):/g, (_all, sep, key) => `${sep}${JSON.stringify(key)}:`));
  const precached = new Set(entries.map((entry) => entry.url.replace(/^\.?\//, "").split("?")[0]));

  const distFiles = listDistFiles(distDir);
  const swMachinery = /(^|\/)(sw\.js|workbox-[^/]*\.js|registerSW\.js)$/;
  const required = distFiles
    .filter((file) => !swMachinery.test(file))
    .filter((file) => /\.(js|mjs|css|html|png|wasm|wasm\.gz|webmanifest)$/.test(file));

  const missing = required.filter((file) => !precached.has(file));
  const ofGmsh = [...new Set([...precached, ...distFiles])].filter((file) => GMSH_FILE.test(file));
  const meshes = !distFiles.some((file) => MESHING_IS_OFF.test(file));

  console.log(`[dist] precache entries: ${entries.length}`);
  console.log(`[dist] wasm entries: ${[...precached].filter((url) => url.includes(".wasm")).join(", ") || "(none)"}`);
  if (missing.length) throw new Error(`precache manifest is missing required offline assets: ${missing.join(", ")}`);
  if (ofGmsh.length) throw new Error(`files of Gmsh are in the build: ${ofGmsh.join(", ")}`);
  if (!distFiles.some((file) => CAD_WASM.test(file))) throw new Error("openfea-cad-*.wasm.gz, with the STEP reader and the mesher, is not in the build.");
  console.log("[dist] audit OK: shell + all chunks + wasm assets precached; nothing of Gmsh.");
  return meshes;
}

// ── Process + CDP helpers ───────────────────────────────────────────────────
const children = [];
const scratchDirs = [];
// detached => own process group, so killChild(-pid) takes wrapper AND
// grandchildren with it (npx/pnpm wrappers otherwise leave the real server
// alive, which would fake the "offline" phase).
function spawnChild(command, args, options = {}) {
  const child = spawn(command, args, { stdio: "ignore", detached: true, ...options });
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
      /* already gone */
    }
  }
}
function cleanup() {
  for (const child of children) killChild(child);
  for (const directory of scratchDirs) rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(2));

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(label, probe, timeoutMs = 30_000, intervalMs = 500) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await probe().catch(() => null);
    if (value) return value;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function connectCdp() {
  const targets = await waitFor("Chrome DevTools endpoint", async () => {
    const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
    const list = await response.json();
    return list.find((target) => target.type === "page") ?? null;
  });
  const ws = new WebSocket(targets.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let nextId = 1;
  const pending = new Map();
  const eventHandlers = new Map();
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
      return;
    }
    const handler = eventHandlers.get(message.method);
    if (typeof handler === "function") handler(message.params);
  };
  return {
    send: (method, params = {}) =>
      new Promise((resolve) => {
        const id = nextId++;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      }),
    on: (method, handler) => eventHandlers.set(method, handler)
  };
}

async function evaluate(cdp, expression) {
  const evaluated = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (evaluated.result?.exceptionDetails) throw new Error(JSON.stringify(evaluated.result.exceptionDetails).slice(0, 400));
  return evaluated.result?.result?.value;
}

// ── Phase 2: browser proof ──────────────────────────────────────────────────
async function browserProof() {
  // Vite normally serves the SPA shell for these paths itself. Give the test
  // origin Worker-like JSON routes so a service-worker fallback cannot hide a
  // broken health/API navigation. Worker unit tests cover the real handlers.
  const fixtureDir = mkdtempSync(join(tmpdir(), "openfea-offline-origin-"));
  scratchDirs.push(fixtureDir);
  const fixtureConfig = join(fixtureDir, "vite.config.mjs");
  writeFileSync(fixtureConfig, `
import config from ${JSON.stringify(join(repoRoot, "apps/openfea-web/vite.config.ts"))};
export default { ...config, plugins: [...config.plugins, {
  name: "offline-proof-worker-routes",
  configurePreviewServer(server) {
    const askedForCad = [];
    server.middlewares.use((request, response, next) => {
      const path = new URL(request.url, "http://proof.invalid").pathname;
      if (/\\/openfea-cad-[^/]*\\.wasm\\.gz$/.test(path)) askedForCad.push(request.url);
      const bodies = {
        "/__offline_proof_cad__": askedForCad,
        "/health": { ok: true, mode: "cloudflare-worker", service: "openfea-web", solverRuntime: "browser-openfea-core" },
        "/healthz": { status: "ok", service: "openfea" },
        "/api/__offline_proof__": { error: "Worker route not found" }
      };
      if (!Object.hasOwn(bodies, path)) return next();
      response.statusCode = path.startsWith("/api/") ? 404 : 200;
      response.setHeader("Content-Type", "application/json; charset=utf-8");
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("X-OpenFEA-Proof-Network", "1");
      response.end(JSON.stringify(bodies[path]));
    });
  }
}] };
`);
  const preview = spawnChild("npx", ["vite", "preview", "--config", fixtureConfig, "--port", String(PORT), "--strictPort"], {
    cwd: join(repoRoot, "apps/openfea-web")
  });
  await waitFor("preview server", async () => (await fetch(`http://localhost:${PORT}/`)).ok);
  console.log(`[serve] vite preview on :${PORT}`);

  const profileDir = mkdtempSync(join(tmpdir(), "openfea-offline-proof-"));
  scratchDirs.push(profileDir);
  const chrome = spawnChild(chromeBinary(), [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${CDP_PORT}`,
    "about:blank"
  ]);
  const cdp = await connectCdp();
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Network.enable");

  // Network evidence log; only consulted after the offline flip.
  let offline = false;
  const requests = new Map();
  const postOfflineResponses = [];
  const postOfflineFailures = [];
  const onlineDocuments = [];
  cdp.on("Network.requestWillBeSent", (params) => {
    requests.set(params.requestId, params.request.url);
  });
  cdp.on("Network.responseReceived", (params) => {
    if (!offline) {
      if (params.type === "Document") onlineDocuments.push({ requestId: params.requestId, ...params.response });
      return;
    }
    postOfflineResponses.push({
      url: params.response.url,
      status: params.response.status,
      fromServiceWorker: params.response.fromServiceWorker === true,
      fromCache: params.response.fromDiskCache === true || params.response.fromPrefetchCache === true
    });
  });
  cdp.on("Network.loadingFailed", (params) => {
    if (!offline) return;
    postOfflineFailures.push({ url: requests.get(params.requestId) ?? "(unknown)", error: params.errorText });
  });

  // A returning user: an older version left a file of Gmsh in the cache of the app.
  await cdp.send("Page.navigate", { url: `http://localhost:${PORT}/openfea-logo.png` });
  await waitFor("an older cache", () => evaluate(cdp, `(async () => {
    if (location.pathname !== "/openfea-logo.png") return false;
    const cache = await caches.open("workbox-precache-v2-" + location.origin + "/");
    await cache.put("${OLD_GMSH_FILE}", new Response("old"));
    return true;
  })()`));

  // Online pass: install the SW, wait for full precache + honest indicator.
  await cdp.send("Page.navigate", { url: `http://localhost:${PORT}/` });
  const cacheReport = await waitFor(
    "service worker activation + full precache",
    async () => {
      const report = await evaluate(
        cdp,
        `(async () => {
          const registration = await navigator.serviceWorker.getRegistration();
          if (!registration || !registration.active) return null;
          const urls = [];
          for (const cacheName of await caches.keys()) {
            const cache = await caches.open(cacheName);
            for (const request of await cache.keys()) urls.push(new URL(request.url).pathname);
          }
          return JSON.stringify({ scope: registration.scope, cached: urls.sort() });
        })()`
      );
      return report ? JSON.parse(report) : null;
    },
    120_000,
    1_000
  );
  const cached = new Set(cacheReport.cached);
  const cachedMesher = cacheReport.cached.filter((url) => CAD_WASM.test(url));
  const cachedOcct = cacheReport.cached.filter((url) => /occt-import-js-.*\.wasm$/.test(url));
  if (!cached.has("/index.html")) throw new Error("SW active but /index.html not in CacheStorage.");
  if (!cachedMesher.length) throw new Error("SW active but no openfea-cad-*.wasm.gz in CacheStorage.");
  if (!cachedOcct.length) throw new Error("SW active but no occt-import-js-*.wasm in CacheStorage.");
  const ofGmsh = cacheReport.cached.filter((url) => GMSH_FILE.test(url));
  if (ofGmsh.length) throw new Error(`SW active, and files of Gmsh are still cached: ${ofGmsh.join(", ")}`);
  console.log(`[online] SW active; ${cacheReport.cached.length} cached URLs incl. ${cachedMesher[0]} and ${cachedOcct[0]}, and the older file of Gmsh is gone`);

  const footerText = await waitFor(
    "footer offline indicator",
    () => evaluate(cdp, `document.querySelector(".start-footer .local-runtime")?.textContent ?? ""`).then((text) => (text.includes("Works offline") ? text : null)),
    30_000,
    500
  );
  console.log(`[online] footer: "${footerText.trim()}"`);

  await waitFor("service-worker control", () => evaluate(cdp, "Boolean(navigator.serviceWorker.controller)"));
  for (const path of ["/health", "/health?probe=browser", "/healthz", "/healthz?probe=browser", "/api/__offline_proof__"]) {
    const before = onlineDocuments.length;
    await cdp.send("Page.navigate", { url: `http://localhost:${PORT}${path}` });
    const response = await waitFor(`network navigation ${path}`, async () => onlineDocuments.slice(before).find((entry) => {
      const url = new URL(entry.url);
      return url.pathname + url.search === path;
    }));
    const expectedStatus = path.startsWith("/api/") ? 404 : 200;
    const headers = Object.fromEntries(Object.entries(response.headers).map(([key, value]) => [key.toLowerCase(), value]));
    if (response.status !== expectedStatus || response.fromServiceWorker || response.mimeType !== "application/json" || headers["x-openfea-proof-network"] !== "1" || headers["cache-control"] !== "no-store") {
      throw new Error(`Server navigation ${path} was intercepted or cached: ${JSON.stringify({ status: response.status, mimeType: response.mimeType, fromServiceWorker: response.fromServiceWorker, headers })}`);
    }
    const body = await waitFor(`JSON body for ${path}`, async () => {
      const result = await cdp.send("Network.getResponseBody", { requestId: response.requestId });
      return result.result?.body;
    });
    const json = JSON.parse(body);
    const validBody = path.startsWith("/healthz") ? json.status === "ok"
      : path.startsWith("/health") ? json.ok === true
        : json.error === "Worker route not found";
    if (!validBody) {
      throw new Error(`Unexpected server navigation response for ${path}: ${body}`);
    }
    console.log(`[online] ${path}: network JSON ${response.status}, no-store, not served by SW`);
  }

  const proofRun = async (label, mode, field) => {
    await cdp.send("Page.navigate", { url: `http://localhost:${PORT}/?meshProof=${mode}` });
    return waitFor(
      label,
      async () => {
        const value = await evaluate(cdp, `window.__openfeaMeshProof?.${field} ? JSON.stringify(window.__openfeaMeshProof.${field}) : null`);
        return value ? JSON.parse(value) : null;
      },
      TIMEOUT_MS,
      1_000
    );
  };

  // A stored copy that is no good, as a site leaves it that answered with its page.
  // The service worker gives it to every request for that address.
  const askedForCad = async () => (await fetch(`http://localhost:${PORT}/__offline_proof_cad__`)).json();
  const storedCad = (does) => evaluate(cdp, `(async () => {
    const [precache] = (await caches.keys()).filter((name) => name.startsWith("workbox-precache"));
    const cache = await caches.open(precache), good = await caches.open("offline-proof-good-copy");
    const entry = (await cache.keys()).find(({ url }) => ${CAD_WASM}.test(new URL(url).pathname));
    ${does}
  })()`);
  await storedCad(`
    await good.put(entry, await cache.match(entry));
    await cache.put(entry, new Response("<!doctype html><title>OpenFEA</title>", { headers: { "content-type": "text/html" } }));`);
  const askedBefore = (await askedForCad()).length;
  const healed = await proofRun("STEP mesh with a bad stored copy", "step", "lastStepResult");
  const askedAgain = (await askedForCad()).slice(askedBefore);
  console.log(`[bad copy, online] STEP part: mesher ${healed.mesher}, ${healed.nodeCount} nodes; the server was asked for ${askedAgain.join(", ") || "nothing"}${healed.ok ? "" : `; ${healed.error}`}`);
  if (!healed.ok || healed.mesher !== "openfea") throw new Error(`a bad stored copy of the STEP reader and mesher stops it, although the server has a good one: ${healed.error?.split("\n")[0] ?? healed.mesher}`);
  if (!askedAgain.length || askedAgain.some((url) => !url.endsWith("?again"))) throw new Error(`the server was asked for ${JSON.stringify(askedAgain)} and not for the second address alone.`);
  const keptAgain = await evaluate(cdp, `(async () => (await Promise.all((await caches.keys()).map(async (name) => (await (await caches.open(name)).keys()).map(({ url }) => url)))).flat().filter((url) => url.includes("?again")))()`);
  if (keptAgain.length) throw new Error(`the service worker stored the second address: ${keptAgain.join(", ")}`);

  // Go offline for real: dead server + CDP network emulation.
  killChild(preview);
  const serverDead = await waitFor(
    "preview server to die",
    () =>
      fetch(`http://localhost:${PORT}/`).then(
        () => null,
        () => true
      ),
    10_000,
    250
  ).catch(() => false);
  if (!serverDead) throw new Error("preview server still reachable after kill; offline proof would be meaningless.");
  await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  offline = true;
  console.log("[offline] preview server killed + CDP network emulation offline:true");

  const unhealed = await proofRun("offline STEP mesh with a bad stored copy", "step", "lastStepResult");
  console.log(`[bad copy, offline] ${unhealed.ok ? "meshed" : unhealed.error?.split("\n")[0]}`);
  if (unhealed.ok || !unhealed.error?.startsWith(NO_CAD_WASM)) throw new Error(`without a good copy and a connection the user does not read "${NO_CAD_WASM}"`);
  await storedCad(`await cache.put(entry, await good.match(entry)); await caches.delete("offline-proof-good-copy");`);

  // Offline pass: reload straight into the production run proof.
  const result = await proofRun("offline bracket mesh+solve run", "run", "lastRunResult");
  console.log("[offline] run result:", JSON.stringify(result, null, 2));
  const step = await proofRun("offline STEP mesh+solve", "step", "lastStepResult");
  console.log(`[offline] STEP part: mesher ${step.mesher}, ${step.nodeCount} nodes, reaction ${step.solve?.reactionForce} N${step.ok ? "" : `, ${step.error}`}`);
  const sized = await proofRun("offline mesh with a local size", "localsizing", "lastLocalSizingResult");
  console.log(`[offline] local size: mesher ${sized.mesher}, ${sized.localElementCount} elements against ${sized.uniformElementCount}${sized.ok ? "" : `, ${sized.error}`}`);
  const networkServed = postOfflineResponses.filter((entry) => !entry.fromServiceWorker && /^https?:/.test(entry.url));
  console.log(`[offline] responses: ${postOfflineResponses.length} total, ${postOfflineResponses.filter((entry) => entry.fromServiceWorker).length} from SW, ${networkServed.length} from network`);
  console.log(`[offline] failed fetches (expected for third-party beacons): ${postOfflineFailures.length}`);
  for (const entry of postOfflineFailures.slice(0, 5)) console.log(`  [failed] ${entry.url} (${entry.error})`);

  const gates = [];
  if (networkServed.length) gates.push(`network-served responses after offline flip: ${networkServed.map((entry) => entry.url).join(", ")}`);
  if (!result.ok || !result.completed) gates.push(`run did not complete offline: ${result.error ?? "unknown"}`);
  if (!step.ok || step.mesher !== "openfea" || step.solve?.reactionMatchesApplied !== true) gates.push(`the STEP part was not meshed by our own mesher and solved offline: ${step.error ?? step.solve?.reason ?? step.mesher}`);
  if (!sized.ok || sized.gatePassed !== true) gates.push(`our own mesher did not mesh with a local size offline: ${sized.error ?? sized.faults?.join("; ")}`);
  if (!result.sawMeshingEvents) gates.push("no meshing phase events (wasm mesh did not run)");
  if (!result.sawSolveEvents) gates.push("no solve phase events");
  if (result.results?.labeledLocal !== true) gates.push("results not labeled as local browser solve");
  const reaction = result.results?.reactionForce;
  if (typeof reaction !== "number" || Math.abs(reaction - APPLIED_NEWTONS) / APPLIED_NEWTONS > 0.01) {
    gates.push(`reaction ${reaction ?? "n/a"} N does not match applied ${APPLIED_NEWTONS} N`);
  }
  // Chrome keeps writing its profile until it exits.
  killChild(chrome);
  rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (gates.length) throw new Error(gates.join(" | "));

  console.log(`OFFLINEPROOF OK: shell + meshWorker + our own mesher + solve all served by the service worker with the server dead;` +
    ` reaction ${reaction.toFixed(1)}/${APPLIED_NEWTONS} N, maxStress ${result.results?.maxStress?.toFixed(2)} ${result.results?.maxStressUnits ?? ""}.`);
}

try {
  const meshes = auditDist();
  if (!meshes) {
    console.log("OFFLINEPROOF NOTE: flag-off dist (VITE_WASM_MESHING=0) — dist audit only, browser proof needs the default build.");
    process.exit(0);
  }
  await browserProof();
  process.exit(0);
} catch (error) {
  if (String(error?.message ?? error).startsWith("Timed out")) {
    console.error(`OFFLINEPROOF TIMEOUT: ${error.message}`);
    process.exit(2);
  }
  fail(error?.message ?? String(error));
  process.exit(1);
}
