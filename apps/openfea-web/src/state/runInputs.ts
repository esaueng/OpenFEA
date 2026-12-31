import type { DisplayModel, Load, Project, Study } from "@openfea/schema";
import { payloadContactKey, thermalSourceOf } from "@openfea/core-adapter";
import { hasPerBodyMaterialAssignments } from "@openfea/materials";
import { structuralDofBudget } from "@openfea/solve-pipeline/limits";
import { holdsOneLoad, LOAD_DEFINITIONS, selectionRefsFor, studySolver } from "@openfea/study-core";
import { CUBE } from "../lib/runTimeEstimate";
import { isFromMesher } from "../meshMaker";
import { stepMeshIndexFromObjectId } from "../stepFaces";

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
  const signature = solveInputs(project, withoutCaseNames(study), displayModel, loadInputs, askedMesh);
  signatureCache.set(study, { signature, thermalStudies, customMaterials: project.customMaterials, geometryFiles: project.geometryFiles, coreCloudGeometry: displayModel?.coreCloudGeometry });
  return signature;
}

function solveInputs(project: Parameters<typeof runInputsSignature>[0], study: Study, displayModel: Parameters<typeof runInputsSignature>[2], inputsOf: (load: Load) => Load, meshOf: (study: Study) => object = countedMesh): string {
  const thermalStudies = thermalStudiesRead(project, study);
  return stableStringify({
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
    loads: study.loads.map(inputsOf),
    // A hidden case is named after its load when it is written, so its name follows the label late.
    loadCases: study.loadCases?.length ? study.loadCases.map((loadCase) => (holdsOneLoad(loadCase) ? { ...loadCase, name: undefined } : loadCase)) : undefined,
    loadCombinations: study.loadCombinations?.length ? study.loadCombinations : undefined,
    solverSettings: solverInputs(study),
    mesh: { ...meshSizes(study), ...meshOf(study) },
    selections: selectionInputs(study, [...study.materialAssignments.map((assignment) => assignment.selectionRef), ...boundaryRefs(study), ...connectionRefs(study)]),
    // Their temperatures are solved on this study's mesh, so their own mesh does not matter.
    thermalStudies: thermalStudies.length ? thermalStudies.map((thermal) => solveInputs(project, { ...thermal, meshSettings: study.meshSettings }, displayModel, inputsOf, meshOf)) : undefined
  });
}

/** One certain mesh. */
const countedMesh = ({ meshSettings: { meshRef, summary } }: Study) => ({ meshRef, nodes: summary?.nodes, elements: summary?.elements });

/**
 * The mesh of the part as far as its results depend on it. Its size and the rest of the study decide what a mesher makes of it,
 * and another mesher makes other nodes for the same question. Results solved on a mesh by Gmsh stay current on that account.
 */
const askedMesh = (study: Study) => isFromMesher(study.meshSettings.summary) ? { meshRef: study.meshSettings.meshRef } : countedMesh(study);

/** Everything that decides how stiff the part is and how it is held, as one comparable string: loads can be added up while it stays the same. */
export function stiffnessSignature(project: Parameters<typeof runInputsSignature>[0], study: Study, displayModel?: Parameters<typeof runInputsSignature>[2]): string {
  return solveInputs(project, { ...study, loads: [], loadCases: undefined, loadCombinations: undefined } as Study, displayModel, loadInputs);
}

/** One load and the faces it acts on, as one comparable string. */
export function loadSignature(study: Study, load: Load): string {
  return stableStringify({ load: loadInputs(load), selections: selectionInputs(study, boundaryRefs({ constraints: [], loads: [load] })) });
}

/**
 * Digest of every input of a run but the mesh: what holds for this setup holds on any mesh of it.
 * Project files hold it, so it goes on reading what it always did.
 */
export function setupFingerprint(project: Pick<Project, "customMaterials" | "geometryFiles" | "studies">, study: Study, displayModel?: Pick<DisplayModel, "coreCloudGeometry"> | null): string {
  return inputsDigest(solveInputs(project, { ...study, meshSettings: { preset: "coarse", status: "not_started" } }, displayModel, withoutLabel));
}

/** Digest of what a run solved, for its record. Records of earlier runs are compared with it, so it goes on reading the names of load cases and how a direction was chosen too. */
export function solvedInputsDigest(project: Parameters<typeof runInputsSignature>[0], study: Study, displayModel?: Parameters<typeof runInputsSignature>[2]): string {
  return inputsDigest(solveInputs(project, study, displayModel, withoutLabel));
}

/** Everything the mesher reads from the project, as one comparable string: a mesh fits its study while this stays the same. */
export function meshInputsSignature(project: Pick<Project, "geometryFiles">, study: Study, displayModel?: Pick<DisplayModel, "coreCloudGeometry"> | null): string {
  const { elementOrder, meshOrder } = study.solverSettings as Record<string, unknown>;
  // Bodies that are only carried stay out of the mesh. Which ones those are follows from what the supports and loads act on
  // (planStepStructuralBodies). Connected bodies are all meshed, and only a STEP part has bodies that can be left out.
  const carriesBodies = !study.contacts.length && study.loads.some(carriesStepBody);
  return stableStringify({
    ...geometryInputs(project, displayModel),
    sizes: meshSizes(study),
    elementOrder,
    meshOrder,
    connections: study.contacts.map(({ type, source, target }) => [type, source, target]),
    bodiesHaveOwnMaterial: hasPerBodyMaterialAssignments(study.materialAssignments),
    carried: carriesBodies ? study.loads.map((load) => [load.id, load.type, selectionRefsFor(load), payloadContactKey(load)]) : undefined,
    supported: carriesBodies ? study.constraints.flatMap(selectionRefsFor) : undefined,
    selections: selectionInputs(study, [...connectionRefs(study), ...(carriesBodies ? boundaryRefs(study) : [])])
  });
}

/** Whether a mesh made for one study can be used for another, or for the same one after an edit. */
export function meshFits(mesh: Study["meshSettings"], madeFor: StudyOfProject, now: StudyOfProject): boolean {
  return meshInputsSignature(madeFor.project, madeFor.study) === meshInputsSignature(now.project, now.study) && !isMeshOfOtherSolver(mesh, madeFor.study, now.study);
}

type StudyOfProject = { project: Pick<Project, "geometryFiles">; study: Study };

/**
 * Whether a mesh suits only the solver it was made for. Multigrid takes meshes that a factorization may have no memory for: one with
 * room for a cube of as many nodes has room for any part. And a mesh coarser than was asked for goes by what its solver has room for.
 */
export function isMeshOfOtherSolver({ summary }: Study["meshSettings"], madeFor: Study, study: Study): boolean {
  const solver = studySolver(study);
  if (studySolver(madeFor) === solver) return false;
  return summary?.density?.isAtNodeBudget === true || (solver === "factorization" && 3 * (summary?.nodes ?? 0) > structuralDofBudget(CUBE, "factorization"));
}

function carriesStepBody({ type, parameters }: Load): boolean {
  const payload = parameters.payloadObject as { id?: unknown } | undefined;
  return type === "gravity" && typeof payload?.id === "string" && stepMeshIndexFromObjectId(payload.id) !== null;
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

/** The results of a load case follow its name (`casesNamed`). */
const withoutCaseNames = (study: Study): Study => ({
  ...study,
  loadCases: study.loadCases?.map((loadCase) => ({ ...loadCase, name: "" })),
  loadCombinations: study.loadCombinations?.map((combination) => ({ ...combination, name: "" }))
}) as Study;

/** How a direction was chosen reaches the solver only for a pressure, as the side of its face. */
function loadInputs(load: Load): Load {
  const { directionMode, ...parameters } = withoutLabel(load).parameters;
  return { ...load, parameters: LOAD_DEFINITIONS[load.type].alongFaceNormal ? { ...parameters, directionMode } : parameters };
}

function solverInputs(study: Study): Record<string, unknown> {
  const { createdAt: _createdAt, dampingMeasured: _dampingMeasured, ...settings } = study.solverSettings as Record<string, unknown>;
  return settings;
}

function meshSizes({ meshSettings: { preset, targetSizeMm, localSizing } }: Study) {
  return { preset, targetSizeMm, localSizing: localSizing?.length ? localSizing.map(({ label: _label, ...rule }) => rule) : undefined };
}

function boundaryRefs(study: Pick<Study, "constraints" | "loads">): unknown[] {
  return [
    ...[...study.constraints, ...study.loads].flatMap((entry) => [entry.selectionRef, ...(entry.selectionRefs ?? [])]),
    ...study.loads.map((load) => load.parameters.secondarySelectionRef)
  ];
}

function connectionRefs(study: Study): string[] {
  return study.contacts.flatMap((contact) => [contact.source, contact.target]);
}

/** The faces and bodies the refs stand for, without the names people gave them. */
function selectionInputs(study: Study, refs: readonly unknown[]) {
  const used = new Set(refs);
  return study.namedSelections.filter((selection) => used.has(selection.id)).map((selection) => ({
    id: selection.id,
    entityType: selection.entityType,
    faces: selection.geometryRefs.map(({ bodyId, entityType, entityId }) => ({ bodyId, entityType, entityId }))
  }));
}

/** A geometry source with its file content reduced to an identity. */
function geometrySourceKey(source: unknown): unknown {
  if (!source || typeof source !== "object" || !("contentBase64" in source || "contentDigest" in source)) return source;
  const { contentDigest: _contentDigest, ...rest } = source as { contentDigest?: string };
  return { ...rest, contentBase64: contentKey(source) };
}

/**
 * The model without the content of its files, which can be tens of megabytes. Their identities
 * take its place, so every signature and fingerprint stays the same.
 */
export function withoutFileContents<Model extends Pick<DisplayModel, "coreCloudGeometry" | "nativeCad" | "visualMesh">>({ geometryFiles }: Pick<Project, "geometryFiles">, displayModel: Model): { geometryFiles: Project["geometryFiles"]; displayModel: Model } {
  const { nativeCad, visualMesh, coreCloudGeometry } = displayModel;
  return {
    geometryFiles: geometryFiles.map((geometry) => ({
      ...geometry,
      metadata: { embeddedModel: withoutContent(geometry.metadata.embeddedModel), coreCloudGeometry: withoutContent(geometry.metadata.coreCloudGeometry) }
    })),
    displayModel: {
      ...displayModel,
      ...(nativeCad ? { nativeCad: withoutContent(nativeCad) } : {}),
      ...(visualMesh ? { visualMesh: withoutContent(visualMesh) } : {}),
      ...(coreCloudGeometry ? { coreCloudGeometry: withoutContent(coreCloudGeometry) } : {})
    }
  };
}

function withoutContent<Source>(source: Source): Source {
  if (!source || typeof source !== "object" || !("contentBase64" in source)) return source;
  const { contentBase64: _contentBase64, ...rest } = source;
  return { ...rest, contentDigest: contentKey(source) } as unknown as Source;
}

const contentKeys = new WeakMap<object, string>();

/** A short identity for an embedded CAD file, hashed once per file object. */
function contentKey(model: unknown): string | undefined {
  if (!model || typeof model !== "object") return undefined;
  const { contentBase64: content, contentDigest } = model as { contentBase64?: unknown; contentDigest?: string };
  if (typeof content !== "string") return contentDigest;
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
