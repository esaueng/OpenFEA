import type { RunHistoryRecord } from "@openfea/schema";
import { MINIMUM_REFINEMENT_RATIO } from "../meshConvergenceAnalysis";
import { LIMITS } from "../resultQuality";

/** What a run keeps of the mesh it was solved on. */
type SolvedMesh = Pick<NonNullable<RunHistoryRecord["mesh"]>, "elements" | "elementType" | "flaggedElements">;

const refinement = (one: SolvedMesh, other: SolvedMesh) => Math.cbrt(Math.max(one.elements / other.elements, other.elements / one.elements));

function isPoorlyShaped({ elements, flaggedElements = 0 }: SolvedMesh): boolean {
  return flaggedElements / elements > LIMITS.flaggedElementShare[1];
}

const isWellShaped = (mesh: SolvedMesh) => mesh.flaggedElements !== undefined && !isPoorlyShaped(mesh);

/**
 * The finest other mesh the same setup was solved on: clearly finer or coarser,
 * with the same elements, and well shaped, as this one has to be too. `refused`
 * says why there is none: one of the two is too poorly shaped to show anything,
 * `fromFile` is only the claim of a project file, or all are nearly as fine as this one. A record of an earlier version
 * names no setup.
 */
export function secondMesh(mesh: SolvedMesh | undefined, setupFingerprint: string | undefined, records: readonly RunHistoryRecord[]): { record?: RunHistoryRecord; refused?: "this" | "other" | "file" | "alike"; fromFile?: RunHistoryRecord } {
  if (!mesh || setupFingerprint === undefined) return {};
  const onRecord = records
    .flatMap((record) => (record.mesh && record.setupFingerprint === setupFingerprint && record.loadFraction === undefined ? [{ record, mesh: record.mesh }] : []))
    .filter((other) => other.mesh.elementType === mesh.elementType);
  const solved = onRecord
    .filter((other) => refinement(other.mesh, mesh) >= MINIMUM_REFINEMENT_RATIO)
    .sort((left, right) => right.mesh.elements - left.mesh.elements);
  const others = solved.filter(({ record }) => !record.importedFromFile);
  const found = isWellShaped(mesh) ? others.find((other) => isWellShaped(other.mesh)) : undefined;
  if (found) return { record: found.record };
  if (solved.length && isPoorlyShaped(mesh)) return { refused: "this" };
  if (others.some((other) => isPoorlyShaped(other.mesh))) return { refused: "other" };
  const fromFile = solved.find(({ record }) => record.importedFromFile)?.record;
  if (fromFile) return { refused: "file", fromFile };
  return onRecord.some((other) => other.mesh.elements !== mesh.elements) ? { refused: "alike" } : {};
}

/**
 * How far the true value can lie from the one of this mesh, by what another mesh
 * gives: the error of the finer mesh is change / (size ratio^order - 1), and the
 * coarser one is off by the change as well. The order is taken as 1. Away from
 * held edges and corners values settle faster, but in solved parts those edges
 * brought it down to 1 to 1.5, and with 2 the error was up to twice the room.
 */
export function meshRoom(at: { value: number; mesh: SolvedMesh }, other: { value: number; mesh: SolvedMesh }): number {
  const change = Math.abs(at.value - other.value);
  const errorOfFiner = change / (refinement(at.mesh, other.mesh) - 1);
  return other.mesh.elements > at.mesh.elements ? change + errorOfFiner : errorOfFiner;
}
