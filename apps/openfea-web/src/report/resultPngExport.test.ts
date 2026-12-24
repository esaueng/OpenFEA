import { describe, expect, test } from "vitest";
import { pngDataUrlToBlob, suggestedComparisonPngFilename, suggestedResultPngFilename } from "./resultPngExport";

describe("result PNG export", () => {
  test("names static and transient files from project, field, component, frame, and time", () => {
    expect(suggestedResultPngFilename({
      projectName: " Wing / Rev B! ",
      resultMode: "stress",
      stressComponent: "principal_max",
      field: { frameIndex: 3, timeSeconds: 0.05 }
    })).toBe("wing-rev-b_stress-sigma1_frame-0003_t-0p05s.png");
    expect(suggestedResultPngFilename({
      projectName: "",
      resultMode: "displacement"
    })).toBe("openfea-project_displacement_static.png");
  });

  test("names a picture of two after both", () => {
    expect(suggestedComparisonPngFilename({ projectName: "Wing", resultMode: "stress", names: ["Run 2", "Run 3 of Steel"] })).toBe("wing_stress-von-mises_run-2-and-run-3-of-steel.png");
  });

  test("converts a PNG data URL to an image Blob and rejects another media type", async () => {
    const blob = pngDataUrlToBlob("data:image/png;base64,iVBORw0KGgo=");
    expect(blob.type).toBe("image/png");
    expect(blob.size).toBe(8);
    await expect(blob.arrayBuffer()).resolves.toMatchObject({ byteLength: 8 });
    expect(() => pngDataUrlToBlob("data:image/jpeg;base64,iVBORw0KGgo=")).toThrow("The picture could not be made");
  });
});
