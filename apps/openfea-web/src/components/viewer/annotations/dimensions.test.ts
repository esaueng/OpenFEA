import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { dimensionAnnotationScale, dimensionLabelFlipped, dimensionLineSegments, shouldShowDimensionOverlay } from "./dimensions";

describe("dimension overlay", () => {
  test("dimension labels hold their reading direction through a near-vertical orbit", () => {
    // A line pointing up the screen sits on the left-to-right test's boundary,
    // so orbiting jitters screenRight around 0. Replay that sweep: the label
    // must settle once and stay put rather than flip every frame.
    const jitter = [0.02, -0.03, 0.01, -0.05, 0.04, -0.01];
    let flipped: boolean | null = null;
    const states = jitter.map((screenRight) => {
      flipped = dimensionLabelFlipped(flipped, screenRight, 0.99);
      return flipped;
    });
    expect(new Set(states).size).toBe(1);
    expect(states[0]).toBe(false);

    // Decisive leans still flip, so text never renders mirrored.
    expect(dimensionLabelFlipped(false, -0.9, 0)).toBe(true);
    expect(dimensionLabelFlipped(true, 0.9, 0)).toBe(false);
    // ...but only past the deadband: inside it the previous orientation holds.
    expect(dimensionLabelFlipped(true, 0.19, 0.99)).toBe(true);
    expect(dimensionLabelFlipped(false, -0.19, -0.99)).toBe(false);
    // A vertical line with nothing to hold reads bottom-to-top.
    expect(dimensionLabelFlipped(null, 0, 0.99)).toBe(false);
    expect(dimensionLabelFlipped(null, 0, -0.99)).toBe(true);
  });

  test("hides overall dimensions in result view even when dimensions are enabled", () => {
    expect(shouldShowDimensionOverlay(true, "results")).toBe(false);
    expect(shouldShowDimensionOverlay(true, "model")).toBe(true);
    expect(shouldShowDimensionOverlay(false, "model")).toBe(false);
  });
});

describe("dimension size", () => {
  test("scales dimension annotations to the displayed model footprint", () => {
    const beamBounds = new THREE.Box3(
      new THREE.Vector3(-1.9, 0, -0.3),
      new THREE.Vector3(1.78, 0.8, 0.3)
    );
    const tinyBounds = new THREE.Box3(
      new THREE.Vector3(-0.01, -0.01, -0.01),
      new THREE.Vector3(0.01, 0.01, 0.01)
    );

    expect(dimensionAnnotationScale(beamBounds)).toBeCloseTo(((3.68 + 0.8 + 0.6) / 3) / 2.55);
    expect(dimensionAnnotationScale(tinyBounds)).toBe(0.3);
    expect(dimensionAnnotationScale(null)).toBe(1);
  });
});

describe("dimension line label gap", () => {
  test("breaks an inline dimension line around its label instead of striking it through", () => {
    const segments = dimensionLineSegments([0, 0, 0], [10, 0, 0], 2, true, 0.5);
    expect(segments).toHaveLength(2);
    // Label is 2 wide centred at x=5, plus 0.5 clearance a side: the gap is 3.5-6.5.
    expect(segments[0]![0]).toEqual([0, 0, 0]);
    expect(segments[0]![1][0]).toBeCloseTo(3.5);
    expect(segments[1]![0][0]).toBeCloseTo(6.5);
    expect(segments[1]![1]).toEqual([10, 0, 0]);
  });

  test("keeps the line whole when the label sits past its end", () => {
    expect(dimensionLineSegments([0, 0, 0], [1, 0, 0], 4, false, 0.1)).toEqual([[[0, 0, 0], [1, 0, 0]]]);
  });

  test("draws nothing rather than inverted segments when the gap would exceed the line", () => {
    expect(dimensionLineSegments([0, 0, 0], [1, 0, 0], 3, true, 0.1)).toEqual([]);
  });
});
