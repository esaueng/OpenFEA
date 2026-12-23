import type { DisplayModel, MeshConvergenceRecord, Project, RunVariantRef, Study } from "@openfea/schema";
import { solvedColumns, type LoadColumn } from "@openfea/study-core";
import { convergenceRecordForCase, solvedLoadCaseId } from "../meshConvergence";

export type StaticStudy = Extract<Study, { type: "static_stress" }>;

export interface MeshCheck {
  /** The load cases that can be solved on finer meshes. */
  cases: readonly LoadColumn[];
  /** Absent while no load case can be solved. */
  caseId?: string;
  record?: MeshConvergenceRecord;
  /** Whether the record is about the study as it is now. */
  current: boolean;
}

/** The check of one load case: the chosen one, or else the one the part shows, or the first. */
export function meshCheckOf({ project, study, displayModel, shown, chosenId }: {
  project: Project;
  study: StaticStudy;
  displayModel: DisplayModel;
  shown?: RunVariantRef;
  chosenId?: string;
}): MeshCheck {
  const cases = solvedColumns(study);
  const ids = [chosenId, solvedLoadCaseId(study, shown)];
  const caseId = (ids.map((id) => cases.find((item) => item.id === id)).find(Boolean) ?? cases[0])?.id;
  const found = caseId === undefined ? null : convergenceRecordForCase({ project, study, caseId, displayModel });
  return { cases, caseId, record: found?.record, current: found?.current ?? false };
}
