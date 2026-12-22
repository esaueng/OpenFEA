import { describe, expect, it } from "vitest";
import { fromDisplayUnit, parseQuantity, UNIT_KINDS, type UnitKind } from "./index";

const kinds = Object.keys(UNIT_KINDS) as UnitKind[];

function stored(text: string, kind: UnitKind, unitSystem: "SI" | "US" = "SI"): number {
  const parsed = parseQuantity(text, kind, unitSystem);
  if (!parsed.ok) throw new Error(`${text}: ${parsed.error}`);
  return parsed.stored;
}

function refusal(text: string, kind: UnitKind, unitSystem: "SI" | "US" = "SI"): string {
  const parsed = parseQuantity(text, kind, unitSystem);
  if (parsed.ok) throw new Error(`${text} was read as ${parsed.stored}`);
  return parsed.error;
}

describe("typed quantities", () => {
  it.each([
    // kind, text, value in the stored unit
    ["force", "5 kN", 5000],
    ["force", "5kN", 5000],
    ["force", "500 lbf", 2224.11080763025],
    ["force", "2 kip", 8896.443230521],
    ["force", "1 kgf", 9.80665],
    ["length", "12 mm", 12],
    ["length", "2 in", 50.8],
    ["length", "2\"", 50.8],
    ["length", "0.5 ft", 152.4],
    ["length", "1.2 cm", 12],
    ["length", "0.1 m", 100],
    ["length", "250 µm", 0.25],
    ["length", "250 um", 0.25],
    ["length", "10 thou", 0.254],
    ["pressure", "150 psi", 1034.21359397525],
    ["pressure", "2 MPa", 2000],
    ["pressure", "2 N/mm²", 2000],
    ["pressure", "1.5 bar", 150],
    ["strength", "70 GPa", 70e9],
    ["strength", "10 Msi", 68_947_572_931.6836],
    ["strength", "40 ksi", 275_790_291.726734],
    ["mass", "250 g", 0.25],
    ["mass", "2 lb", 0.90718474],
    ["density", "2.7 g/cm³", 2700],
    ["density", "7.85 t/m^3", 7850],
    ["density", "0.1 lb/in3", 2767.99047102032],
    ["density", "490 lb/ft³", 7849.04705324047],
    ["force_density", "78 kN/m³", 78_000],
    ["foundation_modulus", "0.05 N/mm3", 5e7],
    ["foundation_modulus", "50 MPa/m", 5e7],
    ["heat_rate", "1.2 kW", 1200],
    ["heat_flux", "10 kW/m²", 10_000],
    ["heat_flux", "0.01 W/mm²", 10_000],
    ["heat_transfer_coefficient", "25 W/(m²·K)", 25],
    ["heat_transfer_coefficient", "25 W/(m^2*°C)", 25],
    ["heat_transfer_coefficient", "25 W/m²K", 25],
    ["thermal_conductivity", "167 W/m·K", 167],
    ["thermal_conductivity", "167 W/m/K", 167],
    ["thermal_conductivity", "167 W/mK", 167],
    ["thermal_conductivity", "1.67 W/(cm·K)", 167],
    ["thermal_expansion", "23.6e-6 1/K", 23.6e-6],
    ["thermal_expansion", "23.6e-6/°C", 23.6e-6],
    ["thermal_expansion", "23.6 ppm/K", 23.6e-6],
    ["thermal_expansion", "13 µin/(in·°F)", 23.4e-6],
    ["acceleration", "2 g", 19_613.3],
    ["acceleration", "9.81 m/s²", 9810],
    ["frequency", "1.5 kHz", 1500],
    ["frequency", "3000 rpm", 50],
    ["time", "5 ms", 0.005],
    ["strain", "0.2 %", 0.002]
  ] as const)("reads %s %s", (kind, text, expected) => {
    // Relative 1e-14: every factor is exact, so only the last bits may differ.
    for (const unitSystem of ["SI", "US"] as const) {
      expect(Math.abs(stored(text, kind, unitSystem) / expected - 1)).toBeLessThan(1e-14);
    }
  });

  it("gives round metric values without conversion noise", () => {
    expect(stored("5 kN", "force")).toBe(5000);
    expect(stored("2 in", "length")).toBe(50.8);
    expect(stored("70 GPa", "strength")).toBe(70e9);
    expect(stored("0.3 m", "length")).toBe(300);
  });

  it.each(kinds)("reads a number alone, and the shown unit, as the project's unit of %s", (kind) => {
    for (const unitSystem of ["SI", "US"] as const) {
      const expected = fromDisplayUnit(12.5, kind, unitSystem);
      expect(parseQuantity("12.5", kind, unitSystem)).toEqual({ ok: true, stored: expected, unit: null });
      const symbol = UNIT_KINDS[kind][unitSystem].symbol;
      if (symbol) expect(stored(`12.5 ${symbol}`, kind, unitSystem)).toBe(expected);
    }
  });

  it("converts a temperature with the offset of its scale and a difference without it", () => {
    expect(stored("40 °F", "temperature")).toBeCloseTo(4.4444444444, 9);
    expect(stored("40 °F", "temperature_difference")).toBeCloseTo(22.2222222222, 9);
    expect(stored("-40 F", "temperature")).toBeCloseTo(-40, 12);
    expect(stored("20 degC", "temperature", "US")).toBe(20);
    expect(stored("20 deg C", "temperature_difference", "US")).toBe(20);
    expect(stored("300 K", "temperature")).toBeCloseTo(26.85, 12);
    expect(stored("300 K", "temperature_difference")).toBe(300);
    expect(stored("68", "temperature", "US")).toBeCloseTo(20, 12);
  });

  it("keeps milli and mega apart and forgives the case of every other letter", () => {
    expect(stored("5 kpa", "pressure")).toBe(5);
    expect(stored("5 KPA", "pressure")).toBe(5);
    expect(stored("5 KN", "force")).toBe(5000);
    expect(stored("5 gpa", "strength")).toBe(5e9);
    expect(stored("5 PSI", "pressure")).toBe(stored("5 psi", "pressure"));
    expect(refusal("5 mPa", "pressure")).toContain("Did you mean MPa?");
    expect(refusal("5 mpa", "strength")).toContain("Did you mean MPa?");
    expect(refusal("5 Mm", "length")).toContain("Did you mean mm?");
    expect(refusal("5 M", "length")).toContain("Did you mean m?");
    expect(stored("5 mW", "heat_rate")).toBe(0.005);
    expect(stored("5 MW", "heat_rate")).toBe(5e6);
  });

  it("names what a unit of another quantity measures and which units fit", () => {
    expect(refusal("5 kN", "length")).toBe("kN measures force, which does not fit here. Use mm or in.");
    expect(refusal("5 lb", "force")).toBe("lb measures mass, which does not fit here. Use N or lbf.");
    expect(refusal("5 N/mm²", "force")).toContain("measures pressure");
    expect(refusal("5 W/m²·K", "thermal_conductivity")).toContain("does not fit here");
    expect(refusal("5 N·mm", "force")).toBe("N·mm does not fit here. Use N or lbf.");
    expect(refusal("5 bananas", "force")).toBe("\"bananas\" is not a unit this field knows. Use N or lbf.");
    expect(refusal("5 mm", "ratio")).toBe("mm measures length, which does not fit here. Use a number without a unit.");
  });

  it.each([
    ["1,5", 1.5],
    ["0,5", 0.5],
    ["0,500", 0.5],
    [",5", 0.5],
    ["1234,567", 1234.567],
    ["1.500", 1.5],
    ["1,234,567", 1_234_567],
    ["1.234.567", 1_234_567],
    ["1,234.5", 1234.5],
    ["1.234,5", 1234.5],
    ["10 000", 10_000],
    ["10\u202f000,5", 10_000.5],
    ["-3.5", -3.5],
    ["\u22123.5", -3.5],
    ["+4", 4],
    ["1.5e3", 1500],
    ["1.", 1],
    [".5", 0.5]
  ])("reads the number %s", (text, expected) => {
    expect(stored(text, "force")).toBe(expected);
    expect(stored(`${text} kN`, "force")).toBeCloseTo(expected * 1000, 9);
  });

  it("refuses a comma that can be a decimal comma or a thousands separator", () => {
    expect(refusal("1,500", "force")).toBe("\"1,500\" can mean 1.5 or 1500. Type it without the comma.");
    expect(refusal("-12,250 N", "force")).toContain("can mean 12.25 or 12250");
  });

  it.each(["", "   ", "kN", "-", "12,34.5", "1.5.2", "1,23,456", "5 N 3", "5 ft 3 in", "5*3", "5 W/(m²·K", "5 W/m)", "5 N/", "1/2 in", "1e999", "5 °C·°C"])("refuses %j", (text) => {
    expect(parseQuantity(text, text.includes("°") ? "temperature" : "force", "SI").ok).toBe(false);
  });

  it.each([
    ["a gap before a line break", `1${"\t".repeat(80_000)}a\nb`],
    ["a gap inside the unit", `1 a${"\t".repeat(80_000)}b`],
    ["digits before a line break", `${"1".repeat(80_000)}a\nb`],
    ["dots before a line break", `${"1.".repeat(40_000)}a\nb`]
  ])("refuses long pasted text at once: %s", (_name, text) => {
    const start = performance.now();
    expect(parseQuantity(text, "force", "SI").ok).toBe(false);
    // Takes milliseconds, and took seconds while a pattern was tried again from every character.
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it.each(["1e305", "1e305 MPa"])("refuses %j, which the stored unit cannot hold", (text) => {
    expect(parseQuantity(text, "strength", "SI")).toEqual({ ok: false, empty: false, error: "This number is too large." });
  });

  it("tells an empty field from a wrong one", () => {
    expect(parseQuantity(" ", "force", "SI")).toMatchObject({ ok: false, empty: true });
    expect(parseQuantity("N", "force", "SI")).toMatchObject({ ok: false, empty: false });
  });
});
