// What the rule says in words and as data. freeMotion.solver.test.ts holds it to the runs.
import { StudySchema, type Study } from "@openfea/schema";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { generateDisjointBarsStep, generateLongBarStep, generatePinInBlockStep, generateSeriesBarsStep } from "../../../libs/openfea-mesh-intake/src/stepFixtures";
import { constraintsWithHold, freeMotionOf, freeMotionText } from "./freeMotion";
import { elastic, face, fixed, fixturePart, force, forceWithoutSize, moved, samplePart, stepPart, studyOf, symmetry, type Part, type Setup, type Vec3 } from "./freeMotion.testSupport";
import { readStepFileForDisplay } from "./stepDisplayTessellation";

vi.stubGlobal("Worker", class {});
vi.mock("./workers/stepDisplayWorkerClient", () => ({
  readStepFileInDisplayWorker: async (content: Uint8Array) => {
    const { default: occtImport } = await import("occt-import-js");
    return readStepFileForDisplay(await occtImport(), content);
  }
}));

const X: Vec3 = [1, 0, 0];
const Y: Vec3 = [0, 1, 0];
const Z: Vec3 = [0, 0, 1];

let box: Part;
beforeAll(async () => {
  box = await fixturePart("box-with-bore", 20);
});
const motion = (part: Part, study: Study) => freeMotionOf({ study, ...part });
const words = (part: Part, setup: Setup) => {
  const study = studyOf(part, setup);
  const found = motion(part, study);
  const text = found && freeMotionText(found, study.type);
  return text && `${text.title} ${text.detail}`;
};

test("a load case is judged by the sum of its loads, each times its factor", () => {
  const cases = (...factors: number[][]) => ({
    loadCases: ["load-0", "load-1"].map((id) => ({ id: `load:${id}`, name: id, enabled: false, loadIds: [id] })),
    loadCombinations: factors.map((ofLoads, index) => ({ id: `column-${index}`, name: `Case ${index}`, enabled: true, factors: ofLoads.map((factor, at) => ({ caseId: `load:load-${at}`, factor })) }))
  });
  const detail = (...factors: number[][]) => words(box, { supports: [fixed(face(1), "y", "z")], loads: [force(face(5), X, 300), force(face(5), [-1, 0, 0], 100)], patch: cases(...factors) });
  const driven = "so a run has no single answer";
  expect(detail([1, 1])).toContain(driven);
  // They cancel out.
  expect(detail([1, 3])).toContain("but the load does not push that way");
  expect(detail([0, 1])).toContain(driven);
  // One load case that drives it is enough.
  expect(detail([1, 3], [2, 1])).toContain(driven);
});

describe("in words", () => {
  test.each<[string, Setup, string]>([
    ["a slide the load drives", { supports: [fixed(face(1), "y", "z")], loads: [force(face(5), X)] }, "The part can slide along X. Nothing holds it there, so a run has no single answer."],
    ["a slide nothing drives", { supports: [fixed(face(1), "y", "z")], loads: [force(face(5), Y)] }, "The part can slide along X. Nothing holds it there, but the load does not push that way: stresses are valid, movements are only relative."],
    ["a roller", { supports: [symmetry(face(4))], loads: [force(face(5), X)] }, "The part can slide along X and Y and turn about Z. Nothing holds it there, so a run has no single answer."],
    ["an analysis that needs it held", { type: "modal_analysis", supports: [fixed(face(1), "y", "z")] }, "The part can slide along X. Nothing holds it there, and this analysis needs the whole part held."],
    ["an analysis in time", { type: "dynamic_structural", supports: [fixed(face(1), "y", "z")], loads: [force(face(5), X)] }, "The part can slide along X. Nothing holds it there, so the run follows the free motion."],
    ["no support", { supports: [], loads: [force(face(5), X)] }, "Nothing holds the part. A run has no single answer."]
  ])("%s", async (_name, setup, text) => {
    expect(words(box, setup)).toBe(text);
  });

  test("a held part needs none", async () => {
    const held = motion(box, studyOf(box, { supports: [fixed(face(0))], loads: [force(face(5), X)] }))!;
    expect(held).toEqual({ outcome: "held", bodies: [], isWholePart: false });
    expect(freeMotionText(held, "static_stress")).toBeNull();
  });

  test("a pin turns about its hole", async () => {
    const pin = await stepPart(await generatePinInBlockStep(0), 12);
    const setup: Setup = { supports: [fixed(face(0))], loads: [force(face(8), Z)], contacts: [{ type: "contact", source: face(6), target: face(7) }] };
    expect(words(pin, setup)).toBe("Body 2 can slide along Z and turn about the hole. Nothing holds it there, so a run has no single answer.");
    const [body] = motion(pin, studyOf(pin, setup))!.bodies;
    expect(body!.ids).toEqual(["step-object-2"]);
    expect(freeMotionText(motion(pin, studyOf(pin, setup))!, "static_stress")!.short).toBe("Body 2: Z free");
    expect(body!.movements.map(({ kind, along }) => [kind, along])).toEqual([["slide", "z"], ["turn", "hole"]]);
    const { scale, offset } = pin.registry!.normalization;
    const [x, y] = body!.movements[1]!.point!;
    expect((x - offset[0]) / scale).toBeCloseTo(20, 6);
    expect((y - offset[1]) / scale).toBeCloseTo(20, 6);
  });

  test("each body that moves in its own way is named", async () => {
    const bars = await stepPart(await generateSeriesBarsStep(), 12);
    expect(words(bars, { supports: [symmetry(face(4))], loads: [force(face(7), Y)], contacts: [{ type: "contact", source: face(1), target: face(6) }] }))
      .toBe("Body 1 can slide along X and Y and turn about Z. Body 2 can slide along X, Y and Z and turn about X and Z. Nothing holds them there, so a run has no single answer.");
  });

  test("a movement along no axis is left to the picture", async () => {
    const gusset = await fixturePart("l-bracket-gusset", 25);
    const study = studyOf(gusset, { supports: [elastic(face(9), 1e12), symmetry(face(3)), elastic(face(9), 1e12)], loads: [force(face(5), X)] });
    const found = motion(gusset, study)!;
    expect(found.bodies[0]!.movements).toMatchObject([{ kind: "slide", along: null }]);
    expect(Math.abs(found.bodies[0]!.movements[0]!.direction[0])).toBeCloseTo(45 / Math.hypot(45, 16), 4);
    expect(freeMotionText(found, study.type)!.title).toBe("The part can slide along the direction shown.");
  });
});

describe("the addition that holds the part", () => {
  const holdOf = async (part: Part, setup: Setup) => {
    const study = studyOf(part, setup);
    const { hold } = motion(part, study)!;
    const constraints = hold && constraintsWithHold(study, part.displayModel, hold);
    if (constraints) {
      StudySchema.parse({ ...study, constraints });
      expect(motion(part, { ...study, constraints })?.outcome).toBe("held");
    }
    return { hold, constraints };
  };

  test("a support that holds two directions takes the third", async () => {
    const { hold, constraints } = await holdOf(box, { supports: [symmetry(face(4)), fixed(face(1), "y", "z")], loads: [force(face(5), X)] });
    expect(hold).toEqual({ supportId: "support-1", components: ["x"] });
    expect(constraints).toHaveLength(2);
    expect(constraints![1]!.parameters.components).toBeUndefined();
  });

  test("the slide of a face held along itself takes its turns with it", async () => {
    const setup: Setup = { supports: [fixed(face(0), "y", "z")], loads: [force(face(5), X)] };
    expect(words(box, setup)).toBe("The part can slide along X and turn about Y and Z. Nothing holds it there, so a run has no single answer.");
    expect((await holdOf(box, setup)).hold).toEqual({ supportId: "support-0", components: ["x"] });
  });

  test("a zero displacement gets another beside it", async () => {
    const { hold, constraints } = await holdOf(box, { supports: [moved(face(1), "y"), moved(face(1), "z")], loads: [force(face(5), X)] });
    expect(hold).toEqual({ supportId: "support-0", components: ["x"] });
    expect(constraints!.slice(2)).toMatchObject([{ type: "prescribed_displacement", selectionRef: face(1), parameters: { component: "x", value: 0 } }]);
  });

  test("a sample keeps the directions of its view apart from the global ones", async () => {
    const { hold, constraints } = await holdOf(await samplePart("bracket", 16), { supports: [fixed("face-web-back", "x", "z")], loads: [force("face-load-top", Y)] });
    expect(hold).toEqual({ supportId: "support-0", components: ["z"] });
    expect(constraints![0]!.parameters.components).toBeUndefined();
  });

  test.each<[string, Setup]>([
    ["a roller", { supports: [symmetry(face(4))], loads: [force(face(5), X)] }],
    ["symmetry planes, which hold what they are", { supports: [symmetry(face(4)), symmetry(face(0))], loads: [force(face(5), Y)] }]
  ])("none for %s", async (_name, setup) => {
    expect((await holdOf(box, setup)).hold).toBeUndefined();
  });
});

describe("a load without a size", () => {
  const supports = [fixed(face(1), "y", "z")];
  test("tells already which way it pushes", () => {
    expect(motion(box, studyOf(box, { supports, loads: [forceWithoutSize(face(5), X)] }))?.outcome).toBe("refused");
    expect(motion(box, studyOf(box, { supports, loads: [forceWithoutSize(face(5), Y)] }))?.outcome).toBe("accepted");
    expect(motion(box, studyOf(box, { supports, loads: [force(face(5), Y), forceWithoutSize(face(5), X)] }))?.outcome).toBe("refused");
  });
});

describe("it says nothing", () => {
  test("of heat", () => {
    expect(motion(box, studyOf(box, { type: "steady_state_thermal", supports: [] }))).toBeNull();
  });

  test("while the faces of a file are not known", async () => {
    expect(motion({ ...box, registry: null }, studyOf(box, { supports: [fixed(face(0), "y")], loads: [force(face(5), X)] }))).toBeNull();
  });

  test("of a support or a load whose face is gone", async () => {
    const gone = (study: Study, id: string): Study => ({ ...study, namedSelections: study.namedSelections.map((selection) => (selection.id === id ? { ...selection, geometryRefs: [{ ...selection.geometryRefs[0]!, entityId: "step-face-99" }] } : selection)) });
    const study = studyOf(box, { supports: [fixed(face(1), "y", "z")], loads: [force(face(5), X)] });
    expect(motion(box, gone(study, face(1)))).toBeNull();
    expect(motion(box, gone(study, face(5)))).toBeNull();
  });

  test("where only the facets of a mesh around a small hole can hold the part", async () => {
    const setup: Setup = { supports: [elastic(face(6), 1e12), symmetry(face(4))], loads: [force(face(5), X)] };
    expect(motion(box, studyOf(box, setup))).toMatchObject({ outcome: "accepted" });
    const bar = await stepPart(await generateLongBarStep(), 8);
    expect(motion(bar, studyOf(bar, setup))).toBeNull();
  });

  test("of an elastic support whose stiffness is not typed yet", () => {
    const { parameters, ...support } = elastic(face(0), 1e12, 1e12);
    expect(motion(box, studyOf(box, { supports: [{ ...support, parameters }], loads: [force(face(5), X)] }))).toMatchObject({ outcome: "held" });
    expect(motion(box, studyOf(box, { supports: [{ ...support, parameters: { units: "N/m^3" } }], loads: [force(face(5), X)] }))).toBeNull();
  });

  test("where the load is on the edge of pushing", () => {
    expect(motion(box, studyOf(box, { supports: [fixed(face(1), "y", "z")], loads: [force(face(5), [0.001, 1, 0])] }))).toBeNull();
  });

  test("of contacts that may open", async () => {
    const bars = await stepPart(await generateDisjointBarsStep(), 12);
    expect(motion(bars, studyOf(bars, { supports: [fixed(face(0))], loads: [force(face(7), X)], contacts: [{ type: "contact", source: face(1), target: face(6), separation: true }] }))).toBeNull();
  });
});
