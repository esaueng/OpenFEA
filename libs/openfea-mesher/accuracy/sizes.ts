/** Solves a case on several meshes and holds the results against theory. */
import { afterAll, describe, expect, test } from "vitest";

export type Reading = {
  quantity: string;
  value: number;
  units: string;
  reference: number;
  /** In percent of `of`, or of the reference without it. */
  tolerance: number;
  of?: number;
  /**
   * How much worse the error may get, in points of percent, from one mesh to
   * one with elements 1.5 times finer. Without it the reading is not compared.
   */
  margin?: number;
  /** Of one part of the place that another reading covers. */
  local?: boolean;
};

export type Measured = {
  nodes: number;
  /** The largest one, in mm. */
  displacement: number;
  readings: Reading[];
};

/** The size the case asks for, and up to 10% beside it: other meshes of the same fineness. */
const NEARBY = [0.9, 0.95, 1, 1.05, 1.1];
/** One mesh clearly coarser and one clearly finer. */
const COARSER = 1.5;
const FINER = 1 / 1.5;

const errorOf = ({ value, reference, of = reference }: Reading) => (100 * (value - reference)) / Math.abs(of);

/** What is not within its tolerance. */
export const outside = ({ readings }: Measured) => readings
  .filter((reading) => !(Math.abs(errorOf(reading)) <= reading.tolerance))
  .map((reading) => `${reading.quantity}: ${reading.value} ${reading.units}, reference ${reading.reference}, ${errorOf(reading).toFixed(2)}% off where ${reading.tolerance.toFixed(2)}% is allowed`);

/**
 * `measure(factor)` meshes and solves with every size `factor` times that of
 * the case. The result has to be within its tolerance on every mesh but the
 * coarser one, which is only there to show where the error goes.
 */
export function sizes(name: string, size: string, measure: (factor: number) => Measured, { nearby = NEARBY, refine = true } = {}): Map<number, Measured> {
  const made = new Map<number, Measured>();
  const at = (factor: number) => {
    let measured = made.get(factor);
    if (!measured) made.set(factor, measured = measure(factor));
    return measured;
  };
  describe(name, () => {
    test.each(refine ? [...nearby, FINER] : nearby)("is within its tolerances at %f times the size", (factor) => {
      expect(outside(at(factor))).toEqual([]);
    });
    if (refine) test("does not get worse with smaller elements", () => {
      for (const [coarse, fine] of [[COARSER, 1], [1, FINER]] as const) {
        at(coarse).readings.forEach((before, index) => {
          if (before.margin === undefined) return;
          const after = at(fine).readings[index]!;
          expect(Math.abs(errorOf(after)), `${before.quantity}, from ${coarse} to ${fine} times the size`).toBeLessThanOrEqual(Math.abs(errorOf(before)) + before.margin);
        });
      }
    });
    afterAll(() => print(name, size, made, nearby));
  });
  return made;
}

/** Rows of the tables in docs/architecture/mesher.md. */
function print(name: string, size: string, made: ReadonlyMap<number, Measured>, nearby: readonly number[]): void {
  const nominal = made.get(1);
  if (!nominal) return;
  const percent = (value: number | undefined) => (value === undefined ? "" : `${value.toFixed(2)}%`);
  const rows = nominal.readings.map((reading, index) => {
    const errorAt = (factor: number) => {
      const other = made.get(factor)?.readings[index];
      return other && errorOf(other);
    };
    const beside = nearby.map(errorAt).filter((error) => error !== undefined);
    return [
      name, size, nominal.nodes.toLocaleString("en-US"), reading.quantity,
      `${reading.value.toPrecision(4)} ${reading.units}`.trim(), `${reading.reference.toPrecision(4)} ${reading.units}`.trim(),
      percent(errorAt(1)), percent(reading.tolerance), `${percent(Math.min(...beside))} to ${percent(Math.max(...beside))}`,
      percent(errorAt(COARSER)), percent(errorAt(FINER))
    ];
  });
  console.log(rows.map((row) => `| ${row.join(" | ")} |`).join("\n"));
}
