import type { DisplayModel, NamedSelection, Project, Study } from "@openfea/schema";

/**
 * Everything a solve reads from the project, as one comparable string. Two
 * equal signatures mean a re-run would answer the same question, so results
 * are current exactly while the study still has the signature they were
 * computed from. Names, labels, display units and the safety-factor basis are
 * left out: none of them reaches the solver.
 */
export function runInputsSignature(project: Pick<Project, "customMaterials" | "geometryFiles">, study: Study, displayModel?: Pick<DisplayModel, "coreCloudGeometry"> | null): string {
  const cached = signatureCache.get(study);
  if (cached && cached.customMaterials === project.customMaterials && cached.geometryFiles === project.geometryFiles && cached.coreCloudGeometry === displayModel?.coreCloudGeometry) return cached.signature;
  const signature = stableStringify({
    type: study.type,
    geometry: project.geometryFiles.map((geometry) => ({
      id: geometry.id,
      model: contentKey(geometry.metadata.embeddedModel),
      source: geometrySourceKey(geometry.metadata.coreCloudGeometry)
    })),
    displayGeometry: geometrySourceKey(displayModel?.coreCloudGeometry),
    materials: study.materialAssignments.map(({ materialId, selectionRef, bodyId, parameters }) => ({
      materialId,
      selectionRef,
      bodyId,
      parameters,
      definition: project.customMaterials?.find((material) => material.id === materialId)
    })),
    contacts: study.contacts,
    constraints: study.constraints.map(withoutLabel),
    loads: study.loads.map(withoutLabel),
    loadCases: study.loadCases?.length ? study.loadCases : undefined,
    loadCombinations: study.loadCombinations?.length ? study.loadCombinations : undefined,
    solverSettings: solverInputs(study),
    mesh: {
      preset: study.meshSettings.preset,
      localSizing: study.meshSettings.localSizing?.length ? study.meshSettings.localSizing.map(({ label: _label, ...rule }) => rule) : undefined,
      meshRef: study.meshSettings.meshRef,
      nodes: study.meshSettings.summary?.nodes,
      elements: study.meshSettings.summary?.elements
    },
    selections: referencedSelections(study).map((selection) => ({
      id: selection.id,
      entityType: selection.entityType,
      faces: selection.geometryRefs.map(({ bodyId, entityType, entityId }) => ({ bodyId, entityType, entityId }))
    }))
  });
  signatureCache.set(study, { signature, customMaterials: project.customMaterials, geometryFiles: project.geometryFiles, coreCloudGeometry: displayModel?.coreCloudGeometry });
  return signature;
}

const signatureCache = new WeakMap<Study, {
  signature: string;
  customMaterials: Project["customMaterials"];
  geometryFiles: Project["geometryFiles"];
  coreCloudGeometry: DisplayModel["coreCloudGeometry"];
}>();

function withoutLabel<Entry extends { parameters: Record<string, unknown> }>(entry: Entry): Entry {
  const { label: _label, ...parameters } = entry.parameters;
  return { ...entry, parameters };
}

function solverInputs(study: Study): Record<string, unknown> {
  const { createdAt: _createdAt, ...settings } = study.solverSettings as Record<string, unknown>;
  return settings;
}

function referencedSelections(study: Study): NamedSelection[] {
  const refs = new Set([
    ...study.materialAssignments.map((assignment) => assignment.selectionRef),
    ...[...study.constraints, ...study.loads].flatMap((entry) => [entry.selectionRef, ...(entry.selectionRefs ?? [])]),
    ...study.loads.map((load) => load.parameters.secondarySelectionRef),
    ...study.contacts.flatMap((contact) => [contact.source, contact.target])
  ]);
  return study.namedSelections.filter((selection) => refs.has(selection.id));
}

/** A geometry source with its file content reduced to an identity. */
function geometrySourceKey(source: unknown): unknown {
  return source && typeof source === "object" && "contentBase64" in source ? { ...source, contentBase64: contentKey(source) } : source;
}

const contentKeys = new WeakMap<object, string>();

/** A short identity for an embedded CAD file, hashed once per file object. */
function contentKey(model: unknown): string | undefined {
  if (!model || typeof model !== "object") return undefined;
  const content = (model as { contentBase64?: unknown }).contentBase64;
  if (typeof content !== "string") return undefined;
  let key = contentKeys.get(model);
  if (!key) {
    let hash = 0x811c9dc5;
    for (let index = 0; index < content.length; index += 1) {
      hash = Math.imul(hash ^ content.charCodeAt(index), 0x01000193);
    }
    key = `${content.length}:${(hash >>> 0).toString(16)}`;
    contentKeys.set(model, key);
  }
  return key;
}

/** JSON with sorted keys, so an object rebuilt in another key order compares equal. */
function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)))
    : item);
}
