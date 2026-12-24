// Browser proof for scripts that Chrome aborts while they load
// (docs/architecture/module-load-failures.md). Drives a running Chrome over
// CDP, aborts chosen script requests with the error that Chrome reports for
// the real fault (net::ERR_ABORTED), and requires the app to end up on screen:
//
// - lazy:       the workspace chunk is aborted once -> the workspace opens.
// - dependency: a static import of that chunk is aborted once -> same.
// - startup:    a static import of the entry is aborted once -> the start
//               screen shows. No import() covers the entry graph.
// - gone:       that import never loads -> a message with a reload button,
//               not a blank page.
//
// The aborts are injected here on purpose. The mesh proofs next to this one
// run without injection, so they still show the fault when it happens.
//
// Run by scripts/run-wasm-mesh-browser.mjs. Env: CDP_PORT (9333), PAGE_URL.
// Exit codes: 0 every case recovered, 1 otherwise.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createCdpClient } from "./browser-cdp.mjs";

const CDP_PORT = Number(process.env.CDP_PORT ?? 9333);
const PAGE_URL = process.env.PAGE_URL ?? "http://127.0.0.1:5196/";
const assetsDir = fileURLToPath(new URL("../apps/openfea-web/dist/assets/", import.meta.url));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const staticImports = (file) => [...readFileSync(assetsDir + file, "utf8").matchAll(/(?:from|import)\s*["'`]\.\/([^"'`]+\.js)["'`]/g)].map((match) => match[1]);
const chunk = (name) => {
  const file = readdirSync(assetsDir).find((candidate) => candidate.startsWith(`${name}-`) && candidate.endsWith(".js"));
  if (!file) throw new Error(`dist/assets has no ${name} chunk.`);
  return file;
};

const entry = (await (await fetch(PAGE_URL)).text()).match(/<script type="module"[^>]+src="\/assets\/([^"]+\.js)"/)?.[1];
if (!entry) throw new Error("The page has no entry script.");
const entryImport = staticImports(entry)[0];
const workspace = chunk("WorkspaceApp");
const entryGraph = new Set([entry]);
for (const file of entryGraph) staticImports(file).forEach((imported) => entryGraph.add(imported));
const workspaceImport = staticImports(workspace).find((file) => !entryGraph.has(file));
if (!entryImport || !workspaceImport) throw new Error("The build no longer has the static imports that this proof aborts.");

const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
const socket = new WebSocket(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
const cdp = createCdpClient(socket);
const evaluate = async (expression) => (await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;

let aborting = null;
let aborted = 0;
cdp.on("Fetch.requestPaused", ({ requestId, request }) => {
  const abort = aborting && request.url.endsWith(`/${aborting.file}`) && aborted < aborting.times;
  if (abort) aborted += 1;
  void cdp.send(abort ? "Fetch.failRequest" : "Fetch.continueRequest", { requestId, ...(abort ? { errorReason: "Aborted" } : {}) });
});
await cdp.send("Runtime.enable");
await cdp.send("Page.enable");
await cdp.send("Network.enable");
// Requests that the service worker or a cache answers never reach Fetch.
await cdp.send("Network.setBypassServiceWorker", { bypass: true });
await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Script" }] });

async function shows(expression, timeoutMs = 10_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await evaluate(`Boolean(${expression})`) === true) return true;
    await sleep(100);
  }
  return false;
}
const START_SCREEN = `document.querySelector(".start-page .start-footer")`;
const SAMPLE = `[...document.querySelectorAll(".start-page button")].find((button) => /^Bracket, Static stress/.test(button.getAttribute("aria-label") ?? button.textContent))`;
const WORKSPACE = `document.querySelector(".app-shell") && !document.querySelector(".app-crash")`;

const cases = [
  { name: "lazy", file: workspace, times: 1, open: true, expect: WORKSPACE },
  { name: "dependency", file: workspaceImport, times: 1, open: true, expect: WORKSPACE },
  { name: "startup", file: entryImport, times: 1, expect: START_SCREEN },
  { name: "gone", file: entryImport, times: Infinity, expect: `document.querySelector("#root [role=alert] button")?.textContent === "Reload OpenFEA"` }
];
let failed = false;
for (const { name, file, times, open, expect } of cases) {
  aborting = null;
  await cdp.send("Page.navigate", { url: "about:blank" });
  await cdp.send("Storage.clearDataForOrigin", { origin: new URL(PAGE_URL).origin, storageTypes: "local_storage,indexeddb" });
  aborting = { file, times };
  aborted = 0;
  await cdp.send("Page.navigate", { url: PAGE_URL });
  const opened = !open || (await shows(SAMPLE) && await evaluate(`${SAMPLE}.click(), true`));
  const ok = opened && await shows(expect);
  // An abort that never happened would make the case pass for nothing.
  const passed = ok && aborted > 0;
  failed ||= !passed;
  console.log(`[recovery] ${name}: ${file} aborted ${aborted}x -> ${passed ? "OK" : "FAILED"}`);
  if (!passed) console.log(`  root: ${await evaluate(`document.getElementById("root")?.textContent.slice(0, 200) || "(blank page)"`)}`);
}
await cdp.send("Fetch.disable");
process.exit(failed ? 1 : 0);
