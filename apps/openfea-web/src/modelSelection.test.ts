import { describe, expect, test } from "vitest";
import { BRACKET_DISPLAY, BRACKET_DISPLAY_FACES, bracketDisplayPoint } from "./bracketDisplayGeometry";
import { faceForModelHit } from "./modelSelection";

const pick = (x: number, y: number, z: number) => faceForModelHit("bracket", BRACKET_DISPLAY_FACES, { x, y, z })?.id;
const pickMm = (x: number, y: number, z: number) => pick(...bracketDisplayPoint([x, y, z]));

describe("model hit selection", () => {
  test("selects the upright through hole instead of the broad upright face", () => {
    expect(pickMm(9, 0, 56)).toBe("face-upright-hole");
    expect(pickMm(9, 0, 61.5)).toBe("face-upright-hole");
    expect(pickMm(4, 17, 56)).toBe("face-upright-hole");
  });

  test("selects the upright front face away from the through hole", () => {
    expect(pickMm(9, 0, 80)).toBe("face-upright-front");
    expect(pickMm(9, 0, 30)).toBe("face-upright-front");
  });

  test("selects the solved support face from below and the base top from above", () => {
    expect(pickMm(20, 5, 0)).toBe("face-base-left");
    expect(pickMm(112, 5, 10)).toBe("face-base-bottom");
  });

  test("tells the rib from the upright it meets", () => {
    expect(pickMm(30, 11, 20)).toBe("face-web-front");
    expect(pickMm(38, 17, 30)).toBe("face-rib-side");
    expect(pickMm(18, 5, 30)).toBe("face-upright-right");
  });

  test("falls back to the nearest listed face elsewhere", () => {
    expect(pick(BRACKET_DISPLAY.endX, 0.5, -BRACKET_DISPLAY.halfWidth)).toBe("face-base-end");
    expect(faceForModelHit("cantilever", BRACKET_DISPLAY_FACES.slice(0, 1), { x: 9, y: 9, z: 9 })?.id).toBe("face-base-left");
    expect(faceForModelHit("blank", BRACKET_DISPLAY_FACES, { x: 0, y: 0, z: 0 })).toBeNull();
  });
});
