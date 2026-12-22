import type { DisplayModel, NamedSelection, Project, Study } from "@openfea/schema";
import { thermalSourceOf } from "@openfea/core-adapter";

/**
 * Everything a solve reads from the project, as one comparable string. Two
 * equal signatures mean a re-run would answer the same question, so results
 * are current exactly while the study still has the signature they were
 * computed from. Names, labels, display units and the safety-factor basis are
 * left out: none of them reaches the solver.
 */
export function runInputsSignature(project: Pick<Project, "customMaterials" | "geometryFiles" | "studies">, study: Study, displayModel?: Pick<DisplayModel, "coreCloudGeometry"> | null): string {
  const cached = signatureCache.get(study);
  const thermalStudies = thermalStudiesRead(project, study);
  if (cached && thermalStudies.length === cached.thermalStudies.length && thermalStudies.every((thermal, index) => thermal === cached.thermalStudies[index]) && cached.customMaterials === project.customMaterials && cached.geometryFiles === project.geometryFiles && cached.coreCloudGeometry === displayModel?.coreCloudGeometry) return cached.signature;
  const signature = stableStringify({
    type: study.type,
    ...geometryInputs(project, displayModel),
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
      targetSizeMm: study.meshSettings.targetSizeMm,
      localSizing: study.meshSettings.localSizing?.length ? study.meshSettings.localSizing.map(({ label: _label, ...rule }) => rule) : undefined,
      meshRef: study.meshSettings.meshRef,
      nodes: study.meshSettings.summary?.nodes,
      elements: study.meshSettings.summary?.elements
    },
    selections: referencedSelections(study).map((selection) => ({
      id: selection.id,
      entityType: selection.entityType,
      faces: selection.geometryRefs.map(({ bodyId, entityType, entityId }) => ({ bodyId, entityType, entityId }))
    })),
    // Their temperatures are solved on this study's mesh, so their own mesh does not matter.
    thermalStudies: thermalStudies.length ? thermalStudies.map((thermal) => runInputsSignature(project, { ...thermal, meshSettings: study.meshSettings }, displayModel)) : undefined
  });
  signatureCache.set(study, { signature, thermalStudies, customMaterials: project.customMaterials, geometryFiles: project.geometryFiles, coreCloudGeometry: displayModel?.coreCloudGeometry });
  return signature;
}

/** The model that is solved, with file contents reduced to an identity. */
export function geometryInputs(project: Pick<Project, "geometryFiles">, displayModel?: Pick<DisplayModel, "coreCloudGeometry"> | null) {
  return {
    geometry: project.geometryFiles.map((geometry) => ({
      id: geometry.id,
      model: contentKey(geometry.metadata.embeddedModel),
      source: geometrySourceKey(geometry.metadata.coreCloudGeometry)
    })),
    displayGeometry: geometrySourceKey(displayModel?.coreCloudGeometry)
  };
}

/** The thermal studies whose temperatures this study's loads take. */
export function thermalStudiesRead(project: Pick<Project, "studies">, study: Study): Study[] {
  const sources = new Set(study.loads.map(thermalSourceOf));
  return project.studies.filter((candidate) => candidate.type === "steady_state_thermal" && sources.has(candidate.id));
}

const signatureCache = new WeakMap<Study, {
  signature: string;
  thermalStudies: readonly Study[];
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
    key = textDigest(content);
    contentKeys.set(model, key);
  }
  return key;
}

/** A short stand-in for any part of the inputs: equal inputs have equal digests. */
export function inputsDigest(value: unknown): string {
  return textDigest(stableStringify(value));
}

function textDigest(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(16)}`;
}

/** JSON with sorted keys, so an object rebuilt in another key order compares equal. */
function stableStringify(value: unknown): string {
  return JSON.stringify(value ?? null, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)))
    : item);
}
