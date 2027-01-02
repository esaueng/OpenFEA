import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { parseJsonc } from "../../../scripts/verify-cloudflare-config.mjs";

function readJson(path: string) {
  return parseJsonc(readFileSync(resolve(__dirname, path), "utf8"), path) as {
    observability?: { issues?: { enabled?: boolean } };
    compatibility_flags?: string[];
    assets?: { run_worker_first?: string[] };
  };
}

describe("Cloudflare Worker performance config", () => {
  test("enables Worker Issues on the production service", () => {
    expect(readJson("../../../wrangler.jsonc").observability?.issues?.enabled).toBe(true);
  });

  test("runs the Worker script only for the app page, API and health routes", () => {
    // wrangler.containers.jsonc and wrangler.local-first.jsonc were removed
    // with the cloud retirement (B4b); only the production and static
    // configs remain.
    for (const configPath of ["../../../wrangler.jsonc", "../../../wrangler.static.jsonc"]) {
      const config = readJson(configPath);

      expect(config.assets?.run_worker_first).toEqual(["/", "/api/*", "/health", "/healthz"]);
      expect(config.compatibility_flags).toContain("nodejs_compat");
    }
  });

  test("ships immutable browser cache headers for fingerprinted assets", () => {
    const headersPath = resolve(__dirname, "../public/_headers");

    expect(existsSync(headersPath)).toBe(true);
    const headers = readFileSync(headersPath, "utf8");
    expect(headers).toContain("/assets/*");
    expect(headers).toContain("Cache-Control: public, max-age=31556952, immutable");
  });

  test("service-worker refresh hook is always revalidated", () => {
    const headersPath = resolve(__dirname, "../public/_headers");

    expect(existsSync(headersPath)).toBe(true);
    const headers = readFileSync(headersPath, "utf8");
    expect(headers).toContain("/sw-force-refresh.js");
    expect(headers).toContain("Cache-Control: no-cache");
  });

  test("uses generated Wrangler environment types instead of a hand-written Env", () => {
    const workerSource = readFileSync(resolve(__dirname, "index.ts"), "utf8");

    expect(workerSource).toContain("/// <reference types=\"./worker-configuration\"");
    expect(workerSource).not.toContain("type Env = {");
    expect(workerSource).toContain("satisfies ExportedHandler<Env>");
  });
});
