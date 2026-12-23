import { beforeAll, describe, expect, test, vi } from "vitest";
import { face, fixed, fixturePart, force, forceWithoutSize, studyOf, symmetry, type Part, type Setup, type Vec3 } from "./freeMotion.testSupport";
import { setupFindings } from "./setupFindings";
import { readStepFileForDisplay } from "./stepDisplayTessellation";

const X: Vec3 = [1, 0, 0];
const Y: Vec3 = [0, 1, 0];

vi.stubGlobal("Worker", class {});
vi.mock("./workers/stepDisplayWorkerClient", () => ({
  readStepFileInDisplayWorker: async (content: Uint8Array) => {
    const { default: occtImport } = await import("occt-import-js");
    return readStepFileForDisplay(await occtImport(), content);
  }
}));

let box: Part;
beforeAll(async () => {
  box = await fixturePart("box-with-bore", 20);
});
const found = (setup: Setup, wasRefused = false) => setupFindings({ study: studyOf(box, setup), displayModel: box.displayModel, registry: box.registry, wasRefused });

describe("how the part can move", () => {
  test("comes with the support that stops it, or with advice where none can take more", () => {
    const more = found({ supports: [symmetry(face(4)), fixed(face(1), "y", "z")], loads: [force(face(5), X)] }).movement!;
    expect(more).toMatchObject({ isRefused: true, detail: "Nothing holds it there, so a run has no single answer.", hold: { does: "FS 1 also holds X" } });
    expect(more.hold!.constraints).toHaveLength(2);
    expect(found({ supports: [symmetry(face(4))], loads: [force(face(5), X)] }).movement)
      .toMatchObject({ isRefused: true, detail: "Nothing holds it there, so a run has no single answer. Add a support that stops it.", hold: null });
  });

  test("is known, unknown, or shown by the last run", () => {
    const held: Setup = { supports: [fixed(face(0))], loads: [force(face(5), X)] };
    expect(found(held)).toMatchObject({ isHeld: true, movement: null });
    // The run knows more than the faces.
    expect(found(held, true)).toMatchObject({ isHeld: false, movement: null });
    expect(found({ supports: [fixed("gone")], loads: [force(face(5), X)] })).toMatchObject({ isHeld: null, movement: null });
  });
});

describe("the loads added up", () => {
  const supports = [fixed(face(0))];
  const total = (setup: Partial<Setup>) => found({ supports, loads: [force(face(5), X, 300), force(face(5), Y, 400)], ...setup }).totalForce;
  const loadCase = (id: string, loadIds: string[], enabled = true) => ({ id, name: id, loadIds, enabled });

  test("are those of the one load case that is solved", () => {
    expect(total({})).toBeCloseTo(500, 6);
    expect(total({ patch: { loadCases: [loadCase("a", ["load-0"]), loadCase("b", ["load-1"], false)] } })).toBeCloseTo(300, 6);
    const held = [loadCase("load:load-0", ["load-0"], false), loadCase("load:load-1", ["load-1"], false)];
    expect(total({ patch: { loadCases: held, loadCombinations: [{ id: "a", name: "a", enabled: true, factors: [{ caseId: "load:load-0", factor: 2 }, { caseId: "load:load-1", factor: -2 }] }] } })).toBeCloseTo(1000, 6);
  });

  test("have no single size in several cases, nor while one has none", () => {
    expect(total({ patch: { loadCases: [loadCase("a", ["load-0"]), loadCase("b", ["load-1"])] } })).toBeNull();
    expect(total({ loads: [force(face(5), X), forceWithoutSize(face(5), Y)] })).toBeNull();
  });

  test("are nothing where they cancel out", () => {
    expect(total({ loads: [force(face(5), X, 300), force(face(5), [-1, 0, 0], 300)] })).toBe(0);
  });
});
