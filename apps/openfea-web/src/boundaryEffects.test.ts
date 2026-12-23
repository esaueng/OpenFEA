import { describe, expect, test } from "vitest";
import type { DisplayFace, DisplayModel, Load } from "@openfea/schema";
import { loadEffect, pressureActionOnFaces, pressureDirectionText, pressureForce, supportEffect } from "./boundaryEffects";
import { directionForLoadType, directionVectorFor } from "./loadPreview";

const face = (patch: Partial<DisplayFace> = {}): DisplayFace => ({ id: "face", label: "Face", color: "#fff", center: [0, 0, 0], normal: [0, 0, 1], stressValue: 0, area: 1000, surfaceType: "planar", ...patch });
const top = face();
const side = face({ id: "side", normal: [1, 0, 0] });
/** A full bore: its normals cancel, and the stored mean is rounding noise. */
const bore = face({ id: "bore", surfaceType: "cylindrical", normal: [1e-17, -3e-17, 0] });
/** A half cylinder: the mean of its normals is 2/π long. */
const halfCylinder = face({ id: "half", surfaceType: "cylindrical", normal: [0, 0, 2 / Math.PI] });
const displayModel: DisplayModel = { id: "display-uploaded", name: "Part", bodyCount: 1, faces: [top, side, bore, halfCylinder] };

const load = (type: Load["type"], value: number, units: string, extra: Record<string, unknown> = {}): Pick<Load, "type" | "parameters"> => ({ type, parameters: { value, units, ...extra } });
const pressure = (value: number, extra: Record<string, unknown> = {}) => load("pressure", value, "kPa", { direction: [0, 0, -1], directionMode: "Opposite normal", ...extra });

describe("load effects", () => {
  test("a pressure on a flat face gives value times area", () => {
    // 100 kPa over 1000 mm² is 100 N.
    expect(loadEffect(pressure(100), [top], "SI")).toBe("Total force 100 N over 1,000 mm².");
    expect(loadEffect(pressure(100), [top], "US")).toBe("Total force 22.48 lbf over 1.55 in².");
  });

  test("a pressure on a curved face says how much of it is left as a net force", () => {
    expect(loadEffect(pressure(100), [halfCylinder], "SI")).toBe("Net force 63.66 N over 1,000 mm², because the face is curved.");
    expect(loadEffect(pressure(100, { direction: [0, 0, 0] }), [bore], "SI")).toBe("Adds up to 100 N over 1,000 mm². The net force is zero, because opposite sides cancel.");
  });

  test("a pressure over several faces adds them as vectors", () => {
    expect(loadEffect(pressure(100), [top, side], "SI")).toBe("Net force 141.4 N over 2,000 mm², because the faces point different ways.");
  });

  test("a curved face with a chosen direction in place of its mean normal promises no net force", () => {
    expect(loadEffect(pressure(100), [face({ surfaceType: "cylindrical" })], "SI")).toBe("Adds up to 100 N over 1,000 mm². The net force is smaller, because the face is curved.");
  });

  test("a pressure comes to its net force only where that is known and not the total", () => {
    const of = (...faces: DisplayFace[]) => { const { newtons, kind } = pressureForce(pressure(100), 100, faces)!; return [kind, Math.round(newtons * 100) / 100]; };
    expect(of(top)).toEqual(["total", 100]);
    expect(of(halfCylinder)).toEqual(["net", 63.66]);
    expect(of(bore)).toEqual(["cancels", 100]);
    expect(of(face({ surfaceType: "cylindrical" }))).toEqual(["curved", 100]);
    expect(pressureForce(pressure(100), 100, [face({ area: undefined })])).toBeNull();
  });

  test("a bolt preload pulls nothing together before it has its opposing face", () => {
    expect(loadEffect(load("bolt_preload", 100, "N"), [top], "SI")).toBeNull();
    expect(loadEffect(load("bolt_preload", 100, "N", { secondarySelectionRef: "s" }), [top], "SI")).toBe("Pulls the two faces together with 100 N on each.");
  });

  test("a force gives the average pressure, and a traction the total force", () => {
    expect(loadEffect(load("force", 500, "N"), [top], "SI")).toBe("Spread over 1,000 mm², 500 kPa on average.");
    expect(loadEffect(load("surface_traction", 200, "kPa"), [top, side], "SI")).toBe("Total force 400 N over 2,000 mm².");
  });

  test("a heat flux says which way the heat goes", () => {
    // 5000 W/m² over 1000 mm² is 5 W.
    expect(loadEffect(load("heat_flux", 5000, "W/m²"), [top], "SI")).toBe("Total heat 5 W into the part over 1,000 mm².");
    expect(loadEffect(load("heat_flux", -5000, "W/m²"), [top], "SI")).toBe("Total heat 5 W out of the part over 1,000 mm².");
  });

  test("a value stored in another unit is converted first", () => {
    expect(loadEffect(pressure(1, { units: "MPa" }), [top], "SI")).toBe("Total force 1,000 N over 1,000 mm².");
  });

  test("nothing is shown without a face area or a readable value", () => {
    expect(loadEffect(pressure(100), [{ ...top, area: undefined }], "SI")).toBeNull();
    expect(loadEffect(pressure(100), [top, { ...side, area: undefined }], "SI")).toBeNull();
    expect(loadEffect(pressure(Number.NaN), [top], "SI")).toBeNull();
    expect(loadEffect(pressure(100), [], "SI")).toBeNull();
  });
});

describe("pressure direction", () => {
  test("reads each side, and an older fixed direction as what it is", () => {
    expect(pressureDirectionText(pressure(1), [top], displayModel)).toBe("into the face");
    expect(pressureDirectionText(pressure(1, { direction: [0, 0, 1], directionMode: "Normal" }), [top], displayModel)).toBe("out of the face (suction)");
    expect(pressureDirectionText(pressure(1, { directionMode: "-Z" }), [side], displayModel)).toBe("in the fixed direction -Z");
    // Older studies stored no mode; -Z on a top face is into the face all the same.
    expect(pressureDirectionText(pressure(1, { directionMode: undefined }), [top], displayModel)).toBe("into the face");
  });

  test("follows a bore whichever way its rounding noise points", () => {
    for (const label of ["Opposite normal", "Normal"] as const) {
      const direction = directionVectorFor(label, bore, displayModel);
      expect(direction).toEqual([0, 0, 0]);
      expect(pressureActionOnFaces(pressure(1, { direction, directionMode: label }), [bore])).toEqual({ kind: "normal", sense: label === "Normal" ? -1 : 1 });
    }
  });

  test("a global axis left in the draft means into the face for a pressure only", () => {
    expect(directionForLoadType("pressure", "-Z")).toBe("Opposite normal");
    expect(directionForLoadType("pressure", "Normal")).toBe("Normal");
    expect(directionForLoadType("force", "-Z")).toBe("-Z");
  });
});

describe("support effects", () => {
  test("names the directions a support holds and leaves free", () => {
    expect(supportEffect({ type: "fixed", parameters: {} }, [top], displayModel, "SI")).toBe("The face cannot move or turn.");
    expect(supportEffect({ type: "fixed", parameters: { components: [] } }, [top], displayModel, "SI")).toBeNull();
    expect(supportEffect({ type: "fixed", parameters: { components: ["x", "z"] } }, [top], displayModel, "SI")).toBe("Holds X and Z. Y stays free.");
    expect(supportEffect({ type: "symmetry", parameters: {} }, [side], displayModel, "SI")).toBe("Holds X. Y and Z stay free.");
    expect(supportEffect({ type: "prescribed_displacement", parameters: { value: 0, component: "y" } }, [top], displayModel, "SI")).toBe("Holds Y. X and Z stay free.");
    expect(supportEffect({ type: "prescribed_displacement", parameters: { value: 2, component: "y" } }, [top], displayModel, "SI")).toBe("Sets Y. X and Z stay free.");
  });

  test("names the axes a sample shows in the viewer, where its stored height axis is Z", () => {
    const sample = { ...displayModel, id: "display-sample" };
    expect(supportEffect({ type: "fixed", parameters: { components: ["y"] } }, [top], sample, "SI")).toBe("Holds Z. X and Y stay free.");
    expect(supportEffect({ type: "symmetry", parameters: {} }, [face({ normal: [0, 1, 0] })], sample, "SI")).toBe("Holds Z. X and Y stay free.");
  });

  test("gives an elastic support's total stiffness", () => {
    // 5e7 N/m³ is 0.05 N/mm³; over 1000 mm² that is 50 N/mm.
    const spring = { type: "elastic_support" as const, parameters: { normalStiffness: 5e7, tangentialStiffness: 2e7 } };
    expect(supportEffect(spring, [top], displayModel, "SI")).toBe("Over 1,000 mm²: 50 N/mm square to the face, 20 N/mm along it.");
    expect(supportEffect(spring, [top], displayModel, "US")).toContain("285.5 lbf/in square to the face");
  });

  test("gives the heat a convection takes out per degree", () => {
    // 25 W/(m²·K) over 1000 mm² is 0.025 W/K, or 0.0474 BTU/h per °F.
    const convection = { type: "convection" as const, parameters: { coefficient: 25, ambientTemperature: 20 } };
    expect(supportEffect(convection, [top], displayModel, "SI")).toBe("Takes out 0.025 W for each °C the face is warmer than the fluid.");
    expect(supportEffect(convection, [top], displayModel, "US")).toMatch(/^Takes out 0\.04739 BTU\/h for each °F/);
  });
});
