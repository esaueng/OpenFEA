// Every preset on a small and a large STEP part, through the size the app
// plans from the display tessellation and the real mesher.
import { describe, expect, it, vi } from "vitest";
import { meshNodeBudget, parseGmshMeshToCoreVolumeMesh } from "@openfea/mesh-intake";
import { meshStepToMshV2 } from "@openfea/mesh-intake/gmsh";
import { StudySchema, type DisplayModel, type MeshQuality, type Study } from "@openfea/schema";
import { generateBoltedBracketStep } from "../../../../libs/openfea-mesh-intake/src/stepFixtures";
import { meshPlanForStudy } from "../meshPlan";
import { readStepFileForDisplay } from "../stepDisplayTessellation";
import { stepFaceRegistryFromBase64 } from "../stepFaces";
import { planStepMesh } from "../stepMeshPlan";
import { loadCadReaderFromDisk } from "../testing/cadReader";

vi.stubGlobal("Worker", class {});
vi.mock("./stepDisplayWorkerClient", () => ({
  readStepFileInDisplayWorker: async (content: Uint8Array) => {
    const { default: occtimportjs } = await import("occt-import-js");
    return readStepFileForDisplay(await occtimportjs(), content);
  }
}));

const PRESETS: MeshQuality[] = ["coarse", "medium", "fine", "ultra"];

function studyWith(meshSettings: Partial<Study["meshSettings"]>): Study {
  return StudySchema.parse({
    id: "study-1",
    projectId: "project-1",
    name: "Static",
    type: "static_stress",
    geometryScope: [],
    materialAssignments: [],
    namedSelections: [],
    contacts: [],
    constraints: [],
    loads: [],
    meshSettings: { preset: "medium", status: "not_started", ...meshSettings },
    solverSettings: {},
    validation: [],
    runs: []
  });
}

async function meshAtPresets(lengthMm: number) {
  const step = await generateBoltedBracketStep(lengthMm);
  const registry = await stepFaceRegistryFromBase64(Buffer.from(step, "utf8").toString("base64"));
  const meshes = [];
  for (const preset of PRESETS) {
    const { sizing, part } = planStepMesh(studyWith({ preset }), registry);
    expect(part.thinnestSection).toBeCloseTo(lengthMm / 10, 2);
    const meshed = await meshStepToMshV2(step, { elementOrder: 2, meshSizeMm: sizing.size, curvatureSegments: sizing.curvatureSegments, solver: "multigrid" });
    const { metadata, elements, nodes } = parseGmshMeshToCoreVolumeMesh(meshed.msh, { units: "mm" });
    // Corner nodes on the rim of one bolt hole, in metres.
    const radius = lengthMm * 0.05e-3;
    const corners = new Set(elements.flatMap((element) => element.connectivity.slice(0, 4)));
    const rim = [...corners].filter((node) => {
      const [x, y, z] = [0, 1, 2].map((axis) => nodes.coordinates[node * 3 + axis]!) as [number, number, number];
      return Math.abs(z) < 1e-9 && Math.abs(Math.hypot(x - lengthMm * 0.75e-3, y - lengthMm * 0.15e-3) - radius) < 1e-3 * radius;
    }).length;
    meshes.push({ preset, part, sizing, meshed, elementType: elements[0]!.type, nodeCount: metadata.nodeCount, rim });
  }
  return meshes;
}

describe("mesh presets on a bracket", { timeout: 600_000 }, () => {
  it("give a 10 mm and a 500 mm part the same graded, solvable meshes", async () => {
    const small = await meshAtPresets(10);
    const large = await meshAtPresets(500);
    for (const meshes of [small, large]) {
      meshes.forEach(({ part, sizing, meshed, elementType, nodeCount, rim }, index) => {
        expect(elementType).toBe("Tet10");
        expect(nodeCount).toBeLessThanOrEqual(meshNodeBudget(part, "multigrid"));
        // The size came out as planned: no rescue and no coarsening.
        expect(meshed.budgetCoarsening).toBeUndefined();
        expect(meshed.qualityRefinement).toBeUndefined();
        expect(rim).toBeGreaterThanOrEqual(sizing.curvatureSegments);
        expect(sizing.estimate.tet10Nodes / nodeCount).toBeGreaterThan(0.6);
        expect(sizing.estimate.tet10Nodes / nodeCount).toBeLessThan(1.3);
        if (index > 0) expect(nodeCount).toBeGreaterThan(1.5 * meshes[index - 1]!.nodeCount);
      });
    }
    // Enough for a first look at coarse, and two elements through every wall at ultra.
    expect(small[0]!.nodeCount).toBeGreaterThan(1_500);
    expect(small[3]!.nodeCount).toBeGreaterThan(25_000);
    small.forEach(({ sizing, nodeCount }, index) => {
      expect(large[index]!.sizing.size / sizing.size).toBeCloseTo(50, 0);
      expect(Math.abs(large[index]!.nodeCount / nodeCount - 1)).toBeLessThan(0.05);
    });
  });

  it("give way to a typed element size", async () => {
    const step = await generateBoltedBracketStep(100);
    const contentBase64 = Buffer.from(step, "utf8").toString("base64");
    const registry = await stepFaceRegistryFromBase64(contentBase64);
    const displayModel: DisplayModel = { id: "display-uploaded", name: "part.step", bodyCount: 1, faces: [], nativeCad: { format: "step", filename: "part.step", contentBase64 } };
    const at = (targetSizeMm: number) => {
      const study = studyWith({ targetSizeMm });
      const stepPlan = planStepMesh(study, registry);
      return { part: stepPlan.part, sizing: stepPlan.sizing, plan: meshPlanForStudy(study, displayModel, stepPlan)! };
    };
    const { part, sizing, plan } = at(5);
    expect(sizing).toMatchObject({ size: 5, basis: "requested" });
    const meshed = await meshStepToMshV2(step, { elementOrder: 2, meshSizeMm: sizing.size, curvatureSegments: sizing.curvatureSegments, solver: "multigrid" });
    const { nodeCount } = parseGmshMeshToCoreVolumeMesh(meshed.msh, { units: "mm" }).metadata;
    // The number the Mesh panel shows before meshing, here for a mesh by our own mesher.
    const own = (await loadCadReaderFromDisk()).meshStep(new TextEncoder().encode(step), { size: 5, elementsPerCircle: sizing.curvatureSegments });
    expect(plan.nodes / (own.coordinates.length / 3)).toBeGreaterThan(0.8);
    expect(plan.nodes / (own.coordinates.length / 3)).toBeLessThan(1.25);
    expect(plan).toMatchObject({ sizeMm: 5, exact: false });
    expect(plan.coarser).toBeUndefined();
    expect(plan.nodes / nodeCount).toBeGreaterThan(0.6);
    expect(plan.nodes / nodeCount).toBeLessThan(1.3);
    expect(at(0.5).plan.coarser).toMatchObject({ maxNodes: meshNodeBudget(part, "multigrid") });
    expect(at(0.5).plan.coarser!.sizeMm).toBeGreaterThan(0.5);
  });
});
