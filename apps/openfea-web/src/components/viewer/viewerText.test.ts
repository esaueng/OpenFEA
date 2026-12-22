import { expect, test } from "vitest";
import { viewerOrbitHint } from "./viewerText";

test("the orbit hint names the gestures of the pointer in hand", () => {
  expect(viewerOrbitHint(false)).toContain("right-drag to pan");
  expect(viewerOrbitHint(true)).toContain("two-finger drag to pan");
  expect(viewerOrbitHint(true)).not.toContain("scroll");
});
