// The rule beside the solver, which refuses such supports only once the part is meshed.
import { expect, test, vi } from "vitest";
import * as intake from "@openfea/mesh-intake";
import { generateDisjointBarsStep, generateSeriesBarsStep, generateTouchingTBarStep } from "../../../libs/openfea-mesh-intake/src/stepFixtures";
import { elastic, face, fixed, fixturePart, force, moved, runOutcome, samplePart, stepPart, studyOf, symmetry, type Part, type Setup, type Vec3 } from "./freeMotion.testSupport";
import { partShape } from "./partShape";
import { readStepFileForDisplay } from "./stepDisplayTessellation";
import { supportConflictOf } from "./supportConflicts";
import { loadCadReaderFromDisk } from "./testing/cadReader";
import { runMeshOperation } from "./workers/meshOperations";

vi.stubGlobal("Worker", class {});
vi.mock("./workers/meshWorkerClient", () => ({
  meshStepFileInWorker: (payload: never) => runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, loadCadReaderFromDisk),
  meshGeoScriptInWorker: (payload: never) => runMeshOperation(intake, { id: "1", operation: "meshGeoScript", payload }, () => {}),
  cancelMeshWork: () => {}
}));
vi.mock("./workers/stepDisplayWorkerClient", () => ({
  readStepFileInDisplayWorker: async (content: Uint8Array) => {
    const { default: occtImport } = await import("occt-import-js");
    return readStepFileForDisplay(await occtImport(), content);
  }
}));

const Z: Vec3 = [0, 0, 1];
const PARTS = {
  bore: () => fixturePart("box-with-bore", 20),
  tied: async () => stepPart(await generateSeriesBarsStep(), 12),
  touching: async () => stepPart(await generateSeriesBarsStep(), 12),
  tee: async () => stepPart(await generateTouchingTBarStep(), 12),
  apart: async () => stepPart(await generateDisjointBarsStep(), 12),
  bracket: () => samplePart("bracket", 16)
};
const parts = new Map<string, Promise<Part>>();
const partOf = (name: keyof typeof PARTS) => parts.get(name) ?? parts.set(name, PARTS[name]()).get(name)!;

test.each<[string, keyof typeof PARTS, Setup["supports"], [string, string, string] | null]>([
  ["one face, two distances", "bore", [moved(face(0), "x", 0.1), moved(face(0), "x", 0.2)], ["support-0", "support-1", "x"]],
  ["one face, the same distance twice", "bore", [moved(face(0), "x", 0.1), moved(face(0), "x", 0.1), fixed(face(0), "y", "z")], null],
  ["one face, two distances along different axes", "bore", [moved(face(0), "x", 0.1), moved(face(0), "y", 0.2), fixed(face(0), "z")], null],
  ["a fixed face that is moved", "bore", [moved(face(0), "z", 0.1), fixed(face(0))], ["support-1", "support-0", "z"]],
  ["a face beside a fixed one, moved", "bore", [fixed(face(0)), moved(face(4), "z", 0.1)], ["support-0", "support-1", "z"]],
  ["the face across from a fixed one, moved", "bore", [fixed(face(0)), moved(face(5), "z", 0.1)], null],
  ["a hole moved, whose rim is on a held face", "bore", [symmetry(face(4)), moved(face(6), "z", 0.1), fixed(face(0), "x", "y")], ["support-0", "support-1", "z"]],
  ["a held face moved along itself", "bore", [symmetry(face(4)), moved(face(4), "x", 0.1), fixed(face(1), "y")], null],
  ["an elastic support gives way", "bore", [elastic(face(0), 1e12, 1e12), moved(face(0), "x", 0.1)], null],
  ["faces of two bodies", "apart", [fixed(face(0)), moved(face(7), "y", 0.1)], null],
  ["faces of two bodies that are tied", "tied", [fixed(face(0)), moved(face(7), "y", 0.1)], null],
  ["faces side by side, of two bodies that the mesh joins", "touching", [fixed(face(5)), moved(face(11), "z", 0.1)], ["support-0", "support-1", "z"]],
  ["a face and the one that covers a part of it", "tee", [fixed(face(1)), moved(face(8), "z", 0.1)], ["support-0", "support-1", "z"]],
  ["faces at the far ends of such bodies", "touching", [fixed(face(0)), moved(face(7), "y", 0.1)], null],
  // The view of a sample has its up along Y: its Z is the global Y.
  ["the view of a sample has other axes", "bracket", [fixed("face-web-back", "z"), moved("face-web-back", "y", 0.1)], ["support-0", "support-1", "y"]],
  ["the view of a sample has other axes, none of them twice", "bracket", [fixed("face-web-back", "y"), moved("face-web-back", "y", 0.1)], null]
])("%s", async (_name, name, supports, expected) => {
  const part = await partOf(name);
  const loaded = name === "bracket" ? "face-load-top" : face(2);
  const study = studyOf(part, { supports, loads: [force(loaded, Z)], ...(name === "tied" ? { contacts: [{ type: "tie", source: face(1), target: face(6) }] } : {}) });
  const found = supportConflictOf(study, part.displayModel, partShape(part.displayModel, part.registry)!, part.registry);
  expect(found && [...found.supportIds, found.component]).toEqual(expected);
  const contradicts = (await runOutcome(part, study)).includes("Two supports move the same place by different distances");
  expect(contradicts).toBe(expected !== null);
});
