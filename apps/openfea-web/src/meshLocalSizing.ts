// Local mesh sizing per STEP B-rep face (plan 036 R2.2): persisted rules,
// their resolution against the STEP face registry, the gmsh targets the mesh
// worker applies, and the pre-mesh DOF preflight.
//
// Lightweight on purpose: MeshPanel imports it into the main bundle, so the
// face registry (stepFaces, occt-import-js) is only referenced as a type and
// the estimator comes from the dependency-free mesh-intake subpath.
import type { DisplayFace, MeshLocalSize, Study } from "@openfea/schema";
import {
  estimateMeshSize,
  localSizingPreflight,
  MAX_LOCAL_MESH_SIZE_RULES,
  type LocalSizeTarget,
  type LocalSizingPreflight,
  type LocalSizingReport,
  type MeshSizeEstimate
} from "@openfea/mesh-intake/localSizing";
import { curvatureRadius, curvatureSizedFace, measurePart, type CurvedFace, type PartMeasure } from "@openfea/mesh-intake/meshSizing";
import type { StepFaceRecord, StepFaceRegistry } from "./stepFaces";

/** Low enough for the bores of a part a few millimetres long; the DOF preflight stops a size this small on a large face. */
export const MIN_LOCAL_MESH_SIZE_MM = 0.05;
export const MAX_LOCAL_MESH_SIZES = MAX_LOCAL_MESH_SIZE_RULES;
/** Fingerprint-geometry agreement when a face id now names a slightly different tessellation. */
const FINGERPRINT_AREA_RELATIVE_TOLERANCE = 0.05;
const FINGERPRINT_CENTROID_RELATIVE_TOLERANCE = 0.01;
const FINGERPRINT_PREFIX = "stepface:";

/**
 * Element order the STEP mesh request will ask for. Mirrors
 * requestedElementOrder in @openfea/mesh-intake/elevateArtifact (parity is
 * tested) without pulling @openfea/core into the main bundle.
 */
export function studyRequestedElementOrder(solverSettings: Record<string, unknown> | undefined): 1 | 2 {
  const value = solverSettings?.elementOrder ?? solverSettings?.meshOrder;
  if (value === 1 || value === "1") return 1;
  return 2;
}

/** A display face the mesher can size: a real STEP registry face, not a placeholder. */
export function isLocalSizableFace(face: Pick<DisplayFace, "id"> | null | undefined): face is DisplayFace {
  return Boolean(face?.id.startsWith("step-face-"));
}

export function isValidLocalMeshSizeMm(value: number): boolean {
  return Number.isFinite(value) && value >= MIN_LOCAL_MESH_SIZE_MM;
}

/** Persistable rule for one picked face; `registry` supplies the B-rep fingerprint when it is loaded. */
export function meshLocalSizeForFace(face: Pick<DisplayFace, "id"> & Partial<Pick<DisplayFace, "label">>, sizeMm: number, registry: Pick<StepFaceRegistry, "faces"> | null, id?: string): MeshLocalSize {
  const record = registry?.faces.find((candidate) => candidate.faceId === face.id);
  return {
    id: id ?? `local-size-${randomId()}`,
    faceId: face.id,
    fingerprint: record?.fingerprint ?? "",
    ...(face.label ? { label: face.label } : {}),
    sizeMm
  };
}

/** Add rules for faces, replacing the size of a face that already has one. */
export function upsertMeshLocalSizes(
  rules: readonly MeshLocalSize[],
  faces: ReadonlyArray<Pick<DisplayFace, "id" | "label">>,
  sizeMm: number,
  registry: Pick<StepFaceRegistry, "faces"> | null
): MeshLocalSize[] {
  const next = [...rules];
  for (const face of faces) {
    const index = next.findIndex((rule) => rule.faceId === face.id);
    if (index >= 0) next[index] = { ...next[index]!, sizeMm };
    else if (next.length < MAX_LOCAL_MESH_SIZES) next.push(meshLocalSizeForFace(face, sizeMm, registry));
  }
  return next;
}

/**
 * Mesh settings with the mesh discarded but the user's setup kept: the
 * preset, the typed element size and the local sizing rules survive every
 * "regenerate the mesh" reset (geometry migration, imported-mesh discard, setup edits).
 */
export function meshSettingsWithoutMesh(meshSettings: Study["meshSettings"]): Study["meshSettings"] {
  return {
    preset: meshSettings.preset,
    status: "not_started",
    ...(meshSettings.targetSizeMm !== undefined ? { targetSizeMm: meshSettings.targetSizeMm } : {}),
    ...(meshSettings.localSizing?.length ? { localSizing: meshSettings.localSizing } : {})
  };
}

export type ResolvedMeshLocalSize = { rule: MeshLocalSize; record: StepFaceRecord };
export type UnresolvedMeshLocalSize = { rule: MeshLocalSize; reason: "face_not_found" | "face_changed" };

/**
 * Bind persisted rules to the current registry. The face id must still carry
 * the stored fingerprint (or one within tessellation tolerance of it); if the
 * id moved, a unique face with the stored fingerprint takes over. Otherwise
 * the rule is reported, never applied to whatever face now has that id.
 */
export function resolveMeshLocalSizes(
  rules: readonly MeshLocalSize[],
  registry: Pick<StepFaceRegistry, "faces" | "bounds">
): { resolved: ResolvedMeshLocalSize[]; unresolved: UnresolvedMeshLocalSize[] } {
  const resolved: ResolvedMeshLocalSize[] = [];
  const unresolved: UnresolvedMeshLocalSize[] = [];
  const diagonal = Math.hypot(...registry.bounds.max.map((value, axis) => value - registry.bounds.min[axis]!)) || 1;
  for (const rule of rules) {
    const byId = registry.faces.find((face) => face.faceId === rule.faceId);
    if (byId && (!rule.fingerprint || byId.fingerprint === rule.fingerprint || fingerprintMatchesRecord(rule.fingerprint, byId, diagonal))) {
      resolved.push({ rule, record: byId });
      continue;
    }
    const byFingerprint = rule.fingerprint ? registry.faces.filter((face) => face.fingerprint === rule.fingerprint) : [];
    if (byFingerprint.length === 1) {
      resolved.push({ rule, record: byFingerprint[0]! });
      continue;
    }
    unresolved.push({ rule, reason: byId ? "face_changed" : "face_not_found" });
  }
  return { resolved, unresolved };
}

/**
 * Gmsh targets in STEP model space (mm). Bounds come from the face's own
 * display triangles. Rules on bodies excluded from the structural mesh are
 * dropped by the caller's `meshIndices` filter.
 */
export function localSizeTargetsForRegistry(
  resolved: readonly ResolvedMeshLocalSize[],
  registry: Pick<StepFaceRegistry, "meshes">,
  meshIndices?: readonly number[]
): LocalSizeTarget[] {
  const included = meshIndices ? new Set(meshIndices) : null;
  const seen = new Set<string>();
  const targets: LocalSizeTarget[] = [];
  for (const { rule, record } of resolved) {
    if (included && !included.has(record.meshIndex)) continue;
    // One field per face: a duplicate rule on the same face keeps the finer size.
    if (seen.has(record.faceId)) {
      const existing = targets.find((target) => target.faceId === record.faceId)!;
      existing.size = Math.min(existing.size, rule.sizeMm);
      continue;
    }
    seen.add(record.faceId);
    targets.push({
      id: rule.id,
      faceId: record.faceId,
      size: rule.sizeMm,
      area: record.area,
      centroid: [...record.centroid],
      bounds: faceBounds(registry, record)
    });
  }
  return targets;
}

const partMeasures = new WeakMap<object, Map<string, PartMeasure>>();

/** Volume, area, length and wall thickness of the tessellated bodies, in mm. Measured once per registry. */
export function stepPartMeasure(registry: Pick<StepFaceRegistry, "meshes">, meshIndices?: readonly number[]): PartMeasure {
  const key = meshIndices?.join(",") ?? "all";
  const cached = partMeasures.get(registry) ?? new Map<string, PartMeasure>();
  partMeasures.set(registry, cached);
  let measure = cached.get(key);
  if (!measure) {
    measure = measurePart(meshIndices ? meshIndices.flatMap((index) => registry.meshes[index] ?? []) : registry.meshes);
    cached.set(key, measure);
  }
  return measure;
}

const curvedFaces = new WeakMap<object, Array<CurvedFace & { faceId: string; meshIndex: number }>>();

/** The faces curvature sizing refines. Measured once per registry. */
export function stepCurvedFaces(registry: Pick<StepFaceRegistry, "faces" | "meshes">, meshIndices?: readonly number[]): Array<CurvedFace & { faceId: string }> {
  let faces = curvedFaces.get(registry);
  if (!faces) {
    // Some readers give the radius. The layout of their triangles can hide it.
    const exact = new Map(registry.meshes.flatMap((mesh, index) => mesh.faceRanges.flatMap(({ first, surface }) =>
      surface?.kind === "cylinder" ? [[`${index}:${first}`, surface.radius] as const] : [])));
    faces = registry.faces.flatMap(({ faceId, meshIndex, area, triangleRange, surfaceType }) => {
      // Triangles without width bend a flat face by their rounding.
      if (surfaceType === "planar") return [];
      const mesh = registry.meshes[meshIndex];
      const radius = exact.get(`${meshIndex}:${triangleRange[0]}`) ?? (mesh && curvatureRadius(mesh, triangleRange));
      return radius === undefined ? [] : [{ faceId, meshIndex, area, radius }];
    });
    curvedFaces.set(registry, faces);
  }
  return meshIndices ? faces.filter((face) => meshIndices.includes(face.meshIndex)) : faces;
}

export type MeshLocalSizingPlan = {
  targets: LocalSizeTarget[];
  unresolved: UnresolvedMeshLocalSize[];
  estimate: MeshSizeEstimate;
  preflight: LocalSizingPreflight;
};

/**
 * Resolve the study's rules and run the DOF preflight before any meshing.
 * Returns null when the study has no local sizing. Lengths are STEP model
 * millimetres throughout (the registry, the preset size and the rules).
 */
export function planMeshLocalSizing(input: {
  rules: readonly MeshLocalSize[] | undefined;
  registry: Pick<StepFaceRegistry, "faces" | "meshes" | "bounds">;
  globalSizeMm: number;
  /** Elements around a full circle, when the mesh is curvature-sized. */
  curvatureSegments?: number;
  elementOrder: 1 | 2;
  maxDofs: number;
  meshIndices?: readonly number[];
}): MeshLocalSizingPlan | null {
  if (!input.rules?.length) return null;
  const { resolved, unresolved } = resolveMeshLocalSizes(input.rules, input.registry);
  const targets = localSizeTargetsForRegistry(resolved, input.registry, input.meshIndices);
  const { volume, surfaceArea } = stepPartMeasure(input.registry, input.meshIndices);
  const { curvatureSegments, globalSizeMm } = input;
  const curved = curvatureSegments === undefined ? [] : stepCurvedFaces(input.registry, input.meshIndices)
    .filter((face) => !targets.some((target) => target.faceId === face.faceId))
    .map((face) => curvatureSizedFace(face, globalSizeMm, curvatureSegments));
  const recordsByFace = new Map(resolved.map(({ record }) => [record.faceId, record]));
  const estimate = estimateMeshSize({
    volume,
    surfaceArea,
    globalSize: globalSizeMm,
    faces: [...curved, ...targets.map((target) => {
      const cylinder = recordsByFace.get(target.faceId)?.cylinder;
      return { area: target.area, size: target.size, ...(cylinder ? { cylinder: { radius: cylinder.radius, interior: cylinder.interior } } : {}) };
    })]
  });
  return { targets, unresolved, estimate, preflight: localSizingPreflight(estimate, { elementOrder: input.elementOrder, maxDofs: input.maxDofs }) };
}

/** Thrown before meshing when local refinement cannot fit the browser solver. */
export class MeshLocalSizingPreflightError extends Error {
  override name = "MeshLocalSizingPreflightError";
}

/** Summary warnings for rules the mesher could not use. */
export function meshLocalSizingWarnings(
  rules: readonly MeshLocalSize[],
  unresolved: readonly UnresolvedMeshLocalSize[],
  report: LocalSizingReport | undefined
): string[] {
  const warnings: string[] = [];
  const name = (targetId: string, faceId: string) => rules.find((rule) => rule.id === targetId)?.label ?? faceId;
  for (const entry of unresolved) {
    warnings.push(entry.reason === "face_changed"
      ? `Local size on ${entry.rule.label ?? entry.rule.faceId} was not applied: the face no longer matches the one it was set on. Pick the face again.`
      : `Local size on ${entry.rule.label ?? entry.rule.faceId} was not applied: the face is not on this part. Pick the face again.`);
  }
  for (const entry of report?.unmatched ?? []) {
    warnings.push(entry.reason === "not_finer_than_global"
      ? `Local size on ${name(entry.targetId, entry.faceId)} was not applied: it is not finer than the element size of the rest of the part.`
      : `Local size on ${name(entry.targetId, entry.faceId)} was not applied: the mesher could not identify that face after import.`);
  }
  return warnings;
}

function fingerprintMatchesRecord(fingerprint: string, record: StepFaceRecord, diagonal: number): boolean {
  const parsed = parseFingerprint(fingerprint);
  if (!parsed) return false;
  const areaScale = Math.max(parsed.area, record.area);
  const areaOk = areaScale > 0 && Math.abs(parsed.area - record.area) / areaScale <= FINGERPRINT_AREA_RELATIVE_TOLERANCE;
  const centroidOk = Math.hypot(...parsed.centroid.map((value, axis) => value - record.centroid[axis]!)) <= FINGERPRINT_CENTROID_RELATIVE_TOLERANCE * diagonal;
  return areaOk && centroidOk;
}

function parseFingerprint(fingerprint: string): { area: number; centroid: [number, number, number] } | null {
  if (!fingerprint.startsWith(FINGERPRINT_PREFIX)) return null;
  const fields = Object.fromEntries(fingerprint.slice(FINGERPRINT_PREFIX.length).split("|").map((part) => {
    const separator = part.indexOf("=");
    return [part.slice(0, separator), part.slice(separator + 1)];
  }));
  const area = Number(fields.a);
  const centroid = String(fields.c ?? "").split(",").map(Number);
  if (!Number.isFinite(area) || centroid.length !== 3 || !centroid.every(Number.isFinite)) return null;
  return { area, centroid: centroid as [number, number, number] };
}

function faceBounds(registry: Pick<StepFaceRegistry, "meshes">, record: StepFaceRecord): LocalSizeTarget["bounds"] {
  const mesh = registry.meshes[record.meshIndex];
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  if (mesh) {
    for (let triangle = record.triangleRange[0]; triangle <= record.triangleRange[1]; triangle += 1) {
      for (let corner = 0; corner < 3; corner += 1) {
        const vertex = mesh.indices[triangle * 3 + corner];
        if (vertex === undefined) continue;
        for (let axis = 0; axis < 3; axis += 1) {
          const value = mesh.positions[vertex * 3 + axis]!;
          if (value < min[axis]!) min[axis] = value;
          if (value > max[axis]!) max[axis] = value;
        }
      }
    }
  }
  if (!Number.isFinite(min[0])) return { min: [...record.centroid], max: [...record.centroid] };
  return { min, max };
}

function randomId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
