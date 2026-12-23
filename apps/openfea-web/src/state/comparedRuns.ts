import type { Project } from "@openfea/schema";
import { keptRuns, loadRunCopy, loadRunPicture } from "../lib/runCopyStore";
import { createRunCopy, packCasePicture, packSurface, resultDataOfPicture, type RunCopy } from "../runCopy";
import { copyKeyOf, runRecordsOf, strengthText, type JudgedFigures } from "../runHistory";
import { describeRunSetup } from "../runSetup";
import { comparedRun, comparedRunOfRecord, compareRuns, type ComparedRun, type RunJudging } from "./compare";
import { studyById } from "./projectDocument";
import type { ResultData, ResultSession } from "./resultSession";
import { setupFingerprint } from "./runInputs";
import { solvedSetup } from "./solvedSetup";
import type { WorkspaceState } from "./workspaceState";

export interface ReadRun {
  run: ComparedRun;
  /** The picture of one of its cases, or null where it is no longer kept. */
  pictureOf: (caseId: string) => Promise<ResultData | null>;
}

/**
 * Everything that is left of a run: the results the study shows, or else its light copy, or else the
 * figures in the history of the project. Null when there is none of them. `name` is for the sentences.
 */
export async function readRun({ document, results }: Pick<WorkspaceState, "document" | "results">, { studyId, runId }: { studyId: string; runId: string }, name: string): Promise<ReadRun | null> {
  const { project, displayModel } = document;
  const study = studyById(project, studyId);
  if (!project || !displayModel || !study) return null;
  const record = runRecordsOf(project, studyId).find((item) => item.runId === runId);
  const session = results[studyId]?.runId === runId ? results[studyId] : undefined;
  const key = record && copyKeyOf(record);
  const stored = key ? await loadRunCopy(key).catch(() => null) : null;
  const solved = session && solvedSetup(document, studyId, session);
  const copy = stored?.copy ?? (session && solved ? copyOfShown(session, { ...solved, runId }) : null);
  const pictureOf = async (caseId: string): Promise<ResultData | null> => {
    const shown = copy && session && pictureOfShown(session, caseId, copy);
    if (shown || !copy || !key || !stored?.picturedCases.includes(caseId)) return shown || null;
    const kept = await loadRunPicture(key, caseId).catch(() => null);
    return kept && resultDataOfPicture(copy, copy.cases.find(({ id }) => id === caseId)!, kept.surface, kept.picture);
  };
  if (!copy) return record ? { run: comparedRunOfRecord(name, study.type, record), pictureOf } : null;
  const current = { project, study, displayModel, setupFingerprint: setupFingerprint(project, study, displayModel) };
  // A run of the setup the study still has is judged as the study asks now, an earlier one as it asked then.
  const judging = copy.setupFingerprint === current.setupFingerprint ? current : judgingOf(copy, project);
  return { run: comparedRun({ runId, name, cases: copy.cases, judging, record, setup: record ?? describeRunSetup(solved ?? current) }), pictureOf };
}

export interface RunsOnRecord {
  /** What the answer to each run judges. A run of which that is not known any more is left out. */
  judged: Map<string, JudgedFigures>;
  /** The runs that still have a picture. */
  pictured: Set<string>;
}

/** What is left of the runs of a study beside their figures in the history. */
export async function runsOnRecord(state: Pick<WorkspaceState, "document" | "results">, studyId: string): Promise<RunsOnRecord> {
  const { document: { project }, results } = state;
  const records = project ? runRecordsOf(project, studyId) : [];
  const kept = await keptRuns().catch(() => null);
  const read = await Promise.all(records.map(async ({ runId, caseName }) => {
    const run = (await readRun(state, { studyId, runId }, ""))?.run;
    const shown = run?.cases.find(({ kind }) => kind === "envelope") ?? run?.cases.find(({ name }) => name === caseName) ?? run?.cases[0];
    return run?.answer && shown?.figures.some(({ id }) => id === "stress") ? { run, caseId: shown.id, figures: shown.figures } : null;
  }));
  return {
    judged: new Map(read.flatMap((side, index) => {
      if (!side) return [];
      const before = read[index - 1];
      const changes = before && Object.fromEntries(compareRuns(before, side, project!.unitSystem).quantities.map(({ id, change }) => [id, change]));
      return [[side.run.runId, { figures: side.figures, strength: strengthText(side.run.judging?.basis), ...(changes ? { changes } : {}) }] as const];
    })),
    pictured: new Set(records.filter((record) => results[studyId]?.runId === record.runId || kept?.get(copyKeyOf(record) ?? "")?.hasPicture).map(({ runId }) => runId))
  };
}

/** Checks with finer meshes are made after a run, and say themselves which setup they hold for. */
function judgingOf({ study, displayModel, setupFingerprint: fingerprint, project: solved }: RunCopy, { convergenceRecords, unitSystem }: Project): RunJudging {
  return { study, displayModel, setupFingerprint: fingerprint, project: { ...solved, convergenceRecords, unitSystem } };
}

/** For results that came with a file, or that an earlier version solved. */
function copyOfShown({ data }: ResultSession, solved: Parameters<typeof createRunCopy>[0]): RunCopy | null {
  if (!data) return null;
  const { variants, summary, solverMeshSummary } = data;
  const cases = variants.length ? variants.map(({ id, name, kind, caseId, combinationId, summary: ofCase }) => ({ id, name, kind, caseId, combinationId, summary: ofCase })) : [{ id: "", name: "", summary }];
  return createRunCopy(solved, cases, solverMeshSummary ?? undefined);
}

function pictureOfShown({ data }: ResultSession, caseId: string, copy: RunCopy): ResultData | null {
  const solved = data?.variants.find(({ id }) => id === caseId) ?? (caseId === "" ? data : undefined);
  const summary = copy.cases.find(({ id }) => id === caseId);
  const picture = data?.surfaceMesh && solved && packCasePicture(solved, data.surfaceMesh);
  // On the surface that is on screen already, so that the view keeps it.
  return picture && summary ? { ...resultDataOfPicture(copy, summary, packSurface(data.surfaceMesh!), picture), surfaceMesh: data.surfaceMesh } : null;
}
