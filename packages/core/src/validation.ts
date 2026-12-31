import {
  MAX_MODE_COUNT,
  OPENFEA_LEGACY_MODEL_SCHEMA_VERSION,
  OPENFEA_MODEL_SCHEMA,
  OPENFEA_MODEL_SCHEMA_VERSION,
  OPENFEA_OLDEST_MODEL_SCHEMA_VERSION,
  OPENFEA_PREVIOUS_MODEL_SCHEMA_VERSION,
  type OpenFEAModelJson,
  type ElementType,
  type ValidationIssue,
  type ValidationReport
} from "./model-json";
import { assembleNodalLoadVectorWithDiagnostics } from "./loads";
import { elementFaces, extractBoundarySurfaceFacets, nodeSetFromSurfaceSet, orphanNodes } from "./mesh";
import { computeTet4SignedVolume, connectedComponents, nodesPerElement } from "./topology";

const COMPONENTS = new Set(["x", "y", "z"]);
const ELEMENT_TYPES = new Set(["Tet4", "Tet10"]);
const DYNAMIC_PROFILES = new Set(["step", "ramp", "quasi_static", "half_sine", "sinusoidal"]);
/** Room for a Tet4 mesh of the largest model the solvers take: 1,000,000 DOF have about 1,900,000 elements. */
export const MAX_CORE_MODEL_ELEMENTS = 2_400_000;

export function validateModelJson(input: unknown): ValidationReport {
  const errors: ValidationIssue[] = [];

  if (!isRecord(input)) {
    return report([
      {
        code: "invalid-model",
        message: "Model must be an object.",
        path: "$"
      }
    ]);
  }

  if (input.schema !== OPENFEA_MODEL_SCHEMA) {
    errors.push(issue("invalid-schema", "Model schema must be opencae.model.", "$.schema"));
  }

  if (
    input.schemaVersion !== OPENFEA_MODEL_SCHEMA_VERSION &&
    input.schemaVersion !== OPENFEA_PREVIOUS_MODEL_SCHEMA_VERSION &&
    input.schemaVersion !== OPENFEA_LEGACY_MODEL_SCHEMA_VERSION &&
    input.schemaVersion !== OPENFEA_OLDEST_MODEL_SCHEMA_VERSION
  ) {
    errors.push(
      issue("invalid-schema-version", "Model schemaVersion must be 0.1.0, 0.2.0, 0.3.0, or 0.4.0.", "$.schemaVersion")
    );
  }

  const coordinates = isRecord(input.nodes) ? input.nodes.coordinates : undefined;
  const nodeCount = validateCoordinates(coordinates, errors);
  const materials = validateMaterials(input.materials, errors);
  const materialNames = new Set(materials.names);
  const elementValidation = validateElementBlocks(
    input.elementBlocks,
    coordinates,
    nodeCount,
    materialNames,
    errors
  );
  const nodeSetNames = validateNodeSets(input.nodeSets, nodeCount, errors);
  const elementSetNames = validateElementSets(input.elementSets, elementValidation.totalElements, errors);
  const surfaceFacetIds = validateSurfaceFacets(input.surfaceFacets, elementValidation.elements, nodeCount, errors);
  const surfaceSetNames = validateSurfaceSets(input.surfaceSets, surfaceFacetIds, errors);
  const boundaryConditionNames = validateBoundaryConditions(input.boundaryConditions, nodeSetNames, surfaceSetNames, errors);
  const loadTypes = validateLoads(input.loads, nodeSetNames, elementSetNames, surfaceSetNames, input.schemaVersion, nodeCount, errors);
  validateSteps(input.steps, boundaryConditionNames, new Set(loadTypes.keys()), loadTypes, errors);
  validateThermalSchemaVersion(input.schemaVersion, input.boundaryConditions, input.loads, input.steps, errors);
  validateConditionSteps(input.boundaryConditions, input.steps, errors);
  validateCoordinateSystem(input.coordinateSystem, errors);
  validateMeshProvenance(input.meshProvenance, errors);
  validateMeshConnections(input.meshConnections, surfaceSetNames, errors);
  validateInertialMaterialDensity(input.steps, input.elementBlocks, materials.densityByName, errors);
  validateThermalMaterialConductivity(input.steps, input.elementBlocks, materials.conductivityByName, errors);
  validateThermalExpansion(input, loadTypes, errors);

  if (elementValidation.connectivityOk && elementValidation.totalElements > 1) {
    const components = connectedComponents({ elementBlocks: elementValidation.blocks });
    validateMeshConnectionCoverage(input.meshConnections, input.surfaceSets, input.surfaceFacets, components, errors);
  }

  return report(errors);
}

export type CoreModelPreflightOptions = {
  stepIndex?: number;
  requireSurfaceSelections?: boolean;
};

export type CoreModelPreflightDiagnostics = {
  nodeCount: number;
  elementCount: number;
  surfaceFacetCount: number;
  connectedComponentCount: number;
  orphanNodeCount: number;
  fixedNodeCount: number;
  loadNodeCount: number;
  totalLoadVectorN: [number, number, number];
};

export type CoreModelPreflightReport = {
  ok: boolean;
  diagnostics: CoreModelPreflightDiagnostics;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
};

export function preflightCoreModel(
  model: OpenFEAModelJson,
  options: CoreModelPreflightOptions = {}
): CoreModelPreflightReport {
  const validation = validateModelJson(model);
  const errors: ValidationIssue[] = [...validation.errors];
  const warnings: ValidationIssue[] = [...validation.warnings];
  const elementCount = countElements(model.elementBlocks);
  const facets = model.surfaceFacets ?? extractBoundarySurfaceFacets(model);
  const components = connectedComponents(model);
  const orphans = orphanNodes(model);
  const step = model.steps[options.stepIndex ?? 0];
  const fixedNodes = step ? activeBoundaryNodes(model, step.boundaryConditions) : new Set<number>();
  const activeLoads = step && step.type !== "modal" ? step.loads : [];
  const loadNodes = step ? activeLoadNodes(model, activeLoads, facets) : new Set<number>();
  const loadDiagnostics = step && step.type !== "modal" && step.type !== "steadyStateThermal"
    ? assembleNodalLoadVectorWithDiagnostics({ ...model, surfaceFacets: facets }, activeLoads).diagnostics
    : undefined;

  if (orphans.length > 0) {
    errors.push(issue("orphan-nodes", "Production preflight requires all nodes to belong to at least one element.", "$.nodes"));
  }
  if (components.componentCount > 1 && (!Array.isArray(model.meshConnections) || model.meshConnections.length === 0)) {
    errors.push(issue("disconnected-bodies-without-connections", "Production preflight requires one connected component unless mesh connections are defined.", "$.elementBlocks"));
  }
  if (facets.length === 0) {
    errors.push(issue("missing-surface-facets", "Production preflight requires solver surface facets.", "$.surfaceFacets"));
  }
  if (options.requireSurfaceSelections && step) {
    if (!hasBoundarySurfaceSelection(model, step.boundaryConditions, facets)) {
      errors.push(issue("missing-support-surface-set", "Production supports must map to a non-empty surface set.", "$.boundaryConditions"));
    }
    if (step.type !== "modal" && !hasLoadSurfaceSelection(model, step.loads)) {
      errors.push(issue("missing-load-surface-set", "Production loads must map to a non-empty surface set.", "$.loads"));
    }
  }
  for (const loadError of loadDiagnostics?.errors ?? []) {
    errors.push(issue(loadError.code, loadError.message, "$.loads"));
  }

  return {
    ok: errors.length === 0,
    diagnostics: {
      nodeCount: Math.floor(model.nodes.coordinates.length / 3),
      elementCount,
      surfaceFacetCount: facets.length,
      connectedComponentCount: components.componentCount,
      orphanNodeCount: orphans.length,
      fixedNodeCount: fixedNodes.size,
      loadNodeCount: loadNodes.size,
      totalLoadVectorN: loadDiagnostics?.totalAppliedForce ?? [0, 0, 0]
    },
    errors,
    warnings
  };
}

function validateCoordinates(coordinates: unknown, errors: ValidationIssue[]): number {
  if (!Array.isArray(coordinates)) {
    errors.push(issue("invalid-node-coordinates", "nodes.coordinates must be an array.", "$.nodes.coordinates"));
    return 0;
  }

  if (coordinates.length === 0) {
    errors.push(issue("invalid-node-count", "Model must contain at least one node.", "$.nodes.coordinates"));
  }

  if (coordinates.length % 3 !== 0) {
    errors.push(
      issue(
        "invalid-node-coordinate-length",
        "nodes.coordinates length must be divisible by 3.",
        "$.nodes.coordinates"
      )
    );
  }

  coordinates.forEach((coordinate, index) => {
    if (!isFiniteNumber(coordinate)) {
      errors.push(
        issue("invalid-node-coordinate", "Node coordinates must be finite numbers.", `$.nodes.coordinates[${index}]`)
      );
    }
  });

  return Math.floor(coordinates.length / 3);
}

function validateMaterials(materials: unknown, errors: ValidationIssue[]): { names: string[]; densityByName: Map<string, number | undefined>; conductivityByName: Map<string, number | undefined> } {
  if (!Array.isArray(materials)) {
    errors.push(issue("invalid-materials", "materials must be an array.", "$.materials"));
    return { names: [], densityByName: new Map(), conductivityByName: new Map() };
  }

  const names = new Set<string>();
  const validNames: string[] = [];
  const densityByName = new Map<string, number | undefined>();
  const conductivityByName = new Map<string, number | undefined>();
  materials.forEach((material, index) => {
    const path = `$.materials[${index}]`;
    if (!isRecord(material)) {
      errors.push(issue("invalid-material", "Material must be an object.", path));
      return;
    }

    if (!isNonEmptyString(material.name)) {
      errors.push(issue("invalid-material-name", "Material name must be a non-empty string.", `${path}.name`));
    } else {
      if (names.has(material.name)) {
        errors.push(issue("duplicate-material-name", "Material names must be unique.", `${path}.name`));
      }
      names.add(material.name);
      validNames.push(material.name);
      densityByName.set(material.name, typeof material.density === "number" ? material.density : undefined);
      conductivityByName.set(material.name, typeof material.thermalConductivity === "number" ? material.thermalConductivity : undefined);
    }

    if (material.type !== "isotropicLinearElastic") {
      errors.push(issue("invalid-material-type", "Material type must be isotropicLinearElastic.", `${path}.type`));
    }

    if (!isFiniteNumber(material.youngModulus) || material.youngModulus <= 0) {
      errors.push(issue("invalid-young-modulus", "youngModulus must be a positive finite number.", `${path}.youngModulus`));
    }

    if (!isFiniteNumber(material.poissonRatio) || material.poissonRatio <= -1 || material.poissonRatio >= 0.5) {
      errors.push(
        issue(
          "invalid-poisson-ratio",
          "poissonRatio must be finite and greater than -1 and less than 0.5.",
          `${path}.poissonRatio`
        )
      );
    }

    if (material.yieldStrength !== undefined && (!isFiniteNumber(material.yieldStrength) || material.yieldStrength <= 0)) {
      errors.push(issue("invalid-yield-strength", "yieldStrength must be a positive finite number.", `${path}.yieldStrength`));
    }

    if (material.density !== undefined && (!isFiniteNumber(material.density) || material.density <= 0)) {
      errors.push(issue("invalid-density", "density must be a positive finite number.", `${path}.density`));
    }
    if (material.thermalConductivity !== undefined && (!isFiniteNumber(material.thermalConductivity) || material.thermalConductivity <= 0)) {
      errors.push(issue("invalid-thermal-conductivity", "thermalConductivity must be a positive finite number.", `${path}.thermalConductivity`));
    }
    if (material.hardening !== undefined && !isHardeningCurve(material.hardening)) {
      errors.push(issue("invalid-hardening", "hardening must be pairs of plastic strain and positive stress that start at zero strain and never decrease.", `${path}.hardening`));
    }
    if (material.thermalExpansion !== undefined && !isFiniteNumber(material.thermalExpansion)) {
      errors.push(issue("invalid-thermal-expansion", "thermalExpansion must be a finite number.", `${path}.thermalExpansion`));
    }
  });

  return { names: validNames, densityByName, conductivityByName };
}

function isHardeningCurve(curve: unknown): boolean {
  if (!Array.isArray(curve) || !curve.length) return false;
  let [strain, stress] = [-1, Number.MIN_VALUE];
  for (const pair of curve) {
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(isFiniteNumber)) return false;
    if (strain < 0 ? pair[0] !== 0 : pair[0] <= strain) return false;
    if (pair[1] < stress) return false;
    [strain, stress] = pair;
  }
  return true;
}

function validateElementBlocks(
  elementBlocks: unknown,
  coordinates: unknown,
  nodeCount: number,
  materialNames: Set<string>,
  errors: ValidationIssue[]
): {
  totalElements: number;
  connectivityOk: boolean;
  blocks: { name: string; type: ElementType; material: string; connectivity: number[] }[];
  elements: { type: ElementType; nodes: number[] }[];
} {
  if (!Array.isArray(elementBlocks)) {
    errors.push(issue("invalid-element-blocks", "elementBlocks must be an array.", "$.elementBlocks"));
    return { totalElements: 0, connectivityOk: false, blocks: [], elements: [] };
  }

  const names = new Set<string>();
  const blocks: { name: string; type: ElementType; material: string; connectivity: number[] }[] = [];
  const elements: { type: ElementType; nodes: number[] }[] = [];
  let totalElements = 0;
  let connectivityOk = true;
  elementBlocks.forEach((block, blockIndex) => {
    const path = `$.elementBlocks[${blockIndex}]`;
    if (!isRecord(block)) {
      errors.push(issue("invalid-element-block", "Element block must be an object.", path));
      connectivityOk = false;
      return;
    }

    validateUniqueName(block.name, names, "element-block", `${path}.name`, errors);

    if (!isNonEmptyString(block.material) || !materialNames.has(block.material)) {
      errors.push(issue("missing-material-reference", "Element block material must reference an existing material.", `${path}.material`));
    }

    if (block.type !== "Tet4" && block.type !== "Tet10") {
      errors.push(issue("unsupported-element-type", "Element block type must be Tet4 or Tet10.", `${path}.type`));
      connectivityOk = false;
      return;
    }

    if (!Array.isArray(block.connectivity)) {
      errors.push(issue("invalid-connectivity", "Element connectivity must be an array.", `${path}.connectivity`));
      connectivityOk = false;
      return;
    }

    const elementType = block.type as ElementType;
    const nodesPer = nodesPerElement(elementType);
    const blockElementCount = Math.floor(block.connectivity.length / nodesPer);
    if (totalElements + blockElementCount > MAX_CORE_MODEL_ELEMENTS) {
      errors.push(issue("element-limit-exceeded", `Model exceeds the ${MAX_CORE_MODEL_ELEMENTS.toLocaleString()}-element solver limit.`, `${path}.connectivity`));
      connectivityOk = false;
      return;
    }
    if (block.connectivity.length % nodesPer !== 0) {
      errors.push(
        issue(
          "invalid-connectivity-length",
          `${elementType} connectivity length must be divisible by ${nodesPer}.`,
          `${path}.connectivity`
        )
      );
      connectivityOk = false;
    }

    for (let i = 0; i < block.connectivity.length; i += nodesPer) {
      const element = block.connectivity.slice(i, i + nodesPer);
      let elementIndicesOk = element.length === nodesPer;
      element.forEach((nodeIndex, localIndex) => {
        const nodePath = `${path}.connectivity[${i + localIndex}]`;
        if (!Number.isInteger(nodeIndex)) {
          errors.push(issue("node-index-not-integer", `${elementType} node indices must be integers.`, nodePath));
          elementIndicesOk = false;
          return;
        }
        if (nodeIndex < 0 || nodeIndex >= nodeCount) {
          errors.push(issue("node-index-out-of-range", `${elementType} node indices must reference existing nodes.`, nodePath));
          elementIndicesOk = false;
        }
      });
      if (element.length === nodesPer && new Set(element).size !== nodesPer) {
        errors.push(issue("duplicate-tet-node", `${elementType} elements cannot repeat a node index.`, `${path}.connectivity[${i}]`));
        elementIndicesOk = false;
      }
      if (elementType === "Tet4" && elementIndicesOk && Array.isArray(coordinates)) {
        const volume = computeTet4SignedVolume(coordinates, element);
        if (!Number.isFinite(volume) || volume <= 0) {
          errors.push(issue("non-positive-element-volume", "Tet4 element volume must be positive.", `${path}.connectivity[${i}]`));
          elementIndicesOk = false;
        }
      }
      connectivityOk = connectivityOk && elementIndicesOk;
      if (element.length === nodesPer) {
        elements.push({ type: elementType, nodes: element });
      }
    }

    totalElements += blockElementCount;
    blocks.push({
      name: isNonEmptyString(block.name) ? block.name : `block-${blockIndex}`,
      type: elementType,
      material: isNonEmptyString(block.material) ? block.material : "",
      connectivity: block.connectivity
    });
  });

  return { totalElements, connectivityOk, blocks, elements };
}

function validateNodeSets(nodeSets: unknown, nodeCount: number, errors: ValidationIssue[]): Set<string> {
  if (!Array.isArray(nodeSets)) {
    errors.push(issue("invalid-node-sets", "nodeSets must be an array.", "$.nodeSets"));
    return new Set();
  }

  const names = new Set<string>();
  nodeSets.forEach((nodeSet, index) => {
    const path = `$.nodeSets[${index}]`;
    if (!isRecord(nodeSet)) {
      errors.push(issue("invalid-node-set", "Node set must be an object.", path));
      return;
    }
    validateNamedIndexSet(nodeSet, "nodes", nodeCount, names, "node-set", path, errors);
  });
  return names;
}

function validateElementSets(elementSets: unknown, elementCount: number, errors: ValidationIssue[]): Set<string> {
  if (!Array.isArray(elementSets)) {
    errors.push(issue("invalid-element-sets", "elementSets must be an array.", "$.elementSets"));
    return new Set();
  }

  const names = new Set<string>();
  elementSets.forEach((elementSet, index) => {
    const path = `$.elementSets[${index}]`;
    if (!isRecord(elementSet)) {
      errors.push(issue("invalid-element-set", "Element set must be an object.", path));
      return;
    }
    validateNamedIndexSet(elementSet, "elements", elementCount, names, "element-set", path, errors);
  });
  return names;
}

function validateSurfaceFacets(
  surfaceFacets: unknown,
  elements: { type: ElementType; nodes: number[] }[],
  nodeCount: number,
  errors: ValidationIssue[]
): Set<number> {
  if (surfaceFacets === undefined) return new Set();
  if (!Array.isArray(surfaceFacets)) {
    errors.push(issue("invalid-surface-facets", "surfaceFacets must be an array.", "$.surfaceFacets"));
    return new Set();
  }

  const ids = new Set<number>();
  surfaceFacets.forEach((facet, index) => {
    const path = `$.surfaceFacets[${index}]`;
    if (!isRecord(facet)) {
      errors.push(issue("invalid-surface-facet", "Surface facet must be an object.", path));
      return;
    }
    const id = facet.id;
    if (!isInteger(id)) {
      errors.push(issue("invalid-surface-facet-id", "Surface facet id must be an integer.", `${path}.id`));
    } else {
      if (ids.has(id)) errors.push(issue("duplicate-surface-facet-id", "Surface facet ids must be unique.", `${path}.id`));
      ids.add(id);
    }
    const element = facet.element;
    const ownerElement = isInteger(element) && element >= 0 && element < elements.length ? elements[element] : undefined;
    if (!ownerElement) {
      errors.push(issue("surface-facet-element-out-of-range", "Surface facet element must reference an element.", `${path}.element`));
    }
    const elementFace = facet.elementFace;
    if (!isInteger(elementFace) || elementFace < 0) {
      errors.push(issue("invalid-surface-facet-face", "Surface facet elementFace must be a non-negative integer.", `${path}.elementFace`));
    } else if (ownerElement) {
      const faces = elementFaces(ownerElement.type, ownerElement.nodes);
      const ownerFace = faces[elementFace];
      if (!ownerFace) {
        errors.push(issue("surface-facet-face-out-of-range", "Surface facet elementFace must reference an element face.", `${path}.elementFace`));
      } else if (Array.isArray(facet.nodes)) {
        validateSurfaceFacetMatchesOwnerFace(facet.nodes, ownerFace.nodes, `${path}.nodes`, errors);
      }
    }
    if (!Array.isArray(facet.nodes) || (facet.nodes.length !== 3 && facet.nodes.length !== 6)) {
      errors.push(issue("invalid-surface-facet-nodes", "Surface facet nodes must contain exactly three or six nodes.", `${path}.nodes`));
    } else {
      if (new Set(facet.nodes).size !== facet.nodes.length) {
        errors.push(issue("duplicate-surface-facet-node", "Surface facet nodes must be unique.", `${path}.nodes`));
      }
      facet.nodes.forEach((node, nodeIndex) => {
        if (!Number.isInteger(node)) {
          errors.push(issue("surface-facet-node-not-integer", "Surface facet node indices must be integers.", `${path}.nodes[${nodeIndex}]`));
        } else if (node < 0 || node >= nodeCount) {
          errors.push(issue("surface-facet-node-out-of-range", "Surface facet nodes must reference existing nodes.", `${path}.nodes[${nodeIndex}]`));
        }
      });
    }
    if (facet.area !== undefined && (!isFiniteNumber(facet.area) || facet.area <= 0)) {
      errors.push(issue("invalid-surface-facet-area", "Surface facet area must be positive when provided.", `${path}.area`));
    }
    validateOptionalVector3(facet.normal, `${path}.normal`, "invalid-surface-facet-normal", errors);
    validateOptionalVector3(facet.center, `${path}.center`, "invalid-surface-facet-center", errors);
  });
  return ids;
}

function validateSurfaceFacetMatchesOwnerFace(
  facetNodes: unknown[],
  ownerFaceNodes: number[],
  path: string,
  errors: ValidationIssue[]
): void {
  const facetNodeSet = new Set(facetNodes.filter(Number.isInteger) as number[]);
  const ownerFaceNodeSet = new Set(ownerFaceNodes);
  for (const node of facetNodeSet) {
    if (!ownerFaceNodeSet.has(node)) {
      errors.push(issue("surface-facet-node-not-on-element-face", "Surface facet nodes must belong to the referenced element face.", path));
      return;
    }
  }
  const requiredCornerNodes = ownerFaceNodes.slice(0, 3);
  if (!requiredCornerNodes.every((node) => facetNodeSet.has(node))) {
    errors.push(issue("surface-facet-node-mismatch", "Surface facet nodes must include the referenced element face corner nodes.", path));
  }
}

function validateSurfaceSets(
  surfaceSets: unknown,
  surfaceFacetIds: Set<number>,
  errors: ValidationIssue[]
): Set<string> {
  if (surfaceSets === undefined) return new Set();
  if (!Array.isArray(surfaceSets)) {
    errors.push(issue("invalid-surface-sets", "surfaceSets must be an array.", "$.surfaceSets"));
    return new Set();
  }
  const names = new Set<string>();
  surfaceSets.forEach((surfaceSet, index) => {
    const path = `$.surfaceSets[${index}]`;
    if (!isRecord(surfaceSet)) {
      errors.push(issue("invalid-surface-set", "Surface set must be an object.", path));
      return;
    }
    validateUniqueName(surfaceSet.name, names, "surface-set", `${path}.name`, errors);
    if (!Array.isArray(surfaceSet.facets)) {
      errors.push(issue("invalid-surface-set", "facets must be an array.", `${path}.facets`));
      return;
    }
    if (surfaceSet.facets.length === 0) {
      errors.push(issue("empty-surface-set", "Surface sets must contain at least one facet.", `${path}.facets`));
    }
    const seen = new Set<number>();
    surfaceSet.facets.forEach((facet, facetIndex) => {
      const facetPath = `${path}.facets[${facetIndex}]`;
      if (!Number.isInteger(facet)) {
        errors.push(issue("surface-set-facet-not-integer", "Surface set facet ids must be integers.", facetPath));
      } else if (!surfaceFacetIds.has(facet)) {
        errors.push(issue("surface-set-facet-missing", "Surface set facets must reference existing surface facets.", facetPath));
      }
      if (seen.has(facet)) errors.push(issue("duplicate-surface-set-facet", "Surface set facets must be unique.", facetPath));
      seen.add(facet);
    });
  });
  return names;
}

function validateBoundaryConditions(
  boundaryConditions: unknown,
  nodeSetNames: Set<string>,
  surfaceSetNames: Set<string>,
  errors: ValidationIssue[]
): Set<string> {
  if (!Array.isArray(boundaryConditions)) {
    errors.push(issue("invalid-boundary-conditions", "boundaryConditions must be an array.", "$.boundaryConditions"));
    return new Set();
  }

  const names = new Set<string>();
  boundaryConditions.forEach((bc, index) => {
    const path = `$.boundaryConditions[${index}]`;
    if (!isRecord(bc)) {
      errors.push(issue("invalid-boundary-condition", "Boundary condition must be an object.", path));
      return;
    }
    validateUniqueName(bc.name, names, "boundary-condition", `${path}.name`, errors);

    if (bc.type === "fixed") {
      validateBoundarySelection(bc, nodeSetNames, surfaceSetNames, path, errors);
      if (!Array.isArray(bc.components) || bc.components.length === 0) {
        errors.push(issue("invalid-components", "fixed components must be a non-empty array.", `${path}.components`));
      } else {
        validateComponents(bc.components, `${path}.components`, errors);
      }
      return;
    }

    if (bc.type === "prescribedDisplacement") {
      validateNodeSetReference(bc.nodeSet, nodeSetNames, `${path}.nodeSet`, errors);
      validateComponent(bc.component, `${path}.component`, errors);
      if (!isFiniteNumber(bc.value)) {
        errors.push(issue("invalid-prescribed-displacement-value", "prescribed displacement value must be finite.", `${path}.value`));
      }
      return;
    }

    if (bc.type === "elasticSupport") {
      if (typeof bc.surfaceSet !== "string" || !surfaceSetNames.has(bc.surfaceSet)) {
        errors.push(issue("missing-surface-set-reference", "Elastic supports must reference an existing surfaceSet.", `${path}.surfaceSet`));
      }
      const stiffnesses = [bc.normalStiffness, bc.tangentialStiffness];
      if (!stiffnesses.every((value) => isFiniteNumber(value) && value >= 0) || !stiffnesses.some((value) => isFiniteNumber(value) && value > 0)) {
        errors.push(issue("invalid-elastic-support-stiffness", "Elastic support stiffnesses must be finite and non-negative, with at least one positive.", path));
      }
      return;
    }

    if (bc.type === "convection") {
      validateSurfaceSetReference(bc.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
      if (!isFiniteNumber(bc.coefficient) || bc.coefficient <= 0) {
        errors.push(issue("invalid-convection-coefficient", "Convection coefficient must be a positive finite number.", `${path}.coefficient`));
      }
      if (!isFiniteNumber(bc.ambientTemperature)) {
        errors.push(issue("invalid-ambient-temperature", "Convection ambientTemperature must be finite.", `${path}.ambientTemperature`));
      }
      return;
    }

    if (bc.type === "prescribedTemperature") {
      validateBoundarySelection(bc, nodeSetNames, surfaceSetNames, path, errors);
      if (!isFiniteNumber(bc.value)) {
        errors.push(issue("invalid-prescribed-temperature-value", "prescribed temperature must be finite.", `${path}.value`));
      }
      return;
    }

    errors.push(issue("invalid-boundary-condition-type", "Boundary condition type must be fixed, prescribedDisplacement, prescribedTemperature, convection, or elasticSupport.", `${path}.type`));
  });
  return names;
}

function validateBoundarySelection(
  bc: Record<string, unknown>,
  nodeSetNames: Set<string>,
  surfaceSetNames: Set<string>,
  path: string,
  errors: ValidationIssue[]
): void {
  const hasNodeSet = bc.nodeSet !== undefined;
  const hasSurfaceSet = bc.surfaceSet !== undefined;
  if (hasNodeSet && hasSurfaceSet) {
    errors.push(issue("exclusive-boundary-selection", "Fixed boundary conditions must reference either nodeSet or surfaceSet, not both.", path));
    return;
  }
  if (!hasNodeSet && !hasSurfaceSet) {
    errors.push(issue("missing-boundary-selection", "Fixed boundary conditions must reference nodeSet or surfaceSet.", path));
    return;
  }
  if (hasNodeSet) {
    validateNodeSetReference(bc.nodeSet, nodeSetNames, `${path}.nodeSet`, errors);
    return;
  }
  validateSurfaceSetReference(bc.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
}

function validateLoads(
  loads: unknown,
  nodeSetNames: Set<string>,
  elementSetNames: Set<string>,
  surfaceSetNames: Set<string>,
  schemaVersion: unknown,
  nodeCount: number,
  errors: ValidationIssue[]
): Map<string, string> {
  if (!Array.isArray(loads)) {
    errors.push(issue("invalid-loads", "loads must be an array.", "$.loads"));
    return new Map();
  }

  const names = new Set<string>();
  const types = new Map<string, string>();
  loads.forEach((load, index) => {
    const path = `$.loads[${index}]`;
    if (!isRecord(load)) {
      errors.push(issue("invalid-load", "Load must be an object.", path));
      return;
    }
    validateUniqueName(load.name, names, "load", `${path}.name`, errors);
    if (isNonEmptyString(load.name) && typeof load.type === "string") types.set(load.name, load.type);
    if (
      schemaVersion !== OPENFEA_MODEL_SCHEMA_VERSION && schemaVersion !== OPENFEA_PREVIOUS_MODEL_SCHEMA_VERSION &&
      (load.type === "surfaceTraction" || load.type === "bodyForceDensity" || load.type === "remoteForce" || load.type === "equivalentBoltPreload")
    ) {
      errors.push(issue("advanced-load-requires-schema-0.3.0", "Advanced load primitives require schemaVersion 0.3.0.", `${path}.type`));
    }
    if (schemaVersion !== OPENFEA_MODEL_SCHEMA_VERSION && load.type === "bearingLoad") {
      errors.push(issue("bearing-load-requires-schema-0.4.0", "Bearing loads require schemaVersion 0.4.0.", `${path}.type`));
    }
    if (load.type === "nodalForce") {
      validateNodeSetReference(load.nodeSet, nodeSetNames, `${path}.nodeSet`, errors);
      validateVector3(load.vector, `${path}.vector`, "invalid-load-vector", "Nodal force vector must contain three finite numbers.", errors);
      return;
    }
    if (load.type === "surfaceForce") {
      validateSurfaceSetReference(load.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
      validateVector3(load.totalForce, `${path}.totalForce`, "invalid-load-vector", "Surface force totalForce must contain three finite numbers.", errors);
      return;
    }
    if (load.type === "pressure") {
      validateSurfaceSetReference(load.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
      if (!isFiniteNumber(load.pressure)) {
        errors.push(issue("invalid-pressure", "Pressure load pressure must be finite.", `${path}.pressure`));
      }
      validateOptionalVector3(load.direction, `${path}.direction`, "invalid-pressure-direction", errors);
      if (
        Array.isArray(load.direction) && load.direction.length === 3 && load.direction.every(isFiniteNumber) &&
        Math.hypot(load.direction[0], load.direction[1], load.direction[2]) <= 1e-15
      ) {
        errors.push(issue("zero-pressure-direction", "Pressure load direction must be nonzero.", `${path}.direction`));
      }
      return;
    }
    if (load.type === "bodyGravity") {
      validateVector3(load.acceleration, `${path}.acceleration`, "invalid-gravity-acceleration", "Body gravity acceleration must contain three finite numbers.", errors);
      return;
    }
    if (load.type === "surfaceTraction") {
      validateSurfaceSetReference(load.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
      validateVector3(load.traction, `${path}.traction`, "invalid-traction-vector", "Surface traction must contain three finite numbers.", errors);
      return;
    }
    if (load.type === "bodyForceDensity") {
      validateElementSetReference(load.elementSet, elementSetNames, `${path}.elementSet`, errors);
      validateVector3(load.forceDensity, `${path}.forceDensity`, "invalid-body-force-density", "Body force density must contain three finite numbers.", errors);
      return;
    }
    if (load.type === "remoteForce") {
      validateSurfaceSetReference(load.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
      validateVector3(load.totalForce, `${path}.totalForce`, "invalid-remote-force", "Remote force totalForce must contain three finite numbers.", errors);
      validateVector3(load.remotePoint, `${path}.remotePoint`, "invalid-remote-point", "Remote force remotePoint must contain three finite numbers.", errors);
      return;
    }
    if (load.type === "bearingLoad") {
      validateSurfaceSetReference(load.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
      validateVector3(load.totalForce, `${path}.totalForce`, "invalid-load-vector", "Bearing load totalForce must contain three finite numbers.", errors);
      return;
    }
    if (load.type === "equivalentBoltPreload") {
      validateSurfaceSetReference(load.surfaceSetA, surfaceSetNames, `${path}.surfaceSetA`, errors);
      validateSurfaceSetReference(load.surfaceSetB, surfaceSetNames, `${path}.surfaceSetB`, errors);
      if (load.surfaceSetA === load.surfaceSetB) {
        errors.push(issue("duplicate-bolt-preload-surfaces", "Bolt preload surfaces A and B must be different.", path));
      }
      validateVector3(load.axis, `${path}.axis`, "invalid-bolt-preload-axis", "Bolt preload axis must contain three finite numbers.", errors);
      if (Array.isArray(load.axis) && load.axis.length === 3 && load.axis.every(isFiniteNumber) && Math.hypot(load.axis[0], load.axis[1], load.axis[2]) <= 1e-15) {
        errors.push(issue("zero-bolt-preload-axis", "Bolt preload axis must be nonzero.", `${path}.axis`));
      }
      return;
    }
    if (load.type === "temperature") {
      const values: unknown[] = Array.isArray(load.temperature) ? load.temperature : [load.temperature];
      if (!values.every(isFiniteNumber) || (Array.isArray(load.temperature) && values.length !== nodeCount)) {
        errors.push(issue("invalid-temperature", "Temperature must be a finite number, or one finite number per node.", `${path}.temperature`));
      }
      if (!isFiniteNumber(load.referenceTemperature)) {
        errors.push(issue("invalid-reference-temperature", "referenceTemperature must be finite.", `${path}.referenceTemperature`));
      }
      return;
    }
    if (load.type === "surfaceHeatFlux") {
      validateSurfaceSetReference(load.surfaceSet, surfaceSetNames, `${path}.surfaceSet`, errors);
      if (!isFiniteNumber(load.flux)) errors.push(issue("invalid-surface-heat-flux", "Surface heat flux must be finite.", `${path}.flux`));
      return;
    }
    if (load.type === "volumetricHeatGeneration") {
      validateElementSetReference(load.elementSet, elementSetNames, `${path}.elementSet`, errors);
      if (!isFiniteNumber(load.generation)) errors.push(issue("invalid-volumetric-heat-generation", "Volumetric heat generation must be finite.", `${path}.generation`));
      return;
    }
    errors.push(issue("invalid-load-type", "Load type is not supported by OpenFEA Core.", `${path}.type`));
  });
  return types;
}

function validateSteps(
  steps: unknown,
  boundaryConditionNames: Set<string>,
  loadNames: Set<string>,
  loadTypes: Map<string, string>,
  errors: ValidationIssue[]
): void {
  if (!Array.isArray(steps)) {
    errors.push(issue("invalid-steps", "steps must be an array.", "$.steps"));
    return;
  }

  const names = new Set<string>();
  steps.forEach((step, index) => {
    const path = `$.steps[${index}]`;
    if (!isRecord(step)) {
      errors.push(issue("invalid-step", "Step must be an object.", path));
      return;
    }
    validateUniqueName(step.name, names, "step", `${path}.name`, errors);
    if (step.type !== "staticLinear" && step.type !== "dynamicLinear" && step.type !== "modal" && step.type !== "steadyStateThermal") {
      errors.push(issue("invalid-step-type", "Step type must be staticLinear, dynamicLinear, modal, or steadyStateThermal.", `${path}.type`));
    }
    validateNameReferenceArray(step.boundaryConditions, boundaryConditionNames, "missing-boundary-condition-reference", `${path}.boundaryConditions`, errors);
    if (step.type !== "modal") {
      validateNameReferenceArray(step.loads, loadNames, "missing-load-reference", `${path}.loads`, errors);
    }
    if ((step.type === "staticLinear" || step.type === "dynamicLinear") && Array.isArray(step.loads) && step.loads.some((name) => typeof name === "string" && (loadTypes.get(name) === "surfaceHeatFlux" || loadTypes.get(name) === "volumetricHeatGeneration"))) {
      errors.push(issue("thermal-load-structural-step", "Thermal loads require a steadyStateThermal step.", `${path}.loads`));
    }
    if (step.type === "steadyStateThermal") {
      if (Array.isArray(step.loads) && step.loads.some((name) => typeof name === "string" && loadTypes.get(name) !== "surfaceHeatFlux" && loadTypes.get(name) !== "volumetricHeatGeneration")) {
        errors.push(issue("structural-load-thermal-step", "Steady thermal steps accept heat flux and volumetric generation loads only.", `${path}.loads`));
      }
      if (!Array.isArray(step.boundaryConditions) || step.boundaryConditions.length === 0) {
        errors.push(issue("missing-thermal-temperature", "Steady thermal analysis requires a prescribed temperature or convection.", `${path}.boundaryConditions`));
      }
    }
    if (step.type === "dynamicLinear") {
      if (Array.isArray(step.loads) && step.loads.some((loadName) => typeof loadName === "string" && loadTypes.get(loadName) === "temperature")) {
        errors.push(issue("temperature-static-only", "Temperature loads are supported for staticLinear steps only.", `${path}.loads`));
      }
      if (Array.isArray(step.loads) && step.loads.some((loadName) => typeof loadName === "string" && loadTypes.get(loadName) === "equivalentBoltPreload")) {
        errors.push(issue("bolt-preload-static-only", "Equivalent bolt preload is supported for staticLinear steps only.", `${path}.loads`));
      }
      validateFinite(step.startTime, `${path}.startTime`, "invalid-dynamic-time", errors);
      validateFinite(step.endTime, `${path}.endTime`, "invalid-dynamic-time", errors);
      validatePositive(step.timeStep, `${path}.timeStep`, "invalid-dynamic-time-step", errors);
      validatePositive(step.outputInterval, `${path}.outputInterval`, "invalid-dynamic-output-interval", errors);
      if (isFiniteNumber(step.startTime) && isFiniteNumber(step.endTime) && step.endTime <= step.startTime) {
        errors.push(issue("invalid-dynamic-time-range", "Dynamic step endTime must be greater than startTime.", `${path}.endTime`));
      }
      if (typeof step.loadProfile !== "string" || !DYNAMIC_PROFILES.has(step.loadProfile)) {
        errors.push(issue("invalid-dynamic-load-profile", "Dynamic loadProfile must be step, ramp, quasi_static, or half_sine.", `${path}.loadProfile`));
      }
      validateOptionalNonNegative(step.dampingRatio, `${path}.dampingRatio`, "invalid-damping-ratio", errors);
      validateOptionalNonNegative(step.rayleighAlpha, `${path}.rayleighAlpha`, "invalid-rayleigh-alpha", errors);
      validateOptionalNonNegative(step.rayleighBeta, `${path}.rayleighBeta`, "invalid-rayleigh-beta", errors);
    }
    if (step.type === "modal") {
      if (!isInteger(step.modeCount) || step.modeCount < 1 || step.modeCount > MAX_MODE_COUNT) {
        errors.push(issue("invalid-modal-mode-count", `Modal modeCount must be an integer from 1 through ${MAX_MODE_COUNT}.`, `${path}.modeCount`));
      }
      if (!Array.isArray(step.boundaryConditions) || step.boundaryConditions.length === 0) {
        errors.push(issue("missing-modal-support", "Modal analysis requires at least one support in the supports step.", `${path}.boundaryConditions`));
      }
    }
  });
}

/** A structural step would silently ignore convection, and a thermal step an elastic support. */
function validateConditionSteps(boundaryConditions: unknown, steps: unknown, errors: ValidationIssue[]): void {
  if (!Array.isArray(boundaryConditions) || !Array.isArray(steps)) return;
  const typeOf = new Map(boundaryConditions.flatMap((condition) => isRecord(condition) ? [[condition.name, condition.type]] : []));
  steps.forEach((step, index) => {
    if (!isRecord(step) || !Array.isArray(step.boundaryConditions)) return;
    const uses = (type: string) => (step.boundaryConditions as unknown[]).some((name) => typeOf.get(name) === type);
    if (step.type !== "steadyStateThermal") {
      if (uses("convection")) {
        errors.push(issue("convection-structural-step", "Convection requires a steadyStateThermal step.", `$.steps[${index}].boundaryConditions`));
      }
      return;
    }
    if (uses("elasticSupport")) {
      errors.push(issue("elastic-support-thermal-step", "Elastic supports are structural and cannot be used in a steadyStateThermal step.", `$.steps[${index}].boundaryConditions`));
    }
  });
}

function validateThermalSchemaVersion(
  schemaVersion: unknown,
  boundaryConditions: unknown,
  loads: unknown,
  steps: unknown,
  errors: ValidationIssue[]
): void {
  if (schemaVersion === OPENFEA_MODEL_SCHEMA_VERSION) return;
  if (Array.isArray(boundaryConditions)) {
    boundaryConditions.forEach((condition, index) => {
      if (isRecord(condition) && (condition.type === "prescribedTemperature" || condition.type === "convection")) {
        errors.push(issue(
          "thermal-feature-requires-schema-0.4.0",
          "Thermal boundary conditions require schemaVersion 0.4.0.",
          `$.boundaryConditions[${index}].type`
        ));
      }
    });
  }
  if (Array.isArray(loads)) {
    loads.forEach((load, index) => {
      if (isRecord(load) && (load.type === "surfaceHeatFlux" || load.type === "volumetricHeatGeneration" || load.type === "temperature")) {
        errors.push(issue(
          "thermal-feature-requires-schema-0.4.0",
          "Thermal loads require schemaVersion 0.4.0.",
          `$.loads[${index}].type`
        ));
      }
    });
  }
  if (Array.isArray(steps)) {
    steps.forEach((step, index) => {
      if (isRecord(step) && step.type === "steadyStateThermal") {
        errors.push(issue(
          "thermal-feature-requires-schema-0.4.0",
          "Steady thermal steps require schemaVersion 0.4.0.",
          `$.steps[${index}].type`
        ));
      }
    });
  }
}

function validateCoordinateSystem(coordinateSystem: unknown, errors: ValidationIssue[]): void {
  if (coordinateSystem === undefined) return;
  if (!isRecord(coordinateSystem)) {
    errors.push(issue("invalid-coordinate-system", "coordinateSystem must be an object.", "$.coordinateSystem"));
    return;
  }
  if (coordinateSystem.solverUnits !== "m-N-s-Pa" && coordinateSystem.solverUnits !== "mm-N-s-MPa") {
    errors.push(issue("invalid-solver-units", "solverUnits must be m-N-s-Pa or mm-N-s-MPa.", "$.coordinateSystem.solverUnits"));
  }
  if (
    coordinateSystem.renderCoordinateSpace !== undefined &&
    coordinateSystem.renderCoordinateSpace !== "solver" &&
    coordinateSystem.renderCoordinateSpace !== "display_model"
  ) {
    errors.push(issue("invalid-render-coordinate-space", "renderCoordinateSpace must be solver or display_model.", "$.coordinateSystem.renderCoordinateSpace"));
  }
}

function validateMeshProvenance(meshProvenance: unknown, errors: ValidationIssue[]): void {
  if (meshProvenance === undefined) return;
  if (!isRecord(meshProvenance)) {
    errors.push(issue("invalid-mesh-provenance", "meshProvenance must be an object.", "$.meshProvenance"));
    return;
  }

  const meshSources = new Set([
    "actual_volume_mesh",
    "structured_block_core",
    "uploaded_volume_mesh",
    "gmsh_volume_mesh",
    "display_bounds_proxy"
  ]);
  if (typeof meshProvenance.meshSource !== "string" || !meshSources.has(meshProvenance.meshSource)) {
    errors.push(issue("invalid-mesh-source", "meshSource must be a supported OpenFEA Core mesh source.", "$.meshProvenance.meshSource"));
  }
  if (meshProvenance.meshSource === "display_bounds_proxy") {
    errors.push(
      issue(
        "display-bounds-proxy-not-production",
        "Production OpenFEA Core solves require an actual volume mesh, not display_bounds_proxy.",
        "$.meshProvenance.meshSource"
      )
    );
  }
  if (meshProvenance.kind === "local_estimate" || meshProvenance.resultSource === "computed_preview") {
    errors.push(
      issue(
        "preview-provenance-not-allowed",
        "Production OpenFEA Core models cannot use local_estimate or computed_preview provenance.",
        "$.meshProvenance"
      )
    );
  }
  for (const key of ["solver", "resultSource", "kind"] as const) {
    if (meshProvenance[key] !== undefined && typeof meshProvenance[key] !== "string") {
      errors.push(issue("invalid-mesh-provenance-field", `${key} must be a string when provided.`, `$.meshProvenance.${key}`));
    }
  }
}

function validateInertialMaterialDensity(
  steps: unknown,
  elementBlocks: unknown,
  densityByName: Map<string, number | undefined>,
  errors: ValidationIssue[]
): void {
  if (!Array.isArray(steps)) return;
  const hasDynamicStep = steps.some((step) => isRecord(step) && step.type === "dynamicLinear");
  const hasModalStep = steps.some((step) => isRecord(step) && step.type === "modal");
  if (!hasDynamicStep && !hasModalStep) return;
  if (!Array.isArray(elementBlocks)) return;
  elementBlocks.forEach((block, index) => {
    if (!isRecord(block) || typeof block.material !== "string") return;
    const density = densityByName.get(block.material);
    if (!isFiniteNumber(density) || density <= 0) {
      errors.push(
        issue(
          hasDynamicStep ? "missing-dynamic-material-density" : "missing-inertial-material-density",
          hasDynamicStep
            ? "Dynamic steps require positive material density for every solved element block."
            : "Modal steps require positive material density for every solved element block.",
          `$.elementBlocks[${index}].material`
        )
      );
    }
  });
}

function validateThermalMaterialConductivity(
  steps: unknown,
  elementBlocks: unknown,
  conductivityByName: Map<string, number | undefined>,
  errors: ValidationIssue[]
): void {
  if (!Array.isArray(steps) || !steps.some((step) => isRecord(step) && step.type === "steadyStateThermal")) return;
  if (!Array.isArray(elementBlocks)) return;
  elementBlocks.forEach((block, index) => {
    if (!isRecord(block) || typeof block.material !== "string") return;
    const conductivity = conductivityByName.get(block.material);
    if (!isFiniteNumber(conductivity) || conductivity <= 0) {
      errors.push(issue(
        "missing-thermal-conductivity",
        "Steady thermal steps require positive thermalConductivity for every solved element block.",
        `$.elementBlocks[${index}].material`
      ));
    }
  });
}

/** An active temperature load needs the expansion of every solved material. */
function validateThermalExpansion(input: Record<string, unknown>, loadTypes: Map<string, string>, errors: ValidationIssue[]): void {
  const { steps, elementBlocks, materials } = input;
  if (!Array.isArray(steps) || !Array.isArray(elementBlocks) || !Array.isArray(materials)) return;
  const active = steps.some((step) => isRecord(step) && Array.isArray(step.loads)
    && step.loads.some((name) => typeof name === "string" && loadTypes.get(name) === "temperature"));
  if (!active) return;
  const known = new Set(materials.flatMap((material) => isRecord(material) && isFiniteNumber(material.thermalExpansion) ? [material.name] : []));
  elementBlocks.forEach((block, index) => {
    if (!isRecord(block) || known.has(block.material)) return;
    errors.push(issue(
      "missing-thermal-expansion",
      "Temperature loads require thermalExpansion for every solved element block.",
      `$.elementBlocks[${index}].material`
    ));
  });
}

function validateMeshConnections(meshConnections: unknown, surfaceSetNames: Set<string>, errors: ValidationIssue[]): void {
  if (meshConnections === undefined) return;
  if (!Array.isArray(meshConnections)) {
    errors.push(issue("invalid-mesh-connections", "meshConnections must be an array.", "$.meshConnections"));
    return;
  }
  meshConnections.forEach((connection, index) => {
    const path = `$.meshConnections[${index}]`;
    if (!isRecord(connection)) {
      errors.push(issue("invalid-mesh-connection", "Mesh connection must be an object.", path));
      return;
    }
    if (connection.type !== "tie" && connection.type !== "contact" && connection.type !== "fuse") {
      errors.push(issue("invalid-mesh-connection-type", "Mesh connection type must be tie, contact, or fuse.", `${path}.type`));
    }
    if (connection.type === "fuse") {
      errors.push(issue("unapplied-fuse-connection", "Boolean fuse must be applied to geometry before meshing and cannot remain in a solver model.", `${path}.type`));
    }
    if (!isNonEmptyString(connection.source)) errors.push(issue("invalid-mesh-connection-source", "Mesh connection source must be a string.", `${path}.source`));
    if (!isNonEmptyString(connection.target)) errors.push(issue("invalid-mesh-connection-target", "Mesh connection target must be a string.", `${path}.target`));
    if (isNonEmptyString(connection.source) && !surfaceSetNames.has(connection.source)) {
      errors.push(issue("missing-mesh-connection-surface", "Mesh connection source must reference an existing surface set.", `${path}.source`));
    }
    if (isNonEmptyString(connection.target) && !surfaceSetNames.has(connection.target)) {
      errors.push(issue("missing-mesh-connection-surface", "Mesh connection target must reference an existing surface set.", `${path}.target`));
    }
    if (connection.source === connection.target) errors.push(issue("duplicate-mesh-connection-surfaces", "Mesh connection source and target must differ.", path));
    if (connection.searchTolerance !== undefined && (!isFiniteNumber(connection.searchTolerance) || connection.searchTolerance <= 0)) {
      errors.push(issue("invalid-mesh-connection-tolerance", "Mesh connection searchTolerance must be positive.", `${path}.searchTolerance`));
    }
    if (connection.penaltyScale !== undefined && (!isFiniteNumber(connection.penaltyScale) || connection.penaltyScale <= 0)) {
      errors.push(issue("invalid-mesh-connection-penalty", "Mesh connection penaltyScale must be positive.", `${path}.penaltyScale`));
    }
    if (connection.formulation !== undefined && connection.formulation !== "frictionless") errors.push(issue("invalid-contact-formulation", "Only frictionless contact is supported.", `${path}.formulation`));
    if (connection.separation !== undefined && typeof connection.separation !== "boolean") errors.push(issue("invalid-contact-separation", "Contact separation must be true or false.", `${path}.separation`));
    if (connection.separation === true && connection.type !== "contact") errors.push(issue("invalid-contact-separation", "Only a contact can separate.", `${path}.separation`));
    if (connection.frictionCoefficient !== undefined) {
      if (!isFiniteNumber(connection.frictionCoefficient) || connection.frictionCoefficient < 0) {
        errors.push(issue("invalid-friction-coefficient", "The friction coefficient must be zero or positive.", `${path}.frictionCoefficient`));
      } else if (connection.frictionCoefficient > 0 && connection.separation !== true) {
        errors.push(issue("invalid-friction-coefficient", "Friction needs a contact that can separate.", `${path}.frictionCoefficient`));
      }
    }
    if (connection.kinematics !== undefined && connection.kinematics !== "small_sliding") errors.push(issue("invalid-contact-kinematics", "Only small_sliding contact is supported.", `${path}.kinematics`));
  });
}

function validateMeshConnectionCoverage(
  meshConnections: unknown,
  surfaceSets: unknown,
  surfaceFacets: unknown,
  components: { componentCount: number; elementComponentIds: Int32Array },
  errors: ValidationIssue[]
): void {
  if (components.componentCount <= 1) return;
  const connections = Array.isArray(meshConnections)
    ? meshConnections.filter((connection) => isRecord(connection) && (connection.type === "tie" || connection.type === "contact"))
    : [];
  if (connections.length === 0) {
    errors.push(issue(
      "disconnected-bodies-without-connections",
      "Geometry has disconnected bodies without contact/tie definitions.",
      "$.elementBlocks"
    ));
    return;
  }
  if (!Array.isArray(surfaceSets) || !Array.isArray(surfaceFacets)) return;

  const elementByFacetId = new Map<number, number>();
  for (const facet of surfaceFacets) {
    if (isRecord(facet) && Number.isInteger(facet.id) && Number.isInteger(facet.element)) {
      elementByFacetId.set(facet.id as number, facet.element as number);
    }
  }
  const componentsBySurface = new Map<string, Set<number>>();
  for (const surface of surfaceSets) {
    if (!isRecord(surface) || !isNonEmptyString(surface.name) || !Array.isArray(surface.facets)) continue;
    const componentIds = new Set<number>();
    for (const facetId of surface.facets) {
      if (!Number.isInteger(facetId)) continue;
      const element = elementByFacetId.get(facetId as number);
      const component = element === undefined ? undefined : components.elementComponentIds[element];
      if (component !== undefined && component >= 0) componentIds.add(component);
    }
    componentsBySurface.set(surface.name, componentIds);
  }

  const adjacency = Array.from({ length: components.componentCount }, () => new Set<number>());
  let coverageMappingsValid = true;
  connections.forEach((connection, index) => {
    const source = componentsBySurface.get(connection.source as string) ?? new Set<number>();
    const target = componentsBySurface.get(connection.target as string) ?? new Set<number>();
    if (source.size !== 1 || target.size !== 1) {
      coverageMappingsValid = false;
      errors.push(issue(
        "ambiguous-mesh-connection-component",
        "Each tie/contact side must resolve to exactly one connected mesh component.",
        `$.meshConnections[${index}]`
      ));
      return;
    }
    const sourceComponent = [...source][0]!;
    const targetComponent = [...target][0]!;
    adjacency[sourceComponent]!.add(targetComponent);
    adjacency[targetComponent]!.add(sourceComponent);
  });
  if (!coverageMappingsValid) return;

  const reached = new Set<number>([0]);
  const pending = [0];
  while (pending.length) {
    const component = pending.pop()!;
    for (const neighbor of adjacency[component]!) {
      if (reached.has(neighbor)) continue;
      reached.add(neighbor);
      pending.push(neighbor);
    }
  }
  if (reached.size !== components.componentCount) {
    errors.push(issue(
      "disconnected-bodies-with-incomplete-connections",
      `Tie/contact definitions connect ${reached.size} of ${components.componentCount} mesh components.`,
      "$.meshConnections"
    ));
  }
}

function countElements(elementBlocks: OpenFEAModelJson["elementBlocks"]): number {
  return elementBlocks.reduce((sum, block) => sum + Math.floor(block.connectivity.length / nodesPerElement(block.type)), 0);
}

function activeBoundaryNodes(model: OpenFEAModelJson, boundaryConditionNames: string[]): Set<number> {
  const active = new Set(boundaryConditionNames);
  const nodeSets = new Map(model.nodeSets.map((set) => [set.name, set.nodes]));
  const surfaceSets = new Map((model.surfaceSets ?? []).map((set) => [set.name, set]));
  const facetById = new Map((model.surfaceFacets ?? extractBoundarySurfaceFacets(model)).map((facet) => [facet.id, facet]));
  const nodes = new Set<number>();
  for (const condition of model.boundaryConditions) {
    if (!active.has(condition.name)) continue;
    if ((condition.type === "fixed" || condition.type === "prescribedTemperature" || condition.type === "convection") && "surfaceSet" in condition && condition.surfaceSet) {
      const surfaceSet = surfaceSets.get(condition.surfaceSet);
      for (const facetId of surfaceSet?.facets ?? []) {
        for (const node of facetById.get(facetId)?.nodes ?? []) nodes.add(node);
      }
    } else if ("nodeSet" in condition && condition.nodeSet) {
      for (const node of nodeSets.get(condition.nodeSet) ?? []) nodes.add(node);
    }
  }
  return nodes;
}

function activeLoadNodes(model: OpenFEAModelJson, loadNames: string[], facets = model.surfaceFacets ?? []): Set<number> {
  const active = new Set(loadNames);
  const nodeSets = new Map(model.nodeSets.map((set) => [set.name, set.nodes]));
  const surfaceSets = new Map((model.surfaceSets ?? []).map((set) => [set.name, set]));
  const facetById = new Map(facets.map((facet) => [facet.id, facet]));
  const nodes = new Set<number>();
  for (const load of model.loads) {
    if (!active.has(load.name)) continue;
    if (load.type === "nodalForce") {
      for (const node of nodeSets.get(load.nodeSet) ?? []) nodes.add(node);
    } else if (load.type === "surfaceForce" || load.type === "pressure" || load.type === "surfaceTraction" || load.type === "remoteForce" || load.type === "bearingLoad") {
      const surfaceSet = surfaceSets.get(load.surfaceSet);
      for (const facetId of surfaceSet?.facets ?? []) {
        for (const node of facetById.get(facetId)?.nodes ?? []) nodes.add(node);
      }
    } else if (load.type === "equivalentBoltPreload") {
      for (const surfaceSetName of [load.surfaceSetA, load.surfaceSetB]) {
        const surfaceSet = surfaceSets.get(surfaceSetName);
        for (const facetId of surfaceSet?.facets ?? []) {
          for (const node of facetById.get(facetId)?.nodes ?? []) nodes.add(node);
        }
      }
    } else if (load.type === "bodyForceDensity") {
      for (const node of nodesForElementSet(model, load.elementSet)) nodes.add(node);
    } else if (load.type === "surfaceHeatFlux") {
      const surfaceSet = surfaceSets.get(load.surfaceSet);
      for (const facetId of surfaceSet?.facets ?? []) {
        for (const node of facetById.get(facetId)?.nodes ?? []) nodes.add(node);
      }
    } else if (load.type === "volumetricHeatGeneration") {
      for (const node of nodesForElementSet(model, load.elementSet)) nodes.add(node);
    } else if (load.type === "bodyGravity" || load.type === "temperature") {
      for (let node = 0; node < Math.floor(model.nodes.coordinates.length / 3); node += 1) nodes.add(node);
    }
  }
  return nodes;
}

function hasBoundarySurfaceSelection(model: OpenFEAModelJson, boundaryConditionNames: string[], facets: OpenFEAModelJson["surfaceFacets"] = []): boolean {
  // Each support maps to its own surface selection, so check every condition
  // against the surface sets individually — supports on different faces must
  // not be unioned into one node set that no single surface can contain.
  const active = new Set(boundaryConditionNames);
  const nodeSets = new Map(model.nodeSets.map((set) => [set.name, set.nodes]));
  const surfaceSetsByName = new Map((model.surfaceSets ?? []).map((set) => [set.name, set]));
  const surfaceNodeSets = (model.surfaceSets ?? [])
    .map((set) => new Set(nodeSetFromSurfaceSet(set, facets)))
    .filter((nodes) => nodes.size > 0);
  let sawSupportedCondition = false;
  for (const condition of model.boundaryConditions) {
    if (!active.has(condition.name)) continue;
    if ((condition.type === "fixed" || condition.type === "elasticSupport" || condition.type === "convection") && "surfaceSet" in condition && condition.surfaceSet) {
      if ((surfaceSetsByName.get(condition.surfaceSet)?.facets.length ?? 0) === 0) return false;
      sawSupportedCondition = true;
      continue;
    }
    const nodes = new Set<number>("nodeSet" in condition && condition.nodeSet ? nodeSets.get(condition.nodeSet) ?? [] : []);
    if (nodes.size === 0) continue;
    if (!surfaceNodeSets.some((surfaceNodes) => isSubset(nodes, surfaceNodes))) return false;
    sawSupportedCondition = true;
  }
  return sawSupportedCondition;
}

function hasLoadSurfaceSelection(model: OpenFEAModelJson, loadNames: string[]): boolean {
  const active = new Set(loadNames);
  const surfaceSets = new Map((model.surfaceSets ?? []).map((set) => [set.name, set]));
  const nodeSets = new Map(model.nodeSets.map((set) => [set.name, set]));
  const elementSets = new Map(model.elementSets.map((set) => [set.name, set]));
  let sawLoad = false;
  for (const load of model.loads) {
    if (!active.has(load.name)) continue;
    sawLoad = true;
    if (load.type === "surfaceForce" || load.type === "pressure" || load.type === "surfaceTraction" || load.type === "remoteForce" || load.type === "bearingLoad") {
      if (!(surfaceSets.get(load.surfaceSet)?.facets.length ?? 0)) return false;
      continue;
    }
    if (load.type === "surfaceHeatFlux") {
      if (!(surfaceSets.get(load.surfaceSet)?.facets.length ?? 0)) return false;
      continue;
    }
    if (load.type === "volumetricHeatGeneration") {
      if (!(elementSets.get(load.elementSet)?.elements.length ?? 0)) return false;
      continue;
    }
    if (load.type === "equivalentBoltPreload") {
      if (!(surfaceSets.get(load.surfaceSetA)?.facets.length ?? 0) || !(surfaceSets.get(load.surfaceSetB)?.facets.length ?? 0)) return false;
      continue;
    }
    if (load.type === "bodyForceDensity") {
      if (!(elementSets.get(load.elementSet)?.elements.length ?? 0)) return false;
      continue;
    }
    if (load.type === "nodalForce") {
      if (!(nodeSets.get(load.nodeSet)?.nodes.length ?? 0)) return false;
      continue;
    }
    if (load.type === "bodyGravity" || load.type === "temperature") continue;
  }
  return sawLoad || loadNames.length === 0;
}

function nodesForElementSet(model: OpenFEAModelJson, elementSetName: string): number[] {
  const selected = new Set(model.elementSets.find((set) => set.name === elementSetName)?.elements ?? []);
  const nodes = new Set<number>();
  let globalElement = 0;
  for (const block of model.elementBlocks) {
    const count = nodesPerElement(block.type);
    for (let offset = 0; offset + count <= block.connectivity.length; offset += count, globalElement += 1) {
      if (!selected.has(globalElement)) continue;
      for (let local = 0; local < count; local += 1) nodes.add(block.connectivity[offset + local]!);
    }
  }
  return [...nodes];
}

function isSubset(candidate: Set<number>, container: Set<number>): boolean {
  for (const value of candidate) {
    if (!container.has(value)) return false;
  }
  return true;
}

function validateNamedIndexSet(
  set: Record<string, unknown>,
  property: "nodes" | "elements",
  maxExclusive: number,
  names: Set<string>,
  prefix: "node-set" | "element-set",
  path: string,
  errors: ValidationIssue[]
): void {
  validateUniqueName(set.name, names, prefix, `${path}.name`, errors);
  const values = set[property];
  if (!Array.isArray(values)) {
    errors.push(issue(`invalid-${prefix}`, `${property} must be an array.`, `${path}.${property}`));
    return;
  }
  if (values.length === 0) {
    errors.push(issue(`empty-${prefix}`, `${property} must contain at least one index.`, `${path}.${property}`));
  }
  const seen = new Set<number>();
  values.forEach((value, valueIndex) => {
    const valuePath = `${path}.${property}[${valueIndex}]`;
    if (!Number.isInteger(value)) {
      errors.push(issue(`${prefix}-index-not-integer`, "Set indices must be integers.", valuePath));
      return;
    }
    if (value < 0 || value >= maxExclusive) {
      errors.push(issue(`${prefix}-index-out-of-range`, "Set indices must be in range.", valuePath));
    }
    if (seen.has(value)) {
      errors.push(issue(`duplicate-${prefix}-index`, "Set indices must be unique.", valuePath));
    }
    seen.add(value);
  });
}

function validateNameReferenceArray(
  value: unknown,
  names: Set<string>,
  missingCode: string,
  path: string,
  errors: ValidationIssue[]
): void {
  if (!Array.isArray(value)) {
    errors.push(issue("invalid-reference-list", "References must be an array.", path));
    return;
  }
  value.forEach((name, index) => {
    if (!isNonEmptyString(name) || !names.has(name)) {
      errors.push(issue(missingCode, "Reference must point to an existing name.", `${path}[${index}]`));
    }
  });
}

function validateComponents(components: unknown[], path: string, errors: ValidationIssue[]): void {
  const seen = new Set<string>();
  components.forEach((component, index) => {
    validateComponent(component, `${path}[${index}]`, errors);
    if (typeof component === "string") {
      if (seen.has(component)) {
        errors.push(issue("duplicate-component", "Components must be unique.", `${path}[${index}]`));
      }
      seen.add(component);
    }
  });
}

function validateComponent(component: unknown, path: string, errors: ValidationIssue[]): void {
  if (typeof component !== "string" || !COMPONENTS.has(component)) {
    errors.push(issue("invalid-component", "Component must be x, y, or z.", path));
  }
}

function validateNodeSetReference(nodeSet: unknown, nodeSetNames: Set<string>, path: string, errors: ValidationIssue[]): void {
  if (!isNonEmptyString(nodeSet) || !nodeSetNames.has(nodeSet)) {
    errors.push(issue("missing-node-set-reference", "Reference must point to an existing node set.", path));
  }
}

function validateElementSetReference(elementSet: unknown, elementSetNames: Set<string>, path: string, errors: ValidationIssue[]): void {
  if (!isNonEmptyString(elementSet) || !elementSetNames.has(elementSet)) {
    errors.push(issue("missing-element-set-reference", "Reference must point to an existing element set.", path));
  }
}

function validateSurfaceSetReference(surfaceSet: unknown, surfaceSetNames: Set<string>, path: string, errors: ValidationIssue[]): void {
  if (!isNonEmptyString(surfaceSet) || !surfaceSetNames.has(surfaceSet)) {
    errors.push(issue("missing-surface-set-reference", "Reference must point to an existing surface set.", path));
  }
}

function validateUniqueName(name: unknown, names: Set<string>, prefix: string, path: string, errors: ValidationIssue[]): void {
  if (!isNonEmptyString(name)) {
    errors.push(issue(`invalid-${prefix}-name`, "Name must be a non-empty string.", path));
    return;
  }
  if (names.has(name)) {
    errors.push(issue(`duplicate-${prefix}-name`, "Names must be unique.", path));
  }
  names.add(name);
}

function validateVector3(
  value: unknown,
  path: string,
  code: string,
  message: string,
  errors: ValidationIssue[]
): void {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(isFiniteNumber)) {
    errors.push(issue(code, message, path));
  }
}

function validateOptionalVector3(value: unknown, path: string, code: string, errors: ValidationIssue[]): void {
  if (value !== undefined) {
    validateVector3(value, path, code, "Vector must contain three finite numbers.", errors);
  }
}

function validateFinite(value: unknown, path: string, code: string, errors: ValidationIssue[]): void {
  if (!isFiniteNumber(value)) errors.push(issue(code, "Value must be finite.", path));
}

function validatePositive(value: unknown, path: string, code: string, errors: ValidationIssue[]): void {
  if (!isFiniteNumber(value) || value <= 0) errors.push(issue(code, "Value must be positive.", path));
}

function validateOptionalNonNegative(value: unknown, path: string, code: string, errors: ValidationIssue[]): void {
  if (value !== undefined && (!isFiniteNumber(value) || value < 0)) {
    errors.push(issue(code, "Value must be non-negative.", path));
  }
}

function report(errors: ValidationIssue[]): ValidationReport {
  return {
    ok: errors.length === 0,
    errors,
    warnings: []
  };
}

function issue(code: string, message: string, path: string): ValidationIssue {
  return { code, message, path };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}
