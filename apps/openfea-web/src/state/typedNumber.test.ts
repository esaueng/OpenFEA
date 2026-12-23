import { describe, expect, test } from "vitest";
import { typedNumber } from "./typedNumber";

const value = (...args: Parameters<typeof typedNumber>) => {
  const typed = typedNumber(...args);
  return typed.ok ? typed.value : typed.error;
};

describe("the text of a number field", () => {
  test("is in the unit beside the field when it is a number alone", () => {
    expect(typedNumber("0.005", "s")).toEqual({ ok: true, value: 0.005, converted: false });
    expect(value("36.1234567890123", "ksi", "US")).toBe(36.1234567890123);
    expect(value("0,5", "Hz")).toBe(0.5);
  });

  test("is converted from another unit of the same kind", () => {
    expect(typedNumber("5 ms", "s")).toEqual({ ok: true, value: 0.005, converted: true });
    expect(value("2 kHz", "Hz")).toBe(2000);
    expect(value("20 psi", "MPa")).toBeCloseTo(0.137895, 6);
    expect(value("250 MPa", "ksi", "US")).toBeCloseTo(36.2594, 4);
    expect(value("9.81 m/s^2", "mm/s^2")).toBe(9810);
    expect(value("212 °F", "°C")).toBe(100);
    expect(value("80 %", "%")).toBe(80);
    expect(value("2 %")).toBe(0.02);
  });

  test("may repeat a word that stands beside the field", () => {
    expect(value("3 walls", "walls")).toBe(3);
    expect(value("1.5 FoS", "FoS")).toBe(1.5);
    expect(value("20×", "×")).toBe(20);
  });

  test("is refused with the reason when its unit does not fit", () => {
    expect(value("5 mm", "s")).toBe("mm measures length, which does not fit here. Use s.");
    expect(value("5 ms")).toBe("ms measures time, which does not fit here. Use a number without a unit.");
    expect(value("3 mm", "walls")).toBe("mm measures length, which does not fit here. Use a number without a unit.");
    expect(value("300 %", "walls")).toBe("Type the number without %.");
    expect(value("20 mpa", "MPa")).toContain("m and M differ");
    expect(value("5 apples", "s")).toContain("not a unit");
    expect(value("1,500", "s")).toContain("can mean");
    expect(typedNumber("  ", "s")).toMatchObject({ ok: false, empty: true });
  });
});
