import { geometrySourceForStudy } from "@openfea/core-adapter";
import { STUDY_TYPES, validateStudy, yields, type StudyStep, type StudyTerms, type StudyValidationContext } from "@openfea/study-core";
import type { CustomMaterial, DisplayModel, Project, Study } from "@openfea/schema";
import { isPreviewOnlyGeometry, PREVIEW_ONLY_GEOMETRY_NOTICE } from "./geometryFormats";
import { stepGeometryMetadataForProject, stepGeometryNeedsRepair } from "./stepGeometryState";

export interface RunReadinessItem {
  /** Stable row key (the stepper maps rows to steps by it); not always the copy shown. */
  label: string;
  /** User-facing row text when it differs from `label`, e.g. thermal vocabulary. */
  displayLabel?: string;
  done: boolean;
  /** Validator messages that keep this item from being done. */
  blockers: string[];
  /**
   * Set when the row is not done but does not block the run: the work happens as
   * part of the run itself (a mesh built on demand). Shown unticked with this note.
   */
  pending?: string;
}

/** The text a readiness row shows to the user. */
export function readinessItemText(item: Pick<RunReadinessItem, "label" | "displayLabel">): string {
  return item.displayLabel ?? item.label;
}

/** Rows that keep Run disabled: not done, and not deferred into the run itself. */
export function blockingReadinessItems<T extends RunReadinessItem>(items: readonly T[]): T[] {
  return items.filter((item) => !item.done && !item.pending);
}

/** Message shown on the mesh row when the study is marked meshed but no mesh exists. */
export const MESH_BUILT_ON_RUN_NOTE = "No mesh yet: one is built when you run, or generate it now on the Mesh step to check it first.";

/**
 * Whether a real mesh exists for the study's current inputs. A study can carry
 * `status: "complete"` with only a preset estimate or a seeded sample summary
 * (no counts from a mesher), which used to tick "Mesh generated" while the Mesh
 * step showed "--" for nodes and elements. Only a mesher-produced summary
 * (structured Core grid or in-browser Gmsh) or a stored volume mesh counts.
 */
export function studyHasGeneratedMesh(study: Pick<Study, "meshSettings">): boolean {
  if (study.meshSettings.status !== "complete") return false;
  const summary = study.meshSettings.summary;
  if (summary?.source === "core_solver" || summary?.source === "wasm_gmsh") return true;
  const artifacts = summary?.artifacts as Record<string, unknown> | undefined;
  return Boolean(artifacts?.actualCoreModel);
}

/**
 * One row per workflow step that can hold a problem. A diagnostic names its own
 * step (`StudyDiagnostic.step`), so a new validator rule cannot miss its row.
 *
 * Ownership contract for the three validation layers:
 * - @openfea/schema (zod Study/Project shape): rejects malformed payloads at
 *   parse time; never emits readiness diagnostics.
 * - @openfea/study-core validateStudy (domain readiness): every problem a user
 *   can fix before the run, shown in the rows below.
 * - @openfea/core validateModelJson (Core-model validity) + adapter
 *   openFeaCoreEligibility/buildOpenFeaCoreModelForStudy (routing): their
 *   throws surface at run time via the run-error path, not readiness. Every
 *   builder throw for user-fixable input must have a corresponding
 *   study-core/eligibility diagnostic; the adapter test pins the mapping.
 */
const READINESS_ROWS = [
  { step: "material", label: "Material assigned" },
  { step: "supports", label: "Support added" },
  { step: "loads", label: "Load added" },
  { step: "mesh", label: "Mesh generated" },
  { step: "run", label: "Run settings valid" }
] as const satisfies ReadonlyArray<{ step: StudyStep; label: string }>;

type ReadinessRow = (typeof READINESS_ROWS)[number];

const ROW_FOR_STEP: Partial<Record<StudyStep, ReadinessRow>> = Object.fromEntries(READINESS_ROWS.map((row) => [row.step, row]));

/**
 * The Run gate, derived from the domain validator rather than from a parallel
 * set of presence checks.
 *
 * The presence checks this replaced ("a load exists") passed a load of -1 N
 * straight through to a solver that then rejected it. `validateStudy` already
 * knew the rule; nothing called it. Deriving readiness from its diagnostics is
 * what keeps the two from drifting apart again.
 */
export function readinessForStudy(study: Study | null, customMaterials: readonly CustomMaterial[] = [], context: StudyValidationContext = {}): RunReadinessItem[] {
  if (!study) return READINESS_ROWS.filter((row) => row.step !== "run").map((row) => ({ label: row.label, done: false, blockers: [] }));

  const diagnostics = validateStudy(study, customMaterials, context);
  if (study.type === "unsupported") {
    return [{ label: "Study valid", displayLabel: "Analysis type supported", done: false, blockers: diagnostics.map((item) => item.message) }];
  }
  const definition = STUDY_TYPES[study.type];
  const items = READINESS_ROWS.filter((row) => definition.steps.includes(row.step)).flatMap((row) => {
    const blockers = diagnostics.filter((item) => item.step === row.step).map((item) => item.message);
    // The settings row only earns a place in the checklist once it has something
    // to say; the other steps are always part of the workflow.
    if (row.step === "run" && !blockers.length) return [];
    const displayLabel = rowText(row, study, definition.terms, blockers.length === 0);
    const item: RunReadinessItem = { label: row.label, ...(displayLabel === row.label ? {} : { displayLabel }), done: blockers.length === 0, blockers };
    // Marked meshed, but nothing a mesher produced: do not tick it, and do not
    // block the run either, which builds the mesh it needs on demand.
    if (row.step === "mesh" && item.done && !studyHasGeneratedMesh(study)) {
      return [{ ...item, done: false, pending: MESH_BUILT_ON_RUN_NOTE }];
    }
    return [item];
  });

  // A problem outside the listed steps must still block the run.
  const unclaimed = diagnostics.filter((item) => !ROW_FOR_STEP[item.step] || !definition.steps.includes(item.step));
  return unclaimed.length ? [...items, { label: "Study valid", done: false, blockers: unclaimed.map((item) => item.message) }] : items;
}

function rowText(row: ReadinessRow, study: Study, terms: StudyTerms, done: boolean): string {
  if (row.step === "supports") return `${capitalize(terms.support)} added`;
  if (row.step !== "loads") return row.label;
  // Imposed motion or two temperatures can drive a study that has no load.
  return done && !study.loads.length ? `No ${terms.load} needed` : `${capitalize(terms.load)} added`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const RUN_SETTINGS_ROW = "Run settings valid";
const LINEAR_SAMPLE_CANNOT_YIELD = "The bracket sample is meshed with linear elements, which cannot follow yielding. Turn off “Material can yield”, or use it on a part imported from a STEP file.";

/** Quadratic elements turn inside out around the bracket's holes, so its mesh is always linear. */
function meshesWithLinearElements(study: Study, displayModel: DisplayModel): boolean {
  const source = geometrySourceForStudy(study, displayModel);
  return source?.kind === "sample_procedural" && source.sampleId === "bracket";
}

const CLOSED_SOLID_ROW = "Closed STEP solid";
const MESHABLE_GEOMETRY_ROW = "Meshable geometry (STEP)";

/** What the geometry itself keeps from being meshed or solved, in rows like the study's own. A part that has a mesh is judged by that. */
export function geometryBlockers(project: Pick<Project, "geometryFiles"> | null, displayModel: DisplayModel | null, study: Study | null): RunReadinessItem[] {
  if ((study?.meshSettings.summary?.artifacts as Record<string, unknown> | undefined)?.actualCoreModel) return [];
  const blocker = (label: string, reason: string): RunReadinessItem => ({ label, done: false, blockers: [reason] });
  return [
    ...(stepGeometryNeedsRepair(project)
      ? [blocker(CLOSED_SOLID_ROW, stepGeometryMetadataForProject(project)?.message ?? "The STEP file has open or invalid surfaces, so it does not enclose a solid.")]
      : []),
    ...(isPreviewOnlyGeometry(displayModel) ? [blocker(MESHABLE_GEOMETRY_ROW, PREVIEW_ONLY_GEOMETRY_NOTICE)] : []),
    ...(study && displayModel && yields(study) && meshesWithLinearElements(study, displayModel) ? [blocker(RUN_SETTINGS_ROW, LINEAR_SAMPLE_CANNOT_YIELD)] : [])
  ];
}

/**
 * The workflow step that resolves an unmet readiness row, with its rail label, so
 * the Run panel can offer "Go to <step>" beside each blocker. Rows the Run step
 * resolves itself (solver settings, unclaimed study diagnostics) return null.
 * Mirrors the stepper's own row-to-step map in StepNav.
 */
export function readinessItemStep(label: string): { step: "model" | "material" | "supports" | "loads" | "mesh"; stepLabel: string } | null {
  if (label === CLOSED_SOLID_ROW || label === MESHABLE_GEOMETRY_ROW) return { step: "model", stepLabel: "Model" };
  const row = READINESS_ROWS.find((candidate) => candidate.label === label);
  return row && row.step !== "run" ? { step: row.step, stepLabel: capitalize(row.step) } : null;
}
