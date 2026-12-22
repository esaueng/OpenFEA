// The load and support forms multiply a sample face's area to show a total
// force or an average pressure, and give a remote point in millimetres. The
// areas and the drawing scale are written from the dimensions, so this checks
// them against the faces the solver really loads.
import { describe, expect, it } from "vitest";
import type { DisplayFace, DisplayModel, Study } from "@openfea/schema";
import { buildOpenFeaCoreModelForStudy, displayDirectionToSolverFrame } from "@openfea/core-adapter";
import { bracketGeoScript, bracketGeometrySourceMetadata, meshGeoScriptToMshV2, parseGmshMeshToCoreVolumeMesh, type BracketGeometryDescriptor } from "@openfea/mesh-intake";
import { createLocalSampleProject } from "../localProjectFactory";
import type { SampleModelId } from "../lib/api";
import { remotePointFrame } from "../remotePointFrame";
import { studyWithWasmMeshSummary } from "./stepProofScenario";

const NOW = "2026-07-06T00:00:00.000Z";

async function sample(id: SampleModelId): Promise<{ study: Study; displayModel: DisplayModel }> {
  const { project, displayModel } = await createLocalSampleProject(id, id === "column" ? "linear_buckling" : "static_stress", NOW);
  return { study: project.studies[0]!, displayModel };
}

type LoadedFace = { areaMm2: number; centreMm: number[] };

/** The solver facets a force on `face` reaches: their area and its centre. */
function loadedFace(study: Study, displayModel: DisplayModel, face: DisplayFace): LoadedFace {
  const selection = study.namedSelections.find(({ geometryRefs }) => geometryRefs[0]?.entityId === face.id)!;
  const load = { ...study.loads[0]!, type: "force" as const, selectionRef: selection.id, parameters: { value: 1, units: "N", direction: [1, 0, 0] } };
  const { model } = buildOpenFeaCoreModelForStudy({ ...study, loads: [load] } as Study, displayModel);
  const [applied] = model.loads;
  if (applied?.type !== "surfaceForce") throw new Error(`Expected a surface force, got ${applied?.type}.`);
  const facets = new Set(model.surfaceSets!.find(({ name }) => name === applied.surfaceSet)!.facets);
  const loaded = model.surfaceFacets!.filter(({ id }) => facets.has(id));
  const area = loaded.reduce((total, facet) => total + facet.area!, 0);
  return {
    areaMm2: area * 1e6,
    centreMm: [0, 1, 2].map((axis) => loaded.reduce((total, facet) => total + facet.area! * facet.center![axis]!, 0) / area * 1000)
  };
}

/** The face's marker, taken as a remote point, is on the plane of the facets the solver loads. */
function expectMarkerOnFace({ centreMm }: LoadedFace, displayModel: DisplayModel, face: DisplayFace) {
  const marker = remotePointFrame(displayModel)!.toMm(face.center);
  const normal = displayDirectionToSolverFrame(face.normal, displayModel);
  const gapMm = normal.reduce((total, component, axis) => total + component * (marker[axis]! - centreMm[axis]!), 0);
  expect(Math.abs(gapMm), `${face.label} is ${gapMm} mm off`).toBeLessThan(0.02);
}

/** Drawn at the payload block and inside the beam, not on the face they load. */
const MARKERS_OFF_THE_FACE = new Set(["End payload mass", "Beam body"]);

describe("sample faces", () => {
  it.each(["plate", "cantilever", "column"] as const)("match the solver's faces on the %s sample", async (id) => {
    const { study, displayModel } = await sample(id);
    for (const face of displayModel.faces) {
      const loaded = loadedFace(study, displayModel, face);
      // The payload covers whole elements, so its edges are only as sharp as the mesh.
      if (face.label === "End payload mass") expect(Math.abs(loaded.areaMm2 / face.area! - 1)).toBeLessThan(0.05);
      else expect(loaded.areaMm2 / face.area!, face.label).toBeCloseTo(1, 9);
      if (!MARKERS_OFF_THE_FACE.has(face.label)) expectMarkerOnFace(loaded, displayModel, face);
    }
  });

  it("match the meshed faces on the bracket sample", { timeout: 180_000 }, async () => {
    const { study, displayModel } = await sample("bracket");
    const { msh } = await meshGeoScriptToMshV2(bracketGeoScript(displayModel.coreCloudGeometry!.descriptor as BracketGeometryDescriptor), { elementOrder: 1 });
    const artifact = parseGmshMeshToCoreVolumeMesh(msh, { units: "mm", sourceSelectionRefs: bracketGeometrySourceMetadata() });
    const meshed = studyWithWasmMeshSummary({ study, artifact });
    for (const face of displayModel.faces) {
      // Straight facets follow a bore: its wall is up to 10% short, and the plane it cuts up to 1% off.
      const loaded = loadedFace(meshed, displayModel, face);
      const tolerance = face.surfaceType === "cylindrical" ? 0.1 : 0.01;
      expect(Math.abs(loaded.areaMm2 / face.area! - 1), face.label).toBeLessThan(tolerance);
      if (face.surfaceType !== "cylindrical") expectMarkerOnFace(loaded, displayModel, face);
    }
  });
});
