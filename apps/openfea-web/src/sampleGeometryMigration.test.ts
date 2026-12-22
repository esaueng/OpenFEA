import type { DisplayModel } from "@openfea/schema";
import { describe, expect, test } from "vitest";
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

test("a sample saved with only some of its faces gets the others, and keeps its own", async () => {
  const { project, displayModel } = await createLocalSampleProject("bracket");
  const saved = { ...displayModel, faces: displayModel.faces.slice(0, 11).map((face) => ({ ...face, label: `Saved ${face.label}` })) };
  const refreshed = refreshSampleGeometry(project, saved);
  expect(refreshed.displayModel?.faces.slice(0, 11)).toEqual(saved.faces);
  expect(refreshed.displayModel?.faces.slice(11)).toEqual(displayModel.faces.slice(11));
  expect(refreshed).toMatchObject({ correction: null });
  expect(refreshed.project).toBe(project);
});
