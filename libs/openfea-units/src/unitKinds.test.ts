import { describe, expect, it } from "vitest";
import { displayUnit, fromDisplayUnit, toDisplayUnit, UNIT_KINDS, type UnitKind } from "./index";

const kinds = Object.keys(UNIT_KINDS) as UnitKind[];

describe("unit registry", () => {
  it.each(kinds)("round-trips %s through both project unit systems", (kind) => {
    for (const unitSystem of ["SI", "US"] as const) {
      for (const stored of [-40, 0, 1, 1234.5]) {
        expect(fromDisplayUnit(toDisplayUnit(stored, kind, unitSystem), kind, unitSystem)).toBeCloseTo(stored, 8);
      }
    }
  });

  it("converts a temperature with the offset and a difference without it", () => {
    expect(toDisplayUnit(100, "temperature", "US")).toBeCloseTo(212, 10);
    expect(toDisplayUnit(-40, "temperature", "US")).toBeCloseTo(-40, 10);
    expect(toDisplayUnit(100, "temperature_difference", "US")).toBeCloseTo(180, 10);
    expect(toDisplayUnit(0, "temperature_difference", "US")).toBe(0);
    expect(kinds.filter((kind) => displayUnit(kind, "US").offset !== undefined)).toEqual(["temperature"]);
  });

  // Reference factors: NIST SP 811 (2008), Appendix B.9, international table BTU.
  it.each([
    ["heat_flux", 3.154591],
    ["heat_generation", 10.34971],
    ["heat_transfer_coefficient", 5.678263],
    ["thermal_conductivity", 1.730735],
    ["heat_rate", 0.2930711],
    ["force", 4.448222],
    ["pressure", 6.894757],
    ["foundation_modulus", 271447.1],
    ["density", 27679.9]
  ] as const)("reads one US unit of %s as the published SI factor", (kind, factor) => {
    expect(fromDisplayUnit(1, kind, "US") / factor).toBeCloseTo(1, 6);
  });

  it("shows thermal expansion per datasheet: 23.6 µm/(m·°C) is 13.1 µin/(in·°F)", () => {
    expect(toDisplayUnit(23.6e-6, "thermal_expansion", "SI")).toBeCloseTo(23.6, 10);
    expect(toDisplayUnit(23.6e-6, "thermal_expansion", "US")).toBeCloseTo(13.111, 3);
  });
});
