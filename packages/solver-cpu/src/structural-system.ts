import {
  assembleNodalLoadVectorWithDiagnostics,
  TET10_HRZ_EDGE_MASS_FRACTION,
  TET10_HRZ_VERTEX_MASS_FRACTION,
  type LoadAssemblyDiagnostics,
  type NormalizedOpenFEAModel
} from "@openfea/core";
import type { Kernel } from "@openfea/kernel";
import { findFreeMotions } from "./free-motion";
import { computeTet4Geometry } from "./geometry";
import {
  computeTet10Volume,
  TET10_NODE_COUNT
} from "./element-tet10";
import {
  assembleSparseStiffness,
  collectConstraints,
  collectElementCoordinates,
  elementNodeCountForBlock,
  enumerateFreeDofs
} from "./solver";
import { reduceCsrSystem, type CsrMatrix } from "./sparse";
import type { CpuSolverError, ElasticSupportDiagnostics, SolverHooks } from "./types";

export type PreparedStructuralSystem = {
  stiffness: CsrMatrix;
  /** Global stiffness including any elastic-support (foundation) terms. */
  fullStiffness: CsrMatrix;
  /** Foundation stiffness alone (plan 036 R1.5), so reactions include its forces. */
  supportStiffness?: CsrMatrix;
  elasticSupports?: ElasticSupportDiagnostics;
  fullLoad: Float64Array;
  load: Float64Array;
  mass: Float64Array;
  fullMass: Float64Array;
  totalMass: number;
  loadAssembly?: LoadAssemblyDiagnostics;
  connections?: {
    connectionCount: number;
    equationCount: number;
    unmatchedSourceNodes: number;
    formulation: "mortar-penalty";
    kinematics: "small_sliding";
  };
  free: Int32Array;
  constraints: Map<number, number>;
};

export function prepareStructuralSystem(
  model: NormalizedOpenFEAModel,
  boundaryConditionNames: string[],
  loadNames: string[] = [],
  hooks?: SolverHooks,
  analysisLabel: "Dynamic" | "Modal" = "Dynamic",
  massFloor = analysisLabel === "Dynamic" ? 1e-12 : 0,
  kernel?: Kernel
): { ok: true; system: PreparedStructuralSystem } | { ok: false; error: CpuSolverError } {
  const stiffness = assembleSparseStiffness(model, hooks, boundaryConditionNames, kernel);
  if (!stiffness.ok) return stiffness;
  const constraints = collectConstraints(model, boundaryConditionNames);
  if (!constraints.ok) return constraints;
  // Vibration has no meaning for a part that can drift away. In a run over time that is just motion.
  if (analysisLabel === "Modal" && findFreeMotions(model, constraints.values, boundaryConditionNames, stiffness.joint ? [stiffness.joint] : []).length) {
    return {
      ok: false,
      error: {
        code: "insufficient-modal-constraints",
        message: "The supports and contacts leave part of the model free to move. Vibration analysis needs every part held: add a support, or a tie where parts stick together."
      }
    };
  }
  const free = enumerateFreeDofs(model.counts.nodes * 3, constraints.values);
  const loadAssembly = assembleNodalLoadVectorWithDiagnostics(model, loadNames);
  if (loadAssembly.diagnostics.errors.length > 0) {
    return {
      ok: false,
      error: {
        code: loadAssembly.diagnostics.errors[0]!.code,
        message: loadAssembly.diagnostics.errors.map((error) => error.message).join("; ")
      }
    };
  }
  const fullLoad = loadAssembly.vector;
  const reduced = reduceCsrSystem(stiffness.stiffness, fullLoad, free, constraints.values);
  const lumpedMass = assembleLumpedMass(model, analysisLabel);
  if (!lumpedMass.ok) return lumpedMass;
  const reducedMass = new Float64Array(free.length);
  for (let index = 0; index < free.length; index += 1) {
    const mass = lumpedMass.dofMass[free[index]];
    if (!(mass > 0) || !Number.isFinite(mass)) {
      if (massFloor > 0 && Number.isFinite(mass)) {
        reducedMass[index] = massFloor;
        continue;
      }
      return {
        ok: false,
        error: {
          code: "invalid-lumped-mass",
          message: "Structural inertial analysis requires positive finite lumped mass at every free DOF."
        }
      };
    }
    reducedMass[index] = Math.max(mass, massFloor);
  }
  return {
    ok: true,
    system: {
      stiffness: reduced.matrix,
      fullStiffness: stiffness.stiffness,
      fullLoad,
      load: reduced.rhs,
      mass: reducedMass,
      fullMass: lumpedMass.dofMass,
      totalMass: lumpedMass.totalMass,
      ...(hasAdvancedLoadPrimitives(model, loadNames) ? { loadAssembly: loadAssembly.diagnostics } : {}),
      ...(stiffness.connections ? { connections: stiffness.connections } : {}),
      ...(stiffness.elasticSupport ? { supportStiffness: stiffness.elasticSupport.matrix, elasticSupports: stiffness.elasticSupport.diagnostics } : {}),
      free,
      constraints: constraints.values
    }
  };
}

/** Legacy result bundles omit assembly detail; expose it only for the new primitives that require balance diagnostics. */
export function hasAdvancedLoadPrimitives(model: NormalizedOpenFEAModel, loadNames: string[]): boolean {
  const selected = new Set(loadNames);
  return model.loads.some((load) => selected.has(load.name) && (
    load.type === "surfaceTraction"
    || load.type === "bodyForceDensity"
    || load.type === "remoteForce"
    || load.type === "equivalentBoltPreload"
  ));
}

export function assembleLumpedMass(model: NormalizedOpenFEAModel, analysisLabel: "Dynamic" | "Modal" = "Dynamic"):
  | { ok: true; dofMass: Float64Array; totalMass: number }
  | { ok: false; error: CpuSolverError } {
  const nodalMass = new Float64Array(model.counts.nodes);
  let totalMass = 0;
  for (const block of model.elementBlocks) {
    const nodeCount = elementNodeCountForBlock(block);
    if (nodeCount === undefined) {
      return {
        ok: false,
        error: {
          code: "unsupported-element-type",
          message: "Structural inertial analysis supports Tet4 and Tet10 element blocks."
        }
      };
    }
    const material = model.materials[block.materialIndex];
    if (!material?.density || !Number.isFinite(material.density)) {
      return {
        ok: false,
        error: {
          code: "missing-material-density",
          message: `${analysisLabel} solve requires material density.`
        }
      };
    }
    for (let offset = 0; offset < block.connectivity.length; offset += nodeCount) {
      let elementMass: number;
      if (block.type === "Tet4") {
        const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, offset, 4);
        const geometry = computeTet4Geometry(coordinates);
        if (!geometry.ok) return geometry;
        elementMass = geometry.volume * material.density;
        for (let localNode = 0; localNode < 4; localNode += 1) {
          nodalMass[block.connectivity[offset + localNode]] += elementMass / 4;
        }
      } else {
        const coordinates = collectElementCoordinates(model.nodes.coordinates, block.connectivity, offset, nodeCount);
        const volume = computeTet10Volume(coordinates);
        if (!volume.ok) return volume;
        elementMass = volume.volume * material.density;
        // HRZ lumping preserves positive Tet10 nodal masses and exact total mass.
        for (let localNode = 0; localNode < TET10_NODE_COUNT; localNode += 1) {
          const fraction = localNode < 4 ? TET10_HRZ_VERTEX_MASS_FRACTION : TET10_HRZ_EDGE_MASS_FRACTION;
          nodalMass[block.connectivity[offset + localNode]] += elementMass * fraction;
        }
      }
      totalMass += elementMass;
    }
  }
  const dofMass = new Float64Array(model.counts.nodes * 3);
  for (let node = 0; node < nodalMass.length; node += 1) {
    dofMass[node * 3] = nodalMass[node];
    dofMass[node * 3 + 1] = nodalMass[node];
    dofMass[node * 3 + 2] = nodalMass[node];
  }
  return { ok: true, dofMass, totalMass };
}

/** Full vector from free values, with `constraintScale` times the prescribed value at each constrained DOF. */
export function expandFreeVector(
  dofs: number,
  free: Int32Array,
  reduced: Float64Array,
  constraints?: Map<number, number>,
  constraintScale = 1
): Float64Array {
  const full = new Float64Array(dofs);
  for (const [dof, value] of constraints ?? []) if (value !== 0) full[dof] = constraintScale * value;
  for (let index = 0; index < free.length; index += 1) full[free[index]] = reduced[index];
  return full;
}
