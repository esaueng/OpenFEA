import type { RunHistoryRecord } from "@openfea/schema";
import { MINIMUM_REFINEMENT_RATIO } from "../meshConvergenceAnalysis";
import { LIMITS } from "../resultQuality";

/** What a run keeps of the mesh it was solved on. */
export type SolvedMesh = Pick<NonNullable<RunHistoryRecord["mesh"]>, "elements" | "elementType" | "flaggedElements">;

const refinement = (one: SolvedMesh, other: SolvedMesh) => Math.cbrt(Math.max(one.elements / other.elements, other.elements / one.elements));

export function isPoorlyShaped({ elements, flaggedElements = 0 }: SolvedMesh): boolean {
  return flaggedElements / elements > LIMITS.flaggedElementShare[1];
}

const isWellShaped = (mesh: SolvedMesh) => mesh.flaggedElements !== undefined && !isPoorlyShaped(mesh);

/**
 * The finest other mesh the same setup was solved on: clearly finer or coarser,
 * with the same elements, and well shaped, as this one has to be too. `refused`
 * says which of the two is too poorly shaped to show anything. A record of an
 * earlier version names no setup, and one from a file is only the file's claim.
 */
export function secondMesh(mesh: SolvedMesh | undefined, setupFingerprint: string | undefined, records: readonly RunHistoryRecord[]): { record?: RunHistoryRecord; refused?: "this" | "other" } {
  if (!mesh || setupFingerprint === undefined) return {};
  const others = records
    .flatMap((record) => (record.mesh && record.setupFingerprint === setupFingerprint && !record.importedFromFile && record.loadFraction === undefined ? [{ record, mesh: record.mesh }] : []))
    .filter((other) => other.mesh.elementType === mesh.elementType && refinement(other.mesh, mesh) >= MINIMUM_REFINEMENT_RATIO)
    .sort((left, right) => right.mesh.elements - left.mesh.elements);
  const found = isWellShaped(mesh) ? others.find((other) => isWellShaped(other.mesh)) : undefined;
  if (found) return { record: found.record };
  if (others.length && isPoorlyShaped(mesh)) return { refused: "this" };
  return others.some((other) => isPoorlyShaped(other.mesh)) ? { refused: "other" } : {};
}

/**
 * How far the true value can lie from the one of this mesh, by what another mesh
 * gives: the error of the finer mesh is change / (size ratio^order - 1), and the
 * coarser one is off by the change as well. The order is 1 for stress and strain
 * and 2 for the rest.
 */
export function meshRoom(at: { value: number; mesh: SolvedMesh }, other: { value: number; mesh: SolvedMesh }, order: 1 | 2): number {
  const change = Math.abs(at.value - other.value);
  const errorOfFiner = change / (refinement(at.mesh, other.mesh) ** order - 1);
  return other.mesh.elements > at.mesh.elements ? change + errorOfFiner : errorOfFiner;
}
