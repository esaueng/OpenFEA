import type { Study } from "@openfea/schema";
import { payloadContactKey, type PayloadContact } from "@openfea/core-adapter";
import type { StepBodyBounds, StepBodyIdentity, StepBodyShape } from "@openfea/mesh-intake";
import { bodyElementBlockName, bodyLabelForId, hasPerBodyMaterialAssignments, materialAssignmentForBody } from "@openfea/materials";
import { payloadObjectForLoad } from "./loadPreview";
import {
  nearestStepFaceIdOnMeshes,
  stepBodyShapeForMesh,
  stepFaceRecordForId,
  stepMeshIndexFromObjectId,
  type StepFaceRegistry
} from "./stepFaces";
import type { OwnBodies } from "./workers/meshProtocol";

/**
 * Internal meshing plan for a STEP assembly whose disconnected carried parts
 * are represented as payload loads. It is deliberately not persisted into
 * the user's study: the assembly stays visible and its original selections
 * remain editable after the solve.
 */
export type StepStructuralBodyPlan = {
  structuralMeshIndices: number[];
  structuralBodies: StepBodyShape[];
  excludedBodyCount: number;
  payloadContactFaceByLoadId: Record<string, string>;
};

/**
 * Resolve explicit Boolean-fuse connections to the exact STEP preview bodies
 * selected by the user. Connected fuse pairs are coalesced into one group so
 * the mesher can perform one deterministic OCC union per requested assembly
 * component without touching unrelated bodies.
 */
export function stepFuseBodyGroups(study: Study, registry: StepFaceRegistry): StepBodyShape[][] {
  return stepFuseMeshIndexGroups(study, registry).map((meshIndices) => meshIndices.map((meshIndex) => {
    const shape = stepBodyShapeForMesh(registry, meshIndex);
    if (!shape) throw new Error(`Body ${meshIndex + 1} could not be measured, so it cannot be fused.`);
    return shape;
  }));
}

/**
 * Per-body materials (plan 036 R1.3): one identity per tessellated STEP body,
 * so the mesher stamps each body's elements with `body:step-object-<n>`.
 * A Boolean fuse makes its bodies one solid, which can carry one material only.
 */
export function stepMaterialBodyIdentities(study: Study, registry: StepFaceRegistry): StepBodyIdentity[] {
  for (const group of stepFuseMeshIndexGroups(study, registry)) {
    const bodyIds = group.map((meshIndex) => `step-object-${meshIndex + 1}`);
    const materialKeys = new Set(bodyIds.map((bodyId) => materialKey(study, bodyId)));
    if (materialKeys.size > 1) {
      throw new Error(`${bodyIds.map(bodyLabelForId).join(", ")} are fused into one solid, so they cannot have different materials. Give them the same material, or use a tie instead.`);
    }
  }
  return registry.meshes.flatMap((_mesh, meshIndex) => {
    const shape = stepBodyShapeForMesh(registry, meshIndex);
    return shape ? [{ name: bodyElementBlockName(`step-object-${meshIndex + 1}`), shape }] : [];
  });
}

/** The same for bodies of one material. */
function materialKey(study: Study, bodyId: string): string {
  const assignment = materialAssignmentForBody(study.materialAssignments, bodyId);
  return JSON.stringify([assignment?.materialId, assignment?.parameters ?? {}]);
}

/**
 * What our mesher does with the bodies of a file, which is what Gmsh's path does
 * (docs/architecture/mesher.md). Undefined for a file with one.
 * - Fused bodies are one piece, and nothing else is.
 * - With a tie or a contact every body has nodes of its own: the solver joins the
 *   two faces, and needs elements on both.
 * - Without connections all bodies that touch on a wall are one piece. Along a
 *   line or at a point nothing connects them, which the mesh step says.
 * - Bodies that overlap and should be one piece are joined if the build can do it
 *   and they are of one material.
 */
export function stepOwnBodies(study: Study, registry: StepFaceRegistry, structural: StepStructuralBodyPlan | null): OwnBodies | undefined {
  if (registry.meshes.length < 2) return undefined;
  const groups = stepFuseMeshIndexGroups(study, registry);
  const only = structural?.structuralMeshIndices;
  const keys = hasPerBodyMaterialAssignments(study.materialAssignments) ? registry.meshes.map((_, meshIndex) => materialKey(study, `step-object-${meshIndex + 1}`)) : [];
  return {
    faceCounts: registry.meshes.map((_, meshIndex) => registry.faces.filter((face) => face.meshIndex === meshIndex).length),
    ...(only ? { only } : {}),
    share: groups.length ? groups : !study.contacts?.length && only?.length !== 1,
    ...(new Set(keys).size > 1 ? { materials: keys.map((key) => keys.indexOf(key)) } : {})
  };
}

function stepFuseMeshIndexGroups(study: Study, registry: StepFaceRegistry): number[][] {
  const parent = new Map<number, number>();
  // Iterative with path compression: a recursive find overflows the stack on
  // long fuse chains that crafted projects can build.
  const find = (meshIndex: number): number => {
    let root = meshIndex;
    let next = parent.get(root);
    while (next !== undefined && next !== root) {
      root = next;
      next = parent.get(root);
    }
    let current = meshIndex;
    let following = parent.get(current);
    while (following !== undefined && following !== root) {
      parent.set(current, root);
      current = following;
      following = parent.get(current);
    }
    return root;
  };
  const union = (left: number, right: number): void => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parent.set(rightRoot, leftRoot);
  };

  for (const connection of (study.contacts ?? []).filter((candidate) => candidate.type === "fuse")) {
    const source = meshIndexForSelection(study, registry, connection.source);
    const target = meshIndexForSelection(study, registry, connection.target);
    if (source === null || target === null) {
      throw new Error("Two faces are fused, but the body of one is not known. Pick the faces of this connection again.");
    }
    if (source === target) {
      throw new Error("Two faces of the same body are fused. Pick faces of two bodies for this connection.");
    }
    parent.set(source, find(source));
    parent.set(target, find(target));
    union(source, target);
  }

  const groups = new Map<number, number[]>();
  for (const meshIndex of parent.keys()) {
    const root = find(meshIndex);
    const group = groups.get(root) ?? [];
    group.push(meshIndex);
    groups.set(root, group);
  }
  return [...groups.values()];
}

/**
 * Identify the one connected structural body from its support/non-payload
 * selections. Payload object bodies and unselected disconnected bodies are
 * excluded from tetrahedral meshing, while their selected weights are mapped
 * onto the retained body at the closest physical contact face.
 */
export function planStepStructuralBodies(study: Study, registry: StepFaceRegistry): StepStructuralBodyPlan | null {
  const nonEmptyMeshIndices = registry.meshes
    .map((mesh, meshIndex) => ({ mesh, meshIndex }))
    .filter(({ mesh }) => mesh.positions.length >= 3)
    .map(({ meshIndex }) => meshIndex);
  if (nonEmptyMeshIndices.length <= 1) return null;

  // Any explicit assembly connection makes both selected bodies structural.
  // Payload isolation is a single-body convenience and must not delete a body
  // participating in a tie, contact, or Boolean fuse operation.
  if ((study.contacts?.length ?? 0) > 0) return null;

  const payloadLoads = study.loads
    .map((load) => ({ load, payload: payloadObjectForLoad(load) }))
    .filter(({ load, payload }) => load.type === "gravity" && stepMeshIndexFromObjectId(payload?.id) !== null);
  if (payloadLoads.length === 0) return null;

  const structuralMeshIndices = new Set<number>();
  const structuralSelectionRefs = [...study.constraints, ...study.loads.filter((load) => load.type !== "gravity")]
    .flatMap(({ selectionRef, selectionRefs = [] }) => [selectionRef, ...selectionRefs]);
  for (const selectionRef of structuralSelectionRefs) {
    const selection = study.namedSelections.find((candidate) => candidate.id === selectionRef);
    for (const ref of selection?.geometryRefs ?? []) {
      const face = stepFaceRecordForId(registry, ref.entityId);
      if (face) structuralMeshIndices.add(face.meshIndex);
    }
  }

  // The current solver has no bonded/contact interface model. Isolating more
  // than one structural body would only recreate the disconnected-component
  // failure, so activate this workflow only when the study identifies one.
  if (structuralMeshIndices.size !== 1) return null;
  const structural = [...structuralMeshIndices];
  const structuralBodies = structural
    .map((meshIndex) => stepBodyShapeForMesh(registry, meshIndex))
    .filter((shape): shape is StepBodyShape => Boolean(shape));
  if (structuralBodies.length !== structural.length) return null;

  const payloadContactFaceByLoadId: Record<string, string> = {};
  for (const load of study.loads) {
    if (load.type !== "gravity") continue;
    const payload = payloadObjectForLoad(load);
    const payloadMeshIndex = stepMeshIndexFromObjectId(payload?.id);
    const selectionMeshIndex = meshIndexForSelection(study, registry, load.selectionRef);
    const excludedSelection = selectionMeshIndex !== null && !structuralMeshIndices.has(selectionMeshIndex);
    if (payloadMeshIndex === null) {
      // An ordinary gravity load already applied to the structural body is
      // safe to retain. A load on an excluded body cannot be remapped without
      // a stable payload-object identity, so leave the legacy failure honest.
      if (excludedSelection) return null;
      continue;
    }
    if (structuralMeshIndices.has(payloadMeshIndex)) continue;
    const bounds = stepBodyShapeForMesh(registry, payloadMeshIndex);
    if (!bounds) return null;
    const direction = normalizedDirection(load.parameters.direction);
    const contactPoint = supportPointOnBounds(bounds, direction);
    const preferredNormal: [number, number, number] = [-direction[0], -direction[1], -direction[2]];
    const faceId = nearestStepFaceIdOnMeshes(registry, contactPoint, structural, preferredNormal);
    if (!faceId) return null;
    payloadContactFaceByLoadId[load.id] = faceId;
  }

  if (Object.keys(payloadContactFaceByLoadId).length === 0) return null;
  return {
    structuralMeshIndices: structural,
    structuralBodies,
    excludedBodyCount: nonEmptyMeshIndices.length - structural.length,
    payloadContactFaceByLoadId
  };
}

/** The contact faces the plan found, for the run to rest each payload on. The study keeps the user's own selections. */
export function stepPayloadContacts(study: Study, plan: StepStructuralBodyPlan): PayloadContact[] {
  return study.loads.flatMap((load) => {
    const faceId = plan.payloadContactFaceByLoadId[load.id];
    return faceId ? [{ loadId: load.id, payloadKey: payloadContactKey(load), faceId }] : [];
  });
}

export function stepStructuralBodyWarning(plan: StepStructuralBodyPlan): string {
  const count = plan.excludedBodyCount;
  return `Only the body that is held was meshed. ${count.toLocaleString()} other ${count === 1 ? "body is" : "bodies are"} only shown. Add a payload mass for each one whose weight counts.`;
}

function meshIndexForSelection(study: Study, registry: StepFaceRegistry, selectionRef: string): number | null {
  const selection = study.namedSelections.find((candidate) => candidate.id === selectionRef);
  for (const ref of selection?.geometryRefs ?? []) {
    const face = stepFaceRecordForId(registry, ref.entityId);
    if (face) return face.meshIndex;
  }
  return null;
}

function normalizedDirection(value: unknown): [number, number, number] {
  const direction = Array.isArray(value) && value.length === 3 && value.every((component) => typeof component === "number" && Number.isFinite(component))
    ? value as [number, number, number]
    : [0, 0, -1] as [number, number, number];
  const length = Math.hypot(direction[0], direction[1], direction[2]);
  return length > 1e-12
    ? [direction[0] / length, direction[1] / length, direction[2] / length]
    : [0, 0, -1];
}

function supportPointOnBounds(bounds: StepBodyBounds, direction: [number, number, number]): [number, number, number] {
  const center: [number, number, number] = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2
  ];
  const halfSize = [
    (bounds.max[0] - bounds.min[0]) / 2,
    (bounds.max[1] - bounds.min[1]) / 2,
    (bounds.max[2] - bounds.min[2]) / 2
  ];
  let distance = Infinity;
  for (let axis = 0; axis < 3; axis += 1) {
    const component = Math.abs(direction[axis]!);
    if (component > 1e-12) distance = Math.min(distance, halfSize[axis]! / component);
  }
  if (!Number.isFinite(distance)) return center;
  return [
    center[0] + direction[0] * distance,
    center[1] + direction[1] * distance,
    center[2] + direction[2] * distance
  ];
}
