import { expect, test } from "vitest";
import { stepFaceLabelForUnits } from "./stepFaceLabels";
import { areaForUnits, formatArea } from "./unitDisplay";

test("face area labels read in in² on an imperial project and stay mm² on a metric one", () => {
  const face = { label: "+Z planar face F1 (645 mm²)", area: 645.16 };
  expect(stepFaceLabelForUnits(face.label, face.area, "US")).toBe("+Z planar face F1 (1 in²)");
  expect(stepFaceLabelForUnits("-Z planar face F2 (1,290 mm²)", 1290.32, "US")).toBe("-Z planar face F2 (2 in²)");
  expect(stepFaceLabelForUnits(face.label, face.area, "SI")).toBe(face.label);
  // No measured area or no STEP suffix: the stored label is shown as-is, never re-derived from its text.
  expect(stepFaceLabelForUnits(face.label, undefined, "US")).toBe(face.label);
  expect(stepFaceLabelForUnits("Top face", 645.16, "US")).toBe("Top face");
  expect(areaForUnits(645.16, "mm^2", "US")).toEqual({ value: 1, units: "in^2" });
  expect(formatArea(1, "in^2", "SI")).toBe("645.2 mm²");
});
