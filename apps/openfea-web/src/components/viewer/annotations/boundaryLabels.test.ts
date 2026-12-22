import { bracketDisplayModel } from "@openfea/samples";
import { describe, expect, test } from "vitest";
import type { ViewerLoadMarker, ViewerSupportMarker } from "../../../workspaceViewTypes";
import { boundaryLabelKey, boundaryLabelLayout } from "./boundaryLabels";

const load = (id: string, faceId = "face-load-top"): ViewerLoadMarker => ({
  id, faceId, type: "force", value: 500, units: "N", direction: [0, -1, 0], directionLabel: "-Z", labelIndex: 0, stackIndex: 0
});
const support = (id: string, faceId = "face-base-left"): ViewerSupportMarker => ({ id, faceId, type: "fixed", displayLabel: "FS 1", label: "Base", stackIndex: 0 });

describe("boundary label layout", () => {
  test("gives every load and support its own place, also when they share a face", () => {
    const layout = boundaryLabelLayout(bracketDisplayModel, [load("a"), load("b"), load("c")], [support("a"), support("b")]);

    expect([...layout.keys()].sort()).toEqual(["load:a", "load:b", "load:c", "support:a", "support:b"]);
    expect(boundaryLabelKey("load", "a")).not.toBe(boundaryLabelKey("support", "a"));
    const positions = [...layout.values()];
    positions.forEach((position, index) => positions.slice(index + 1).forEach((other) => {
      expect(Math.hypot(...position.map((value, axis) => value - other[axis]!))).toBeGreaterThan(0.1);
    }));
  });

  test("skips a marker whose face is gone", () => {
    expect(boundaryLabelLayout(bracketDisplayModel, [load("a", "removed-face")], []).size).toBe(0);
  });
});
