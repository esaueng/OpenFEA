/**
 * Result fields hold long plain arrays of numbers. IndexedDB copies those one
 * boxed value at a time, so they are stored as Float64Array, which is a
 * straight memory copy and exact for every number, including NaN and -0.
 */

/** Shorter arrays gain nothing from packing. */
const MIN_PACKED_LENGTH = 64;
const PACKED_KEY = "$packedNumbers";

interface PackedNumbers {
  [PACKED_KEY]: Float64Array;
  /** Set for an array of equal-length rows, such as node coordinates. */
  stride?: number;
}

export function packNumericArrays(value: unknown): unknown {
  if (Array.isArray(value)) return packArray(value) ?? value.map(packNumericArrays);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, packNumericArrays(item)]));
}

export function unpackNumericArrays(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(unpackNumericArrays);
  if (!isPlainObject(value)) return value;
  if (PACKED_KEY in value) return unpackArray(value as unknown as PackedNumbers);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, unpackNumericArrays(item)]));
}

function packArray(values: unknown[]): PackedNumbers | null {
  if (values.length < MIN_PACKED_LENGTH) return null;
  const first = values[0];
  if (typeof first === "number") {
    const packed = new Float64Array(values.length);
    for (let index = 0; index < values.length; index += 1) {
      const item = values[index];
      if (typeof item !== "number") return null;
      packed[index] = item;
    }
    return { [PACKED_KEY]: packed };
  }
  if (!Array.isArray(first) || first.length === 0) return null;
  const stride = first.length;
  const packed = new Float64Array(values.length * stride);
  for (let row = 0; row < values.length; row += 1) {
    const items = values[row] as unknown;
    if (!Array.isArray(items) || items.length !== stride) return null;
    for (let column = 0; column < stride; column += 1) {
      const item = items[column] as unknown;
      if (typeof item !== "number") return null;
      packed[row * stride + column] = item;
    }
  }
  return { [PACKED_KEY]: packed, stride };
}

function unpackArray(packed: PackedNumbers): unknown {
  const { [PACKED_KEY]: numbers, stride } = packed;
  if (!stride) return Array.from(numbers);
  return Array.from({ length: numbers.length / stride }, (_row, index) => Array.from(numbers.subarray(index * stride, (index + 1) * stride)));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
