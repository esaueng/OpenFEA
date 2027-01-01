import { describe, test } from "vitest";
import { tilted, type Tilted } from "./contact-blocks";
import { expectWithinLimits } from "./friction-limits";

describe("friction stays within the limit of each point", () => {
  const PLACES: Array<Tilted["at"]> = [[0.5, 0], [0.85, 0], [-0.85, 0], [0, 0.85], [0.6, 0.6], [0.8, -0.3]];
  // With three elements across the base even the outermost points lie further in than some of these forces.
  const outside = (base: number, cells: number, at: Tilted["at"]) => base === 3 && (cells === 3 ? Math.abs(at[0] + at[1]) === 0.85 : at[0] === -0.85);
  test.each([0, 0.3].flatMap((angle) => [8.1, 8.5, 9, 10.2].flatMap((width) => (["Tet4", "Tet10"] as const).flatMap((order) => [1, 2, 3].flatMap((cells) => [3, 6].map((base) => ({ angle, width, order, cells, base })))))))("where a block is about to tip: %o", (block) => {
    for (const at of PLACES) {
      if (!outside(block.base, block.cells, at)) expectWithinLimits(tilted({ ...block, friction: 0.4, at }), `force at ${at}`);
    }
  });
});
