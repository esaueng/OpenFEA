// The bracket sample against its converged result (testdata/bracket-reference.json;
// docs/architecture/mesher.md has the table). BRACKET_LADDER=1 solves the
// meshes of that file again, up to a million unknowns, and prints them.
import { describe, expect, it } from "vitest";
import * as intake from "@openfea/mesh-intake";
import type { CoreVolumeMeshArtifact } from "@openfea/mesh-intake";
import { trySolveOpenFeaCoreStudy } from "@openfea/core-adapter/solve";
import type { MeshQuality, Study } from "@openfea/schema";
import { isStructuralResultSummary } from "@openfea/schema";
import { planBracketMesh } from "../bracketMeshPlan";
import { BRACKET_FACE_IDS, BRACKET_STEP } from "../bracketSolid";
import { createLocalSampleProject } from "../localProjectFactory";
import recorded from "../testdata/bracket-reference.json";
import { bracketMeshByGmsh } from "../testing/bracketByGmsh";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { meshWithOwnMesher } from "./ownMesher";
import { studyWithWasmMeshSummary } from "./stepProofScenario";

type MeshOf = { mesher: string; sizeMm: number; minSizeMm?: number; aroundHole: number };
type Point = readonly [number, number, number];

const { reference, meshes } = recorded;
// `displacementX` has a sign, as the reaction has: a load turned around changes nothing else.
const COMPARED = ["displacement", "displacementX", "stressAt40", "stressAt30"] as const;

const percentOff = (actual: number, expected: number) => Math.abs(actual / expected - 1) * 100;

async function meshOf({ mesher, sizeMm, minSizeMm = sizeMm / 5, aroundHole }: MeshOf): Promise<CoreVolumeMeshArtifact> {
  if (mesher === "gmsh") return bracketMeshByGmsh(sizeMm, aroundHole);
  return meshWithOwnMesher(intake, await loadCadReaderFromDisk(), {
    stepContent: new TextEncoder().encode(BRACKET_STEP).buffer,
    curvatureSegments: aroundHole,
    ownMesher: { sizeMm, minSizeMm, maxNodes: 333_333, faceIds: BRACKET_FACE_IDS }
  }, () => {}).artifact;
}

async function solve(mesh: MeshOf) {
  const { project, displayModel } = await createLocalSampleProject("bracket", "static_stress");
  const study: Study = studyWithWasmMeshSummary({ study: project.studies[0]!, artifact: await meshOf(mesh) });
  const outcome = trySolveOpenFeaCoreStudy({ study, runId: "run-bracket", displayModel });
  if (!outcome.ok) throw new Error(outcome.reason);
  const { summary, fields, surfaceMesh, diagnostics } = outcome.result;
  if (!isStructuralResultSummary(summary) || !surfaceMesh) throw new Error("Expected stresses and displacements.");
  const tensors = fields.find(({ tensorValues }) => tensorValues?.length)!.tensorValues!;
  const { model } = (study.meshSettings.summary!.artifacts as { actualCoreModel: { model: SolvedModel } }).actualCoreModel;
  const moved = fields.find(({ type, vectors }) => type === "displacement" && vectors?.length)!;
  const furthest = moved.vectors![moved.values.indexOf(Math.max(...moved.values))]!;
  const balance = (diagnostics as Array<{ reactionBalance?: { reaction: number[] } }>).find(({ reactionBalance }) => reactionBalance)!.reactionBalance!;
  const stressAt = (point: Point) => vonMises(tensorAt(point, model, (surfaceMesh as { nodeMap: number[] }).nodeMap, tensors));
  return {
    nodes: model.nodes.coordinates.length / 3,
    displacement: summary.maxDisplacement,
    displacementX: furthest[0]!,
    stressAt40: stressAt([0, 17, 40]),
    stressAt30: stressAt([0, 17, 30]),
    reactionX: balance.reaction[0]!,
    highestStress: summary.maxStress
  };
}

type SolvedModel = { nodes: { coordinates: number[] }; surfaceFacets: Array<{ nodes: number[]; normal?: number[] }> };

/** The stress at a point of the outer side of the upright, from the six nodes of the triangle it lies in. */
function tensorAt([, y, z]: Point, { nodes: { coordinates }, surfaceFacets }: SolvedModel, nodeMap: ArrayLike<number>, tensors: ArrayLike<number>): number[] {
  const at = new Map(Array.from(nodeMap, (node, index) => [node, index]));
  for (const { nodes } of surfaceFacets) {
    const [a, b, c] = nodes.slice(0, 3).map((node) => [0, 1, 2].map((axis) => 1000 * coordinates[3 * node + axis]!));
    if ([a, b, c].some((corner) => Math.abs(corner![0]!) > 1e-6)) continue;
    const twice = (p: number[], q: number[], r: number[]) => (q[1]! - p[1]!) * (r[2]! - p[2]!) - (q[2]! - p[2]!) * (r[1]! - p[1]!);
    const [l1, l2, l3] = [[b!, c!], [c!, a!], [a!, b!]].map(([q, r]) => twice([0, y, z], q!, r!) / twice(a!, b!, c!)) as [number, number, number];
    if (Math.min(l1, l2, l3) < -1e-9) continue;
    const weights = [l1 * (2 * l1 - 1), l2 * (2 * l2 - 1), l3 * (2 * l3 - 1), 4 * l1 * l2, 4 * l2 * l3, 4 * l3 * l1];
    return [0, 1, 2, 3, 4, 5].map((part) => weights.reduce((sum, weight, corner) => sum + weight * tensors[6 * at.get(nodes[corner]!)! + part]!, 0));
  }
  throw new Error(`No triangle of the outer side at y ${y}, z ${z}.`);
}

function vonMises([xx, yy, zz, a, b, c]: number[]): number {
  return Math.sqrt(((xx! - yy!) ** 2 + (yy! - zz!) ** 2 + (zz! - xx!) ** 2) / 2 + 3 * (a! ** 2 + b! ** 2 + c! ** 2));
}

describe("the converged result of the bracket sample", () => {
  const finest = (mesher: string) => meshes.filter((mesh) => mesh.mesher === mesher).slice(-3);

  it.each(["openfea", "gmsh"])("no longer moves with finer meshes by %s", (mesher) => {
    const [coarser, fine, finer] = finest(mesher) as [typeof meshes[number], typeof meshes[number], typeof meshes[number]];
    for (const value of COMPARED) {
      expect(percentOff(coarser[value], finer[value]), value).toBeLessThan(0.6);
      expect(percentOff(fine[value], finer[value]), value).toBeLessThan(0.2);
      expect(percentOff(finer[value], reference[value]), value).toBeLessThan(0.2);
    }
    // This one has no end, so it is not part of the reference.
    expect(finer.highestStress).toBeGreaterThan(1.5 * meshes.find((mesh) => mesh.mesher === mesher)!.highestStress);
  });

  it("is the same with both meshers", () => {
    for (const value of COMPARED) expect(percentOff(finest("openfea").at(-1)![value], finest("gmsh").at(-1)![value]), value).toBeLessThan(0.15);
  });
});

describe("the bracket sample", { timeout: 120_000 }, () => {
  const expectConverged = (result: Awaited<ReturnType<typeof solve>>) => {
    for (const value of COMPARED) expect(percentOff(result[value], reference[value]), `${value} ${result[value]}`).toBeLessThan(2);
    expect(percentOff(result.reactionX, reference.reactionX)).toBeLessThan(0.1);
  };

  it.each<MeshQuality>(["coarse", "medium", "fine", "ultra"])("comes within 2 percent of its converged result at the %s preset", async (preset) => {
    const { project } = await createLocalSampleProject("bracket", "static_stress");
    const { usedSize, minSize, curvatureSegments } = planBracketMesh({ ...project.studies[0]!, meshSettings: { preset, status: "not_started" } }).sizing;
    expectConverged(await solve({ mesher: "openfea", sizeMm: usedSize, minSizeMm: minSize, aroundHole: curvatureSegments }));
  });

  it("does so on a mesh by Gmsh too", async () => {
    expectConverged(await solve({ mesher: "gmsh", sizeMm: 5, aroundHole: 20 }));
  });

  it.runIf(process.env.BRACKET_LADDER).each(meshes)("solved again with $mesher at $sizeMm mm", { timeout: 1_200_000 }, async (mesh) => {
    const result = await solve(mesh);
    console.log(JSON.stringify({ ...mesh, ...result }));
    for (const value of COMPARED) expect(percentOff(result[value], mesh[value]), value).toBeLessThan(0.05);
  });
});
