import type { Project } from "@openfea/schema";
import { loadRunCopy, loadRunPicture } from "../lib/runCopyStore";
import { createRunCopy, packCasePicture, packSurface, resultDataOfPicture, type RunCopy } from "../runCopy";
import { runRecordsOf, type JudgedFigures } from "../runHistory";
import { describeRunSetup } from "../runSetup";
import { comparedRun, comparedRunOfRecord, type ComparedRun, type RunJudging } from "./compare";
import { studyById } from "./projectDocument";
import type { ResultData, ResultSession } from "./resultSession";
import { setupFingerprint } from "./runInputs";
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
  // A file can name any run, so a copy that is stored here is not taken for the one of the file.
  const stored = record && !record.importedFromFile ? await loadRunCopy(runId).catch(() => null) : null;
  const copy = stored?.copy ?? copyOfShown(session, runId, { project, study, displayModel });
  const pictureOf = async (caseId: string): Promise<ResultData | null> => {
    const shown = copy && session && pictureOfShown(session, caseId, copy);
    if (shown || !copy || !stored?.picturedCases.includes(caseId)) return shown || null;
    const kept = await loadRunPicture(runId, caseId).catch(() => null);
    return kept && resultDataOfPicture(copy, copy.cases.find(({ id }) => id === caseId)!, kept.surface, kept.picture);
  };
  if (!copy) return record ? { run: comparedRunOfRecord(name, study.type, record), pictureOf } : null;
  const current = { project, study, displayModel, setupFingerprint: setupFingerprint(project, study, displayModel) };
  // A run of the setup the study still has is judged as the study asks now, an earlier one as it asked then.
  const judging = copy.setupFingerprint === current.setupFingerprint ? current : judgingOf(copy, project);
  return { run: comparedRun({ runId, name, cases: copy.cases, judging, record, setup: record ?? describeRunSetup(current) }), pictureOf };
}

/** What each run of a study is judged by. A run of which that is not known any more is left out. */
export async function judgedFiguresOf(state: Pick<WorkspaceState, "document" | "results">, studyId: string): Promise<Map<string, JudgedFigures>> {
  const { project } = state.document;
  const read = await Promise.all((project ? runRecordsOf(project, studyId) : []).map(async ({ runId, caseName }) => ({ caseName, run: (await readRun(state, { studyId, runId }, ""))?.run })));
  return new Map(read.flatMap(({ caseName, run }) => {
    const figures = (run?.cases.find(({ kind }) => kind === "envelope") ?? run?.cases.find(({ name }) => name === caseName) ?? run?.cases[0])?.figures;
    if (!run?.answer || !figures?.some(({ id }) => id === "stress")) return [];
    const rule = JSON.stringify([run.answer.openPoints.map(({ id, leftOutWithin }) => [id, leftOutWithin?.mm]), run.judging?.basis.shortLabel]);
    return [[run.runId, { figures, rule }] as const];
  }));
}

/** Checks with finer meshes are made after a run, and say themselves which setup they hold for. */
function judgingOf({ study, displayModel, setupFingerprint: fingerprint, project: solved }: RunCopy, { convergenceRecords, unitSystem }: Project): RunJudging {
  return { study, displayModel, setupFingerprint: fingerprint, project: { ...solved, convergenceRecords, unitSystem } };
}

/** For results that came with a file, or that an earlier version solved. What an edited study was solved with is not known. */
function copyOfShown(session: ResultSession | undefined, runId: string, inputs: Omit<Parameters<typeof createRunCopy>[0], "runId">): RunCopy | null {
  if (!session?.data || session.outdatedBy) return null;
  const { variants, summary, solverMeshSummary } = session.data;
  const cases = variants.length ? variants.map(({ id, name, kind, caseId, combinationId, summary: ofCase }) => ({ id, name, kind, caseId, combinationId, summary: ofCase })) : [{ id: "", name: "", summary }];
  return createRunCopy({ ...inputs, runId }, cases, solverMeshSummary ?? undefined);
}

function pictureOfShown({ data }: ResultSession, caseId: string, copy: RunCopy): ResultData | null {
  const solved = data?.variants.find(({ id }) => id === caseId) ?? (caseId === "" ? data : undefined);
  const summary = copy.cases.find(({ id }) => id === caseId);
  const picture = data?.surfaceMesh && solved && packCasePicture(solved, data.surfaceMesh);
  // On the surface that is on screen already, so that the view keeps it.
  return picture && summary ? { ...resultDataOfPicture(copy, summary, packSurface(data.surfaceMesh!), picture), surfaceMesh: data.surfaceMesh } : null;
}
