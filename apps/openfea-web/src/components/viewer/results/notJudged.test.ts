import { describe, expect, test } from "vitest";
import type { SolverSurfaceMesh } from "../../../projectFile";
import { notJudgedText, placesNotJudged } from "./notJudged";
import { ResultSurfaceView } from "./resultSurfaceView";

const surface: SolverSurfaceMesh = {
  id: "surface",
  nodes: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
  triangles: [[0, 1, 2], [0, 2, 3]],
  distancesMm: { corner: [0, 5, 7, 5] }
};
const limits = (view: ResultSurfaceView) => view.uniforms.hatchedWithin.value.toArray();

describe("the part of the surface that is not judged", () => {
  test("is there where the solve found the place and its stress is left out", () => {
    expect(placesNotJudged({ corner: 4 }, surface)).toEqual(["corner"]);
    expect(placesNotJudged({ held_edge: 4 }, surface)).toEqual([]);
    expect(placesNotJudged({ corner: 0 }, surface)).toEqual([]);
    // Nearer than its elements are large nothing is left out.
    expect(placesNotJudged({ corner: 2 }, { ...surface, distancesMm: { corner: [3, 5, 7, 5] } })).toEqual([]);
    expect(placesNotJudged({ corner: 4 }, { ...surface, distancesMm: undefined })).toEqual([]);
    expect(placesNotJudged(undefined, surface)).toEqual([]);
    expect(notJudgedText(["corner"])).toBe("Not judged, sharp corner");
    expect(notJudgedText(["corner", "held_edge"])).toBe("Not judged, sharp corner and edge of held face");
  });

  test("is hatched as far as the line is drawn, each corner of a triangle by what its node says", () => {
    const view = new ResultSurfaceView(surface);
    expect(limits(view)).toEqual([-1, -1]);
    expect(view.mesh.geometry.hasAttribute("resultDistances")).toBe(false);
    view.hatchWithin({ corner: 4 });
    expect(limits(view)).toEqual([4, -1]);
    const distances = view.mesh.geometry.getAttribute("resultDistances");
    view.geometry.topology.vertexNode.forEach((node, vertex) => expect(distances.getX(vertex)).toBe(surface.distancesMm!.corner![node]));
    // The part has no held edge, so all of it is far from one.
    expect(distances.getY(0)).toBeGreaterThan(1e6);
    // Moving the line writes the limit and nothing else.
    view.hatchWithin({ corner: 6 });
    expect(limits(view)).toEqual([6, -1]);
    expect(view.mesh.geometry.getAttribute("resultDistances")).toBe(distances);
    view.hatchWithin({});
    expect(limits(view)).toEqual([-1, -1]);
    view.dispose();
  });

  test("a result of an earlier version, without distances, is left as it is", () => {
    const view = new ResultSurfaceView({ ...surface, distancesMm: undefined });
    view.hatchWithin({ corner: 4 });
    expect(limits(view)).toEqual([-1, -1]);
    view.dispose();
  });
});
