import { describe, expect, test } from "vitest";
import { beamPayloadSelectionForTarget, payloadHighlightObjectId } from "./payloadPicking";

describe("payload picking", () => {
  test("uses only hovered payload hits for setup-view object highlighting", () => {
    expect(payloadHighlightObjectId(true, null)).toBeUndefined();
    expect(payloadHighlightObjectId(true, { id: "payload-part", label: "Payload part", center: [0, 0, 0] })).toBe("payload-part");
    expect(payloadHighlightObjectId(false, { id: "payload-part", label: "Payload part", center: [0, 0, 0] })).toBeUndefined();
  });

  test("selects the visible beam end payload mass as the payload object", () => {
    expect(beamPayloadSelectionForTarget("payload-display-plate")).toEqual({
      id: "payload-display-plate",
      label: "end payload mass",
      center: [1.48, 0.49, 0],
      volumeM3: 0.00018432,
      volumeSource: "bounds-fallback",
      volumeStatus: "estimated"
    });
    expect(beamPayloadSelectionForTarget("beam-body")).toBeNull();
  });
});
