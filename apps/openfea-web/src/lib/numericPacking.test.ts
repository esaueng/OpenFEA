import { describe, expect, it } from "vitest";
import { packNumericArrays, unpackNumericArrays } from "./numericPacking";

describe("numeric packing", () => {
  it("round-trips scalars, rows and mixed content exactly", () => {
    const bundle = {
      summary: { maxStress: 1.25, note: "kept" },
      fields: [{ type: "stress", values: Array.from({ length: 200 }, (_item, index) => index / 7), samples: [{ point: [1, 2, 3], value: 4 }] }],
      surfaceMesh: { nodes: Array.from({ length: 100 }, (_item, index) => [index, index / 3, -index]) },
      ragged: [...Array.from({ length: 70 }, () => [1, 2]), [1]],
      mixed: [...Array.from({ length: 70 }, () => 1), "x"],
      empty: [],
      absent: undefined
    };
    const packed = packNumericArrays(bundle) as { fields: Array<{ values: { $packedNumbers: Float64Array } }>; surfaceMesh: { nodes: { stride: number } }; mixed: unknown };
    expect(packed.fields[0]!.values.$packedNumbers).toBeInstanceOf(Float64Array);
    expect(packed.surfaceMesh.nodes.stride).toBe(3);
    expect(Array.isArray(packed.mixed)).toBe(true);
    expect(unpackNumericArrays(structuredClone(packed))).toEqual(bundle);
  });

  it("keeps the values JSON would lose", () => {
    const values = [Number.NaN, Number.POSITIVE_INFINITY, -0, Number.MIN_VALUE, ...Array.from({ length: 64 }, () => 0.1)];
    const restored = unpackNumericArrays(packNumericArrays(values)) as number[];
    expect(restored.every((value, index) => Object.is(value, values[index]))).toBe(true);
  });

  it("reads records written before packing unchanged", () => {
    const legacy = { fields: [{ values: Array.from({ length: 80 }, (_item, index) => index) }] };
    expect(unpackNumericArrays(legacy)).toEqual(legacy);
  });
});
