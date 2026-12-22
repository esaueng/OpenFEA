import type { DisplayModel } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import type { StepFaceRegistry } from "../stepFaces";
import { openDocument } from "./projectDocument";
import { watchStepModel } from "./stepModel";
import { logOf, runtimeFor, sampleProject, settled } from "./testSupport";
import { initialWorkspaceState } from "./workspaceState";
import { createDocumentActions } from "./documentActions";

const exactFaces: DisplayModel["faces"] = [
  { id: "step-face-0", label: "Face 1", color: "#fff", center: [0, 0.72, 0], normal: [0, 1, 0], stressValue: 0 },
  { id: "step-face-1", label: "Face 2", color: "#fff", center: [0, -0.72, 0], normal: [0, -1, 0], stressValue: 0 }
];
const registry: StepFaceRegistry = { faces: [], meshes: [], bounds: { min: [0, 0, 0], max: [1, 1, 1] }, normalization: { scale: 1, offset: [0, 0, 0] }, displayFaces: exactFaces };

/** A project saved while its STEP faces were still placeholders. */
async function legacyProject() {
  const { project, displayModel, study } = await sampleProject();
  const faces = exactFaces.map((face, index) => ({ ...face, id: `face-upload-${index ? "bottom" : "top"}` }));
  const selections = study.namedSelections.map((selection, index) => (index < 2 ? { ...selection, entityType: "face" as const, geometryRefs: [{ ...selection.geometryRefs[0]!, entityType: "face" as const, entityId: faces[index]!.id }] } : selection));
  const legacy = { ...study, namedSelections: selections.slice(0, 2), constraints: [{ ...study.constraints[0]!, selectionRef: selections[0]!.id }], loads: [{ ...study.loads[0]!, selectionRef: selections[1]!.id }] };
  return { project: { ...project, studies: [legacy] }, displayModel: { ...displayModel, faces, nativeCad: { format: "step", filename: "part.step", contentBase64: "U1RFUA==" } } as DisplayModel };
}

describe("watchStepModel", () => {
  test("placeholder faces of an earlier version become the exact ones, without an undo step", async () => {
    const { project, displayModel } = await legacyProject();
    const runtime = runtimeFor(initialWorkspaceState({ document: openDocument(project, displayModel) }));
    const stop = watchStepModel(runtime, async () => registry);
    await settled();
    const { document } = runtime.store.getState();
    expect(document.displayModel?.faces.map((face) => face.id)).toEqual(["step-face-0", "step-face-1"]);
    expect(document.project?.studies[0]?.namedSelections.map((selection) => selection.geometryRefs[0]?.entityId)).toEqual(["step-face-0", "step-face-1"]);
    expect(document.undo).toHaveLength(0);
    expect(logOf(runtime).filter((message) => message.startsWith("This project was saved before STEP faces were available."))).toHaveLength(1);
    stop();
  });

  test("a project edited while the faces were read is not overwritten", async () => {
    const { project, displayModel } = await legacyProject();
    const runtime = runtimeFor(initialWorkspaceState({ document: openDocument(project, displayModel) }));
    const answers: Array<(value: StepFaceRegistry) => void> = [];
    const stop = watchStepModel(runtime, () => new Promise((resolve) => answers.push(resolve)));
    createDocumentActions(runtime).renameProject("Edited");
    answers.splice(0).forEach((answer) => answer(registry));
    await settled();
    expect(runtime.store.getState().document.project?.name).toBe("Edited");
    answers.splice(0).forEach((answer) => answer(registry));
    await settled();
    expect(runtime.store.getState().document).toMatchObject({ project: { name: "Edited" }, displayModel: { faces: [{ id: "step-face-0" }, { id: "step-face-1" }] } });
    stop();
  });

  test("a file whose faces cannot be read leaves the project as it is", async () => {
    const { project, displayModel } = await legacyProject();
    const runtime = runtimeFor(initialWorkspaceState({ document: openDocument(project, displayModel) }));
    const stop = watchStepModel(runtime, async () => { throw new Error("No WebAssembly."); });
    await settled();
    expect(runtime.store.getState().document.project).toBe(project);
    stop();
  });
});
