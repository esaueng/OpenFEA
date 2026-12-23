import { boundaryEntryName, diagnostic, LOAD_DEFINITIONS, STUDY_TYPES, validateStudy, type StudyDiagnostic, type StudyStep, type StudyTerms, type StudyValidationContext } from "@openfea/study-core";
import type { Constraint, CustomMaterial, DisplayModel, Load, Project, Study } from "@openfea/schema";
import { bearingProblem } from "./bearingFaces";
import { isPreviewOnlyGeometry, PREVIEW_ONLY_GEOMETRY_NOTICE } from "./geometryFormats";
import { storedLoadDirectionVector } from "./loadPreview";
import { stepGeometryMetadataForProject, stepGeometryNeedsRepair } from "./stepGeometryState";
import { displayFacesForEntry } from "./supportDescriptions";
import { loadDisplayLabels, storedEntryLabel, supportDisplayLabels } from "./supportLabels";
import { capitalize } from "./textCase";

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

/** Message shown on the mesh row while the study has no mesh for its current inputs. */
export const MESH_BUILT_ON_RUN_NOTE = "No mesh yet. One is built when you run. Generate it now to check it first.";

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
 *   can fix before the run, shown in the rows below. `studyDiagnostics` adds the
 *   ones that need the faces of the part, which a study does not hold.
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
  { step: "connections", label: "Connections valid" },
  { step: "mesh", label: "Mesh generated" },
  { step: "run", label: "Run settings valid" }
] as const satisfies ReadonlyArray<{ step: StudyStep; label: string }>;

type ReadinessRow = (typeof READINESS_ROWS)[number];

const ROW_FOR_STEP: Partial<Record<StudyStep, ReadinessRow>> = Object.fromEntries(READINESS_ROWS.map((row) => [row.step, row]));

export interface PartContext extends StudyValidationContext {
  displayModel?: DisplayModel | null;
}

/** Samples and older files store no labels, and a problem names its entry by the one on screen. */
function withEntryLabels(study: Study): Study {
  if ([...study.constraints, ...study.loads].every(storedEntryLabel)) return study;
  const labelled = <Entry extends Constraint | Load>(entries: Entry[], labels: Map<string, string>) => entries.map((entry) => ({ ...entry, parameters: { ...entry.parameters, label: labels.get(entry.id) } }));
  return { ...study, constraints: labelled(study.constraints, supportDisplayLabels(study.constraints)), loads: labelled(study.loads, loadDisplayLabels(study.loads)) } as Study;
}

/** The problems of a study, with those that only the faces of the part show. */
export function studyDiagnostics(stored: Study, customMaterials: readonly CustomMaterial[] = [], { displayModel, ...context }: PartContext = {}): StudyDiagnostic[] {
  const study = withEntryLabels(stored);
  const partFaces = displayModel?.faces ?? [];
  return [...validateStudy(study, customMaterials, context), ...study.loads.flatMap((load) => {
    // Any other load of this kind is refused for its study already.
    if (!LOAD_DEFINITIONS[load.type].acrossCylinder || !STUDY_TYPES[study.type].loadTypes.some((type) => type === load.type)) return [];
    const problem = bearingProblem(displayFacesForEntry(study, displayModel ?? undefined, load), storedLoadDirectionVector(load), partFaces);
    return problem ? [diagnostic("loads", `bearing-load-face-${load.id}`, `Bearing load ${boundaryEntryName(load)}: ${problem}`, load.id)] : [];
  })];
}

/**
 * The Run gate, derived from the domain validator rather than from a parallel
 * set of presence checks.
 *
 * The presence checks this replaced ("a load exists") passed a load of -1 N
 * straight through to a solver that then rejected it. `validateStudy` already
 * knew the rule; nothing called it. Deriving readiness from its diagnostics is
 * what keeps the two from drifting apart again.
 */
export function readinessForStudy(study: Study | null, customMaterials: readonly CustomMaterial[] = [], context: PartContext = {}): RunReadinessItem[] {
  if (!study) return READINESS_ROWS.filter((row) => row.step !== "run" && row.step !== "connections").map((row) => ({ label: row.label, done: false, blockers: [] }));

  const diagnostics = studyDiagnostics(study, customMaterials, context);
  if (study.type === "unsupported") {
    return [{ label: "Study valid", displayLabel: "Analysis type supported", done: false, blockers: diagnostics.map((item) => item.message) }];
  }
  const definition = STUDY_TYPES[study.type];
  const items = READINESS_ROWS.filter((row) => definition.steps.includes(row.step)).flatMap((row): RunReadinessItem[] => {
    const blockers = diagnostics.filter((item) => item.step === row.step).map((item) => item.message);
    // A missing mesh is work the run does itself, so it never keeps Run disabled.
    if (row.step === "mesh" && !blockers.length && !studyHasGeneratedMesh(study)) return [{ label: row.label, done: false, blockers, pending: MESH_BUILT_ON_RUN_NOTE }];
    // These only earn a place in the checklist once they have something to say;
    // the other sections are always part of the setup.
    if ((row.step === "run" || row.step === "connections") && !blockers.length) return [];
    const displayLabel = rowText(row, study, definition.terms, blockers.length === 0);
    return [{ label: row.label, ...(displayLabel === row.label ? {} : { displayLabel }), done: blockers.length === 0, blockers }];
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
    ...(isPreviewOnlyGeometry(displayModel) ? [blocker(MESHABLE_GEOMETRY_ROW, PREVIEW_ONLY_GEOMETRY_NOTICE)] : [])
  ];
}
