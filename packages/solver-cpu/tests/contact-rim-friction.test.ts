import { describe, expect, test } from "vitest";
import { overhang } from "./contact-blocks";
import { expectWithinLimits } from "./friction-limits";

describe("friction stays within the limit of each point", () => {
  test("open points beside a sliver let go of it", () => {
    // Two open points kept 38.5 N after six passes, because their change was taken together with that of their neighbours.
    const { diagnostics } = expectWithinLimits(overhang({ width: 8.8, base: 3, friction: 0.4, shear: 1950 }), "8.8 mm");
    expect(diagnostics.nonlinear.contact!.augmentations).toBeLessThanOrEqual(10);
  });

  const NEAR = [0.0005, 0.002, 0.01, 0.05, 0.1, 0.3, 1, 2, 4];
  const BETWEEN = [0.2, 0.6, 0.8, 0.9, 1.25, 1.5, 3, 3.9];
  test.each((["Tet4", "Tet10"] as const).flatMap((order) => [
    ...[...NEAR, ...BETWEEN].map((over) => ({ order, over, corner: false })),
    ...NEAR.map((over) => ({ order, over, corner: true }))
  ]))("where the rim ends behind a row of nodes: %o", ({ order, over, corner }) => {
    for (const friction of [0.1, 0.2, 0.5]) for (const loadSteps of [1, 4]) for (const shear of [0, 500]) {
      expectWithinLimits(overhang({ width: 8 + over, height: corner ? 8 + over : 12, base: 3, friction, shear, order }), `friction ${friction}, ${loadSteps} steps, ${shear} N`, loadSteps);
    }
  });
});
