/** Faults that a mean or a sum does not show. Each has to be found. */
import { describe, expect, test } from "vitest";
import type { Study } from "@openfea/schema";
import { measureBox } from "./box";
import { CANTILEVER, CANTILEVER_SIZE, PLATE } from "./cases";
import { measureBeam, measurePipe, measurePlate, type Fault } from "./parts";
import { outside } from "./sizes";
import { faceId, type Point, type Solved } from "./solve";

const stressTimes = (factorAt: (point: Point) => number): Fault => ({
  result: (result: Solved) => ({ ...result, stressAt: (node) => result.stressAt(node).map((value) => value * factorAt(result.surface.nodes[node]!)) })
});

/** The selection of the load or of the first support names another face. */
const moved = (what: "loads" | "constraints", face: number): Fault => ({
  study: (study) => {
    const { selectionRef } = study[what][0]!;
    const namedSelections = study.namedSelections.map((selection) => (
      selection.id === selectionRef ? { ...selection, geometryRefs: selection.geometryRefs.map((ref) => ({ ...ref, entityId: faceId(face), label: faceId(face) })) } : selection
    ));
    return { ...study, namedSelections } as Study;
  }
});

describe("a result that is wrong in places", () => {
  test.each([0.9, 1.1])("Kt at %f times the right one on one side of the hole, and the other way on the other", (low) => {
    const wrong = outside(measurePlate("validation-plate", PLATE, 1, stressTimes(([, y]) => (y * 1000 < PLATE.width / 2 ? low : 2 - low))));
    expect(wrong.filter((line) => line.startsWith("Net-section Kt"))).toEqual([]);
    expect(wrong.filter((line) => line.startsWith("Kt at y"))).toHaveLength(2);
  });

  test.each([
    ["sectors", ([x, y]: Point) => Math.floor((Math.atan2(y, x) / Math.PI + 1) * 4)],
    ["lengths", ([, , z]: Point) => Math.floor(Math.min(z * 1000, 59.999) / 15)]
  ] as const)("stress in the pipe that is 5%% high and low in turn over its %s", (_name, partOf) => {
    const wrong = outside(measurePipe(1, stressTimes((point) => (partOf(point) % 2 ? 1.05 : 0.95))));
    expect(wrong.filter((line) => /^Hoop stress (in|out)side:/.test(line))).toEqual([]);
    expect(wrong.filter((line) => /^Hoop stress (in|out)side, worst part:/.test(line))).toHaveLength(2);
  });

  test("a wall with a piece missing", () => {
    const without = (count: number): Fault => ({
      result: (result) => {
        const onBore = result.surface.triangles.filter((triangle) => triangle.every((node) => Math.abs(Math.hypot(...result.surface.nodes[node]!.slice(0, 2)) - 0.01) < 1e-6));
        const gone = new Set(onBore.slice(0, count));
        return { ...result, surface: { ...result.surface, triangles: result.surface.triangles.filter((triangle) => !gone.has(triangle)) } };
      }
    });
    expect(() => measurePipe(1, without(1))).toThrow("was read on");
    expect(() => measurePipe(1, without(200))).toThrow("was read on");
  });

  test("one side of the hole read over half of the thickness", () => {
    const half: Fault = {
      result: (result) => ({
        ...result,
        surface: { ...result.surface, triangles: result.surface.triangles.filter((triangle) => !triangle.every((node) => {
          const [, y, z] = result.surface.nodes[node]!;
          return y * 1000 > PLATE.width / 2 && z * 1000 >= PLATE.thickness / 2 - 1e-6;
        })) }
      })
    };
    expect(() => measurePlate("validation-plate", PLATE, 1, half)).toThrow("The stress was read along");
  });
});

describe("a load or a support on another face", () => {
  const cases: [name: string, measure: (fault: Fault) => unknown, otherFace: number][] = [
    ["the cantilever", (fault) => measureBeam("validation-cantilever", CANTILEVER, CANTILEVER_SIZE, fault), 1],
    ["the plate", (fault) => measurePlate("validation-plate", PLATE, 1, fault), 3],
    ["the pipe", (fault) => measurePipe(1, fault), 1],
    ["the 100k case", (fault) => measureBox(1, fault), 4]
  ];
  test.each(cases)("%s", (_name, measure, otherFace) => {
    expect(() => measure(moved("loads", otherFace))).toThrow("The loaded surface is not where it should be");
  });
  test.each(cases.filter(([name]) => name !== "the pipe"))("%s, held elsewhere", (_name, measure, otherFace) => {
    expect(() => measure(moved("constraints", otherFace))).toThrow("Support 1 is not where it should be");
  });
  test("the pipe, held elsewhere", () => {
    expect(() => measurePipe(1, moved("constraints", 2))).toThrow("Support 1 is not where it should be");
  });
});
