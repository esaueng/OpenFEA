import type { NormalizedElementBlock, NormalizedOpenFEAModel } from "@openfea/core";
import { InvalidElementError, type Kernel } from "@openfea/kernel";
import { TET10_GAUSS_POINTS } from "./element-tet10";
import { sharedKernel } from "./linear-system";
import { explainInvalidElement, solidMeshForKernel } from "./stiffness-assembly";
import type { CpuSolverError } from "./types";

/** T − T_ref at every node from the active temperature loads, or undefined without one. */
export function nodalTemperatureChange(model: NormalizedOpenFEAModel, loadNames: readonly string[]): Float64Array | undefined {
  let change: Float64Array | undefined;
  for (const load of model.loads) {
    if (load.type !== "temperature" || !loadNames.includes(load.name)) continue;
    change ??= new Float64Array(model.counts.nodes);
    for (let node = 0; node < change.length; node += 1) {
      const temperature = typeof load.temperature === "number" ? load.temperature : load.temperature[node];
      change[node] += temperature - load.referenceTemperature;
    }
  }
  return change;
}

/** Nodal forces that fully resist the thermal strain, ∫ Bᵀ D α ΔT dV. They sum to zero. */
export function thermalStrainForces(model: NormalizedOpenFEAModel, change: Float64Array, kernel?: Kernel):
  | { ok: true; forces: Float64Array }
  | { ok: false; error: CpuSolverError } {
  const solidMesh = solidMeshForKernel(model);
  if (!solidMesh.ok) return solidMesh;
  const solid = (kernel?.usable ? kernel : sharedKernel()).createSolid(solidMesh.mesh);
  try {
    return { ok: true, forces: solid.thermalLoad(change) };
  } catch (error) {
    if (!(error instanceof InvalidElementError)) throw error;
    return { ok: false, error: explainInvalidElement(solidMesh.mesh, error.elementIndex) };
  } finally {
    solid.dispose();
  }
}

const quadratic = (l: readonly number[]) => [
  ...l.map((value) => value * (2 * value - 1)),
  ...[[0, 1], [1, 2], [0, 2], [0, 3], [1, 3], [2, 3]].map(([a, b]) => 4 * l[a] * l[b])
];
const CENTROID = [0.25, 0.25, 0.25, 0.25];
/** Shape functions at the centroid, then at each Gauss point of a Tet10. */
const TET4_SHAPES = [CENTROID];
const TET10_SHAPES = [CENTROID, ...TET10_GAUSS_POINTS].map(quadratic);

/** α ΔT of one element at its centroid, then at its Gauss points (Tet10 only). */
export function elementThermalStrain(
  model: NormalizedOpenFEAModel,
  block: NormalizedElementBlock,
  offset: number,
  change: Float64Array
): number[] {
  const expansion = model.materials[block.materialIndex].thermalExpansion ?? 0;
  return (block.type === "Tet4" ? TET4_SHAPES : TET10_SHAPES).map((shape) => {
    let interpolated = 0;
    for (let local = 0; local < shape.length; local += 1) interpolated += shape[local] * change[block.connectivity[offset + local]];
    return expansion * interpolated;
  });
}
