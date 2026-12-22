import type { Study } from "@openfea/schema";

/**
 * What replacing the geometry throws away (2026-09 review D5).
 *
 * `attachUploadedModelToProject` resets material assignments, supports, loads,
 * the mesh and the run history, and `openProjectResponse` clears undo. Before
 * this list existed a click on "Add to project" or "Replace model" discarded
 * all of it with no confirmation.
 */
export function geometryReplacementLosses(studies: readonly Study[], studiesWithResults: number): string[] {
  const losses: string[] = [];
  const add = (count: number, singular: string, plural = `${singular}s`) => {
    if (count) losses.push(`${count} ${count === 1 ? singular : plural}`);
  };
  const total = (count: (study: Study) => number, included: (study: Study) => boolean = () => true) => studies.filter(included).reduce((sum, study) => sum + count(study), 0);
  const isThermal = (study: Study) => study.type === "steady_state_thermal";
  add(total((study) => study.materialAssignments.length), "material assignment");
  add(total((study) => study.contacts.length), "connection");
  add(total((study) => study.constraints.length, (study) => !isThermal(study)), "support");
  add(total((study) => study.constraints.length, isThermal), "temperature boundary", "temperature boundaries");
  add(total((study) => study.loads.length), "load");
  const meshes = studies.filter((study) => study.meshSettings.status === "complete").length;
  if (meshes) losses.push(meshes === 1 ? "the generated mesh" : `${meshes} generated meshes`);
  if (studiesWithResults) losses.push(studies.length === 1 ? "the current results" : `the results of ${studiesWithResults} ${studiesWithResults === 1 ? "study" : "studies"}`);
  return losses;
}

export function formatGeometryReplacementLosses(losses: readonly string[]): string {
  if (losses.length === 0) return "";
  if (losses.length === 1) return losses[0]!;
  return `${losses.slice(0, -1).join(", ")} and ${losses[losses.length - 1]}`;
}
