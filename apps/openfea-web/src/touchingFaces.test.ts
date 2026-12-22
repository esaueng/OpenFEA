import { generateDiagonalWedgesStep, generateDisjointBarsStep, generatePinInBlockStep, generateSeriesBarsStep, generateStripOnPlateStep } from "../../../libs/openfea-mesh-intake/src/stepFixtures";
import { expect, test } from "vitest";
import { buildStepFaceRegistry } from "./stepFaces";
import { findTouchingFaces } from "./touchingFaces";

async function touching(step: Promise<string>) {
  const { default: occtimportjs } = await import("occt-import-js");
  const imported = (await occtimportjs()).ReadStepFile(new TextEncoder().encode(await step), null);
  const registry = buildStepFaceRegistry(imported.meshes ?? []);
  const record = (id: string) => registry.faces.find((face) => face.faceId === id)!;
  return findTouchingFaces(registry).map(({ first, second, overlap }) => ({ first: record(first), second: record(second), overlap }));
}

test("bars in series touch at their ends and nowhere else", async () => {
  const pairs = await touching(generateSeriesBarsStep());
  expect(pairs).toHaveLength(1);
  const [{ first, second, overlap }] = pairs as [(typeof pairs)[number]];
  expect([first.meshIndex, second.meshIndex]).toEqual([0, 1]);
  for (const face of [first, second]) expect(face.centroid[0]).toBeCloseTo(60, 6);
  expect(overlap).toBe(1);
});

test("a strip touches the larger face it lies on", async () => {
  const pairs = await touching(generateStripOnPlateStep());
  expect(pairs.map(({ first, second }) => [first.area, second.area].map(Math.round))).toEqual([[4000, 400]]);
});

test("wedges touch along their sloping faces", async () => {
  const pairs = await touching(generateDiagonalWedgesStep());
  expect(pairs.map(({ first }) => first.area)).toEqual([expect.closeTo(400 * Math.SQRT2, 6)]);
});

test("a pin touches the wall of a hole it fits, but not of a clearance hole", async () => {
  const fitted = await touching(generatePinInBlockStep());
  expect(fitted.map(({ first, second }) => [first.surfaceType, second.surfaceType])).toEqual([["cylindrical", "cylindrical"]]);
  // The hole is 20 mm long and the pin 40 mm; all of the hole is covered.
  expect(fitted[0]!.overlap).toBeGreaterThan(0.99);
  expect(await touching(generatePinInBlockStep(0.25))).toEqual([]);
});

test("bodies with a gap between them do not touch", async () => {
  expect(await touching(generateDisjointBarsStep())).toEqual([]);
});
