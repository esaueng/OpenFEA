import { isModeShapeResultSummary } from "@openfea/schema";
import type { ResultField, ResultSummary, ResultVolumeMesh, ResultVolumeState, RunVariantRef, RunVariantResult, Study } from "@openfea/schema";
import { columnOfResult, loadColumns } from "@openfea/study-core";
import type { LocalResultBundle, SolverSurfaceMesh } from "../projectFile";
import { solverMeshSummaryFromResults, withDerivedSurfaceSafetyFactorFields, type SolverMeshSummary } from "../resultFields";

export interface ResultData {
  summary: ResultSummary;
  fields: ResultField[];
  variants: RunVariantResult[];
  variantRefs: RunVariantRef[];
  activeVariantId: string;
  surfaceMesh?: SolverSurfaceMesh;
  /** Values inside the part for the shown variant, when the run kept them. */
  volumeMesh?: ResultVolumeMesh;
  volumeStates?: ResultVolumeState[];
  solverMeshSummary: SolverMeshSummary | null;
}

/** What stays known about a study's last run while its fields are not in memory. */
export interface ResultSessionRef {
  runId: string;
  /** The key the results are stored under, when it is not the run id: results that came with a file, not from a run in this browser. */
  storedAs?: string;
  activeVariantId?: string;
  /** Measured solve time in milliseconds. */
  elapsedMs: number | null;
  /** The study state the run solved (`runInputsSignature`); null when it is unknown. */
  inputsSignature: string | null;
  /** The first unanswered edit since the run, or null while the results are current. */
  outdatedBy: string | null;
}

const FILE_RESULTS_PREFIX = "file-";

export function newFileResultsKey(): string {
  return `${FILE_RESULTS_PREFIX}${crypto.randomUUID()}`;
}

/** Whether the results came with a project file, so no run in this browser has shown that they belong to the study. */
export function resultsCameWithFile({ storedAs }: Pick<ResultSessionRef, "storedAs">): boolean {
  return storedAs?.startsWith(FILE_RESULTS_PREFIX) ?? false;
}

export interface ResultSession extends ResultSessionRef {
  /** The study state the current-or-outdated answer was last worked out for. */
  comparedSignature: string;
  /** This browser could not store the finished run: only this page has its fields. */
  unstored: boolean;
  /** Null until the stored fields are read back. */
  data: ResultData | null;
  /** Why they could not be. */
  readError?: string;
}

export type ResultSessions = Readonly<Record<string, ResultSession>>;

export const EDITED_DURING_RUN_REASON = "The study changed while the simulation was running.";

export type ResultSessionAction =
  /** A run finished. `currentSignature` is the study as it is now, which may differ from what was solved. */
  | { type: "completed"; studyId: string; runId: string; bundle: LocalResultBundle; inputsSignature: string; currentSignature: string; elapsedMs: number | null }
  /** A stored run of a reopened project, whose fields may still be on disk. */
  | { type: "referenced"; studyId: string; session: ResultSessionRef; currentSignature: string }
  | { type: "loaded"; studyId: string; runId: string; bundle: LocalResultBundle }
  | { type: "readFailed"; studyId: string; runId: string; message: string }
  /** The project changed: each study's results are current exactly while its inputs match the run's. */
  | { type: "inputsChanged"; signatures: Readonly<Record<string, string>>; reason: string }
  | { type: "variantShown"; studyId: string; runId: string; variant: RunVariantResult }
  | { type: "casesNamed"; studies: readonly Study[] }
  | { type: "discarded"; studyId: string }
  | { type: "reset" };

export function resultSessionReducer(sessions: ResultSessions, action: ResultSessionAction): ResultSessions {
  switch (action.type) {
    case "completed":
      return {
        ...sessions,
        [action.studyId]: {
          runId: action.runId,
          elapsedMs: action.elapsedMs,
          inputsSignature: action.inputsSignature,
          comparedSignature: action.currentSignature,
          outdatedBy: action.inputsSignature === action.currentSignature ? null : EDITED_DURING_RUN_REASON,
          unstored: isUnstoredRun(action.bundle),
          ...withData(resultDataFromBundle(action.bundle))
        }
      };
    case "referenced":
      return {
        ...sessions,
        [action.studyId]: {
          ...action.session,
          // Results stored as current are current: the project was closed in that
          // state. The recorded signature is not compared, because a newer
          // version of the app may compute it differently.
          inputsSignature: action.session.outdatedBy === null ? action.currentSignature : action.session.inputsSignature,
          comparedSignature: action.currentSignature,
          unstored: false,
          data: null
        }
      };
    case "loaded":
      return updateSession(sessions, action, (session) => ({ ...session, readError: undefined, ...withData(resultDataFromBundle(action.bundle)) }));
    case "readFailed":
      return updateSession(sessions, action, (session) => ({ ...session, readError: action.message }));
    case "inputsChanged": {
      let next: Record<string, ResultSession> | null = null;
      for (const [studyId, session] of Object.entries(sessions)) {
        const signature = action.signatures[studyId];
        if (signature === undefined) continue;
        const reconciled = reconcileSession(session, signature, action.reason);
        if (reconciled !== session) (next ??= { ...sessions })[studyId] = reconciled;
      }
      return next ?? sessions;
    }
    case "variantShown":
      return updateSession(sessions, action, (session) => {
        if (!session.data) return session;
        const { variant } = action;
        return { ...session, activeVariantId: variant.id, data: dataOfVariant(session.data, variant) };
      });
    case "casesNamed": {
      let next = sessions;
      for (const study of action.studies) {
        const session = sessions[study.id];
        const data = session?.data && withCaseNames(session.data, study);
        if (session && data && data !== session.data) next = { ...next, [study.id]: { ...session, data } };
      }
      return next;
    }
    case "discarded": {
      if (!sessions[action.studyId]) return sessions;
      const { [action.studyId]: _discarded, ...rest } = sessions;
      return rest;
    }
    case "reset":
      return Object.keys(sessions).length ? {} : sessions;
  }
}

/** One that the study no longer has keeps the name it was solved under. */
function withCaseNames(data: ResultData, study: Study): ResultData {
  // A damaged project file can hold anything here.
  if (!Array.isArray(data.variantRefs) || !Array.isArray(data.variants)) return data;
  const columns = loadColumns(study);
  const named = <Variant extends RunVariantRef>(variant: Variant): Variant => {
    const name = columnOfResult(columns, variant)?.name;
    return name === undefined || name === variant.name ? variant : { ...variant, name };
  };
  const [variantRefs, variants] = [data.variantRefs.map(named), data.variants.map(named)];
  const isSame = variantRefs.every((variant, index) => variant === data.variantRefs[index]) && variants.every((variant, index) => variant === data.variants[index]);
  return isSame ? data : { ...data, variantRefs, variants };
}

/** What each case, combination and envelope of a run gave, in the order of the run; without a summary where that is not known. */
export function caseSummaries({ variants, variantRefs }: Pick<ResultData, "variantRefs" | "variants">): RunVariantRef[] {
  return variantRefs.map((reference) => {
    const summary = variants.find(({ id }) => id === reference.id)?.summary ?? reference.summary;
    return { ...reference, summary };
  });
}

/** The same run with another of its load cases shown. */
export function dataOfVariant(data: ResultData, variant: RunVariantResult): ResultData {
  const persistedSeparately = data.variantRefs.find((reference) => reference.id === variant.id)?.persistedSeparately;
  return {
    ...data,
    summary: variant.summary,
    fields: withDerivedSurfaceSafetyFactorFields({ summary: variant.summary, fields: variant.fields }),
    volumeStates: variant.volumeStates,
    activeVariantId: variant.id,
    // Dynamic cases are held one at a time: their transient fields stay
    // separate stored records.
    ...(persistedSeparately ? {
      variants: [variant],
      // What the case it replaces gave stays known.
      variantRefs: caseSummaries({ ...data, variants: [variant, ...data.variants] })
    } : {})
  };
}

/** Whether a run that just finished could not be stored in this browser. */
export function isUnstoredRun({ summary }: LocalResultBundle): boolean {
  return summary.diagnostics?.some(({ id }) => id === "local-results-persistence") ?? false;
}

function reconcileSession(session: ResultSession, signature: string, reason: string): ResultSession {
  if (session.comparedSignature === signature) return session;
  return session.inputsSignature === signature
    ? { ...session, comparedSignature: signature, outdatedBy: null }
    : { ...session, comparedSignature: signature, outdatedBy: reason };
}

function updateSession(sessions: ResultSessions, target: { studyId: string; runId: string }, update: (session: ResultSession) => ResultSession): ResultSessions {
  const session = sessions[target.studyId];
  if (!session || session.runId !== target.runId) return sessions;
  const next = update(session);
  return next === session ? sessions : { ...sessions, [target.studyId]: next };
}

function withData(data: ResultData): Pick<ResultSession, "activeVariantId" | "data"> {
  return { activeVariantId: data.activeVariantId, data };
}

export function resultDataFromBundle(bundle: LocalResultBundle): ResultData {
  const activeVariantId = bundle.activeVariantId ?? bundle.variants?.[0]?.id ?? "";
  return {
    summary: bundle.summary,
    fields: withDerivedSurfaceSafetyFactorFields(bundle),
    variants: bundle.variants ?? [],
    variantRefs: variantRefsForBundle(bundle),
    activeVariantId,
    surfaceMesh: bundle.surfaceMesh,
    volumeMesh: bundle.volumeMesh,
    volumeStates: bundle.volumeStates,
    solverMeshSummary: bundle.solverMeshSummary ?? solverMeshSummaryFromResults(bundle)
  };
}

function variantRefsForBundle(bundle: Pick<LocalResultBundle, "variants" | "variantRefs">): RunVariantRef[] {
  return bundle.variantRefs ?? bundle.variants?.map(({ id, name, kind, caseId, combinationId }) => ({
    id,
    name,
    kind,
    ...(caseId ? { caseId } : {}),
    ...(combinationId ? { combinationId } : {})
  })) ?? [];
}

/** The session as a file or backup stores it, or undefined while there is nothing to store. */
export function resultBundleForSession(session: ResultSession | null | undefined): LocalResultBundle | undefined {
  if (!session?.data?.fields.length) return undefined;
  const { summary, fields, variants, variantRefs, activeVariantId, surfaceMesh, volumeMesh, volumeStates, solverMeshSummary } = session.data;
  return {
    activeRunId: session.runId,
    completedRunId: session.runId,
    summary,
    fields,
    ...(variants.length ? { variants } : {}),
    ...(variantRefs.length ? { variantRefs } : {}),
    ...(activeVariantId ? { activeVariantId } : {}),
    ...(surfaceMesh ? { surfaceMesh } : {}),
    ...(volumeMesh ? { volumeMesh } : {}),
    ...(volumeStates ? { volumeStates } : {}),
    ...(solverMeshSummary ? { solverMeshSummary } : {})
  };
}

export function sessionRef(session: ResultSession): ResultSessionRef {
  const { runId, storedAs, activeVariantId, elapsedMs, inputsSignature, outdatedBy } = session;
  return { runId, ...(storedAs ? { storedAs } : {}), ...(activeVariantId ? { activeVariantId } : {}), elapsedMs, inputsSignature, outdatedBy };
}

export function firstModeIndex(data: ResultData | null | undefined): number {
  return data && isModeShapeResultSummary(data.summary) ? data.summary.modes[0]?.modeIndex ?? 1 : 1;
}
