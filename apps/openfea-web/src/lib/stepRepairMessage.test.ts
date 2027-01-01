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
  repair.mockResolvedValue({ stepContent: new TextEncoder().encode("closed"), inspection: SOLID, repair: { ...REPORT, ...(doubts ? { doubts } : {}) }, answeredBy: { name: "openfea" } });
  const { project } = await uploadModel(bracketDemoProject.id, new File(["open"], "open.step"), bracketDemoProject);
  const closed = await repairUploadedStepModel(project.id, project);
  expect(closed.message).toContain(message);
  const kept = closed.project.geometryFiles[0]?.metadata.stepGeometry as { status: string; repair: { doubts?: string[] } };
  expect(kept.status).toBe("repaired");
  expect(kept.repair.doubts).toEqual(doubts);
});
