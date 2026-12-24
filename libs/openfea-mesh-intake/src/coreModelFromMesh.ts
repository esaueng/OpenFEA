// Wraps a parsed volume mesh as a Core model: nodes, element blocks and sets,
// boundary facets and surface sets. It carries no material, support, load or
// step. Those belong to the study and are applied on every run by
// @openfea/core-adapter, the only place that translates them.
import {
  connectedComponents,
  OPENFEA_MODEL_SCHEMA,
  OPENFEA_MODEL_SCHEMA_VERSION,
  type OpenFEAModelJson
} from "@openfea/core";
import { bodyElementBlockName, bodyIdFromElementBlockName } from "@openfea/materials";
import type { CoreVolumeMeshArtifact } from "./types";

/** Element blocks name this material until a run assigns the study's own. It is never in `materials`. */
export const UNASSIGNED_MATERIAL_NAME = "unassigned";

export function coreMeshModelFromVolumeMesh(artifact: CoreVolumeMeshArtifact): OpenFEAModelJson {
  validateVolumeMeshArtifact(artifact);
  const bodyIds = bodyIdsForVolumeMesh(artifact);
  // Element indices are global across blocks in block order, so per-body
  // blocks need the elements (and every facet's owner index) grouped by body.
  const volumeMesh = bodyIds.length ? bodyOrderedVolumeMesh(artifact, bodyIds) : artifact;
  return {
    schema: OPENFEA_MODEL_SCHEMA,
    schemaVersion: OPENFEA_MODEL_SCHEMA_VERSION,
    nodes: { coordinates: [...volumeMesh.nodes.coordinates] },
    materials: [],
    elementBlocks: bodyIds.length
      ? bodyIds.map((bodyId) => {
        const name = bodyElementBlockName(bodyId);
        return elementBlock(name, volumeMesh.elements.filter((element) => element.physicalName === name));
      })
      : [elementBlock("solid", volumeMesh.elements)],
    nodeSets: [],
    elementSets: elementSetsForVolumeMesh(volumeMesh),
    surfaceFacets: volumeMesh.surfaceFacets.map((facet) => ({ ...facet, nodes: [...facet.nodes] })),
    surfaceSets: volumeMesh.surfaceSets.map((set) => ({ name: set.name, facets: [...set.facets] })),
    boundaryConditions: [],
    loads: [],
    steps: [],
    coordinateSystem: volumeMesh.coordinateSystem,
    meshProvenance: {
      kind: "opencae_core_fea",
      solver: "opencae-core-local",
      resultSource: "computed",
      meshSource: volumeMesh.metadata.source === "structured_block" ? "structured_block_core" : "actual_volume_mesh"
    }
  };
}

function validateVolumeMeshArtifact(volumeMesh: CoreVolumeMeshArtifact): void {
  if (volumeMesh.elements.length === 0) throw new Error("The mesh has no elements inside the part.");
  if (volumeMesh.surfaceFacets.length === 0) throw new Error("The mesh has no elements on the faces of the part.");
  if (volumeMesh.metadata.meshQuality.invertedElementCount > 0) {
    throw new Error(`${volumeMesh.metadata.meshQuality.invertedElementCount} elements of the mesh are folded over. Try another element size.`);
  }
  const { componentCount } = connectedComponents({ elementBlocks: [elementBlock("solid", volumeMesh.elements)] });
  if (componentCount !== volumeMesh.metadata.connectedComponentCount) {
    throw new Error(`The mesh has ${componentCount} separate pieces, but ${volumeMesh.metadata.connectedComponentCount} were expected. Generate the mesh again.`);
  }
}

function elementBlock(name: string, elements: CoreVolumeMeshArtifact["elements"]): OpenFEAModelJson["elementBlocks"][number] {
  return {
    name,
    type: elements[0]!.type,
    material: UNASSIGNED_MATERIAL_NAME,
    connectivity: elements.flatMap((element) => element.connectivity)
  };
}

/** Body ids carried by `body:<id>` volume physical groups, in first-appearance order. */
function bodyIdsForVolumeMesh(volumeMesh: CoreVolumeMeshArtifact): string[] {
  const bodyIds = new Set<string>();
  for (const element of volumeMesh.elements) {
    const bodyId = element.physicalName ? bodyIdFromElementBlockName(element.physicalName) : undefined;
    if (bodyId !== undefined) bodyIds.add(bodyId);
  }
  return [...bodyIds];
}

function bodyOrderedVolumeMesh(volumeMesh: CoreVolumeMeshArtifact, bodyIds: readonly string[]): CoreVolumeMeshArtifact {
  const order: number[] = [];
  for (const bodyId of bodyIds) {
    const name = bodyElementBlockName(bodyId);
    volumeMesh.elements.forEach((element, index) => {
      if (element.physicalName === name) order.push(index);
    });
  }
  if (order.length !== volumeMesh.elements.length) {
    throw new Error("The mesh does not say of every element which body it belongs to. Generate the mesh again.");
  }
  if (order.every((oldIndex, newIndex) => oldIndex === newIndex)) return volumeMesh;
  const newIndexByOld = new Int32Array(order.length);
  order.forEach((oldIndex, newIndex) => {
    newIndexByOld[oldIndex] = newIndex;
  });
  return {
    ...volumeMesh,
    elements: order.map((oldIndex) => volumeMesh.elements[oldIndex]!),
    surfaceFacets: volumeMesh.surfaceFacets.map((facet) => ({ ...facet, element: newIndexByOld[facet.element]! }))
  };
}

function elementSetsForVolumeMesh(volumeMesh: CoreVolumeMeshArtifact): OpenFEAModelJson["elementSets"] {
  const byPhysicalName = new Map<string, number[]>();
  volumeMesh.elements.forEach((element, index) => {
    if (!element.physicalName || element.physicalName === ALL_ELEMENTS) return;
    const elements = byPhysicalName.get(element.physicalName);
    if (elements) elements.push(index);
    else byPhysicalName.set(element.physicalName, [index]);
  });
  return [
    { name: ALL_ELEMENTS, elements: Array.from({ length: volumeMesh.elements.length }, (_value, index) => index) },
    ...[...byPhysicalName].map(([name, elements]) => ({ name, elements }))
  ];
}

const ALL_ELEMENTS = "allElements";
