/**
 * Deformation exaggeration: one definition of the factor the viewport actually applied.
 *
 * The slider the user drags is an *emphasis multiplier*, not the exaggeration. The
 * displayed shape is auto-fitted so peak displacement reads as a fixed fraction of the
 * model, and the slider then scales that fit — so a "1.8x" control routinely produces a
 * real exaggeration in the hundreds or thousands. The viewport legend has always reported
 * the resolved number; the PDF report printed the slider value instead and called it the
 * exaggeration.
 *
 * This module exists so both read the same function. It is deliberately free of three.js
 * so the report path can import it without pulling the lazily loaded viewer chunk into the
 * workspace shell.
 */
import type { ResultField } from "@openfea/schema";
import type { SolverSurfaceMesh } from "./projectFile";
import type { ResultMode } from "./workspaceViewTypes";

/** Largest displacement is fitted to this fraction of the model's diagonal before the slider applies. */
export const RESULT_DEFORMATION_TARGET_FRACTION = 0.08;
/** Ceiling on visual displacement, as a fraction of the model's diagonal. */
export const RESULT_DEFORMATION_CAP_FRACTION = 0.25;

export function maxDisplacementMagnitude(field: ResultField | undefined): number {
  if (!field) return 0;
  let max = Number.NEGATIVE_INFINITY;
  const consider = (magnitude: number) => {
    if (Number.isFinite(magnitude) && magnitude > max) max = magnitude;
  };
  consider(Math.abs(Number(field.max)));
  consider(Math.abs(Number(field.min)));
  for (const value of field.values) consider(Math.abs(value));
  for (const vector of field.vectors ?? []) consider(Math.hypot(vector[0], vector[1], vector[2]));
  for (const sample of field.samples ?? []) {
    consider(Math.abs(sample.value));
    consider(sample.vector ? Math.hypot(sample.vector[0], sample.vector[1], sample.vector[2]) : 0);
  }
  return Number.isFinite(max) ? max : 0;
}

/** Peak over every frame given, so a near-zero opening frame is not fitted to itself. */
export function displacementPeakAcrossFrames(fields: ResultField[], type: "displacement" | "mode_shape"): number {
  let peak = 0;
  for (const field of fields) {
    if (field.type === type) peak = Math.max(peak, maxDisplacementMagnitude(field));
  }
  return peak;
}

/** Diagonal of the undeformed surface. Every scale below is relative to it, never to a
 *  deformed shape: a frame-dependent extent made the factor change while playing. */
export function undeformedSurfaceDiagonal(surfaceMesh: Pick<SolverSurfaceMesh, "nodes">): number {
  const cached = surfaceDiagonals.get(surfaceMesh.nodes);
  if (cached !== undefined) return cached;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const node of surfaceMesh.nodes) {
    if (!Number.isFinite(node[0]) || !Number.isFinite(node[1]) || !Number.isFinite(node[2])) continue;
    for (let axis = 0; axis < 3; axis += 1) {
      const value = node[axis]!;
      if (value < min[axis]!) min[axis] = value;
      if (value > max[axis]!) max[axis] = value;
    }
  }
  const diagonal = Number.isFinite(min[0]) ? Math.hypot(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!) : 0;
  surfaceDiagonals.set(surfaceMesh.nodes, diagonal);
  return diagonal;
}
const surfaceDiagonals = new WeakMap<SolverSurfaceMesh["nodes"], number>();

const METRES_PER_LENGTH_UNIT: Record<string, number> = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 };

/** How the shape is exaggerated: "fit" makes the peak readable, "true_scale" is 1:1, and a factor is drawn as entered. */
export type DeformationScaleMode = "fit" | "true_scale" | { factor: number };

export interface SurfaceDeformation {
  /** Shift of a surface node, in mesh coordinates, per unit of the displacement field. */
  vectorScale: number;
  /** Drawn displacement over computed displacement. Null for mode shapes, whose amplitude
   *  is arbitrary, and for fields whose length unit is unknown. */
  factor: number | null;
  /** The fitted shape reached the visual ceiling, so a larger emphasis changes nothing. */
  capped: boolean;
}

const UNDEFORMED: SurfaceDeformation = Object.freeze({ vectorScale: 0, factor: null, capped: false });

/**
 * The one definition of the deformation scale. The rendered shape, probes, peak callout,
 * legend and report all take their number from here, playing or paused.
 *
 * `displacementPeakMagnitude` is the run-wide peak in the field's own units, so the scale is
 * constant across the frames of a transient run.
 */
export function surfaceDeformation(input: {
  surfaceMesh: Pick<SolverSurfaceMesh, "nodes" | "coordinateSpace">;
  displacementField: Pick<ResultField, "type" | "units" | "vectors"> | undefined;
  displacementPeakMagnitude: number;
  /** The peak of loads that are larger than those of the run. The fit stays that of the run until their shape would pass the ceiling. */
  livePeakMagnitude?: number;
  emphasis: number;
  showDeformed: boolean;
  mode?: DeformationScaleMode;
}): SurfaceDeformation {
  const { surfaceMesh, displacementField, displacementPeakMagnitude: peak } = input;
  if (!input.showDeformed || !displacementField?.vectors?.length) return UNDEFORMED;
  if (!Number.isFinite(peak) || peak <= 1e-12) return UNDEFORMED;

  // Solver-space surfaces are in metres; older meshes without that mark share the display
  // model's millimetres. The field carries its own unit, which follows the display setting.
  const metresPerMeshUnit = surfaceMesh.coordinateSpace === "solver" ? 1 : 0.001;
  const metresPerFieldUnit = METRES_PER_LENGTH_UNIT[displacementField.units];
  const isModeShape = displacementField.type === "mode_shape";
  const trueVectorScale = isModeShape || metresPerFieldUnit === undefined ? null : metresPerFieldUnit / metresPerMeshUnit;
  const chosen = chosenFactor(input.mode);
  if (chosen !== null && trueVectorScale !== null) {
    return { vectorScale: trueVectorScale * chosen, factor: chosen, capped: false };
  }

  const diagonal = undeformedSurfaceDiagonal(surfaceMesh);
  const requested = RESULT_DEFORMATION_TARGET_FRACTION * Math.max(0, input.emphasis);
  const fraction = Math.min(requested, RESULT_DEFORMATION_CAP_FRACTION);
  const livePeak = Math.max(peak, input.livePeakMagnitude ?? 0);
  const vectorScale = diagonal * Math.min(fraction / peak, RESULT_DEFORMATION_CAP_FRACTION / livePeak);
  if (!Number.isFinite(vectorScale) || vectorScale <= 0) return UNDEFORMED;
  return {
    vectorScale,
    factor: trueVectorScale === null ? null : vectorScale / trueVectorScale,
    capped: requested > RESULT_DEFORMATION_CAP_FRACTION
  };
}

/** The factor a mode asks for, or null when the shape is fitted to the model. */
function chosenFactor(mode: DeformationScaleMode | undefined): number | null {
  if (mode === "true_scale") return 1;
  return typeof mode === "object" && isDeformationFactor(mode.factor) ? mode.factor : null;
}

export function isDeformationFactor(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function isSolverSurfaceNodeField(field: ResultField, surfaceMesh: SolverSurfaceMesh, resultMode: ResultMode): boolean {
  return (
    field.type === resultMode &&
    field.location === "node" &&
    field.surfaceMeshRef === surfaceMesh.id &&
    field.values.length === surfaceMesh.nodes.length
  );
}

export interface ResolvedDeformation {
  /**
   * Mode shapes carry no physical amplitude, so their number is the emphasis multiplier
   * itself and must never be presented as a displacement exaggeration.
   */
  kind: "displacement" | "mode_shape";
  /** For "displacement", the factor actually applied to the rendered shape. */
  factor: number;
}

/**
 * The exaggeration the viewport applied, or null when nothing deformed is on screen.
 * `resultFields` may be in either display unit system: the factor is a ratio of lengths and
 * does not depend on it.
 */
export function resolvedDeformation(input: {
  surfaceMesh: SolverSurfaceMesh | undefined;
  resultFields: ResultField[];
  resultMode: ResultMode;
  deformationScale: number | undefined;
  showDeformed: boolean | undefined;
  mode?: DeformationScaleMode;
  livePeakMagnitude?: number;
}): ResolvedDeformation | null {
  const { surfaceMesh, resultFields, resultMode } = input;
  if (!input.showDeformed || !surfaceMesh) return null;
  const emphasis = input.deformationScale ?? 1;
  const deformingType = resultMode === "mode_shape" ? "mode_shape" : "displacement";
  const displacementFields = resultFields.filter((field) => isSolverSurfaceNodeField(field, surfaceMesh, deformingType));
  const displacementField = displacementFields[0];
  // The lookup gates mode shapes too: with no deforming field on this surface there is no
  // deformed shape, so there is no emphasis to announce.
  if (!displacementField?.vectors?.length) return null;
  if (deformingType === "mode_shape") return { kind: "mode_shape", factor: emphasis };

  const { factor } = surfaceDeformation({
    surfaceMesh,
    displacementField,
    displacementPeakMagnitude: displacementPeakAcrossFrames(displacementFields, deformingType),
    emphasis,
    showDeformed: true,
    mode: input.mode,
    livePeakMagnitude: input.livePeakMagnitude
  });
  return factor === null ? null : { kind: "displacement", factor };
}

/** Rounded the way both the legend and the report caption present a factor. */
export function formatDeformationFactor(factor: number): string {
  if (factor >= 10) return Math.round(factor).toLocaleString();
  return factor >= 1 ? factor.toFixed(1) : String(Number(factor.toPrecision(2)));
}
