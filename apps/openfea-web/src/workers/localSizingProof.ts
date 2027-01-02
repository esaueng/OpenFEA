// Plan 036 R2.2: a local size on a face, in a mesh of our own mesher. The bore
// wall of a STEP fixture gets a persisted size. The rule is resolved against
// the face registry, admitted by the estimate before meshing, and sent to the
// mesher. meshHarness.ts runs it in the real browser worker
// (?meshProof=localsizing), localSizingStep.test.ts in Node.
import type { CoreVolumeMeshArtifact, LocalSizingReport } from "@openfea/mesh-intake";
import { OWN_MESHER_ADDED_NODES_WITHIN } from "@openfea/mesh-intake/localSizing";
import { BROWSER_SOLVE_LIMITS } from "@openfea/solve-pipeline/limits";
import { meshLocalSizeForFace, planMeshLocalSizing } from "../meshLocalSizing";
import { stepAttributionForRegistry, type StepFaceRegistry } from "../stepFaces";
import type { MesherName, MeshWorkerPayloads } from "./meshProtocol";

export type LocalSizingProof = {
  ok: true;
  /** Who made the mesh with the size on the bore, and the one without it that it is compared with. */
  mesher: MesherName;
  uniformMesher: MesherName;
  boreFaceId: string;
  globalSizeMm: number;
  localSizeMm: number;
  uniformElementCount: number;
  localElementCount: number;
  uniformNodeCount: number;
  localNodeCount: number;
  localElementType: string;
  appliedCount: number;
  unmatchedCount: number;
  preflightStatus: string;
  estimatedElements: number;
  estimatedDofs: number;
  actualDofs: number;
  /** The nodes that the size on the bore adds, as a multiple of what the estimate says it adds. */
  addedNodesRatio: number;
  /** Mean edge of the elements on the bore, in mm. */
  boreEdgeMm: number;
  /** The same on the ends of the part, which the size on the bore does not reach, without it and with it. */
  farEdgeMm: { uniform: number; local: number };
  invertedElementCount: number;
};

export type LocalSizingProofResult = LocalSizingProof | { ok: false; error: string };

type Payload = Omit<MeshWorkerPayloads["meshStepFile"], "stepContent">;
type Meshed = { artifact: CoreVolumeMeshArtifact; mesher: MesherName; localSizing?: LocalSizingReport };

const GLOBAL_MM = 6;
const LOCAL_MM = 1.5;

export async function runLocalSizingProof(registry: StepFaceRegistry, mesh: (payload: Payload) => Promise<Meshed>): Promise<LocalSizingProofResult> {
  const bore = registry.faces.find((face) => face.cylinder?.interior);
  if (!bore) return { ok: false, error: "box-with-bore registry has no interior cylindrical face" };
  const rules = [meshLocalSizeForFace({ id: bore.faceId, label: "Bore wall" }, LOCAL_MM, registry, "local-size-proof")];
  const plan = planMeshLocalSizing({ rules, registry, globalSizeMm: GLOBAL_MM, elementOrder: 2, maxDofs: BROWSER_SOLVE_LIMITS.maxDofs });
  if (!plan) return { ok: false, error: "no local sizing plan" };
  const payload = (): Payload => ({
    elementOrder: 2,
    units: "mm",
    // Built anew for each mesh: a request to the worker takes its buffers away.
    attribution: stepAttributionForRegistry(registry),
    ownMesher: { sizeMm: GLOBAL_MM, minSizeMm: 0, maxNodes: Math.floor(BROWSER_SOLVE_LIMITS.maxDofs / 3) }
  });
  const uniform = await mesh(payload());
  const local = await mesh({ ...payload(), localSizing: plan.targets });
  const { estimate, preflight } = plan;
  const [uniformNodeCount, localNodeCount] = [uniform.artifact.metadata.nodeCount, local.artifact.metadata.nodeCount];
  const ends = registry.faces.filter(({ avgNormal }) => Math.abs(avgNormal[0]) > 0.99).map(({ faceId }) => faceId);
  return {
    ok: true,
    mesher: local.mesher,
    uniformMesher: uniform.mesher,
    boreFaceId: bore.faceId,
    globalSizeMm: GLOBAL_MM,
    localSizeMm: LOCAL_MM,
    uniformElementCount: uniform.artifact.metadata.elementCount,
    localElementCount: local.artifact.metadata.elementCount,
    uniformNodeCount,
    localNodeCount,
    localElementType: local.artifact.elements[0]?.type ?? "none",
    appliedCount: local.localSizing?.applied.length ?? 0,
    unmatchedCount: local.localSizing?.unmatched.length ?? 0,
    preflightStatus: preflight.status,
    estimatedElements: estimate.elements,
    estimatedDofs: preflight.estimatedDofs,
    actualDofs: localNodeCount * 3,
    addedNodesRatio: (localNodeCount - uniformNodeCount) / (estimate.tet10Nodes - estimate.uniformTet10Dofs / 3),
    boreEdgeMm: meanEdgeMm(local.artifact, [bore.faceId]),
    farEdgeMm: { uniform: meanEdgeMm(uniform.artifact, ends), local: meanEdgeMm(local.artifact, ends) },
    invertedElementCount: local.artifact.metadata.meshQuality.invertedElementCount
  };
}

/** Everything that is wrong with a result. Empty when it passes. */
export function localSizingProofFaults(result: LocalSizingProof): string[] {
  const { mesher, uniformMesher, appliedCount, unmatchedCount, preflightStatus, uniformElementCount, localElementCount, invertedElementCount, addedNodesRatio, boreEdgeMm, localSizeMm, farEdgeMm } = result;
  const faults: string[] = [];
  if (mesher !== "openfea") faults.push(`the mesh is by ${mesher}, not by our own mesher`);
  if (uniformMesher !== "openfea") faults.push(`the mesh without the finer face is by ${uniformMesher}, not by our own mesher`);
  if (appliedCount !== 1 || unmatchedCount !== 0) faults.push(`${appliedCount} sizes reached the mesh and ${unmatchedCount} did not`);
  if (preflightStatus !== "ok") faults.push(`the estimate says ${preflightStatus}`);
  if (!(localElementCount > 1.5 * uniformElementCount)) faults.push(`${localElementCount} elements with the finer face, ${uniformElementCount} without`);
  if (!(Math.abs(boreEdgeMm / localSizeMm - 1) < EDGE_WITHIN)) faults.push(`the elements on the bore are ${boreEdgeMm} mm large, not ${localSizeMm}`);
  if (!(Math.abs(farEdgeMm.local / farEdgeMm.uniform - 1) < EDGE_WITHIN)) faults.push(`the elements on the ends went from ${farEdgeMm.uniform} to ${farEdgeMm.local} mm`);
  if (invertedElementCount !== 0) faults.push(`${invertedElementCount} inverted elements`);
  if (!(addedNodesRatio > 1 / OWN_MESHER_ADDED_NODES_WITHIN && addedNodesRatio < OWN_MESHER_ADDED_NODES_WITHIN)) faults.push(`the size adds ${addedNodesRatio} times the nodes that the estimate says`);
  return faults;
}

/** How far the mean edge on a face may be from what it should be. */
const EDGE_WITHIN = 0.2;

function meanEdgeMm({ nodes: { coordinates }, surfaceFacets, metadata }: CoreVolumeMeshArtifact, faceIds: readonly string[]): number {
  const toMm = metadata.units === "m" ? 1000 : 1;
  const lengths = surfaceFacets.filter(({ sourceFaceId }) => sourceFaceId && faceIds.includes(sourceFaceId)).flatMap(({ nodes: [a, b, c] }) =>
    [[a!, b!], [b!, c!], [c!, a!]].map(([from, to]) => toMm * Math.hypot(...[0, 1, 2].map((axis) => coordinates[3 * from! + axis]! - coordinates[3 * to! + axis]!))));
  return lengths.reduce((sum, length) => sum + length, 0) / lengths.length;
}
