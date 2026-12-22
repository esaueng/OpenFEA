import { nearestGlobalAxis, SUPPORT_GEOMETRY_POLICY } from "@openfea/core";
import { displayComponentToSolverFrame, displayDirectionToSolverFrame } from "@openfea/core-adapter";
import { fixedSupportComponents, SUPPORT_COMPONENTS, type Constraint, type DisplayFace, type DisplayModel, type Study, type SupportComponent } from "@openfea/schema";
import { formatDisplayNumber, type UnitSystem } from "./unitDisplay";
import { CONSTRAINT_DEFINITIONS, selectionRefsFor } from "@openfea/study-core";

/**
 * User-facing wording for per-component fixed and symmetry/roller supports
 * (plan 036 R1.4). The Supports panel rows and the report share it, so the
 * two never describe the same support differently.
 */

/** Shown wherever a symmetry or per-component support is offered or listed. */
export const SUPPORT_COMPONENT_DEVELOPMENT_NOTE =
  "Symmetry and partly fixed supports are new: they match hand calculations, but no automated browser test covers them yet.";

export const SYMMETRY_SUPPORT_TOLERANCE_NOTE =
  `The face must be flat, with its normal within ${SUPPORT_GEOMETRY_POLICY.symmetryAxisToleranceDegrees}° of the global X, Y or Z axis.`;

export const SYMMETRY_MODAL_NOTE =
  "In a modal study a symmetry plane keeps only the modes that are symmetric about it.";

export const ELASTIC_SUPPORT_DEVELOPMENT_NOTE =
  "Elastic supports are new: they match hand calculations, but no automated browser test covers them yet.";

/** True when a fixed support holds fewer than all three components. */
export function isPartialFixedSupport(support: Pick<Constraint, "type" | "parameters">): boolean {
  return support.type === "fixed" && fixedSupportComponents(support).length < SUPPORT_COMPONENTS.length;
}

/**
 * The parameters to store for a fixed support holding `components`. Holding
 * all three omits the field, so the saved support is byte-identical to one
 * made before per-component supports existed. An empty list stays: leaving it
 * out would hold all three, and the user chose none.
 */
export function fixedSupportParameters(parameters: Record<string, unknown>, components: readonly SupportComponent[]): Record<string, unknown> {
  const { components: _previous, ...rest } = parameters;
  const ordered = SUPPORT_COMPONENTS.filter((component) => components.includes(component));
  return ordered.length < SUPPORT_COMPONENTS.length ? { ...rest, components: ordered } : rest;
}

export type SymmetryFaceCheck =
  | { ok: true; component: SupportComponent }
  | { ok: false; message: string };

/**
 * Pre-check of a display face for a symmetry/roller support. The solve repeats
 * the check on the solver mesh facets, which is authoritative; this only lets
 * the panel refuse an unusable face before the run.
 */
export function symmetryCheckForDisplayFace(face: Pick<DisplayFace, "label" | "normal" | "surfaceType">): SymmetryFaceCheck {
  if (face.surfaceType === "cylindrical" || face.surfaceType === "curved") {
    return { ok: false, message: `${face.label} is curved. ${SYMMETRY_SUPPORT_TOLERANCE_NOTE}` };
  }
  const alignment = nearestGlobalAxis(face.normal);
  if (!alignment) return { ok: false, message: `${face.label} has no usable normal for a symmetry support.` };
  const tolerance = SUPPORT_GEOMETRY_POLICY.symmetryAxisToleranceDegrees;
  if (alignment.deviationDegrees > tolerance) {
    return {
      ok: false,
      message: `${face.label} is ${formatDegrees(alignment.deviationDegrees)}° from the ${alignment.component.toUpperCase()} axis. A symmetry/roller face must be within ${tolerance}° of a global axis; use a fixed support with chosen components instead.`
    };
  }
  return { ok: true, component: alignment.component };
}

/** Checks every face a symmetry support would act on; they must share one axis. */
export function symmetryCheckForFaces(faces: ReadonlyArray<Pick<DisplayFace, "label" | "normal" | "surfaceType">>): SymmetryFaceCheck | undefined {
  let component: SupportComponent | undefined;
  for (const face of faces) {
    const check = symmetryCheckForDisplayFace(face);
    if (!check.ok) return check;
    if (component && check.component !== component) {
      return { ok: false, message: "The selected faces are normal to different axes. Add one symmetry support per axis." };
    }
    component = check.component;
  }
  return component ? { ok: true, component } : undefined;
}

/** Every display face a support or load acts on, primary first. */
export function displayFacesForEntry(study: Pick<Study, "namedSelections">, displayModel: Pick<DisplayModel, "faces"> | undefined, entry: { selectionRef: string; selectionRefs?: string[] }): DisplayFace[] {
  if (!displayModel) return [];
  const faceIds = selectionRefsFor(entry).flatMap((ref) => {
    const selection = study.namedSelections.find((candidate) => candidate.id === ref);
    return (selection?.geometryRefs ?? []).flatMap((geometryRef) => geometryRef.entityType === "face" ? [geometryRef.entityId] : []);
  });
  // Selections can overlap; the solver still loads each face once.
  return [...new Set(faceIds)].flatMap((id) => displayModel.faces.filter((face) => face.id === id));
}

/** The faces an entry would act on with `face` as its first one, beside its additional selections. */
export function displayFacesWithFirst(study: Pick<Study, "namedSelections">, displayModel: Pick<DisplayModel, "faces">, face: DisplayFace, selectionRefs: string[] = []): DisplayFace[] {
  return [face, ...displayFacesForEntry(study, displayModel, { selectionRef: "", selectionRefs }).filter(({ id }) => id !== face.id)];
}

/**
 * The row and report wording for a support. `faces` are the display faces it
 * acts on; with them a symmetry support names the axis it holds.
 */
export function supportDescription(support: Pick<Constraint, "type" | "parameters" | "unsupportedType">, faces: ReadonlyArray<Pick<DisplayFace, "label" | "normal" | "surfaceType">> = [], unitSystem: UnitSystem = "SI"): string {
  const check = support.type === "symmetry" ? symmetryCheckForFaces(faces) : undefined;
  return CONSTRAINT_DEFINITIONS[support.type].describe(support, {
    unitSystem,
    formatNumber: formatDisplayNumber,
    ...(check?.ok ? { heldAxis: check.component } : {})
  });
}

/** The row and report wording, with the axes named as the viewer shows them. */
export function supportDescriptionInGlobalAxes(support: Constraint, faces: readonly DisplayFace[], displayModel: DisplayModel | undefined, unitSystem: UnitSystem): string {
  return supportDescription(supportInGlobalAxes(support, displayModel), facesInGlobalAxes(faces, displayModel), unitSystem);
}

/** Held components are stored per display axis, which on the samples is not the global axis the viewer shows and the solver holds. */
export function supportInGlobalAxes<T extends Pick<Constraint, "type" | "parameters">>(support: T, displayModel: DisplayModel | undefined): T {
  if (support.type !== "fixed" || support.parameters.components === undefined) return support;
  return { ...support, parameters: { ...support.parameters, components: swapComponentFrame(fixedSupportComponents(support), displayModel) } };
}

/** Display components as global ones, and back: the two frames differ by a swap. */
export function swapComponentFrame(components: readonly SupportComponent[], displayModel: DisplayModel | undefined): SupportComponent[] {
  const swapped = components.map((component) => displayComponentToSolverFrame(component, displayModel));
  return SUPPORT_COMPONENTS.filter((component) => swapped.includes(component));
}

export function facesInGlobalAxes(faces: readonly DisplayFace[], displayModel: DisplayModel | undefined): DisplayFace[] {
  return faces.map((face) => ({ ...face, normal: displayDirectionToSolverFrame(face.normal, displayModel) }));
}

function formatDegrees(value: number): string {
  return value >= 10 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, "");
}
