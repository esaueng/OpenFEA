import { afterEach, expect, test, vi } from "vitest";
import { bracketDemoProject } from "@openfea/samples";
import { repairUploadedStepModel, uploadModel } from "./api";

vi.mock("../stepFaces", () => ({ stepFaceRegistryFromBase64: async () => ({ displayFaces: [] }), stepRegistryDimensions: () => undefined }));
const { inspect, repair } = vi.hoisted(() => ({ inspect: vi.fn(), repair: vi.fn() }));
vi.mock("../workers/meshWorkerClient", () => ({ inspectStepFileInWorker: inspect, repairStepFileInWorker: repair }));
afterEach(() => vi.unstubAllGlobals());

const SOLID = { status: "solid", volumeCount: 1, surfaceCount: 6, orphanSurfaceCount: 0, openBoundaryCurveCount: 0, surfaceMeshValid: true, repairable: false };
const REPORT = { method: "heal_and_cap", profile: "explicit", toleranceMm: 0.0175, cappedSurfaceCount: 2 };

test.each([
  ["a guess", ["several-new-faces"], "The gaps are closed, with 2 new faces. Some of the shape is a guess, so look at the part. Material,"],
  ["certain", undefined, "The gaps are closed, with 2 new faces. Material,"]
])("keeps a repaired part that is %s, and says so", async (_, doubts, message) => {
  vi.stubGlobal("Worker", class {});
  inspect.mockResolvedValue({ inspection: { ...SOLID, status: "open_shell", volumeCount: 0, orphanSurfaceCount: 4, issue: "no_solid_volume" } });
  repair.mockResolvedValue({ stepContent: new TextEncoder().encode("closed"), inspection: SOLID, repair: { ...REPORT, ...(doubts ? { doubts } : {}) } });
  const { project } = await uploadModel(bracketDemoProject.id, new File(["open"], "open.step"), bracketDemoProject);
  const closed = await repairUploadedStepModel(project.id, project);
  expect(closed.message).toContain(message);
  const kept = closed.project.geometryFiles[0]?.metadata.stepGeometry as { status: string; repair: { doubts?: string[] } };
  expect(kept.status).toBe("repaired");
  expect(kept.repair.doubts).toEqual(doubts);
});

test("says that a part was inside out, and not that it had gaps", async () => {
  vi.stubGlobal("Worker", class {});
  const message = "The faces of this part point inwards, as if turned inside out. Close the gaps turns them round.";
  inspect.mockResolvedValue({ inspection: { ...SOLID, status: "invalid", repairable: true, issue: "inside_out", message } });
  repair.mockResolvedValue({ stepContent: new TextEncoder().encode("turned"), inspection: SOLID, repair: { ...REPORT, method: "heal", cappedSurfaceCount: 0, originalVolumeCount: 1, repairedVolumeCount: 1, doubts: ["turned-solids"] } });
  const uploaded = await uploadModel(bracketDemoProject.id, new File(["inwards"], "inwards.step"), bracketDemoProject);
  expect(uploaded.message).toContain(message);
  expect(uploaded.message).not.toContain("It has gaps");
  expect(uploaded.project.geometryFiles[0]?.metadata.stepGeometry).toMatchObject({ status: "repairable", message });
  const turned = await repairUploadedStepModel(uploaded.project.id, uploaded.project);
  expect(turned.message).toContain("The faces of the part are turned round, and point outwards now. Look at the part. Material,");
  expect(turned.project.geometryFiles[0]?.metadata.stepGeometry).toMatchObject({ status: "repaired", message: "This part was inside out, and its faces were turned round here. Look at the part and compare it with the real one before you rely on the results." });
});

test("opens a part of which only some faces point inwards, and offers no repair", async () => {
  vi.stubGlobal("Worker", class {});
  const message = "Some faces of this part point inwards and others outwards, so nobody knows on which side it is solid.";
  inspect.mockResolvedValue({ inspection: { ...SOLID, status: "invalid", issue: "mixed_sides", message } });
  const uploaded = await uploadModel(bracketDemoProject.id, new File(["mixed"], "mixed.step"), bracketDemoProject);
  expect(uploaded.message).toContain(message);
  expect(uploaded.project.geometryFiles[0]?.metadata.stepGeometry).toMatchObject({ status: "unrepairable", message });
});
