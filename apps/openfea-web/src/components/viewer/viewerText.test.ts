import type { DisplayFace } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { formatStepFaceAreaMm2 } from "../../stepFaceLabels";
import { addFaceHint, viewerFaceLabel, viewerOrbitHint } from "./viewerText";

test("the orbit hint names the gestures of the pointer in hand", () => {
  expect(viewerOrbitHint(false)).toContain("right-drag to move");
  expect(viewerOrbitHint(true)).toContain("two-finger drag to move");
  expect(viewerOrbitHint(true)).not.toContain("scroll");
});

test("the hint for one more face names Ctrl only where there is a mouse", () => {
  expect(addFaceHint("L1", false)).toContain("Ctrl/Cmd-click");
  expect(addFaceHint("L1", true)).toBe("Or tap a face on the part and choose Add to L1.");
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
