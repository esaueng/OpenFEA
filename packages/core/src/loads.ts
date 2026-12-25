import type {
  BearingLoadJson,
  BodyForceDensityLoadJson,
  BodyGravityLoadJson,
  ElementType,
  EquivalentBoltPreloadLoadJson,
  LoadJson,
  NormalizedOpenFEAModel,
  NodalForceLoadJson,
  OpenFEAModelJson,
  PressureLoadJson,
  RemoteForceLoadJson,
  SurfaceFacetJson,
  SurfaceForceLoadJson,
  SurfaceTractionLoadJson,
  SurfaceSetJson
} from "./model-json";
import { bearingPressure, fitCylinder, type BearingCylinder, type BearingLoadProblem, type BearingPressure } from "./bearing-load";
import { integrateFacet, type FacetIntegration } from "./facet-integration";
import {
  connectedComponents,
  elementNodeCount,
  extractBoundarySurfaceFacets,
  tet4Volume,
  tet10ShapeVolumes
} from "./mesh";
import {
  centroidSeparationTolerance,
  LOAD_EQUILIBRIUM_POLICY,
  relativeBalanceError,
  remoteGramPivotTolerance
} from "./load-policy";

export type LoadAssemblyModel = OpenFEAModelJson | NormalizedOpenFEAModel;

type LoadSurfaceFacet = Omit<SurfaceFacetJson, "nodes"> & {
  nodes: ArrayLike<number> & Iterable<number>;
};

type LoadSurfaceSet = Omit<SurfaceSetJson, "facets"> & {
  facets: ArrayLike<number> & Iterable<number>;
};

type SelectedFacet = { facet: LoadSurfaceFacet; integral: FacetIntegration };

/** Nodes whose share of the selected area is rounding noise take no part in a remote wrench. */
const MIN_NODE_AREA_FRACTION = 1e-12;

export type LoadAssemblyError = {
  code: string;
  message: string;
  loadName?: string;
};

export type LoadAssemblyPerLoadDiagnostics = {
  name: string;
  type: LoadJson["type"];
  totalAppliedForce: [number, number, number];
  totalAppliedForceMagnitude: number;
  surfaceArea?: number;
  selectedArea?: number;
  loadCentroid?: [number, number, number];
  mass?: number;
  volume?: number;
  targetForce?: [number, number, number];
  targetMoment?: [number, number, number];
  totalAppliedMoment?: [number, number, number];
  forceBalanceError?: number;
  momentBalanceError?: number;
  distribution?: "consistent_surface" | "consistent_volume" | "area_weighted_minimum_norm" | "bonded_linear_preload" | "bearing_cosine";
  approximation?: string;
  /** Bearing loads: the cylinder found in the mesh, the largest pressure, and the area that takes pressure. */
  bearing?: {
    cylinder: BearingCylinder;
    peakPressure: number;
    loadedArea: number;
    /** Resultant across the load direction, on a face that takes the load on one side only. It is part of the load. */
    sidewaysForce?: [number, number, number];
  };
};

export type LoadAssemblyDiagnostics = {
  totalAppliedForce: [number, number, number];
  totalAppliedForceMagnitude: number;
  loadCentroid?: [number, number, number];
  fixedCentroid?: [number, number, number];
  perLoad: LoadAssemblyPerLoadDiagnostics[];
  loads: LoadAssemblyPerLoadDiagnostics[];
  errors: LoadAssemblyError[];
};

export type LoadAssemblyResult = {
  force: Float64Array;
  vector: Float64Array;
  diagnostics: LoadAssemblyDiagnostics;
};

export function assembleNodalLoadVector(model: LoadAssemblyModel, stepLoadNames: string[]): Float64Array {
  const result = assembleNodalLoadVectorWithDiagnostics(model, stepLoadNames);
  if (result.diagnostics.errors.length > 0) {
    throw new Error(
      `Load assembly failed: ${result.diagnostics.errors.map((error) => error.message).join("; ")}`
    );
  }
  return result.vector;
}

export function assembleNodalLoadVectorWithDiagnostics(
  model: LoadAssemblyModel,
  stepLoadNames: string[]
): LoadAssemblyResult {
  const vector = new Float64Array((model.nodes.coordinates.length / 3) * 3);
  const perLoad: LoadAssemblyPerLoadDiagnostics[] = [];
  const diagnostics: LoadAssemblyDiagnostics = {
    totalAppliedForce: [0, 0, 0],
    totalAppliedForceMagnitude: 0,
    perLoad,
    loads: perLoad,
    errors: []
  };
  const loadByName = new Map(model.loads.map((load) => [load.name, load]));

  for (const loadName of stepLoadNames) {
    const load = loadByName.get(loadName);
    if (!load) {
      diagnostics.errors.push({
        code: "missing-load",
        loadName,
        message: `Load ${loadName} was not found.`
      });
      continue;
    }
    const loadTotal: [number, number, number] = [0, 0, 0];
    const loadDiagnostics: LoadAssemblyPerLoadDiagnostics = {
      name: load.name,
      type: load.type,
      totalAppliedForce: loadTotal,
      totalAppliedForceMagnitude: 0
    };

    if (load.type === "nodalForce") {
      assembleNodalForce(model, vector, load, loadTotal, diagnostics);
      loadDiagnostics.loadCentroid = nodeSetCentroid(model, load.nodeSet);
    } else if (load.type === "surfaceForce") {
      loadDiagnostics.surfaceArea = assembleSurfaceForce(model, vector, load, loadTotal, diagnostics);
      loadDiagnostics.selectedArea = loadDiagnostics.surfaceArea;
      loadDiagnostics.loadCentroid = surfaceSetCentroid(model, load.surfaceSet);
    } else if (load.type === "pressure") {
      loadDiagnostics.surfaceArea = assemblePressure(model, vector, load, loadTotal, diagnostics);
      loadDiagnostics.selectedArea = loadDiagnostics.surfaceArea;
      loadDiagnostics.loadCentroid = surfaceSetCentroid(model, load.surfaceSet);
    } else if (load.type === "bodyGravity") {
      loadDiagnostics.mass = assembleBodyGravity(model, vector, load, loadTotal, diagnostics);
      loadDiagnostics.loadCentroid = modelCentroid(model);
    } else if (load.type === "surfaceTraction") {
      loadDiagnostics.surfaceArea = assembleSurfaceTraction(model, vector, load, loadTotal, diagnostics);
      loadDiagnostics.selectedArea = loadDiagnostics.surfaceArea;
      loadDiagnostics.loadCentroid = surfaceSetCentroid(model, load.surfaceSet);
      loadDiagnostics.distribution = "consistent_surface";
    } else if (load.type === "bodyForceDensity") {
      const assembled = assembleBodyForceDensity(model, vector, load, loadTotal, diagnostics);
      loadDiagnostics.volume = assembled.volume;
      loadDiagnostics.loadCentroid = assembled.centroid;
      loadDiagnostics.distribution = "consistent_volume";
    } else if (load.type === "remoteForce") {
      const assembled = assembleRemoteForce(model, vector, load, loadTotal, diagnostics);
      loadDiagnostics.surfaceArea = assembled.area;
      loadDiagnostics.selectedArea = assembled.area;
      loadDiagnostics.loadCentroid = assembled.centroid;
      loadDiagnostics.targetForce = [...load.totalForce];
      loadDiagnostics.targetMoment = assembled.targetMoment;
      loadDiagnostics.totalAppliedMoment = assembled.appliedMoment;
      loadDiagnostics.forceBalanceError = assembled.forceBalanceError;
      loadDiagnostics.momentBalanceError = assembled.momentBalanceError;
      loadDiagnostics.distribution = "area_weighted_minimum_norm";
      loadDiagnostics.approximation = "Distributed wrench only; no rigid MPC coupling.";
    } else if (load.type === "bearingLoad") {
      Object.assign(loadDiagnostics, assembleBearingLoad(model, vector, load, loadTotal, diagnostics));
    } else if (load.type === "equivalentBoltPreload") {
      const assembled = assembleEquivalentBoltPreload(model, vector, load, loadTotal, diagnostics);
      loadDiagnostics.surfaceArea = assembled.area;
      loadDiagnostics.selectedArea = assembled.area;
      loadDiagnostics.loadCentroid = assembled.centroid;
      loadDiagnostics.totalAppliedMoment = assembled.appliedMoment;
      loadDiagnostics.forceBalanceError = assembled.forceBalanceError;
      loadDiagnostics.momentBalanceError = assembled.momentBalanceError;
      loadDiagnostics.distribution = "bonded_linear_preload";
      loadDiagnostics.approximation = "Bonded-linear approximation without contact, slip, or fastener stiffness.";
    } else if (load.type === "temperature") {
      loadDiagnostics.approximation = "Thermal strain adds no external force; the solver applies it.";
    } else {
      const unsupportedLoad = load as unknown as { name?: string; type?: string };
      diagnostics.errors.push({
        code: "unsupported-load-type",
        loadName: unsupportedLoad.name,
        message: `Load ${unsupportedLoad.name ?? "unknown"} has unsupported type ${unsupportedLoad.type ?? "unknown"}.`
      });
    }

    addVector(diagnostics.totalAppliedForce, loadTotal);
    loadDiagnostics.totalAppliedForceMagnitude = vectorMagnitude(loadTotal);
    diagnostics.perLoad.push(loadDiagnostics);
  }

  diagnostics.totalAppliedForceMagnitude = vectorMagnitude(diagnostics.totalAppliedForce);
  diagnostics.loadCentroid = combinedLoadCentroid(model, diagnostics.perLoad);

  return { force: vector, vector, diagnostics };
}

function assembleNodalForce(
  model: LoadAssemblyModel,
  vector: Float64Array,
  load: NodalForceLoadJson,
  loadTotal: [number, number, number],
  diagnostics: LoadAssemblyDiagnostics
): void {
  const nodeSet = model.nodeSets.find((set) => set.name === load.nodeSet);
  if (!nodeSet) {
    diagnostics.errors.push({
      code: "missing-node-set",
      loadName: load.name,
      message: `Load ${load.name} references missing node set ${load.nodeSet}.`
    });
    return;
  }

  for (const node of nodeSet.nodes) {
    addToNode(vector, node, load.vector);
    addVector(loadTotal, load.vector);
  }
}

function assembleSurfaceForce(
  model: LoadAssemblyModel,
  vector: Float64Array,
  load: SurfaceForceLoadJson,
  loadTotal: [number, number, number],
  diagnostics: LoadAssemblyDiagnostics
): number {
  const selection = resolveSurfaceSelection(model, load.surfaceSet, load.name, diagnostics);
  if (!selection) return 0;
  if (selection.area <= 0) {
    diagnostics.errors.push({
      code: "zero-surface-area",
      loadName: load.name,
      message: `Load ${load.name} references zero surface area set ${load.surfaceSet}.`
    });
    return selection.area;
  }

  for (const selected of selection.facets) distributeTraction(vector, selected, load.totalForce, loadTotal, selection.area);
  return selection.area;
}

function assemblePressure(
  model: LoadAssemblyModel,
  vector: Float64Array,
  load: PressureLoadJson,
  loadTotal: [number, number, number],
  diagnostics: LoadAssemblyDiagnostics
): number {
  const selection = resolveSurfaceSelection(model, load.surfaceSet, load.name, diagnostics);
  if (!selection) return 0;
  if (selection.area <= 0) {
    diagnostics.errors.push({
      code: "zero-surface-area",
      loadName: load.name,
      message: `Load ${load.name} references zero surface area set ${load.surfaceSet}.`
    });
    return selection.area;
  }

  const explicit = load.direction;
  const direction = explicit ? normalizeVector(explicit) : undefined;
  const elementNodesAt = elementNodesLookup(model);
  for (const selected of selection.facets) {
    const { facet, integral } = selected;
    if (integral.area <= 0) {
      diagnostics.errors.push({
        code: "zero-surface-facet-area",
        loadName: load.name,
        message: `Load ${load.name} references zero area surface facet ${facet.id}.`
      });
      continue;
    }
    if (explicit ? !direction : !(vectorMagnitude(integral.areaVector) > 0)) {
      diagnostics.errors.push({
        code: explicit ? "zero-pressure-direction" : "degenerate-facet-normal",
        loadName: load.name,
        message: explicit
          ? `Load ${load.name} has a zero pressure direction; provide a nonzero direction vector.`
          : `Load ${load.name} references facet ${facet.id} with a degenerate normal.`
      });
      continue;
    }
    if (direction) {
      distributeTraction(vector, selected, scaleVector(direction, load.pressure), loadTotal);
      continue;
    }
    // Positive pressure pushes against the outward normal.
    const scale = -load.pressure * outwardWindingSign(model, selected, elementNodesAt(facet.element));
    for (let local = 0; local < facet.nodes.length; local += 1) {
      addToNode(vector, facet.nodes[local], scaleVector([
        integral.shapeAreaVectors[local * 3],
        integral.shapeAreaVectors[local * 3 + 1],
        integral.shapeAreaVectors[local * 3 + 2]
      ], scale));
    }
    addVector(loadTotal, scaleVector(integral.areaVector, scale));
  }
  return selection.area;
}

function assembleSurfaceTraction(
  model: LoadAssemblyModel,
  vector: Float64Array,
  load: SurfaceTractionLoadJson,
  loadTotal: [number, number, number],
  diagnostics: LoadAssemblyDiagnostics
): number {
  const selection = resolveSurfaceSelection(model, load.surfaceSet, load.name, diagnostics);
  if (!selection) return 0;
  if (!(selection.area > 0)) {
    diagnostics.errors.push({
      code: "zero-surface-area",
      loadName: load.name,
      message: `Load ${load.name} references zero surface area set ${load.surfaceSet}.`
    });
    return selection.area;
  }
  for (const selected of selection.facets) {
    if (!(selected.integral.area > 0)) {
      diagnostics.errors.push({
        code: "zero-surface-facet-area",
        loadName: load.name,
        message: `Load ${load.name} references zero area surface facet ${selected.facet.id}.`
      });
      continue;
    }
    distributeTraction(vector, selected, load.traction, loadTotal);
  }
  return selection.area;
}

function assembleBodyGravity(
  model: LoadAssemblyModel,
  vector: Float64Array,
  load: BodyGravityLoadJson,
  loadTotal: [number, number, number],
  diagnostics: LoadAssemblyDiagnostics
): number {
  const materialByName = new Map(model.materials.map((material) => [material.name, material]));
  let massTotal = 0;

  for (const block of model.elementBlocks) {
    const material = materialByName.get(block.material);
    if (!material?.density || !Number.isFinite(material.density)) {
      diagnostics.errors.push({
        code: "missing-material-density",
        loadName: load.name,
        message: `Load ${load.name} requires density on material ${block.material}.`
      });
      continue;
    }

    const nodesPerElement = elementNodeCount(block.type);
    for (let offset = 0; offset + nodesPerElement <= block.connectivity.length; offset += nodesPerElement) {
      const nodes = block.connectivity.slice(offset, offset + nodesPerElement);
      const { volume, nodeVolumes } = elementNodeVolumes(model, block.type, nodes);
      if (!Number.isFinite(volume) || volume <= 0) {
        diagnostics.errors.push({
          code: "non-positive-element-volume",
          loadName: load.name,
          message: `Load ${load.name} cannot assemble bodyGravity for non-positive ${block.type} volume.`
        });
        continue;
      }
      massTotal += material.density * volume;
      distributeBodyForce(vector, nodes, nodeVolumes, scaleVector(load.acceleration, material.density), loadTotal);
    }
  }

  return massTotal;
}

function assembleBodyForceDensity(
  model: LoadAssemblyModel,
  vector: Float64Array,
  load: BodyForceDensityLoadJson,
  loadTotal: [number, number, number],
  diagnostics: LoadAssemblyDiagnostics
): { volume: number; centroid?: [number, number, number] } {
  const elementSet = model.elementSets.find((set) => set.name === load.elementSet);
  if (!elementSet) {
    diagnostics.errors.push({
      code: "missing-element-set",
      loadName: load.name,
      message: `Load ${load.name} references missing element set ${load.elementSet}.`
    });
    return { volume: 0 };
  }
  const selected = new Set(elementSet.elements);
  if (!selected.size) {
    diagnostics.errors.push({
      code: "empty-element-set",
      loadName: load.name,
      message: `Load ${load.name} references empty element set ${load.elementSet}.`
    });
    return { volume: 0 };
  }

  let globalElement = 0;
  let volumeTotal = 0;
  const weightedCentroid: [number, number, number] = [0, 0, 0];
  for (const block of model.elementBlocks) {
    const nodesPerElement = elementNodeCount(block.type);
    for (let offset = 0; offset + nodesPerElement <= block.connectivity.length; offset += nodesPerElement, globalElement += 1) {
      if (!selected.has(globalElement)) continue;
      const nodes = block.connectivity.slice(offset, offset + nodesPerElement);
      const { volume, nodeVolumes } = elementNodeVolumes(model, block.type, nodes);
      if (!Number.isFinite(volume) || volume <= 0) {
        diagnostics.errors.push({
          code: "non-positive-element-volume",
          loadName: load.name,
          message: `Load ${load.name} cannot assemble body force density for non-positive ${block.type} volume at element ${globalElement}.`
        });
        continue;
      }
      distributeBodyForce(vector, nodes, nodeVolumes, load.forceDensity, loadTotal);
      for (let localNode = 0; localNode < nodes.length; localNode += 1) {
        addVector(weightedCentroid, scaleVector(nodePoint(model, nodes[localNode]), nodeVolumes[localNode]));
      }
      volumeTotal += volume;
    }
  }
  return {
    volume: volumeTotal,
    ...(volumeTotal > 0 ? {
      centroid: [weightedCentroid[0] / volumeTotal, weightedCentroid[1] / volumeTotal, weightedCentroid[2] / volumeTotal] as [number, number, number]
    } : {})
  };
}

/** Element volume and the integral of each shape function over it. */
function elementNodeVolumes(
  model: LoadAssemblyModel,
  type: ElementType,
  nodes: ArrayLike<number>
): { volume: number; nodeVolumes: Float64Array } {
  if (type === "Tet4") {
    const volume = tet4Volume(model.nodes.coordinates, nodes);
    return { volume, nodeVolumes: new Float64Array(4).fill(volume / 4) };
  }
  const nodeVolumes = tet10ShapeVolumes(model.nodes.coordinates, nodes);
  return { volume: nodeVolumes.reduce((sum, value) => sum + value, 0), nodeVolumes };
}

function distributeBodyForce(
  vector: Float64Array,
  nodes: ArrayLike<number>,
  nodeVolumes: Float64Array,
  forceDensity: [number, number, number],
  loadTotal: [number, number, number]
): void {
  for (let localNode = 0; localNode < nodes.length; localNode += 1) {
    const nodalForce = scaleVector(forceDensity, nodeVolumes[localNode]);
    addToNode(vector, nodes[localNode], nodalForce);
    addVector(loadTotal, nodalForce);
  }
}

function assembleRemoteForce(
  model: LoadAssemblyModel,
  vector: Float64Array,
  load: RemoteForceLoadJson,
  loadTotal: [number, number, number],
  diagnostics: LoadAssemblyDiagnostics
): {
  area: number;
  centroid?: [number, number, number];
  targetMoment?: [number, number, number];
  appliedMoment?: [number, number, number];
  forceBalanceError?: number;
  momentBalanceError?: number;
} {
  const selection = resolveSurfaceSelection(model, load.surfaceSet, load.name, diagnostics);
  if (!selection) return { area: 0 };
  const geometry = surfaceSelectionGeometry(model, selection.facets);
  if (!(geometry.area > 0) || !geometry.centroid || !(geometry.characteristicLength > 0)) {
    diagnostics.errors.push({
      code: "degenerate-remote-selection",
      loadName: load.name,
      message: `Load ${load.name} requires a non-degenerate surface selection with positive area and spatial extent.`
    });
    return { area: geometry.area, centroid: geometry.centroid };
  }
  const nodeWeights = consistentSurfaceNodeWeights(selection.facets);
  const active = [...nodeWeights].filter((entry) => entry[1] > MIN_NODE_AREA_FRACTION * geometry.area);
  if (active.length < 3) {
    diagnostics.errors.push({
      code: "degenerate-remote-selection",
      loadName: load.name,
      message: `Load ${load.name} requires at least three independently positioned weighted surface nodes.`
    });
    return { area: geometry.area, centroid: geometry.centroid };
  }

  const columns = active.length * 3;
  const constraint = new Float64Array(6 * columns);
  for (let entry = 0; entry < active.length; entry += 1) {
    const node = active[entry]![0];
    const q: [number, number, number] = [
      (coordinateAt(model.nodes.coordinates, node, 0) - geometry.centroid[0]) / geometry.characteristicLength,
      (coordinateAt(model.nodes.coordinates, node, 1) - geometry.centroid[1]) / geometry.characteristicLength,
      (coordinateAt(model.nodes.coordinates, node, 2) - geometry.centroid[2]) / geometry.characteristicLength
    ];
    const column = entry * 3;
    constraint[column] = 1;
    constraint[columns + column + 1] = 1;
    constraint[2 * columns + column + 2] = 1;
    constraint[3 * columns + column + 1] = -q[2];
    constraint[3 * columns + column + 2] = q[1];
    constraint[4 * columns + column] = q[2];
    constraint[4 * columns + column + 2] = -q[0];
    constraint[5 * columns + column] = -q[1];
    constraint[5 * columns + column + 1] = q[0];
  }
  const targetMomentAtCentroid = crossVector(subtractVector(load.remotePoint, geometry.centroid), load.totalForce);
  const rightHandSide = new Float64Array([
    ...load.totalForce,
    targetMomentAtCentroid[0] / geometry.characteristicLength,
    targetMomentAtCentroid[1] / geometry.characteristicLength,
    targetMomentAtCentroid[2] / geometry.characteristicLength
  ]);
  const gram = new Float64Array(36);
  for (let row = 0; row < 6; row += 1) {
    for (let column = row; column < 6; column += 1) {
      let value = 0;
      for (let entry = 0; entry < active.length; entry += 1) {
        const normalizedWeight = active[entry]![1] / geometry.area;
        for (let component = 0; component < 3; component += 1) {
          const dof = entry * 3 + component;
          value += constraint[row * columns + dof] * normalizedWeight * constraint[column * columns + dof];
        }
      }
      gram[row * 6 + column] = value;
      gram[column * 6 + row] = value;
    }
  }
  const multipliers = solveRankChecked6x6(gram, rightHandSide);
  if (!multipliers) {
    diagnostics.errors.push({
      code: "rank-deficient-remote-selection",
      loadName: load.name,
      message: `Load ${load.name} surface selection cannot transmit an independent six-component wrench.`
    });
    return { area: geometry.area, centroid: geometry.centroid };
  }

  const appliedMoment: [number, number, number] = [0, 0, 0];
  for (let entry = 0; entry < active.length; entry += 1) {
    const [node, areaWeight] = active[entry]!;
    const normalizedWeight = areaWeight / geometry.area;
    const nodalForce: [number, number, number] = [0, 0, 0];
    for (let component = 0; component < 3; component += 1) {
      const dof = entry * 3 + component;
      for (let row = 0; row < 6; row += 1) {
        nodalForce[component] += normalizedWeight * constraint[row * columns + dof] * multipliers[row];
      }
    }
    addToNode(vector, node, nodalForce);
    addVector(loadTotal, nodalForce);
    addVector(appliedMoment, crossVector(nodePoint(model, node), nodalForce));
  }
  const targetMoment = crossVector(load.remotePoint, load.totalForce);
  const forceBalanceError = relativeVectorError(loadTotal, load.totalForce, vectorMagnitude(load.totalForce));
  const momentScale = Math.max(vectorMagnitude(load.totalForce) * geometry.characteristicLength, vectorMagnitude(targetMoment));
  const momentBalanceError = relativeVectorError(appliedMoment, targetMoment, momentScale);
  if (
    forceBalanceError > LOAD_EQUILIBRIUM_POLICY.forceBalanceRelativeTolerance ||
    momentBalanceError > LOAD_EQUILIBRIUM_POLICY.remoteMomentBalanceRelativeTolerance
  ) {
    diagnostics.errors.push({
      code: "remote-wrench-imbalance",
      loadName: load.name,
      message: `Load ${load.name} distributed wrench failed force/moment balance (force ${forceBalanceError.toExponential(3)}, moment ${momentBalanceError.toExponential(3)}).`
    });
  }
  return { area: geometry.area, centroid: geometry.centroid, targetMoment, appliedMoment, forceBalanceError, momentBalanceError };
}

function assembleBearingLoad(
  model: LoadAssemblyModel,
  vector: Float64Array,
  load: BearingLoadJson,
  loadTotal: [number, number, number],
  diagnostics: LoadAssemblyDiagnostics
): Partial<LoadAssemblyPerLoadDiagnostics> {
  const selection = resolveSurfaceSelection(model, load.surfaceSet, load.name, diagnostics);
  if (!selection) return {};
  if (!(selection.area > 0)) {
    diagnostics.errors.push({
      code: "zero-surface-area",
      loadName: load.name,
      message: `Load ${load.name} references zero surface area set ${load.surfaceSet}.`
    });
    return { surfaceArea: selection.area, selectedArea: selection.area };
  }
  const facets = selection.facets.filter(({ integral }) => integral.area > 0);
  const result = bearingPressureOnFacets(model, facets, load.totalForce);
  if (!result.ok) {
    diagnostics.errors.push({
      code: result.problem.code,
      loadName: load.name,
      message: `Bearing load ${load.name} ${result.problem.message}.`
    });
    return { surfaceArea: selection.area, selectedArea: selection.area };
  }

  const { cylinder, facetForces, peakPressure, loadedArea, sidewaysForce } = result.bearing;
  const moment: [number, number, number] = [0, 0, 0];
  facets.forEach(({ facet }, index) => {
    for (let local = 0; local < facet.nodes.length; local += 1) {
      const node = facet.nodes[local];
      const force: [number, number, number] = [facetForces[index][local * 3], facetForces[index][local * 3 + 1], facetForces[index][local * 3 + 2]];
      addToNode(vector, node, force);
      addVector(loadTotal, force);
      addVector(moment, crossVector(subtractVector(nodePoint(model, node), cylinder.center), force));
    }
  });
  const magnitude = vectorMagnitude(load.totalForce);
  return {
    surfaceArea: selection.area,
    selectedArea: selection.area,
    loadCentroid: surfaceSetCentroid(model, load.surfaceSet),
    targetForce: [...load.totalForce],
    totalAppliedMoment: moment,
    forceBalanceError: relativeVectorError(sidewaysForce ? subtractVector(loadTotal, sidewaysForce) : loadTotal, load.totalForce, magnitude),
    // A pin cannot turn its hole without friction, so the moment about the axis has to vanish.
    momentBalanceError: relativeBalanceError(Math.abs(dotVector(moment, cylinder.axis)), magnitude * cylinder.radius),
    distribution: "bearing_cosine",
    approximation: "Cosine pressure on the loaded half of the cylinder; the pin's stiffness, clearance and friction are not modelled.",
    bearing: { cylinder, peakPressure, loadedArea, ...(sidewaysForce ? { sidewaysForce } : {}) }
  };
}

type BearingPressureResult = { ok: true; bearing: BearingPressure } | { ok: false; problem: BearingLoadProblem };

function bearingPressureOnFacets(model: LoadAssemblyModel, facets: SelectedFacet[], force: [number, number, number]): BearingPressureResult {
  const elementNodesAt = elementNodesLookup(model);
  return bearingPressure(model.nodes.coordinates, facets.map((selected) => ({
    nodes: selected.facet.nodes,
    outwardSign: outwardWindingSign(model, selected, elementNodesAt(selected.facet.element))
  })), force);
}

/** The cylinder that some facets of a model make up, found from their corner nodes. Undefined when they are not on one. */
export function cylinderOnModel(model: LoadAssemblyModel, facetIds: readonly number[]): BearingCylinder | undefined {
  const elementNodesAt = elementNodesLookup(model);
  return fitCylinder(model.nodes.coordinates, facetsOfModel(model, facetIds).map((selected) => ({
    nodes: selected.facet.nodes,
    outwardSign: outwardWindingSign(model, selected, elementNodesAt(selected.facet.element))
  })));
}

/** The pressure of a bearing load on some facets of a model, or why they cannot carry it, before the load is part of the model. */
export function bearingPressureOnModel(model: LoadAssemblyModel, facetIds: readonly number[], force: [number, number, number]): BearingPressureResult {
  return bearingPressureOnFacets(model, facetsOfModel(model, facetIds), force);
}

function facetsOfModel(model: LoadAssemblyModel, facetIds: readonly number[]): SelectedFacet[] {
  const ids = new Set(facetIds);
  const surfaceFacets = (model.surfaceFacets ?? extractBoundarySurfaceFacets(model as OpenFEAModelJson)) as LoadSurfaceFacet[];
  return surfaceFacets
    .filter((facet) => ids.has(facet.id))
    .map((facet) => ({ facet, integral: facetIntegral(model, facet) }))
    .filter(({ integral }) => integral.area > 0);
}

function assembleEquivalentBoltPreload(
  model: LoadAssemblyModel,
  vector: Float64Array,
  load: EquivalentBoltPreloadLoadJson,
  loadTotal: [number, number, number],
  diagnostics: LoadAssemblyDiagnostics
): {
  area: number;
  centroid?: [number, number, number];
  appliedMoment?: [number, number, number];
  forceBalanceError?: number;
  momentBalanceError?: number;
} {
  if (connectedComponents(model).componentCount !== 1) {
    diagnostics.errors.push({
      code: "disconnected-bolt-preload",
      loadName: load.name,
      message: `Load ${load.name} requires one connected structure.`
    });
    return { area: 0 };
  }
  const selectionA = resolveSurfaceSelection(model, load.surfaceSetA, load.name, diagnostics);
  const selectionB = resolveSurfaceSelection(model, load.surfaceSetB, load.name, diagnostics);
  if (!selectionA || !selectionB) return { area: (selectionA?.area ?? 0) + (selectionB?.area ?? 0) };
  const geometryA = surfaceSelectionGeometry(model, selectionA.facets);
  const geometryB = surfaceSelectionGeometry(model, selectionB.facets);
  const axis = normalizeVector(load.axis);
  if (!(geometryA.area > 0) || !(geometryB.area > 0) || !geometryA.centroid || !geometryB.centroid || !geometryA.normal || !geometryB.normal || !axis) {
    diagnostics.errors.push({
      code: "degenerate-bolt-preload-selection",
      loadName: load.name,
      message: `Load ${load.name} requires two nonzero-area faces with valid normals and a nonzero axis.`
    });
    return { area: geometryA.area + geometryB.area };
  }
  if (dotVector(geometryA.normal, geometryB.normal) > -0.5) {
    diagnostics.errors.push({
      code: "bolt-preload-normals-not-opposed",
      loadName: load.name,
      message: `Load ${load.name} requires opposed face normals.`
    });
    return { area: geometryA.area + geometryB.area };
  }
  const separation = subtractVector(geometryB.centroid, geometryA.centroid);
  const separationLength = vectorMagnitude(separation);
  const separationDirection = normalizeVector(separation);
  const separationTolerance = centroidSeparationTolerance(geometryA.characteristicLength, geometryB.characteristicLength);
  if (!(separationLength > separationTolerance) || !separationDirection || dotVector(separationDirection, axis) <= 0.5) {
    diagnostics.errors.push({
      code: "invalid-bolt-preload-axis",
      loadName: load.name,
      message: `Load ${load.name} requires separated centroids and an axis pointing from surface A toward surface B.`
    });
    return { area: geometryA.area + geometryB.area };
  }
  const appliedMoment: [number, number, number] = [0, 0, 0];
  distributeTotalSurfaceForce(model, vector, selectionA.facets, scaleVector(axis, load.preloadForce), loadTotal, appliedMoment);
  distributeTotalSurfaceForce(model, vector, selectionB.facets, scaleVector(axis, -load.preloadForce), loadTotal, appliedMoment);
  const forceBalanceError = relativeBalanceError(vectorMagnitude(loadTotal), 2 * load.preloadForce);
  const momentBalanceError = relativeBalanceError(vectorMagnitude(appliedMoment), load.preloadForce * separationLength);
  if (
    forceBalanceError > LOAD_EQUILIBRIUM_POLICY.forceBalanceRelativeTolerance ||
    momentBalanceError > LOAD_EQUILIBRIUM_POLICY.preloadMomentBalanceRelativeTolerance
  ) {
    diagnostics.errors.push({
      code: "bolt-preload-imbalance",
      loadName: load.name,
      message: `Load ${load.name} preload pair failed force/moment balance.`
    });
  }
  return {
    area: geometryA.area + geometryB.area,
    centroid: scaleVector(addVectors(geometryA.centroid, geometryB.centroid), 0.5),
    appliedMoment,
    forceBalanceError,
    momentBalanceError
  };
}

function resolveSurfaceSelection(
  model: LoadAssemblyModel,
  surfaceSetName: string,
  loadName: string,
  diagnostics: LoadAssemblyDiagnostics
): { facets: SelectedFacet[]; area: number } | undefined {
  const surfaceSet = model.surfaceSets?.find((set) => set.name === surfaceSetName) as LoadSurfaceSet | undefined;
  if (!surfaceSet) {
    diagnostics.errors.push({
      code: "missing-surface-set",
      loadName,
      message: `Load ${loadName} references missing surface set ${surfaceSetName}.`
    });
    return undefined;
  }

  const surfaceFacets = (model.surfaceFacets ?? extractBoundarySurfaceFacets(model as OpenFEAModelJson)) as LoadSurfaceFacet[];
  const facetById = new Map(surfaceFacets.map((facet) => [facet.id, facet]));
  const facets: SelectedFacet[] = [];
  let area = 0;

  for (const facetId of surfaceSet.facets) {
    const facet = facetById.get(facetId);
    if (!facet) {
      diagnostics.errors.push({
        code: "missing-surface-facet",
        loadName,
        message: `Load ${loadName} references missing surface facet ${facetId}.`
      });
      continue;
    }
    const integral = facetIntegral(model, facet);
    facets.push({ facet, integral });
    area += integral.area;
  }

  return { facets, area };
}

function surfaceSelectionGeometry(
  model: LoadAssemblyModel,
  facets: SelectedFacet[]
): { area: number; centroid?: [number, number, number]; normal?: [number, number, number]; characteristicLength: number } {
  let area = 0;
  const centroidAccumulator: [number, number, number] = [0, 0, 0];
  const normalAccumulator: [number, number, number] = [0, 0, 0];
  const nodes = new Set<number>();
  for (const { facet, integral } of facets) {
    if (!(integral.area > 0)) continue;
    area += integral.area;
    addVector(centroidAccumulator, scaleVector(integral.centroid, integral.area));
    addVector(normalAccumulator, facet.normal ? scaleVector(facet.normal, integral.area) : integral.areaVector);
    for (const node of facet.nodes) nodes.add(node);
  }
  if (!(area > 0)) return { area, characteristicLength: 0 };
  const centroid: [number, number, number] = [
    centroidAccumulator[0] / area,
    centroidAccumulator[1] / area,
    centroidAccumulator[2] / area
  ];
  let characteristicLength = 0;
  for (const node of nodes) {
    characteristicLength = Math.max(characteristicLength, vectorMagnitude(subtractVector(nodePoint(model, node), centroid)));
  }
  const normal = normalizeVector(normalAccumulator);
  return { area, centroid, ...(normal ? { normal } : {}), characteristicLength };
}

/** Integral of each node's shape function over the selected facets. */
function consistentSurfaceNodeWeights(facets: SelectedFacet[]): Map<number, number> {
  const weights = new Map<number, number>();
  for (const { facet, integral } of facets) {
    for (let local = 0; local < facet.nodes.length; local += 1) {
      const node = facet.nodes[local];
      weights.set(node, (weights.get(node) ?? 0) + integral.shapeAreas[local]);
    }
  }
  return weights;
}

function distributeTotalSurfaceForce(
  model: LoadAssemblyModel,
  vector: Float64Array,
  facets: SelectedFacet[],
  totalForce: [number, number, number],
  loadTotal: [number, number, number],
  appliedMoment: [number, number, number]
): void {
  const weights = consistentSurfaceNodeWeights(facets);
  let area = 0;
  for (const weight of weights.values()) area += weight;
  if (!(area > 0)) return;
  for (const [node, weight] of weights) {
    const nodalForce = scaleVector(totalForce, weight / area);
    addToNode(vector, node, nodalForce);
    addVector(loadTotal, nodalForce);
    addVector(appliedMoment, crossVector(nodePoint(model, node), nodalForce));
  }
}

function solveRankChecked6x6(matrix: Float64Array, rightHandSide: Float64Array): Float64Array | null {
  const size = 6;
  const a = new Float64Array(matrix);
  const b = new Float64Array(rightHandSide);
  let matrixScale = 0;
  for (const value of a) matrixScale = Math.max(matrixScale, Math.abs(value));
  const pivotTolerance = remoteGramPivotTolerance(matrixScale);
  for (let column = 0; column < size; column += 1) {
    let pivotRow = column;
    let pivotMagnitude = Math.abs(a[column * size + column] ?? 0);
    for (let row = column + 1; row < size; row += 1) {
      const candidate = Math.abs(a[row * size + column] ?? 0);
      if (candidate > pivotMagnitude) {
        pivotMagnitude = candidate;
        pivotRow = row;
      }
    }
    if (!(pivotMagnitude > pivotTolerance)) return null;
    if (pivotRow !== column) {
      for (let entry = column; entry < size; entry += 1) {
        const current = a[column * size + entry] ?? 0;
        a[column * size + entry] = a[pivotRow * size + entry] ?? 0;
        a[pivotRow * size + entry] = current;
      }
      const current = b[column] ?? 0;
      b[column] = b[pivotRow] ?? 0;
      b[pivotRow] = current;
    }
    const pivot = a[column * size + column] ?? 0;
    for (let row = column + 1; row < size; row += 1) {
      const factor = (a[row * size + column] ?? 0) / pivot;
      a[row * size + column] = 0;
      for (let entry = column + 1; entry < size; entry += 1) {
        a[row * size + entry] = (a[row * size + entry] ?? 0) - factor * (a[column * size + entry] ?? 0);
      }
      b[row] = (b[row] ?? 0) - factor * (b[column] ?? 0);
    }
  }
  const solution = new Float64Array(size);
  for (let row = size - 1; row >= 0; row -= 1) {
    let value = b[row] ?? 0;
    for (let column = row + 1; column < size; column += 1) {
      value -= (a[row * size + column] ?? 0) * (solution[column] ?? 0);
    }
    const pivot = a[row * size + row] ?? 0;
    if (!(Math.abs(pivot) > pivotTolerance)) return null;
    solution[row] = value / pivot;
  }
  return [...solution].every(Number.isFinite) ? solution : null;
}

/** Adds `force` per `referenceArea` of facet through the facet's shape functions. */
function distributeTraction(
  vector: Float64Array,
  { facet, integral }: SelectedFacet,
  force: [number, number, number],
  loadTotal: [number, number, number],
  referenceArea = 1
): void {
  for (let local = 0; local < facet.nodes.length; local += 1) {
    addToNode(vector, facet.nodes[local], scaleVector(force, integral.shapeAreas[local] / referenceArea));
  }
  addVector(loadTotal, scaleVector(force, integral.area / referenceArea));
}

/** Integrals over the facet as meshed. A facet stored without area, or one that is no triangle, carries no load. */
function facetIntegral(model: LoadAssemblyModel, facet: LoadSurfaceFacet): FacetIntegration {
  const isTriangle = facet.nodes.length === 3 || facet.nodes.length === 6;
  if (!isTriangle || (facet.area !== undefined && !(facet.area > 0))) {
    return {
      area: 0,
      areaVector: [0, 0, 0],
      centroid: centroidForNodes(model, Array.from(facet.nodes)) ?? [0, 0, 0],
      shapeAreas: new Float64Array(facet.nodes.length),
      shapeAreaVectors: new Float64Array(facet.nodes.length * 3)
    };
  }
  return integrateFacet(model.nodes.coordinates, facet.nodes);
}

/**
 * +1 when the facet's node winding points out of the material, −1 when it
 * points in. Mesh generators orient surface triangles by the CAD face, which
 * can face into the solid, so the owning element decides; the stored normal
 * counts only for a facet that is not on its element. The corners tell the
 * winding: the mean normal of a strongly curved facet can point the other way.
 */
function outwardWindingSign(
  model: LoadAssemblyModel,
  { facet }: SelectedFacet,
  elementNodes: ArrayLike<number> | undefined
): 1 | -1 {
  const elementCorners = Array.from(elementNodes ?? []).slice(0, 4);
  const facetCorners = Array.from(facet.nodes).slice(0, 3);
  const elementCentroid = centroidForNodes(model, elementCorners);
  const facetCentroid = centroidForNodes(model, facetCorners);
  const onElement = facetCorners.every((node) => elementCorners.includes(node));
  const outward = elementCentroid && facetCentroid && onElement
    ? subtractVector(facetCentroid, elementCentroid)
    : facet.normal;
  if (!outward) return 1;
  const [a, b, c] = facetCorners.map((node) => [0, 1, 2].map((component) => coordinateAt(model.nodes.coordinates, node, component)) as [number, number, number]);
  return dotVector(outward, crossVector(subtractVector(b, a), subtractVector(c, a))) < 0 ? -1 : 1;
}

/** Connectivity of an element by its index through all blocks. */
function elementNodesLookup(model: LoadAssemblyModel): (element: number) => ArrayLike<number> | undefined {
  const blocks: Array<{ first: number; count: number; nodesPerElement: number; connectivity: ArrayLike<number> & { slice(start: number, end: number): ArrayLike<number> } }> = [];
  let first = 0;
  for (const block of model.elementBlocks) {
    const nodesPerElement = elementNodeCount(block.type);
    const count = Math.floor(block.connectivity.length / nodesPerElement);
    blocks.push({ first, count, nodesPerElement, connectivity: block.connectivity });
    first += count;
  }
  return (element) => {
    const block = blocks.find((candidate) => element >= candidate.first && element < candidate.first + candidate.count);
    if (!block) return undefined;
    const offset = (element - block.first) * block.nodesPerElement;
    return block.connectivity.slice(offset, offset + block.nodesPerElement);
  };
}

function addToNode(vector: Float64Array, node: number, force: [number, number, number]): void {
  vector[node * 3] += force[0];
  vector[node * 3 + 1] += force[1];
  vector[node * 3 + 2] += force[2];
}

function addVector(target: [number, number, number], value: [number, number, number]): void {
  target[0] += value[0];
  target[1] += value[1];
  target[2] += value[2];
}

function nodeSetCentroid(model: LoadAssemblyModel, nodeSetName: string): [number, number, number] | undefined {
  const nodeSet = model.nodeSets.find((set) => set.name === nodeSetName);
  return nodeSet ? centroidForNodes(model, Array.from(nodeSet.nodes)) : undefined;
}

function surfaceSetCentroid(model: LoadAssemblyModel, surfaceSetName: string): [number, number, number] | undefined {
  const surfaceSet = model.surfaceSets?.find((set) => set.name === surfaceSetName);
  if (!surfaceSet) return undefined;
  const surfaceFacets = (model.surfaceFacets ?? extractBoundarySurfaceFacets(model as OpenFEAModelJson)) as LoadSurfaceFacet[];
  const facetById = new Map(surfaceFacets.map((facet) => [facet.id, facet]));
  const nodes = new Set<number>();
  for (const facetId of surfaceSet.facets) {
    for (const node of facetById.get(facetId)?.nodes ?? []) nodes.add(node);
  }
  return centroidForNodes(model, [...nodes]);
}

function modelCentroid(model: LoadAssemblyModel): [number, number, number] {
  return centroidForNodes(
    model,
    Array.from({ length: model.nodes.coordinates.length / 3 }, (_value, node) => node)
  ) ?? [0, 0, 0];
}

function combinedLoadCentroid(
  model: LoadAssemblyModel,
  perLoad: LoadAssemblyPerLoadDiagnostics[]
): [number, number, number] | undefined {
  let totalWeight = 0;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const load of perLoad) {
    if (!load.loadCentroid) continue;
    const weight = Math.max(load.totalAppliedForceMagnitude, 1);
    x += load.loadCentroid[0] * weight;
    y += load.loadCentroid[1] * weight;
    z += load.loadCentroid[2] * weight;
    totalWeight += weight;
  }
  if (totalWeight > 0) return [x / totalWeight, y / totalWeight, z / totalWeight];
  return model.nodes.coordinates.length > 0 ? modelCentroid(model) : undefined;
}

function centroidForNodes(model: LoadAssemblyModel, nodes: number[]): [number, number, number] | undefined {
  if (nodes.length === 0) return undefined;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const node of nodes) {
    x += coordinateAt(model.nodes.coordinates, node, 0);
    y += coordinateAt(model.nodes.coordinates, node, 1);
    z += coordinateAt(model.nodes.coordinates, node, 2);
  }
  return [x / nodes.length, y / nodes.length, z / nodes.length];
}

function vectorMagnitude(vector: [number, number, number]): number {
  return Math.hypot(vector[0], vector[1], vector[2]);
}

function scaleVector(vector: [number, number, number], scale: number): [number, number, number] {
  return [vector[0] * scale, vector[1] * scale, vector[2] * scale];
}

function addVectors(left: [number, number, number], right: [number, number, number]): [number, number, number] {
  return [left[0] + right[0], left[1] + right[1], left[2] + right[2]];
}

function subtractVector(left: [number, number, number], right: [number, number, number]): [number, number, number] {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
}

function crossVector(left: [number, number, number], right: [number, number, number]): [number, number, number] {
  return [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0]
  ];
}

function dotVector(left: [number, number, number], right: [number, number, number]): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function normalizeVector(vector: [number, number, number]): [number, number, number] | undefined {
  const magnitude = vectorMagnitude(vector);
  return magnitude > 0 && Number.isFinite(magnitude) ? scaleVector(vector, 1 / magnitude) : undefined;
}

function nodePoint(model: LoadAssemblyModel, node: number): [number, number, number] {
  return [
    coordinateAt(model.nodes.coordinates, node, 0),
    coordinateAt(model.nodes.coordinates, node, 1),
    coordinateAt(model.nodes.coordinates, node, 2)
  ];
}

function relativeVectorError(
  actual: [number, number, number],
  expected: [number, number, number],
  scale: number
): number {
  return relativeBalanceError(vectorMagnitude(subtractVector(actual, expected)), scale);
}

function coordinateAt(coordinates: ArrayLike<number>, node: number, component: number): number {
  return coordinates[node * 3 + component] ?? 0;
}
