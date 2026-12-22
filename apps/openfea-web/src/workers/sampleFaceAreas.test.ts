// The load and support forms multiply a sample face's area to show a total
// force or an average pressure. The areas are written from the dimensions, so
// this checks them against the faces the solver really loads.
import { describe, expect, it } from "vitest";
import type { DisplayFace, DisplayModel, Study } from "@openfea/schema";
import { buildOpenFeaCoreModelForStudy } from "@openfea/core-adapter";
import { bracketGeoScript, bracketGeometrySourceMetadata, meshGeoScriptToMshV2, parseGmshMeshToCoreVolumeMesh, type BracketGeometryDescriptor } from "@openfea/mesh-intake";
import { createLocalSampleProject } from "../localProjectFactory";
import { studyWithWasmMeshSummary } from "./stepProofScenario";

const NOW = "2026-07-06T00:00:00.000Z";

async function sample(id: "bracket" | "plate" | "cantilever"): Promise<{ study: Study; displayModel: DisplayModel }> {
  const { project, displayModel } = await createLocalSampleProject(id, "static_stress", NOW);
  return { study: project.studies[0]!, displayModel };
}

/** The area of the solver facets a force on `face` reaches. */
function loadedAreaMm2(study: Study, displayModel: DisplayModel, face: DisplayFace): number {
  const selection = study.namedSelections.find(({ geometryRefs }) => geometryRefs[0]?.entityId === face.id)!;
  const load = { ...study.loads[0]!, type: "force" as const, selectionRef: selection.id, parameters: { value: 1, units: "N", direction: [1, 0, 0] } };
  const { model } = buildOpenFeaCoreModelForStudy({ ...study, loads: [load] } as Study, displayModel);
  const [applied] = model.loads;
  if (applied?.type !== "surfaceForce") throw new Error(`Expected a surface force, got ${applied?.type}.`);
  const facets = new Set(model.surfaceSets!.find(({ name }) => name === applied.surfaceSet)!.facets);
  return model.surfaceFacets!.filter(({ id }) => facets.has(id)).reduce((total, facet) => total + facet.area! * 1e6, 0);
}

describe("sample face areas", () => {
  it.each(["plate", "cantilever"] as const)("match the solver's faces on the %s sample", async (id) => {
    const { study, displayModel } = await sample(id);
    for (const face of displayModel.faces) expect(loadedAreaMm2(study, displayModel, face) / face.area!, face.label).toBeCloseTo(1, 9);
  });

  it("match the meshed faces on the bracket sample", { timeout: 180_000 }, async () => {
    const { study, displayModel } = await sample("bracket");
    const { msh } = await meshGeoScriptToMshV2(bracketGeoScript(displayModel.coreCloudGeometry!.descriptor as BracketGeometryDescriptor), { elementOrder: 1 });
    const artifact = parseGmshMeshToCoreVolumeMesh(msh, { units: "mm", sourceSelectionRefs: bracketGeometrySourceMetadata() });
    const meshed = studyWithWasmMeshSummary({ study, artifact });
    for (const face of displayModel.faces) {
      // Straight facets follow a bore: its wall is up to 10% short, and the plane it cuts up to 1% off.
      const tolerance = face.surfaceType === "cylindrical" ? 0.1 : 0.01;
      expect(Math.abs(loadedAreaMm2(meshed, displayModel, face) / face.area! - 1), face.label).toBeLessThan(tolerance);
    }
  });
});
