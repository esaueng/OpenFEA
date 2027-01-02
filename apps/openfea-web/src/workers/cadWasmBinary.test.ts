// What happens when the file with the STEP reader and the mesher does not arrive.
// A site that lost it answers with its page and HTTP 200.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { createCadReader } from "@openfea/cad";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { meshFailure, previewFailure, repairFailure } from "../refusals";
import { cadProgram } from "./cadWasmBinary";

const PROGRAM = new Uint8Array(readFileSync(new URL("../../../../libs/openfea-cad/src/generated/cad.wasm", import.meta.url)));
const PACKED = gzipSync(PROGRAM);
const BLOCK = readFileSync(new URL("../../../../libs/openfea-mesh-intake/fixtures/box-with-bore.step", import.meta.url));
const page = () => new Response("<!doctype html><title>OpenFEA</title>", { headers: { "content-type": "text/html" } });
const answers = (...given: Array<() => Response | Promise<Response>>) => {
  const fetched = vi.fn((_url: string, _options: RequestInit) => Promise.resolve().then(() => given[Math.min(fetched.mock.calls.length, given.length) - 1]!()));
  vi.stubGlobal("fetch", fetched);
  return fetched;
};
const meshes = async (program: WebAssembly.Module) => (await createCadReader(program)).checkStep(BLOCK, { triangles: false });

beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("loading the STEP reader and mesher", { timeout: 60_000 }, () => {
  it.each([["compressed", PACKED], ["unpacked by the server", PROGRAM]])("takes the file %s", async (_, bytes) => {
    const fetched = answers(() => new Response(new Uint8Array(bytes)));
    expect(await meshes(await cadProgram())).toMatchObject({ solids: 1, faces: 7 });
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => Response | Promise<Response>, string]>([
    ["a page in place of the file", page, "something else came in its place"],
    ["an empty answer", () => new Response(""), "something else came in its place"],
    ["a missing file", () => new Response("Not found", { status: 404 }), "HTTP 404"],
    ["no connection", () => Promise.reject(new TypeError("Failed to fetch")), "no answer"],
    ["a compressed file that is cut off", () => new Response(new Uint8Array(PACKED.subarray(0, PACKED.length / 2))), "it did not arrive whole"],
    ["an unpacked file that is cut off", () => new Response(new Uint8Array(PROGRAM.subarray(0, PROGRAM.length / 2))), "it did not arrive whole"]
  ])("says what to do after %s", async (_, answer, why) => {
    const fetched = answers(answer);
    const error = await cadProgram().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ message: `The STEP reader and mesher could not be loaded (${why}). Check the connection, then reload the page and try again.` });
    expect(fetched).toHaveBeenCalledTimes(2);
    // Who waits for a mesh, a picture or a repair reads just that.
    for (const worded of [meshFailure, previewFailure, repairFailure]) expect(worded(error)).toBe(error);
  });

  // scripts/verify-offline-pwa.mjs does it with a service worker.
  it("asks once more, past what the service worker and the browser have kept", async () => {
    const fetched = answers(page, () => new Response(new Uint8Array(PACKED)));
    expect(await meshes(await cadProgram())).toMatchObject({ solids: 1 });
    const [[first, { cache }], [second, again]] = fetched.mock.calls as [[string, RequestInit], [string, RequestInit]];
    expect([cache, again.cache]).toEqual(["default", "reload"]);
    expect(second).toBe(`${first}?again`);
  });

  it("works when it is tried again after it failed", async () => {
    answers(page, page, () => new Response(new Uint8Array(PACKED)));
    await expect(cadProgram()).rejects.toThrow("could not be loaded");
    expect(await meshes(await cadProgram())).toMatchObject({ solids: 1 });
  });

  it("says that the browser is too old to unpack it", async () => {
    answers(() => new Response(new Uint8Array(PACKED)));
    vi.stubGlobal("DecompressionStream", undefined);
    await expect(cadProgram()).rejects.toThrow("This browser is too old to read and mesh parts.");
  });
});
