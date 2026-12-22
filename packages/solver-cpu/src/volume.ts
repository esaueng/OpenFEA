import {
  solverVolumeWithOwners,
  type CoreVolumeField,
  type CoreVolumeMesh,
  type CoreVolumeResult,
  type CoreVolumeState,
  type NormalizedOpenFEAModel
} from "@openfea/core";
import { computePrincipalStressMeasures, computeVonMisesStress } from "./element";
import { stressToMpaScale } from "./units";

/** The solid mesh of a result, with where each of its nodes takes its values from. */
export type SolidMesh = {
  mesh: CoreVolumeMesh;
  /** Model node of each volume node. */
  nodeMap: number[];
  /** Material index of each volume node. */
  materials: number[];
};

const solidMeshes = new WeakMap<NormalizedOpenFEAModel, SolidMesh | null>();

/** Built once per model, so the load cases of one solve share its arrays. Null when element types are mixed. */
export function solidMeshOf(model: NormalizedOpenFEAModel): SolidMesh | null {
  const known = solidMeshes.get(model);
  if (known !== undefined) return known;
  const solid = buildSolidMesh(model);
  solidMeshes.set(model, solid);
  return solid;
}

function buildSolidMesh(model: NormalizedOpenFEAModel): SolidMesh | null {
  const owned = solverVolumeWithOwners(model);
  if (!owned) return null;
  const { volumeMesh, nodeMap, nodeBlocks } = owned;
  const materials = nodeBlocks.map((block) => model.elementBlocks[block].materialIndex);
  const scale = stressToMpaScale(model);
  const yieldStrengths = Float32Array.from(materials, (material) => (model.materials[material].yieldStrength ?? 0) * scale);
  return {
    mesh: yieldStrengths.some((value) => value > 0) ? { ...volumeMesh, yieldStrengths } : volumeMesh,
    nodeMap,
    materials
  };
}

/** A quantity known at every model node, at the volume nodes. */
export function volumeScalar({ nodeMap }: SolidMesh, field: Omit<CoreVolumeField, "values">, values: ArrayLike<number>, scale = 1): CoreVolumeField {
  return { ...field, values: Float32Array.from(nodeMap, (modelNode) => values[modelNode] * scale) };
}

/** A vector field, and its length unless `magnitudes` says otherwise. */
export function volumeVectors(
  { nodeMap }: SolidMesh,
  field: Omit<CoreVolumeField, "values">,
  vectors: Float64Array,
  scale: number,
  magnitudes?: Float64Array
): { field: CoreVolumeField; displacement: Float32Array } {
  const values = new Float32Array(nodeMap.length);
  const displacement = new Float32Array(nodeMap.length * 3);
  nodeMap.forEach((modelNode, node) => {
    const from = modelNode * 3;
    values[node] = (magnitudes ? magnitudes[modelNode] : Math.hypot(vectors[from], vectors[from + 1], vectors[from + 2])) * scale;
    for (let axis = 0; axis < 3; axis += 1) displacement[node * 3 + axis] = vectors[from + axis] * scale;
  });
  return { field: { ...field, values }, displacement };
}

/** Von Mises stress in MPa from what it is at a node of a material. */
export function volumeVonMises(model: NormalizedOpenFEAModel, { nodeMap, materials }: SolidMesh, at: (node: number, material: number) => number): CoreVolumeField {
  const scale = stressToMpaScale(model);
  return {
    type: "stress",
    component: "von_mises",
    units: "MPa",
    values: Float32Array.from(nodeMap, (modelNode, node) => at(modelNode, materials[node]) * scale)
  };
}

/** Every stress measure that the surface shows, from the same averaged nodal stress. */
export function volumeStressMeasures(
  model: NormalizedOpenFEAModel,
  solid: SolidMesh,
  stressAt: (node: number, material: number) => Float64Array
): CoreVolumeField[] {
  const scale = stressToMpaScale(model);
  const measure = (component: NonNullable<CoreVolumeField["component"]>) => ({ type: "stress" as const, component, units: "MPa", values: new Float32Array(solid.nodeMap.length) });
  const max = measure("principal_max");
  const min = measure("principal_min");
  const shear = measure("max_shear");
  solid.nodeMap.forEach((modelNode, node) => {
    const principal = computePrincipalStressMeasures(stressAt(modelNode, solid.materials[node]));
    max.values[node] = principal.principalMax * scale;
    min.values[node] = principal.principalMin * scale;
    shear.values[node] = principal.maxShear * scale;
  });
  return [volumeVonMises(model, solid, (node, material) => computeVonMisesStress(stressAt(node, material))), max, min, shear];
}

/** Mode shapes throughout the part. */
export function modesVolume(model: NormalizedOpenFEAModel, modes: { modeIndex: number; shape: Float64Array }[]): { volume?: CoreVolumeResult } {
  const solid = solidMeshOf(model);
  if (!solid) return {};
  const states = modes.map(({ modeIndex, shape }): CoreVolumeState => {
    const { field, displacement } = volumeVectors(solid, { type: "mode_shape", units: "normalized" }, shape, 1);
    return { modeIndex, fields: [field], displacement };
  });
  return { volume: { mesh: solid.mesh, states } };
}
