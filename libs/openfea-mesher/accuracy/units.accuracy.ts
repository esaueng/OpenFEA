/** Four beams and three plates of one size each, in different units. */
import { describe, expect, test } from "vitest";
import { appTolerance, measureBeam, measurePlate } from "./parts";
import { sizes, type Measured } from "./sizes";

const BEAM = { length: 200, side: 20, force: 500 };
/** What the app gives the beam with its medium preset, in mm. */
const BEAM_SIZE = 10.1;
const PLATE = { length: 200, width: 100, thickness: 4, hole: 20, force: 1000 };

/**
 * How far results in two units may be apart, in points of percent of the
 * reference. The coordinates of two units differ in their last digits, which
 * decides ties and so makes other meshes. The largest displacement hardly
 * depends on that and is the sharp test. Kt is read along one line through the plate,
 * which meets only a few nodes: on meshes of one fineness it scatters by up to
 * two points either way, so it may only be as far apart as it may be from
 * theory.
 */
const DISPLACEMENT_APART = 0.1;
const APART: Record<string, number> = { "Tip displacement": DISPLACEMENT_APART, "Bending stress": 0.5, "Net-section Kt": appTolerance("plate-with-hole", "kt"), Reaction: 0.001 };

const beams = ["beam-mm", "beam-cm", "beam-inch", "beam-m"].map((name) => sizes(`\`${name}\``, "10.1", (factor) => measureBeam(name, BEAM, BEAM_SIZE * factor)));
const plates = ["plate-hole", "plate-hole-inch", "plate-hole-m"].map((name) => sizes(`\`${name}\``, "8, 2 at the hole", (factor) => measurePlate(name, PLATE, factor)));

describe.each([["beam", beams], ["plate", plates]] as const)("the %s", (_name, made) => {
  test("has the same results in every unit", () => {
    const [first, ...others] = made as [Map<number, Measured>, ...Map<number, Measured>[]];
    expect(first.size).toBeGreaterThan(0);
    for (const [factor, { displacement, readings }] of first) {
      for (const other of others) {
        const moved = 100 * Math.abs(other.get(factor)!.displacement / displacement - 1);
        expect(moved, `largest displacement at ${factor} times the size`).toBeLessThanOrEqual(DISPLACEMENT_APART);
        readings.forEach(({ quantity, value, reference, local }, index) => {
          // One side of the hole scatters more than the mean, and theory already judges it in every unit.
          if (local) return;
          const apart = (100 * Math.abs(other.get(factor)!.readings[index]!.value - value)) / reference;
          expect(apart, `${quantity} at ${factor} times the size`).toBeLessThanOrEqual(APART[quantity]!);
        });
      }
    }
  });
});
