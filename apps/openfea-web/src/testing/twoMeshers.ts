// The same study on a mesh by each of the two meshers, as the app meshes and
// solves it. The test that imports this replaces the mesh worker and calls
// `meshHere` in its place.
import type { SolverSurfaceMesh } from "@openfea/core";
import { geometrySourceForStudy } from "@openfea/core-adapter";
import { trySolveOpenFeaCoreStudy } from "@openfea/core-adapter/solve";
import * as intake from "@openfea/mesh-intake";
import type { ResultField, StructuralResultSummary, Study } from "@openfea/schema";
import type { Part, Vec3 } from "../freeMotion.testSupport";
import { generateWasmMeshForStudy } from "../lib/wasmMeshing";
import { stepFaceRegistryFromBase64 } from "../stepFaces";
import { runMeshOperation } from "../workers/meshOperations";
import type { MeshWorkerPayloads, MeshWorkerResults, MesherName } from "../workers/meshProtocol";
import { loadCadReaderFromDisk } from "./cadReader";
import { meshByGmsh } from "./meshByGmsh";

/** The study that Gmsh has to mesh, or null where ours has to. */
let forGmsh: Study | null = null;
let seconds = 0;

export async function meshHere(payload: MeshWorkerPayloads["meshStepFile"]): Promise<MeshWorkerResults["meshStepFile"]> {
  await loadCadReaderFromDisk();
  const start = performance.now();
  const result = forGmsh
    ? await meshByGmsh(payload, forGmsh, await stepFaceRegistryFromBase64(Buffer.from(payload.stepContent).toString("base64")))
    : await runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, loadCadReaderFromDisk);
  seconds = (performance.now() - start) / 1000;
  return result as MeshWorkerResults["meshStepFile"];
}

export type Meshed = { study: Study; seconds: number };

/** `by` says who has to make it. Ours refuses what it can not do, and that is an error here. */
export async function meshBy(by: MesherName, { displayModel }: Pick<Part, "displayModel">, study: Study): Promise<Meshed> {
  forGmsh = by === "gmsh" ? study : null;
  try {
    const result = await generateWasmMeshForStudy({ study, displayModel, geometry: geometrySourceForStudy(study, displayModel) });
    return { study: result!.study, seconds };
  } finally {
    forGmsh = null;
  }
}

/** A place on a flat face and the axis across it, in mm. */
export type Place = { at: Vec3; across: 0 | 1 | 2 };

export type Solved = {
  /** N. */
  reaction: number;
  /** Displacement in mm. */
  displacementAt: (place: Place) => Vec3;
  /** xx, yy, zz, xy, yz and xz in MPa. */
  stressAt: (place: Place) => number[];
};

export function solve({ displayModel }: Part, { study }: Meshed): Solved {
  const outcome = trySolveOpenFeaCoreStudy({ study, runId: "run", displayModel });
  if (!outcome.ok) throw new Error(outcome.reason);
  const { summary, fields, surfaceMesh } = outcome.result;
  const { nodes } = surfaceMesh as SolverSurfaceMesh;
  const stress = (fields as ResultField[]).find((field) => field.tensorValues?.length)!.tensorValues!;
  const moved = (fields as ResultField[]).find((field) => field.type === "displacement" && field.vectors?.length)!.vectors!;
  return {
    reaction: (summary as StructuralResultSummary).reactionForce,
    displacementAt: (place) => fitted(nodes, place, (node) => moved[node]!) as Vec3,
    stressAt: (place) => fitted(nodes, place, (node) => stress.slice(6 * node, 6 * node + 6))
  };
}

/** The values at a place, from a plane through those of the nearest nodes on its face, so that it does not matter where the nodes are. */
function fitted(nodes: readonly (readonly number[])[], { at, across }: Place, valuesAt: (node: number) => readonly number[]): number[] {
  const [u, v] = [0, 1, 2].filter((axis) => axis !== across) as [number, number];
  const near = nodes.flatMap((node, index) => {
    const [x, y, off] = [node[u]! * 1e3 - at[u]!, node[v]! * 1e3 - at[v]!, node[across]! * 1e3 - at[across]!];
    return Math.abs(off) < 1e-3 ? [{ index, x, y, away: Math.hypot(x, y) }] : [];
  }).sort((left, right) => left.away - right.away).slice(0, NODES_FOR_A_PLACE);
  if (near.length < NODES_FOR_A_PLACE) throw new Error(`Only ${near.length} nodes are on the face at ${at.join(", ")}.`);
  const mean = (of: (node: (typeof near)[number]) => number) => near.reduce((sum, node) => sum + of(node), 0) / near.length;
  const [mx, my] = [mean(({ x }) => x), mean(({ y }) => y)];
  const [xx, xy, yy] = [mean(({ x }) => (x - mx) ** 2), mean(({ x, y }) => (x - mx) * (y - my)), mean(({ y }) => (y - my) ** 2)];
  return valuesAt(near[0]!.index).map((_, component) => {
    const value = ({ index }: (typeof near)[number]) => valuesAt(index)[component]!;
    const middle = mean(value);
    const [xv, yv] = [mean((node) => (node.x - mx) * (value(node) - middle)), mean((node) => (node.y - my) * (value(node) - middle))];
    const determinant = xx * yy - xy * xy;
    return middle - mx * (xv * yy - yv * xy) / determinant - my * (yv * xx - xv * xy) / determinant;
  });
}

const NODES_FOR_A_PLACE = 12;
