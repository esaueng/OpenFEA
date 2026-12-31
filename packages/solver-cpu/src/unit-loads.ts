import type { NormalizedOpenFEAModel, SolverSurfaceMesh } from "@openfea/core";
import { TET10_EDGE_VERTICES, TET10_NODE_COUNT, TET10_NODE_FROM_GAUSS } from "./element-tet10";
import { FREE_MOTION_ERROR } from "./free-motion";
import { LinearSystem, nodesOfFreeDofs } from "./linear-system";
import { indexMaterialNodes } from "./recovery";
import { recoverSurfaceStress, surfaceByMaterial } from "./results";
import {
  assembleLoadTerms,
  getNormalizedModel,
  prepareStaticLinearTetSystem,
  type AppliedLoads,
  type LoadTerm,
  type PreparedStaticLinearTetSystem
} from "./solver";
import { reduceCsrRhs } from "./sparse";
import { cornerGradients, elementGradients, type ElementGradients } from "./stress-history";
import { elementThermalStrain } from "./thermal-strain";
import type { CpuSolverError, CpuSolverInput, CpuSolverOptions } from "./types";
import { lengthToMmScale, stressToMpaScale } from "./units";

/** Values per element corner in `UnitField.cornerStress`. */
export const CORNER_STRESSES = 5;

/**
 * What one load does to the part. Every value is linear in the load, so the
 * fields of several loads can be multiplied and added up; von Mises stress
 * cannot, and is worked out from the sum.
 */
export type UnitField = {
  /** x, y and z of every node of the mesh, in mm. */
  displacement: Float64Array;
  /**
   * xx - yy, yy - zz, xy, yz and xz at each corner of every element, in MPa and
   * not averaged. Von Mises stress reads no more of the six components, and in
   * a linear element it is highest at a corner: four of a Tet10, one of a Tet4,
   * whose stress is the same everywhere.
   */
  cornerStress: Float64Array;
  /** xx, yy, zz, xy, yz and xz at every node of the solver surface, in MPa, averaged as in a run. */
  surfaceStress: Float64Array;
};

type UnitFieldResult = { ok: true; field: UnitField } | { ok: false; error: CpuSolverError };

/**
 * Solves the loads of a linear static model one by one on one factorization,
 * for results that are added up instead of solved. Free it with `dispose`.
 */
export class UnitLoads {
  private constructor(
    private readonly prepared: PreparedStaticLinearTetSystem,
    private readonly system: LinearSystem,
    private readonly gradients: ElementGradients,
    private readonly surface: ReturnType<typeof surfaceByMaterial>,
    private readonly options: CpuSolverOptions
  ) {}

  /**
   * Refuses a part that can move freely, whose loads may only balance together,
   * and one whose factor does not fit in memory.
   */
  static create(input: CpuSolverInput, boundaryConditionNames: string[], options: CpuSolverOptions = {}): { ok: true; loads: UnitLoads } | { ok: false; error: CpuSolverError } {
    const prepared = prepareStaticLinearTetSystem(input, boundaryConditionNames, { ...options, linearSolver: "direct" });
    if (!prepared.ok) return prepared;
    const { system } = prepared;
    if (system.freeMotions.length > 0) return { ok: false, error: FREE_MOTION_ERROR };
    const gradients = elementGradients(system.model);
    if (!gradients.ok) return gradients;
    const linear = LinearSystem.create(system.reducedStiffness, nodesOfFreeDofs(system.free), { linearSolver: "direct", kernel: options.kernel, hooks: options.hooks });
    if (!linear.ok) return linear;
    if (linear.system.singular) {
      linear.system.dispose();
      return { ok: false, error: FREE_MOTION_ERROR };
    }
    return { ok: true, loads: new UnitLoads(system, linear.system, gradients, surfaceByMaterial(system.model), options) };
  }

  get surfaceMesh(): SolverSurfaceMesh {
    return this.surface.surfaceMesh;
  }

  /**
   * What the prescribed displacements do without any load, or undefined where
   * all supports hold still. It belongs to every sum once, whatever the loads.
   */
  base(): UnitFieldResult | undefined {
    const { constraints, model } = this.prepared;
    if ([...constraints.values()].every((value) => value === 0)) return undefined;
    return this.solveFor(model, { forces: new Float64Array(this.prepared.dofs), temperatureChange: undefined }, constraints);
  }

  /**
   * What some loads do with the supports held still. They are looked up in
   * `input`, which must have the mesh, stiffness, supports and connections of
   * the model this was made for.
   */
  solve(loads: readonly LoadTerm[], input: CpuSolverInput = this.prepared.model): UnitFieldResult {
    const normalized = getNormalizedModel(input);
    if (!normalized.ok) return normalized;
    const { model } = normalized;
    const { counts } = this.prepared.model;
    if (model.counts.nodes !== counts.nodes || model.counts.elements !== counts.elements) {
      return { ok: false, error: { code: "other-mesh", message: "These loads are of another mesh." } };
    }
    const applied = assembleLoadTerms(model, loads, this.options.kernel);
    if (!applied.ok) return applied;
    const still = new Map([...this.prepared.constraints.keys()].map((dof) => [dof, 0]));
    return this.solveFor(model, applied, still);
  }

  dispose(): void {
    this.system.dispose();
  }

  private solveFor(model: NormalizedOpenFEAModel, { forces, temperatureChange }: AppliedLoads, constraints: Map<number, number>): UnitFieldResult {
    const { stiffness, free, dofs } = this.prepared;
    const solved = this.system.solve(reduceCsrRhs(stiffness, forces, free, constraints), { hooks: this.options.hooks });
    if (!solved.ok) return { ok: false, error: solved.error };
    const displacement = new Float64Array(dofs);
    for (const [dof, value] of constraints) displacement[dof] = value;
    free.forEach((dof, index) => { displacement[dof] = solved.solution[index]; });
    const { cornerStress, nodal } = recoverUnitStress(model, displacement, this.gradients, temperatureChange);
    const { tensors } = recoverSurfaceStress(model, this.surface.surfaceMesh, this.surface.surfaceMaterials, nodal, this.options.visualizationSmoothing);
    const [toMm, toMpa] = [lengthToMmScale(model), stressToMpaScale(model)];
    return {
      ok: true,
      field: {
        displacement: displacement.map((value) => value * toMm),
        cornerStress: cornerStress.map((value) => value * toMpa),
        surfaceStress: tensors.map((value) => value * toMpa)
      }
    };
  }
}

/** The stress of `recoverElementResults` at the element corners and averaged at the nodes, without its other measures. */
function recoverUnitStress(model: NormalizedOpenFEAModel, displacement: Float64Array, { gradients, curved, volumes }: ElementGradients, temperatureChange?: Float64Array) {
  const cornersOf = (type: "Tet4" | "Tet10") => (type === "Tet4" ? 1 : 4);
  const cornerCount = model.elementBlocks.reduce((sum, { type, connectivity }) => sum + cornersOf(type) * connectivity.length / (type === "Tet4" ? 4 : TET10_NODE_COUNT), 0);
  const cornerStress = new Float64Array(cornerCount * CORNER_STRESSES);
  const materialNodes = indexMaterialNodes(model);
  const averaged = new Float64Array(materialNodes.count * 6);
  const weight = new Float64Array(materialNodes.count);
  const slopes = new Float64Array(36);
  const gradient = new Float64Array(36);
  const stress = new Float64Array(24);
  let element = 0;
  let base = 0;
  let next = 0;
  for (const block of model.elementBlocks) {
    const { type, connectivity, materialIndex } = block;
    const { youngModulus, poissonRatio } = model.materials[materialIndex];
    const shear = youngModulus / (2 * (1 + poissonRatio));
    const lame = (youngModulus * poissonRatio) / ((1 + poissonRatio) * (1 - 2 * poissonRatio));
    const nodeCount = type === "Tet4" ? 4 : TET10_NODE_COUNT;
    const corners = cornersOf(type);
    const average = (node: number, first: number, second: number) => {
      const entry = materialNodes.entry(node, materialIndex);
      weight[entry] += volumes[element];
      for (let component = 0; component < 6; component += 1) averaged[entry * 6 + component] += volumes[element] * (stress[first * 6 + component] + stress[second * 6 + component]) / 2;
    };
    for (let offset = 0; offset < connectivity.length; offset += nodeCount, element += 1) {
      base = cornerGradients(gradient, slopes, displacement, connectivity, offset, corners, curved[element] === 1, gradients, base);
      const expansion = temperatureChange && elementThermalStrain(model, block, offset, temperatureChange);
      for (let corner = 0; corner < corners; corner += 1) {
        const at = corner * 9;
        const [x, y, z] = [gradient[at], gradient[at + 4], gradient[at + 8]];
        // A Tet10 has the thermal strain of its Gauss points, carried to the corners as its strain is.
        const thermal = !expansion ? 0 : type === "Tet4" ? expansion[0] : TET10_NODE_FROM_GAUSS[corner].reduce((sum, share, point) => sum + share * expansion[point + 1], 0);
        const pressure = lame * (x + y + z) - (3 * lame + 2 * shear) * thermal;
        const [xy, yz, xz] = [shear * (gradient[at + 1] + gradient[at + 3]), shear * (gradient[at + 5] + gradient[at + 7]), shear * (gradient[at + 2] + gradient[at + 6])];
        stress.set([2 * shear * x + pressure, 2 * shear * y + pressure, 2 * shear * z + pressure, xy, yz, xz], corner * 6);
        cornerStress.set([2 * shear * (x - y), 2 * shear * (y - z), xy, yz, xz], next);
        next += CORNER_STRESSES;
      }
      for (let local = 0; local < nodeCount; local += 1) {
        const [first, second] = type === "Tet4" ? [0, 0] : local < 4 ? [local, local] : TET10_EDGE_VERTICES[local - 4];
        average(connectivity[offset + local], first, second);
      }
    }
  }
  for (let entry = 0; entry < materialNodes.count; entry += 1) {
    if (!(weight[entry] > 0)) continue;
    for (let component = 0; component < 6; component += 1) averaged[entry * 6 + component] /= weight[entry];
  }
  const nodes = model.counts.nodes;
  return {
    cornerStress,
    nodal: {
      nodalStress: averaged.subarray(0, nodes * 6),
      ...(materialNodes.count > nodes ? {
        interfaceNodalStress: {
          nodes: Int32Array.from(materialNodes.interfaceNodes),
          materialIndices: Int32Array.from(materialNodes.interfaceMaterials),
          stress: averaged.subarray(nodes * 6)
        }
      } : {})
    }
  };
}
