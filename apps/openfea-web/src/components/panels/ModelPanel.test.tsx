import type { DisplayModel, Project } from "@openfea/schema";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type { SampleAnalysisType, SampleModelId } from "../../lib/api";
import { createLocalBlankProject, createLocalSampleProject, createLocalStudy, createLocalUploadResponse } from "../../localProjectFactory";
import type { ModelBody } from "../../modelBodies";
import { ModelPanel } from "./ModelPanel";
import type { RightPanelProps } from "./RightPanelProps";

const NOW = "2026-01-01T00:00:00.000Z";

type Opened = { project: Project; displayModel: DisplayModel };

function render({ project, displayModel }: Opened, overrides: Partial<RightPanelProps> = {}) {
  const props = {
    project,
    displayModel,
    study: project.studies[0]!,
    sampleModel: "bracket",
    sampleAnalysisType: "static_stress",
    onRotateModel: vi.fn(),
    onResetModelOrientation: vi.fn(),
    onLoadSample: vi.fn(),
    onUploadModel: vi.fn(),
    ...overrides
  } as unknown as RightPanelProps;
  return renderToStaticMarkup(<ModelPanel {...props} />);
}

/** A new project once its analysis is chosen. */
function blankProject(): Opened {
  const { project, displayModel } = createLocalBlankProject(NOW);
  return { displayModel: displayModel!, project: { ...project, studies: [createLocalStudy("static_stress", project, displayModel!, "study-1")] } };
}

const face = { id: "face-1", label: "Face 1", color: "#4da3ff", center: [0, 0, 0], normal: [0, 0, 1], stressValue: 0 } as DisplayModel["faces"][number];

function importedPart(filename: string, dimensions?: { x: number; y: number; z: number }): Opened {
  const blank = blankProject().project;
  return createLocalUploadResponse(
    blank,
    { filename, contentType: "model/step", size: 3, contentBase64: "AAAA" },
    NOW,
    { stepDisplayFaces: [face], stepDimensions: dimensions && { ...dimensions, units: "mm" } }
  );
}

const openSample = (sample: SampleModelId, analysisType: SampleAnalysisType) =>
  createLocalSampleProject(sample, analysisType, NOW).then((opened) => render(opened, { sampleModel: sample, sampleAnalysisType: analysisType }));

describe("an imported part", () => {
  test("leads with its size in both units, whether or not the viewer shows dimensions", () => {
    const html = render(importedPart("arm.step", { x: 254, y: 50.8, z: 25.4 }));
    expect(html).toContain("<strong>254 × 50.8 × 25.4 mm</strong>");
    expect(html).toContain("= 10 × 2 × 1 in.");
    expect(html).toContain("the file was exported in the wrong unit");
    expect(html).not.toContain("which is unusual for a part");
    // The size comes before the file name, the counts and the buttons.
    expect(html.indexOf("254 × 50.8")).toBeLessThan(html.indexOf("arm.step"));
    expect(html.indexOf("arm.step")).toBeLessThan(html.indexOf("Replace part"));
  });

  test("puts the project's own unit first", () => {
    const { project, displayModel } = importedPart("arm.step", { x: 254, y: 50.8, z: 25.4 });
    const html = render({ project: { ...project, unitSystem: "US" }, displayModel });
    expect(html).toContain("<strong>10 × 2 × 1 in</strong>");
    expect(html).toContain("= 254 × 50.8 × 25.4 mm.");
  });

  test("warns when it is far too small or too large", () => {
    expect(render(importedPart("arm.step", { x: 0.12, y: 0.03, z: 0.03 }))).toContain("The longest side is 0.12 mm, which is unusual for a part.");
    expect(render(importedPart("arm.step", { x: 120_000, y: 30_000, z: 30_000 }))).toContain("The longest side is 120,000 mm, which is unusual for a part.");
  });

  test("does not invent a size it has not measured", () => {
    expect(render(importedPart("arm.step"))).toContain("Not measured yet");
    const unreadable = importedPart("arm.stl");
    expect(unreadable.displayModel.dimensions).toBeUndefined();
    expect(render(unreadable)).toContain("Not measured yet");
  });

  test("counts its bodies and says they can differ in material", () => {
    const body = (index: number): ModelBody => ({ id: `step-object-${index}`, label: `Body ${index}`, meshIndex: index - 1, faceIds: new Set() });
    const html = render(importedPart("arm.step", { x: 10, y: 10, z: 10 }), { modelBodies: [body(1), body(2)] });
    expect(html).toContain("<span>Bodies</span><strong>2</strong>");
    expect(html).toContain("Each body can have its own material.");
  });

  test("keeps samples out of the way", () => {
    expect(render(importedPart("arm.step"))).not.toContain("Open another sample");
  });
});

describe("a project without a part", () => {
  test("asks for one: upload first, then a simple part or a sample", () => {
    const html = render(blankProject());
    expect(html).toContain("Which part do you want to check?");
    expect(html).toMatch(/<button class="primary wide" type="button">.*Upload part<\/button>/);
    expect(html).toContain("Reads STEP, STP, STL, or OBJ files.");
    expect(html.indexOf("Upload part")).toBeLessThan(html.indexOf("Open a sample"));
    expect(html).toContain("Build a simple part");
    // Nothing to measure or turn yet.
    expect(html).not.toContain("Axis view");
    expect(html).not.toContain("<span>Faces</span>");
  });
});

describe("a sample", () => {
  test("says what it teaches", async () => {
    expect(await openSample("column", "linear_buckling")).toContain("A slender post folds sideways long before its material is overstressed.");
    expect(await openSample("column", "linear_buckling")).toContain("<strong>15 × 30 × 360 mm</strong>");
  });

  test("keeps the lesson to the study it came with", async () => {
    const opened = await createLocalSampleProject("cantilever", "static_stress", NOW);
    const other = (await createLocalSampleProject("cantilever", "modal_analysis", NOW)).project.studies[0]!;
    const options = { sampleModel: "cantilever", sampleAnalysisType: "static_stress" } as const;
    expect(render(opened, options)).toContain("What this sample shows");
    expect(render(opened, { ...options, study: other })).not.toContain("What this sample shows");
  });

  test("offers the others without a warning about files", async () => {
    const html = await openSample("bracket", "static_stress");
    expect(html).toContain("Open another sample");
    expect(html).toContain('aria-label="Beam, Static stress"');
    expect(html).not.toContain("exported in the wrong unit");
  });
});
