import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { loadModule } from "./loadModule";

const SOURCE_ROOT = resolve(__dirname, "..");
const aborted = () => new TypeError("Failed to fetch dynamically imported module: https://example.test/assets/CadViewer.js");

afterEach(() => { vi.restoreAllMocks(); });

describe("loadModule", () => {
  test("loads a chunk once when nothing fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const load = vi.fn(async () => ({ part: "viewer" }));

    await expect(loadModule(load)).resolves.toEqual({ part: "viewer" });
    expect(load).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  test("loads an aborted chunk a second time and reports the first failure", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = aborted();
    const load = vi.fn(async () => ({ part: "viewer" })).mockRejectedValueOnce(error);

    await expect(loadModule(load)).resolves.toEqual({ part: "viewer" });
    expect(load).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), error);
  });

  test("gives up after the second failure", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const last = aborted();
    const load = vi.fn(async () => ({})).mockRejectedValueOnce(aborted()).mockRejectedValueOnce(last);

    await expect(loadModule(load)).rejects.toBe(last);
    expect(load).toHaveBeenCalledTimes(2);
  });

  test("is the only way the app imports a chunk", () => {
    const bare: string[] = [];
    for (const name of readdirSync(SOURCE_ROOT, { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/u.test(name) || /\.(?:test|d)\.tsx?$/u.test(name)) continue;
      const path = join(SOURCE_ROOT, name);
      readFileSync(path, "utf8").split("\n").forEach((line, index) => {
        if (/^\s*(?:\/\/|\/?\*)/u.test(line)) return;
        // What is left after the helper and the types is a bare import().
        const rest = line.replace(/loadModule\(\(\) => import\(/gu, "").replace(/typeof import\(/gu, "").replace(/\bimport\("[^"]+"\)\.[A-Z]/gu, "");
        if (/\bimport\(/u.test(rest)) bare.push(`${relative(SOURCE_ROOT, path)}:${index + 1}`);
      });
    }
    expect(bare).toEqual([]);
  });
});
