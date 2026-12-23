import type { DisplayModel, NamedSelection } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { bearingProblem } from "./bearingFaces";
import { createLocalSampleProject, openLocalProjectPayload } from "./localProjectFactory";
import { BEAM_LOAD_AREA_NOTE, refreshSampleGeometry } from "./sampleGeometryMigration";

/** A beam project as it was saved before the payload's own footprint was recorded. */
async function savedBeam() {
  const { project, displayModel } = await createLocalSampleProject("plate", "static_stress", "2026-01-01T00:00:00.000Z");
  const withoutContact = (geometry: unknown) => {
    const copy = structuredClone(geometry) as NonNullable<DisplayModel["coreCloudGeometry"]>;
    delete (copy.descriptor as { surfaces: { loadSurface: { contactLength?: unknown } } }).surfaces.loadSurface.contactLength;
    return copy;
  };
  return {
    current: displayModel.coreCloudGeometry,
    displayModel: { ...displayModel, coreCloudGeometry: withoutContact(displayModel.coreCloudGeometry) },
    project: { ...project, geometryFiles: project.geometryFiles.map((file) => ({ ...file, metadata: { ...file.metadata, coreCloudGeometry: withoutContact(file.metadata.coreCloudGeometry) } })) }
  };
}

describe("a saved Beam Demo", () => {
  test("gets the payload's footprint, and says that its results no longer hold", async () => {
    const { project, displayModel, current } = await savedBeam();
    const refreshed = refreshSampleGeometry(project, displayModel);
    expect(refreshed.displayModel?.coreCloudGeometry).toEqual(current);
    expect(refreshed.project.geometryFiles[0]?.metadata.coreCloudGeometry).toEqual(current);
    expect(refreshed.correction?.note).toBe(BEAM_LOAD_AREA_NOTE);
    expect(refreshed.correction?.resultsOutdatedBy).toBeTruthy();
    // Its own setup stays.
    expect(refreshed.project.studies).toBe(project.studies);
  });

  test("shows the note when its file is opened", async () => {
    const { project, displayModel } = await savedBeam();
    expect(openLocalProjectPayload({ project, displayModel }).message).toContain(BEAM_LOAD_AREA_NOTE);
  });

  test("is left alone once it is current", async () => {
    const { project, displayModel } = await createLocalSampleProject("plate");
    expect(refreshSampleGeometry(project, displayModel)).toEqual({ project, displayModel, correction: null });
  });
});

test.each(["cantilever", "column"] as const)("a saved %s is left alone", async (sample) => {
  const { project, displayModel } = await createLocalSampleProject(sample);
  expect(refreshSampleGeometry(project, displayModel).correction).toBeNull();
});

test.each(["bracket", "plate", "cantilever", "column"] as const)("only the holes of the %s take a bearing load, also in a project saved before there was one", async (sample) => {
  const { project, displayModel } = await createLocalSampleProject(sample);
  const saved = { ...displayModel, faces: displayModel.faces.map(({ surfaceType: _type, ...face }) => face) };
  const { faces } = refreshSampleGeometry(project, saved).displayModel!;
  const taken = faces.filter((face) => bearingProblem([face], undefined) === null).map(({ label }) => label);
  expect(taken).toEqual(sample === "bracket" ? ["Upright through hole", "Base hole 1", "Base hole 2"] : []);
});

test("a sample saved with other faces gets the ones it is drawn with, and keeps its setup", async () => {
  const { project, displayModel } = await createLocalSampleProject("bracket");
  const saved = { ...displayModel, faces: displayModel.faces.slice(0, 11).map((face) => ({ ...face, label: `Saved ${face.label}`, normal: [0, 0, 1] as [number, number, number] })) };
  const savedFaces = new Set(saved.faces.map((face) => face.id));
  const savedName = (selection: NamedSelection) => (selection.entityType === "body" ? selection : { ...selection, name: `Saved ${selection.name}`, geometryRefs: selection.geometryRefs.map((ref) => ({ ...ref, label: `Saved ${ref.label}` })) });
  const own = { ...project.studies[0]!.namedSelections[3]!, id: "selection-named-own", name: "Mine" };
  const savedProject = { ...project, studies: project.studies.map((study) => ({ ...study, namedSelections: [...study.namedSelections.filter(({ entityType, geometryRefs }) => entityType === "body" || savedFaces.has(geometryRefs[0]!.entityId)).map(savedName), own] })) };
  const refreshed = refreshSampleGeometry(savedProject, saved);
  expect(refreshed.project.studies[0]).toMatchObject({ loads: project.studies[0]!.loads, constraints: project.studies[0]!.constraints });
  // A wrong saved normal would turn "Into face" into another direction.
  expect(refreshed.displayModel?.faces).toEqual(displayModel.faces);
  expect(refreshed).toMatchObject({ correction: null });
  // A support needs a selection to sit on, so each added face has one. The saved ones come first, under the current face names.
  const before = [...project.studies[0]!.namedSelections.filter(({ entityType, geometryRefs }) => entityType === "body" || savedFaces.has(geometryRefs[0]!.entityId)), own];
  const after = refreshed.project.studies[0]!.namedSelections;
  expect(after.slice(0, before.length)).toEqual(before);
  expect(after.slice(before.length).map(({ geometryRefs }) => geometryRefs[0]!.entityId)).toEqual(displayModel.faces.slice(11).map((face) => face.id));
  // An undo step knows no display model, and gets them too.
  expect(refreshSampleGeometry(savedProject).project).toEqual(refreshed.project);
  expect(refreshSampleGeometry(refreshed.project, refreshed.displayModel).project).toBe(refreshed.project);
});
