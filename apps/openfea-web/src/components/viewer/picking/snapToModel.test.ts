import { describe, expect, test } from "vitest";
import { pointForPlacementSnap } from "./snapToModel";

describe("placement snapping", () => {
  test("uses exact snap targets unless placing freely", () => {
    const snap = {
      hovered: { type: "vertex" as const, id: "vertex-1", position: [1, 1, 1] as [number, number, number], faceId: "face-load-top" },
      snapPoint: [0.95, 0.95, 1] as [number, number, number],
      rawSnapPoint: [1, 1, 1] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      suggestionType: "force" as const,
      candidateKind: "vertex" as const,
      score: 0.01
    };

    expect(pointForPlacementSnap([0.9, 0.9, 1], snap)).toEqual([1, 1, 1]);
    expect(pointForPlacementSnap([0.9, 0.9, 1], snap, true)).toEqual([0.9, 0.9, 1]);
  });
});
