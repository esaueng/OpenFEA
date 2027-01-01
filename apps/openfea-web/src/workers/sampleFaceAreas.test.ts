// The load and support forms multiply a sample face's area to show a total
// force or an average pressure, and give a remote point in millimetres. The
// areas and the drawing scale are written from the dimensions, so this checks
// them against the faces the solver really loads.
import { describe, expect, it } from "vitest";
import type { DisplayFace, DisplayModel, Study } from "@openfea/schema";
import { buildOpenFeaCoreModelForStudy, displayDirectionToSolverFrame } from "@openfea/core-adapter";
import * as intake from "@openfea/mesh-intake";
import type { BracketGeometryDescriptor, CoreVolumeMeshArtifact } from "@openfea/mesh-intake";
import { bracketMeasure } from "@openfea/mesh-intake/bracketGeo";
import { planBracketMesh } from "../bracketMeshPlan";
import { BRACKET_FACE_IDS, BRACKET_STEP } from "../bracketSolid";
import { createLocalSampleProject } from "../localProjectFactory";
import type { SampleModelId } from "../lib/api";
import { remotePointFrame } from "../remotePointFrame";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { meshWithOwnMesher } from "./ownMesher";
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

describe("sample faces", () => {
  it.each(["plate", "cantilever", "column"] as const)("match the solver's faces on the %s sample", async (id) => {
    const { study, displayModel } = await sample(id);
    for (const face of displayModel.faces) {
      const loaded = loadedFace(study, displayModel, face);
      // The payload covers whole elements, so its edges are only as sharp as the mesh.
      if (face.label === "End payload mass") {
        expect(Math.abs(loaded.areaMm2 / face.area! - 1)).toBeLessThan(0.05);
        continue; // Its marker is on the payload.
      }
      expect(loaded.areaMm2 / face.area!, face.label).toBeCloseTo(1, 9);
      expectMarkerOnFace(loaded, displayModel, face);
    }
  });

  it("match the meshed faces on the bracket sample, each by its own name", { timeout: 60_000 }, async () => {
    const { study, displayModel } = await sample("bracket");
    const { usedSize, minSize } = planBracketMesh(study).sizing;
    const { artifact } = meshWithOwnMesher(intake, await loadCadReaderFromDisk(), {
      stepContent: new TextEncoder().encode(BRACKET_STEP).buffer,
      curvatureSegments: 48,
      ownMesher: { sizeMm: usedSize, minSizeMm: minSize / 2, maxNodes: 100_000, faceIds: BRACKET_FACE_IDS }
    }, () => {});
    expect(displayModel.faces.map(({ id }) => id).sort()).toEqual([...BRACKET_FACE_IDS].sort());
    expect(new Set(artifact.surfaceFacets.map(({ sourceFaceId }) => sourceFaceId))).toEqual(new Set(BRACKET_FACE_IDS));

    const meshed = studyWithWasmMeshSummary({ study, artifact });
    for (const face of displayModel.faces) {
      // Straight facets follow a bore: with 48 around it, its wall is 0.07% short.
      const loaded = loadedFace(meshed, displayModel, face);
      expect(Math.abs(loaded.areaMm2 / face.area! - 1), face.label).toBeLessThan(0.002);
      if (face.surfaceType !== "cylindrical") expectMarkerOnFace(loaded, displayModel, face);
      // The two holes of the base have the same wall, so only their place tells them apart.
      else remotePointFrame(displayModel)!.toMm(face.center).forEach((value, axis) => expect(Math.abs(loaded.centreMm[axis]! - value), face.label).toBeLessThan(0.05));
    }
    const { volume, surfaceArea } = bracketMeasure(displayModel.coreCloudGeometry!.descriptor as BracketGeometryDescriptor);
    expect(artifact.surfaceFacets.reduce((total, { area }) => total + area! * 1e6, 0) / surfaceArea).toBeCloseTo(1, 3);
    expect(enclosedMm3(artifact) / volume).toBeCloseTo(1, 3);
  });
});

/** The volume inside the facets, by the divergence theorem. */
function enclosedMm3({ surfaceFacets }: CoreVolumeMeshArtifact): number {
  return surfaceFacets.reduce((total, { area, center, normal }) => total + area! * center!.reduce((sum, value, axis) => sum + value * normal![axis]!, 0) / 3, 0) * 1e9;
}
