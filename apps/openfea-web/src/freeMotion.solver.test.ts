// The rule beside the solver: for each case the run itself says whether the part is held.
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as intake from "@openfea/mesh-intake";
import type { Study, SupportedStudyType } from "@openfea/schema";
import { generateDisjointBarsStep, generateHeadedPinStep, generateLappedPlatesStep, generateLongBarStep, generatePinInBlockStep, generateRollerOnPlateStep, generateSeriesBarsStep, generateSlottedBlockStep, generateSplitBorePlateStep, generateSteppedPinStep, generateStripOnPlateStep, generateTouchingTBarStep } from "../../../libs/openfea-mesh-intake/src/stepFixtures";
import { SAMPLE_ANALYSIS_OPTIONS } from "./components/sampleAnalysisOptions";
import { constraintsWithHold, freeMotionOf } from "./freeMotion";
import { elastic, face, fixed, fixturePart, force, highestStress, moved, pressure, runOutcome, samplePart, stepPart, studyOf, symmetry, type Part, type Setup, type Vec3 } from "./freeMotion.testSupport";
import { loadSampleProject } from "./lib/api";
import { readStepFileForDisplay } from "./stepDisplayTessellation";
import { loadCadReaderFromDisk } from "./testing/cadReader";
import { runMeshOperation } from "./workers/meshOperations";

vi.stubGlobal("Worker", class {});
vi.mock("./workers/meshWorkerClient", () => ({
  meshStepFileInWorker: (payload: never) => runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, loadCadReaderFromDisk),
  cancelMeshWork: () => {}
}));
vi.mock("./workers/stepDisplayWorkerClient", () => ({
  readStepFileInDisplayWorker: async (content: Uint8Array) => {
    const { default: occtImport } = await import("occt-import-js");
    return readStepFileForDisplay(await occtImport(), content);
  }
}));

const PARTS = {
  bore: () => fixturePart("box-with-bore", 20),
  holes: () => fixturePart("multi-hole-plate", 20),
  fillet: () => fixturePart("filleted-block", 20),
  gusset: () => fixturePart("l-bracket-gusset", 25),
  tray: () => fixturePart("thin-walled-tray", 20),
  seedTray: () => fixturePart("seed-holder-tray", 40),
  tiltedBore: async () => stepPart(await generateSplitBorePlateStep(), 20),
  bars: async () => stepPart(await generateSeriesBarsStep(), 12),
  apart: async () => stepPart(await generateDisjointBarsStep(), 12),
  strip: async () => stepPart(await generateStripOnPlateStep(), 12),
  tee: async () => stepPart(await generateTouchingTBarStep(), 12),
  pin: async () => stepPart(await generatePinInBlockStep(0), 12),
  thinPin: async () => stepPart(await generatePinInBlockStep(0, 1), 12),
  loosePin: async () => stepPart(await generatePinInBlockStep(0.02), 12),
  headedPin: async () => stepPart(await generateHeadedPinStep(), 12),
  narrowLap: async () => stepPart(await generateLappedPlatesStep(0.1), 14),
  roller: async () => stepPart(await generateRollerOnPlateStep(), 12),
  longBar: async () => stepPart(await generateLongBarStep(), 8),
  slotted: async () => stepPart(await generateSlottedBlockStep(), 15),
  bracket: () => samplePart("bracket", 16),
  plate: () => samplePart("plate", 16)
};
type PartName = keyof typeof PARTS;

/** What the rule says, and the run where that has another word for it. */
type Says = "held" | "accepted" | "refused" | "nothing";
type Case = [name: string, setup: Setup, rule: Says, run?: string];

const X: Vec3 = [1, 0, 0];
const Y: Vec3 = [0, 1, 0];
const Z: Vec3 = [0, 0, 1];
const DOWN: Vec3 = [0, 0, -1];
const STIFF = 1e12;
const heat: NonNullable<Setup["loads"]>[number] = { on: "body", type: "temperature", parameters: { value: 80, referenceTemperature: 20, units: "°C" } };
const join = (type: "tie" | "contact" | "fuse", source: number, target: number, more: object = {}) => [{ type, source: face(source), target: face(target), ...more }];
const cases = (first: boolean, second: boolean, isCombined = false) => ({
  loadCases: [{ id: "a", name: "A", enabled: first, loadIds: ["load-0"] }, { id: "b", name: "B", enabled: second, loadIds: ["load-1"] }],
  loadCombinations: isCombined ? [{ id: "c", name: "C", enabled: true, factors: [{ caseId: "a", factor: 1 }, { caseId: "b", factor: 1 }] }] : []
}) as Partial<Study>;
const twoWays = (type: SupportedStudyType, supports: Setup["supports"] = [fixed(face(0), "x", "y")]): Setup => ({ type, supports, loads: [force(face(5), X)] });

const CASES: Record<PartName, Case[]> = {
  bore: [
    ["one face fixed", { supports: [fixed(face(0))], loads: [force(face(5), DOWN)] }, "held"],
    ["a face held along X and Y, load along X", { supports: [fixed(face(0), "x", "y")], loads: [force(face(5), X)] }, "accepted"],
    ["a face held along X and Y, load along Z", { supports: [fixed(face(0), "x", "y")], loads: [force(face(5), DOWN)] }, "refused"],
    ["a face held along X and Y, load a little along Z", { supports: [fixed(face(0), "x", "y")], loads: [force(face(5), [1, 0, 0.01])] }, "refused"],
    ["one symmetry plane, load along its normal", { supports: [symmetry(face(0))], loads: [force(face(5), X)] }, "accepted"],
    ["one symmetry plane, load across", { supports: [symmetry(face(0))], loads: [force(face(5), Y)] }, "refused"],
    ["one symmetry plane, loads that only turn the part", { supports: [symmetry(face(0))], loads: [force(face(2), Y), force(face(4), [0, -1, 0])] }, "refused"],
    ["two symmetry planes, load between them", { supports: [symmetry(face(0)), symmetry(face(1))], loads: [force(face(5), [1, 1, 0])] }, "accepted"],
    ["two symmetry planes, load along both", { supports: [symmetry(face(0)), symmetry(face(1))], loads: [force(face(5), Z)] }, "refused"],
    ["three symmetry planes", { supports: [symmetry(face(0)), symmetry(face(1)), symmetry(face(4))], loads: [force(face(5), Z)] }, "held"],
    ["a roller below, load down", { supports: [symmetry(face(4))], loads: [force(face(2), DOWN)] }, "accepted"],
    ["a roller below, load sideways", { supports: [symmetry(face(4))], loads: [force(face(2), X)] }, "refused"],
    ["a roller below, pressure in the bore", { supports: [symmetry(face(4))], loads: [pressure(face(6))] }, "accepted"],
    ["a face held along X and Y, pressure in the bore", { supports: [fixed(face(0), "x", "y")], loads: [pressure(face(6))] }, "accepted"],
    ["a roller below, pressure on a side", { supports: [symmetry(face(4))], loads: [pressure(face(0))] }, "refused"],
    ["a roller below, pressure on opposite sides", { supports: [symmetry(face(4))], loads: [pressure([face(0), face(5)])] }, "accepted"],
    ["the bore held across its axis, load across", { supports: [fixed(face(6), "x", "y")], loads: [force(face(5), X)] }, "accepted"],
    ["the bore held across its axis, load along it", { supports: [fixed(face(6), "x", "y")], loads: [force(face(5), Z)] }, "refused"],
    ["elastic with both stiffnesses", { supports: [elastic(face(0), STIFF, STIFF)], loads: [force(face(5), DOWN)] }, "held"],
    ["elastic with a normal stiffness only", { supports: [elastic(face(0), STIFF)], loads: [force(face(5), X)] }, "refused", "stops: An elastic support with only normal"],
    ["elastic with a normal stiffness, and two symmetry planes", { supports: [elastic(face(0), STIFF), symmetry(face(1)), symmetry(face(4))], loads: [force(face(5), Z)] }, "held"],
    ["elastic with a normal stiffness, and one symmetry plane", { supports: [elastic(face(0), STIFF), symmetry(face(1))], loads: [force(face(5), X)] }, "accepted"],
    ["elastic with a normal stiffness in the bore, and a roller", { supports: [elastic(face(6), STIFF), symmetry(face(4))], loads: [force(face(5), X)] }, "accepted"],
    ["zero displacement along X, load along X", { supports: [moved(face(0), "x")], loads: [force(face(5), X)] }, "accepted"],
    ["zero displacement along X, load along Y", { supports: [moved(face(0), "x")], loads: [force(face(5), Y)] }, "refused"],
    ["zero displacement along X and Y, load along Z", { supports: [moved(face(0), "x"), moved(face(0), "y")], loads: [force(face(5), Z)] }, "refused"],
    ["zero displacement along X, Y and Z", { supports: [moved(face(0), "x"), moved(face(0), "y"), moved(face(0), "z")], loads: [force(face(5), Z)] }, "held"],
    ["one zero displacement on each of three faces", { supports: [moved(face(0), "x"), moved(face(1), "y"), moved(face(4), "z")], loads: [force(face(5), Z)] }, "held"],
    ["pulled between two faces by a displacement", { supports: [moved(face(0), "x"), moved(face(5), "x", 0.01), symmetry(face(1))] }, "accepted"],
    ["a payload mass, rollers on two sides", { supports: [symmetry(face(0)), symmetry(face(1))], loads: [{ on: face(2), type: "gravity", parameters: { value: 5, units: "kg", direction: DOWN } }] }, "refused"],
    ["a traction along the free direction", { supports: [fixed(face(0), "x", "y")], loads: [{ on: face(3), type: "surface_traction", parameters: { value: 1, units: "MPa", direction: Z } }] }, "refused"],
    ["a force on the volume, held against it", { supports: [symmetry(face(4))], loads: [{ on: "body", type: "volume_force", parameters: { value: 1e6, units: "N/m^3", direction: DOWN } }] }, "accepted"],
    ["a remote force along the free direction", { supports: [fixed(face(0), "x", "y")], loads: [{ on: face(5), type: "remote_force", parameters: { value: 100, units: "N", direction: Z, remotePoint: [100, 20, 10] } }] }, "refused"],
    ["a bearing load across the hole", { supports: [symmetry(face(0)), symmetry(face(4))], loads: [{ on: face(6), type: "bearing_load", parameters: { value: 100, units: "N", direction: X } }] }, "accepted"],
    ["a bolt preload between two sides", { supports: [symmetry(face(4))], loads: [{ on: face(0), type: "bolt_preload", parameters: { value: 100, units: "N", direction: X, secondarySelectionRef: face(5) } }] }, "accepted"],
    ["heat alone", { supports: [symmetry(face(0)), symmetry(face(1))], loads: [heat] }, "accepted"],
    ["heat, and a load that the supports take", { supports: [fixed(face(0), "x", "y")], loads: [heat, force(face(5), X)] }, "accepted"],
    ["heat, and a load that pushes less than the heat strains", { supports: [fixed(face(0), "x", "y")], loads: [heat, force(face(5), Z)] }, "refused"],
    ["two loads that all but cancel, the rest along the free direction", { supports: [fixed(face(0), "x", "y")], loads: [force(face(5), Z, 1000), force(face(5), DOWN, 999.6)] }, "refused"],
    ["two loads that cancel", { supports: [fixed(face(0), "y", "z")], loads: [pressure(face(5)), { on: face(5), type: "surface_traction", parameters: { value: 1, units: "MPa", direction: X } }] }, "accepted"],
    ["two load cases, both enabled", { supports: [fixed(face(0), "x", "y")], loads: [force(face(5), X), force(face(5), Z)], patch: cases(true, true) }, "refused"],
    ["two load cases, the pushing one disabled", { supports: [fixed(face(0), "x", "y")], loads: [force(face(5), X), force(face(5), Z)], patch: cases(true, false) }, "accepted"],
    ["two load cases, the pushing one only in a combination", { supports: [fixed(face(0), "x", "y")], loads: [force(face(5), X), force(face(5), Z)], patch: cases(true, false, true) }, "refused"],
    ["modal, held", twoWays("modal_analysis", [fixed(face(0))]), "held"],
    ["modal, free along Z", twoWays("modal_analysis"), "refused"],
    ["buckling, held", twoWays("linear_buckling", [fixed(face(0))]), "held"],
    ["buckling, free along Z, load along X", twoWays("linear_buckling"), "refused"],
    ["frequency response, held", twoWays("harmonic_response", [fixed(face(0))]), "held"],
    ["frequency response, free along Z, load along X", twoWays("harmonic_response"), "refused"],
    ...(["modal_analysis", "linear_buckling", "harmonic_response"] as const).map((type): Case => [
      `${type}, zero displacement along X and Y`, twoWays(type, [moved(face(0), "x"), moved(face(0), "y")]), "refused"
    ]),
    // A dynamic run follows the motion and says nothing of it.
    ["dynamic, free along Z", twoWays("dynamic_structural"), "accepted", "held"],
    ["dynamic, no support", twoWays("dynamic_structural", []), "refused", "stops: Nothing holds the part"],
  ],
  holes: [
    ["one side fixed", { supports: [fixed(face(0))], loads: [force(face(5), DOWN)] }, "held"],
    ["one hole held across its axis, load across", { supports: [fixed(face(6), "x", "y")], loads: [force(face(5), X)] }, "accepted"],
    ["four holes held across their axes, load along them", { supports: [fixed([6, 7, 8, 10].map(face), "x", "y")], loads: [force(face(2), DOWN)] }, "refused"],
    ["two holes on one elastic support, load along them", { supports: [elastic([face(6), face(7)], STIFF), symmetry(face(0))], loads: [force(face(5), Z)] }, "refused"],
    ["two holes on one elastic support, load across", { supports: [elastic([face(6), face(7)], STIFF), symmetry(face(0))], loads: [force(face(5), X)] }, "accepted"],
    ["a hole and a side on one elastic support, load along the hole", { supports: [elastic([face(6), face(0)], STIFF)], loads: [force(face(5), Z), force(face(5), X)] }, "refused", "stops: An elastic support with only normal"],
    ["the holes held along their axes, load along them", { supports: [fixed([6, 7, 8, 10].map(face), "z")], loads: [force(face(9), DOWN)] }, "accepted"]
  ],
  fillet: [
    ["one face fixed", { supports: [fixed(face(0))], loads: [force(face(23), DOWN)] }, "held"],
    ["a filleted edge fixed", { supports: [fixed(face(2))], loads: [force(face(23), DOWN)] }, "held"],
    ["a filleted edge held along X and Z, load along Z", { supports: [fixed(face(2), "x", "z")], loads: [force(face(23), DOWN)] }, "accepted"],
    ["a filleted edge held along X and Z, load along Y", { supports: [fixed(face(2), "x", "z")], loads: [force(face(23), Y)] }, "refused"]
  ],
  gusset: [
    ["one face fixed", { supports: [fixed(face(3))], loads: [force(face(4), X)] }, "held"],
    ["the base held along Z, load down", { supports: [fixed(face(3), "z")], loads: [force(face(4), DOWN)] }, "accepted"],
    ["the base held along Z, load sideways", { supports: [fixed(face(3), "z")], loads: [force(face(4), X)] }, "refused"],
    ["the base held along Z, load on the sloped face", { supports: [fixed(face(3), "z")], loads: [pressure(face(9))] }, "refused"]
  ],
  tray: [
    ["one face fixed", { supports: [fixed(face(4))], loads: [force(face(2), X)] }, "held"],
    ["a wall held along Y and Z, pressure inside", { supports: [fixed(face(0), "y", "z")], loads: [pressure([6, 7, 8, 9].map(face))] }, "accepted"],
    ["a wall held along Y and Z, pressure on one wall inside", { supports: [fixed(face(0), "y", "z")], loads: [pressure(face(7))] }, "refused"]
  ],
  seedTray: [
    ["one face fixed", { supports: [fixed(face(4))], loads: [force(face(1), DOWN)] }, "held"],
    ["the base held along Z, load down", { supports: [fixed(face(4), "z")], loads: [force(face(1), DOWN)] }, "accepted"],
    ["the base held along Z, load sideways", { supports: [fixed(face(4), "z")], loads: [force(face(0), X)] }, "refused"],
    ["pressure on a curved face that the mesh does not match", { supports: [symmetry(face(0))], loads: [pressure(face(22))] }, "nothing", "accepted"]
  ],
  tiltedBore: [
    ["one side fixed", { supports: [fixed(face(0))], loads: [force(face(5), DOWN)] }, "held"]
  ],
  bars: [
    ["tied", { supports: [fixed(face(0))], loads: [force(face(7), Y)], contacts: join("tie", 1, 6) }, "held"],
    ["fused", { supports: [fixed(face(0))], loads: [force(face(7), Y)], contacts: join("fuse", 1, 6) }, "held"],
    ["touching, no connection", { supports: [fixed(face(0))], loads: [force(face(7), Y)] }, "held"],
    ["in contact, load along the normal", { supports: [fixed(face(0))], loads: [force(face(7), X)], contacts: join("contact", 1, 6) }, "accepted"],
    ["in contact, load across", { supports: [fixed(face(0))], loads: [force(face(7), Y)], contacts: join("contact", 1, 6) }, "refused"],
    ["in contact, the second bar held across", { supports: [fixed(face(0)), fixed(face(7), "y", "z")], loads: [force(face(11), DOWN)], contacts: join("contact", 1, 6) }, "held"],
    ["tied and modal", { type: "modal_analysis", supports: [fixed(face(0))], contacts: join("tie", 1, 6) }, "held"],
    ["in contact and modal", { type: "modal_analysis", supports: [fixed(face(0))], contacts: join("contact", 1, 6) }, "refused"],
    ["contact that can open, pushed across", { supports: [fixed(face(0))], loads: [force(face(7), Y)], contacts: join("contact", 1, 6, { separation: true }) }, "refused"],
    ["contact that can open, pushed shut", { supports: [fixed(face(0))], loads: [force(face(7), [-1, 0, 0])], contacts: join("contact", 1, 6, { separation: true }) }, "nothing", "accepted"]
  ],
  apart: [
    ["apart, no connection", { supports: [fixed(face(0))], loads: [force(face(1), Y)] }, "refused", "stops: The mesh has 2 separate pieces"],
    ["the second bar is a payload on a fixed one", { supports: [fixed(face(0))], loads: [payload(face(11))] }, "held"],
    ["the second bar is a payload, held along X and Y", { supports: [fixed(face(0), "x", "y")], loads: [payload(face(11))] }, "refused"],
    ["the second bar is a payload, on a roller", { supports: [symmetry(face(4))], loads: [payload(face(11))] }, "accepted"],
    ["a bolt to the second bar, which is a payload", { supports: [fixed(face(0))], loads: [payload(face(11)), { on: face(1), type: "bolt_preload", parameters: { value: 100, units: "N", direction: X, secondarySelectionRef: face(6) } }] }, "nothing", "stops"]
  ],
  strip: [
    ["in contact, load down", { supports: [fixed(face(4))], loads: [force(face(11), DOWN)], contacts: join("contact", 5, 10) }, "accepted"],
    ["in contact, load sideways", { supports: [fixed(face(4))], loads: [force(face(11), X)], contacts: join("contact", 5, 10) }, "refused"],
    ["tied, load sideways", { supports: [fixed(face(4))], loads: [force(face(11), X)], contacts: join("tie", 5, 10) }, "held"]
  ],
  tee: [
    ["tied", { supports: [fixed(face(1))], loads: [force(face(12), Y)], contacts: join("tie", 0, 8) }, "held"],
    ["in contact, free to slide", { supports: [fixed(face(1))], loads: [force(face(12), Y)], contacts: join("contact", 0, 8) }, "refused"]
  ],
  pin: [
    ["a tied pin", { supports: [fixed(face(0))], loads: [force(face(8), Z)], contacts: join("tie", 6, 7) }, "held"],
    ["a loose pin, load across", { supports: [fixed(face(0))], loads: [force(face(8), X)], contacts: join("contact", 6, 7) }, "accepted"],
    ["a loose pin, load along the hole", { supports: [fixed(face(0))], loads: [force(face(8), Z)], contacts: join("contact", 6, 7) }, "refused"],
    ["a loose pin, load on the block that is held", { supports: [fixed(face(0))], loads: [force(face(5), Z)], contacts: join("contact", 6, 7) }, "accepted"],
    ["a loose pin, frequency response", { type: "harmonic_response", supports: [fixed(face(0))], loads: [force(face(8), X)], contacts: join("contact", 6, 7) }, "refused"]
  ],
  // Few facets go around the bore of a coarse mesh. The pin slides and turns in it all the same.
  thinPin: [
    ["tied, load along the hole", { supports: [fixed(face(0))], loads: [force(face(8), Z)], contacts: join("tie", 6, 7) }, "held"],
    ["in contact, load across", { supports: [fixed(face(0))], loads: [force(face(8), X)], contacts: join("contact", 6, 7) }, "accepted"],
    ["in contact, load along the hole", { supports: [fixed(face(0))], loads: [force(face(8), Z)], contacts: join("contact", 6, 7) }, "refused"],
    ["in contact, load on the block that is held", { supports: [fixed(face(0))], loads: [force(face(5), Z)], contacts: join("contact", 6, 7) }, "accepted"]
  ],
  loosePin: [
    ["no connection", { supports: [fixed(face(0))], loads: [force(face(8), X)] }, "nothing", "stops: The mesh has 2 separate pieces"]
  ],
  headedPin: [
    ["in contact with the hole, pulled along it", { supports: [fixed(face(0))], loads: [force(face(11), Z)], contacts: join("contact", 6, 7) }, "refused"],
    ["in contact below the head too, across the gap", { supports: [fixed(face(0))], loads: [force(face(11), Z)], contacts: [...join("contact", 6, 7), ...join("contact", 2, 8)] }, "nothing", "accepted"]
  ],
  narrowLap: [
    ["tied, load up", { supports: [fixed(face(0))], loads: [force(face(7), Z)], contacts: join("tie", 5, 10) }, "nothing", "refused"]
  ],
  roller: [
    ["no connection, modal", { type: "modal_analysis", supports: [fixed(face(4))] }, "nothing", "stops: Bodies 1 and 2 touch only along a line or at a point"],
    ["in contact, load on its end", { supports: [fixed(face(4))], loads: [force(face(7), DOWN)], contacts: join("contact", 5, 6) }, "nothing", "accepted"]
  ],
  longBar: [
    ["one end fixed", { supports: [fixed(face(0))], loads: [force(face(5), DOWN)] }, "held"],
    ["one end held along X, pulled", { supports: [symmetry(face(0))], loads: [force(face(5), X)] }, "accepted"],
    ["one end held along X, pressure in the small hole", { supports: [symmetry(face(0))], loads: [pressure(face(6))] }, "accepted"]
  ],
  slotted: (["contact", "tie"] as const).flatMap((type): Case[] => [
    [`${type} within the body, load across`, { supports: [fixed(face(9), "x", "y")], loads: [force(face(2), X)], contacts: join(type, 5, 7) }, "accepted"],
    [`${type} within the body, load along the free direction`, { supports: [fixed(face(9), "x", "y")], loads: [force(face(2), Z)], contacts: join(type, 5, 7) }, "refused"],
    [`${type} within the body, held`, { supports: [fixed(face(9))], loads: [force(face(2), Z)], contacts: join(type, 5, 7) }, "held"]
  ]),
  // The view of a sample has its up along Y: its Y is the global Z.
  bracket: [
    ["the base held along the view's X and Y, load along the view's X", { supports: [fixed("face-base-left", "x", "y")], loads: [force("face-load-top", X)] }, "accepted"],
    ["the base held along the view's X and Y, load along the view's Z", { supports: [fixed("face-base-left", "x", "y")], loads: [force("face-load-top", Z)] }, "refused"],
    ["zero displacement along the global X and Y, load along the view's Z", { supports: [moved("face-web-back", "x"), moved("face-web-back", "y")], loads: [force("face-load-top", Z)] }, "accepted"],
    ["zero displacement along the global X and Y, load along the view's Y", { supports: [moved("face-web-back", "x"), moved("face-web-back", "y")], loads: [force("face-load-top", Y)] }, "refused"],
    ["a roller below, load along the view's Y", { supports: [symmetry("face-base-left")], loads: [force("face-load-top", [0, -1, 0])] }, "accepted"],
    ["a mounting hole held across its axis, load along it", { supports: [fixed("face-base-hole-1", "x", "z")], loads: [force("face-load-top", Y)] }, "refused"]
  ],
  // Its payload is drawn on the beam, and the face of that is in the middle of the payload.
  plate: [
    ["the payload's face held along the view's X, load along it on the top", { supports: [fixed("face-load-top", "x")], loads: [force("face-web-front", X)] }, "accepted"],
    ["the payload's face held along the view's X, load along it below", { supports: [fixed("face-load-top", "x")], loads: [force("face-side-bottom", X)] }, "refused"]
  ]
};

function payload(on: string): NonNullable<Setup["loads"]>[number] {
  return { on, type: "gravity", parameters: { value: 5, units: "kg", direction: DOWN, payloadObject: { id: "step-object-2", label: "Bar", center: [0, 0, 0] } } };
}

async function expectAgreement(part: Part, study: Study, rule: Says, run: string) {
  const motion = freeMotionOf({ study, ...part });
  expect(motion?.outcome ?? "nothing").toBe(rule);
  expect(await runOutcome(part, study)).toContain(run);
  if (motion?.hold) expect(await runOutcome(part, { ...study, constraints: constraintsWithHold(study, part.displayModel, motion.hold) })).toBe("held");
}

describe.each(Object.entries(CASES) as Array<[PartName, Case[]]>)("the rule and a run agree on %s", (name, all) => {
  let part: Part;
  beforeAll(async () => {
    part = await PARTS[name]();
  });
  test.each(all)("%s", async (_name, setup, rule, run = rule) => expectAgreement(part, studyOf(part, setup), rule, run));
});

test("a stepped pin slides in its hole although one contact holds all of it", async () => {
  const part = await stepPart(await generateSteppedPinStep(), 12);
  const together: Record<string, string[]> = { [face(6)]: [face(6), face(7)], [face(9)]: [face(9), face(12)] };
  const run = (on: string, direction: Vec3) => {
    const study = studyOf(part, { supports: [fixed(face(0))], loads: [force(on, direction)], contacts: join("contact", 6, 9) });
    return { ...study, namedSelections: study.namedSelections.map((selection) => ({ ...selection, geometryRefs: (together[selection.id] ?? [selection.id]).map((entityId) => ({ ...selection.geometryRefs[0]!, entityId })) })) };
  };
  for (const [on, direction, outcome] of [[face(10), X, "accepted"], [face(10), [1, 0, 0.02], "refused"], [face(10), Z, "refused"], [face(5), Z, "accepted"]] as const) {
    await expectAgreement(part, run(on, [...direction]), outcome, outcome);
  }
});

// The mesh of a thin pin and that of its hole lie apart, which once held a joined assembly that turns.
const TURNED = [
  ["a tied pin", () => generatePinInBlockStep(0, 1), [20, 12, 8], join("tie", 6, 7), "refused", "accepted"],
  ["a pin with friction that can open", () => generatePinInBlockStep(0, 1), [20, 12], join("contact", 6, 7, { separation: true, friction: 0.2 }), "refused", "nothing"],
  ["a pin tied to its hole and below its head", () => generateHeadedPinStep(), [30, 16, 12], [...join("tie", 6, 7), ...join("tie", 2, 8)], "nothing", "nothing"]
] as const;
test.each(TURNED.flatMap(([name, generate, sizes, contacts, turned, balanced]) => sizes.map((size) => ({ name, generate, size, contacts, turned, balanced }))))("$name turns with its block when the loads turn both, on $size mm elements", async ({ generate, size, contacts, turned, balanced }) => {
  const part = await stepPart(await generate(), size);
  const setup = (one: Vec3, other: Vec3): Study => studyOf(part, { supports: [symmetry(face(4))], loads: [force(face(1), one), force(face(3), other)], contacts: [...contacts] });
  await expectAgreement(part, setup(X, [-1, 0, 0]), turned, "refused");
  await expectAgreement(part, setup(Y, [0, -1, 0]), balanced, "accepted");
});

// Some edges of so coarse a hole stay straight and reach into the pin, which was then solved as a press fit.
describe.each([[1.5, 24], [2, 12], [1, 12], [3, 12]])("a contact that can open on a pin of radius %d mm on %d mm elements", (radius, size) => {
  const stress = async (type: "tie" | "contact", newtons: number) => {
    const part = await stepPart(await generatePinInBlockStep(0, radius), size);
    return highestStress(part, studyOf(part, {
      supports: [symmetry(face(4))], loads: [force(face(1), Y, newtons), force(face(3), [0, -1, 0], newtons)], contacts: join(type, 6, 7, type === "contact" ? { separation: true } : {})
    }));
  };
  let open: number | undefined;
  const opened = async () => (open ??= await stress("contact", 100));
  test("has the stress of its load", async () => {
    const tied = await stress("tie", 100);
    expect(await opened()).toBeGreaterThan(tied / 3);
    expect(await opened()).toBeLessThan(5 * tied);
  });
  test("has a hundredth of it under a hundredth of the load", async () => {
    expect(await stress("contact", 1) / await opened()).toBeCloseTo(0.01, 3);
  });
});

// The solver joins every face of one side with every face of the other, also across the gap below the head.
test("one contact between several faces, some of them apart", async () => {
  const part = await PARTS.headedPin();
  const study = studyOf(part, { supports: [fixed(face(0))], loads: [force(face(11), Z)], contacts: join("contact", 6, 7) });
  const facesOf: Record<string, string[]> = { [face(6)]: [face(6), face(2)], [face(7)]: [face(7), face(8)] };
  const namedSelections = study.namedSelections.map((selection) => ({ ...selection, geometryRefs: (facesOf[selection.id] ?? [selection.id]).map((entityId) => ({ ...selection.geometryRefs[0]!, entityId })) }));
  await expectAgreement(part, { ...study, namedSelections }, "nothing", "held");
});

describe("the rule and a run agree on the samples as they are", () => {
  test.each(["bracket", "plate", "cantilever", "column"] as const)("%s", async (sample) => {
    for (const { id } of SAMPLE_ANALYSIS_OPTIONS) {
      const { displayModel, project } = await loadSampleProject(sample, id);
      const [study] = project.studies as [Study];
      const part = { displayModel, registry: null, meshSizeMm: 16 };
      await expectAgreement(part, { ...study, meshSettings: { ...study.meshSettings, targetSizeMm: 16 } } as Study, id === "steady_state_thermal" ? "nothing" : "held", "held");
    }
  });
});
