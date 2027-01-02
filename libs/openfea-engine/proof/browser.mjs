// Runs the proof in a browser: a page that allows only its own files and
// WebAssembly, is not cross-origin isolated, and has the package in a worker.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { build } from "esbuild";
import { qualification } from "./project.mjs";

const RULES = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'";

/** `launch(url)` opens the page and returns what closes it again. */
export async function proveInBrowser(folder, what, launch, timeoutMs) {
  const bundled = async (name) => (await build({ absWorkingDir: folder, entryPoints: [`proof/${name}.mjs`], bundle: true, format: "esm", write: false })).outputFiles[0].text;
  const js = { "/page.js": await bundled("page"), "/worker.js": await bundled("worker") };
  const lib = join(folder, "node_modules/@openfea/engine/lib");
  let done;
  const answer = new Promise((resolve) => (done = resolve));
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    const send = (type, body, status = 200) => response.writeHead(status, { "content-type": type, "content-security-policy": RULES, "cache-control": "no-store" }).end(body);
    if (pathname === "/result" && request.method === "POST") {
      const parts = [];
      request.on("data", (part) => parts.push(part)).on("end", () => {
        send("text/plain", "");
        done(JSON.parse(Buffer.concat(parts).toString("utf8")));
      });
    } else if (pathname === "/") send("text/html", '<!doctype html><title>Proof</title><script type="module" src="/page.js"></script>');
    else if (js[pathname]) send("text/javascript", js[pathname]);
    else if (/^\/(mesher|solver)\.wasm$/.test(pathname)) send("application/wasm", readFileSync(join(lib, pathname)));
    else if (/^\/bodies\/[\w.-]+\.json$/.test(pathname)) send("application/json", readFileSync(join(qualification, pathname)));
    else send("text/plain", "", 404);
  });
  await new Promise((resolve) => server.listen(Number(process.env.PORT ?? 5201), "127.0.0.1", resolve));
  let close = () => {};
  let timer;
  try {
    close = await launch(`http://127.0.0.1:${server.address().port}/?what=${what}`);
    const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`The browser gave no answer in ${timeoutMs / 1000} s.`)), timeoutMs)));
    const { error, measured, browser } = await Promise.race([answer, late]);
    if (error) throw new Error(`In the browser: ${error}`);
    return { ...(Array.isArray(measured) ? { rows: measured } : measured), browser };
  } finally {
    clearTimeout(timer);
    await close();
    server.closeAllConnections();
    server.close();
  }
}

/** The Chrome of the machine, as in the other browser checks of the repository. */
export function launchChrome(folder) {
  const candidates = [process.env.CHROME_BIN, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ...["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].map((name) => spawnSync("which", [name], { encoding: "utf8" }).stdout?.trim())];
  const binary = candidates.find((candidate) => candidate && existsSync(candidate));
  if (!binary) throw new Error("Chrome was not found. Set CHROME_BIN to a Chrome or Chromium executable.");
  return async (url) => {
    const profile = join(folder, "profile");
    mkdirSync(profile, { recursive: true });
    const child = spawn(binary, ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--no-sandbox", `--user-data-dir=${profile}`, url], { stdio: "ignore", detached: true });
    const gone = new Promise((resolve) => child.once("exit", resolve));
    return async () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // It ended by itself.
      }
      await gone;
    };
  };
}

/** Another browser by hand: `PLAYWRIGHT` names the folder of an installed `playwright-core`. */
export function launchPlaywright(name) {
  return async (url) => {
    const { default: playwright } = await import(join(process.env.PLAYWRIGHT, "index.js"));
    const browser = await playwright[name].launch();
    const page = await browser.newPage();
    page.on("pageerror", (error) => console.error(error.message));
    await page.goto(url);
    return () => browser.close();
  };
}
