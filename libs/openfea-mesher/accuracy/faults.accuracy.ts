/** Faults that a mean or a sum does not show. Each has to be found. */
import { describe, expect, test } from "vitest";
import type { OpenFEAModelJson, SolverSurfaceMesh } from "@openfea/core";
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

/** The triangles of the surface on the bore of the pipe. */
const onBore = ({ nodes, triangles }: SolverSurfaceMesh) => triangles.filter((triangle) => triangle.every((node) => Math.abs(Math.hypot(...nodes[node]!.slice(0, 2)) - 0.01) < 1e-6));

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
        const gone = new Set(onBore(result.surface).slice(0, count));
        return { ...result, surface: { ...result.surface, triangles: result.surface.triangles.filter((triangle) => !gone.has(triangle)) } };
      }
    });
    expect(() => measurePipe(1, without(1))).toThrow("1 missing, 0 too many");
    expect(() => measurePipe(1, without(200))).toThrow("200 missing, 0 too many");
  });

  test("a triangle of the wall read twice in place of another of the same area", () => {
    const twice: Fault = {
      result: (result) => {
        const { nodes, triangles } = result.surface;
        const areaOf = (triangle: readonly number[]) => {
          const [a, b, c] = triangle.map((node) => nodes[node]!) as [Point, Point, Point];
          const sides = [[a, b], [b, c], [c, a]].map(([from, to]) => Math.hypot(...from!.map((value, axis) => value - to![axis]!))) as Point;
          const half = (sides[0] + sides[1] + sides[2]) / 2;
          return Math.sqrt(half * (half - sides[0]) * (half - sides[1]) * (half - sides[2]));
        };
        const bySize = onBore(result.surface).map((triangle) => ({ triangle, area: areaOf(triangle) })).sort((left, right) => left.area - right.area);
        const pairs = bySize.slice(1).map((other, index) => ({ gone: bySize[index]!, other }));
        const { gone, other } = pairs.reduce((best, pair) => (pair.other.area - pair.gone.area < best.other.area - best.gone.area ? pair : best));
        expect(other.area / gone.area - 1).toBeLessThan(1e-6);
        return { ...result, surface: { ...result.surface, triangles: triangles.map((triangle) => (triangle === gone.triangle ? other.triangle : triangle)) } };
      }
    };
    expect(() => measurePipe(1, twice)).toThrow("The wall of radius 10 mm was read on other triangles than its own: 1 missing, 1 too many");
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

/** The model without the first facet of the load, or of the bed. */
const withoutFacet = (of: "load" | "bed"): Fault => ({
  model: (model) => {
    const acting = of === "load" ? model.loads[0] : model.boundaryConditions.find(({ type }) => type === "elasticSupport");
    if (!acting || !("surfaceSet" in acting)) throw new Error(`The model has no ${of} on a face.`);
    return { ...model, surfaceSets: model.surfaceSets!.map((set) => (set.name === acting.surfaceSet ? { ...set, facets: set.facets.slice(1) } : set)) };
  }
});

/** The model without the nodes that only one facet of the first support has. */
const withoutHeldNodes: Fault = {
  model: (model: OpenFEAModelJson) => {
    const support = model.boundaryConditions[0]!;
    if (support.type !== "fixed") throw new Error("The first support does not hold nodes.");
    const held = new Set(model.nodeSets.find(({ name }) => name === support.nodeSet)!.nodes);
    const between = model.surfaceFacets!.filter(({ nodes }) => nodes.every((node) => held.has(node)));
    const uses = new Map<number, number>();
    for (const node of between.flatMap(({ nodes }) => nodes)) uses.set(node, (uses.get(node) ?? 0) + 1);
    const own = between.map(({ nodes }) => nodes.filter((node) => uses.get(node) === 1)).find((nodes) => nodes.length)!;
    return { ...model, nodeSets: model.nodeSets.map((set) => (set.name === support.nodeSet ? { ...set, nodes: set.nodes.filter((node) => !own.includes(node)) } : set)) };
  }
};

describe("a load or a support on all of its face but one facet", () => {
  test("the load of the 100k case", () => {
    expect(() => measureBox(1, withoutFacet("load"))).toThrow("The loaded surface is not the whole face, in facets: 1 missing, 0 too many");
  });
  test("the support of the 100k case", () => {
    expect(() => measureBox(1, withoutHeldNodes)).toThrow("Support 1 is not the whole face, in facets: 1 missing, 0 too many");
  });
  test("the bed of the pipe", () => {
    expect(() => measurePipe(1, withoutFacet("bed"))).toThrow("The bed is not the whole face, in facets: 1 missing, 0 too many");
  });
});
