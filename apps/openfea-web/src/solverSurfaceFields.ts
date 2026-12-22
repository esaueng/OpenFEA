import type { ResultField } from "@openfea/schema";
import { averagingFor } from "./resultAveraging";
import { SAFETY_FACTOR_DISPLAY_CAP } from "./resultFields";
import { selectActiveResultField, stressComponentForField, interpolateScalarFromSamples } from "./resultSelection";
import { displacementPeakAcrossFrames, isSolverSurfaceNodeField } from "./resultDeformation";
import type { SolverSurfaceMesh } from "./projectFile";
import type { ResultMode, StressComponent } from "./workspaceViewTypes";

export interface SolverSurfaceResultFields {
  scalarField: ResultField;
  displacementField?: ResultField;
  displacementPeakMagnitude: number;
}

/**
 * The contour field and the deforming field the solver surface draws for a result mode, or
 * null when the run has none on this surface. Free of three.js and React, so report code can
 * import it without the viewer chunk.
 */
export function solverSurfaceResultFields(
  surfaceMesh: SolverSurfaceMesh | undefined,
  fields: ResultField[],
  resultMode: ResultMode,
  stressComponent: StressComponent = "von_mises"
): SolverSurfaceResultFields | null {
  if (!surfaceMesh || !surfaceMesh.nodes.length || !surfaceMesh.triangles.length) return null;
  const deformationMode = resultMode === "mode_shape" ? "mode_shape" : "displacement";
  const displacementFields = fields.filter((field) => isSolverSurfaceNodeField(field, surfaceMesh, deformationMode));
  const selected = selectActiveResultField({ fields, resultMode, stressComponent, surfaceMesh });
  const scalarField = selected.scalarField && isSolverSurfaceNodeField(selected.scalarField, surfaceMesh, resultMode)
    ? selected.scalarField
    // Older runs stored stress and safety factor per element only. A node displacement field
    // confirms the run was solved on this surface before its samples are carried onto it.
    : (displacementFields.length ? recoverSurfaceNodeScalarField(surfaceMesh, fields, resultMode, stressComponent) : null);
  if (!scalarField) return null;
  const displacementField = displacementFields[0];
  const displacementPeakMagnitude = displacementPeakAcrossFrames(displacementFields, deformationMode);
  return { scalarField, ...(displacementField ? { displacementField } : {}), displacementPeakMagnitude };
}

// Recovers an element-located scalar contour (stress / safety_factor) onto the solver surface
// mesh nodes via inverse-distance interpolation from the field's samples, returning a node field
// aligned to surfaceMesh so it can be contoured. Sample points and surface nodes are both in
// solver space, so no coordinate reconciliation is needed. Returns null when nothing is
// recoverable.
export function recoverSurfaceNodeScalarField(
  surfaceMesh: SolverSurfaceMesh,
  fields: ResultField[],
  resultMode: ResultMode,
  stressComponent: StressComponent = "von_mises"
): ResultField | null {
  // Only the scalar contour modes the solver emits per element. displacement/velocity/
  // acceleration already arrive as smooth node fields carrying their own vectors.
  if (resultMode !== "stress" && resultMode !== "safety_factor") return null;
  if (!surfaceMesh.nodes.length) return null;
  if (fields.some((field) => isSolverSurfaceNodeField(field, surfaceMesh, resultMode))) return null;
  const source = fields.find(
    (field) =>
      field.type === resultMode &&
      (resultMode !== "stress" || stressComponentForField(field) === stressComponent) &&
      (field.samples?.some((sample) => Number.isFinite(sample.value) && sample.point.length === 3 && sample.point.every(Number.isFinite)) ?? false)
  );
  const samples = source?.samples?.filter(
    (sample) => Number.isFinite(sample.value) && sample.point.length === 3 && sample.point.every(Number.isFinite)
  );
  if (!source || !samples || !samples.length) return null;
  if (surfaceMesh.nodes.length * samples.length > 5_000_000) return null;

  const { toMean, fromMean } = averagingFor(source);
  const averaged = samples.map((sample) => ({ ...sample, value: toMean(sample.value) }));
  // An element without stress stores a safety factor of 0; a node stores the display cap.
  const nodeValue = (value: number) => resultMode === "safety_factor" && value === 0 ? SAFETY_FACTOR_DISPLAY_CAP : value;
  const values = surfaceMesh.nodes.map((node) => nodeValue(fromMean(interpolateScalarFromSamples(node, averaged))));
  if (!values.some(Number.isFinite)) return null;
  // Loop instead of Math.min(...spread): surface-node arrays can exceed the V8 argument limit.
  let finiteMin = Number.POSITIVE_INFINITY;
  let finiteMax = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (value < finiteMin) finiteMin = value;
    if (value > finiteMax) finiteMax = value;
  }
  return {
    ...source,
    id: `${source.id}-surface-node`,
    location: "node",
    surfaceMeshRef: surfaceMesh.id,
    values,
    // Reuse the source field's range so the legend and color scale stay consistent with the
    // element field's reported peak. Interpolated stresses fall within it. A safety factor may
    // not, where no element near a node has stress, but its color scale is fixed.
    min: Number.isFinite(source.min) ? source.min : finiteMin,
    max: Number.isFinite(source.max) ? source.max : finiteMax,
    samples: undefined,
    vectors: undefined
  };
}
