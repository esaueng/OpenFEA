import type { DisplayFace } from "@openfea/schema";
import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { formatStepFaceAreaMm2 } from "../../../stepFaceLabels";
import { sceneLabelColors, viewerFaceLabel } from "./sceneLabels";

/** WCAG contrast ratio of two hex colours. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const { r, g, b: blue } = new THREE.Color(hex);
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
  };
  const [low, high] = [luminance(a), luminance(b)].sort((left, right) => left - right) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

describe("scene label colours", () => {
  // Labels are drawn into the canvas, where no DOM contrast check can reach them.
  test.each(["load", "active-load", "payload-mass", "dimension", "print", "support", "section", "probe"] as const)("%s reads on both viewport grounds", (tone) => {
    expect(contrast(sceneLabelColors(tone, "light").text, "#f7f9fc")).toBeGreaterThan(7);
    expect(contrast(sceneLabelColors(tone, "dark").text, "#070b10")).toBeGreaterThan(7);
  });
});

describe("face labels", () => {
  // One square inch in STEP model space, with the label the STEP importer stores for it.
  const area = 645.16;
  const face: DisplayFace = {
    id: "step-face-1", label: `+Z planar face F1 (${formatStepFaceAreaMm2(area)})`, color: "#4da3ff", center: [0, 0, 1], normal: [0, 0, 1], stressValue: 0, area
  };

  test("state the area in the project's units", () => {
    expect(viewerFaceLabel(face, "US")).toBe("+Z planar face F1 (1 in²)");
    expect(viewerFaceLabel(face, "SI")).toBe(face.label);
  });

  test("without a measured area are shown as stored", () => {
    expect(viewerFaceLabel({ ...face, area: undefined }, "US")).toBe(face.label);
    expect(viewerFaceLabel({ ...face, label: "Top face" }, "US")).toBe("Top face");
  });
});
