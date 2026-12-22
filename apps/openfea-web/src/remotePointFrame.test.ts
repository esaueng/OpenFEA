import { describe, expect, test } from "vitest";
import type { DisplayModel } from "@openfea/schema";
import { displayPointToSolverFrame } from "@openfea/core-adapter";
import { remotePointFrame } from "./remotePointFrame";
import { sampleProject } from "./state/testSupport";

type Point = [number, number, number];

const near = (actual: Point, expected: Point) => actual.forEach((value, axis) => expect(value).toBeCloseTo(expected[axis]!, 9));

describe("remote point in millimetres", () => {
  test("a sample shows the point the solver uses, and takes it back", async () => {
    const { displayModel } = await sampleProject("static_stress", "bracket");
    const frame = remotePointFrame(displayModel)!;
    const stored: Point = [0.4, 1.1, -0.2];
    const solverMetres = displayPointToSolverFrame(stored, displayModel)!;
    near(frame.toMm(stored), solverMetres.map((value) => value * 1000) as Point);
    near(frame.fromMm(frame.toMm(stored)), stored);
    // Up is Z for the solver and Y in the stored frame; a change along it leaves the others alone.
    const raised = frame.fromMm([frame.toMm(stored)[0], frame.toMm(stored)[1], frame.toMm(stored)[2] + 10]);
    expect(raised[1]).toBeGreaterThan(stored[1]);
    near([raised[0], stored[1], raised[2]], stored);
  });

  test("a STEP part uses its own coordinates", async () => {
    const { displayModel } = await sampleProject("static_stress", "bracket");
    const step = { ...displayModel, id: "display-uploaded", nativeCad: { format: "step" } } as unknown as DisplayModel;
    const frame = remotePointFrame(step, { scale: 0.02, offset: [-1, -0.5, 0] })!;
    near(frame.toMm([0, 0, 0]), [50, 25, 0]);
    near(frame.fromMm([50, 25, 200]), [0, 0, 4]);
    expect(remotePointFrame(step, null)).toBeNull();
  });
});
