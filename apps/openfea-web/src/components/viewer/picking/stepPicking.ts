import type { DisplayModel } from "@openfea/schema";
import type { ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import { viewerNormalToModelSpace, viewerPointToModelSpace } from "../../../modelOrientation";
import { resolveStepPickFaceId, stepFaceIdFromPickObject, stepPreviewMeshIndexFor } from "../selection";
import type { ModelSelectionHit } from "../viewerTypes";
import { isInHole } from "./holeOpenings";
import { loadModule } from "../../../lib/loadModule";

// --- STEP B-rep face picking (plan A-M3, gated behind VITE_WASM_MESHING) ---
// The stepFaces module (and, through it, the occt-import-js WASM) loads
// lazily the first time a native STEP model mounts; raycast handlers then use
// the synchronous registry peek so picking stays allocation-light.
type StepFacesModule = typeof import("../../../stepFaces");
export let stepFacesApi: StepFacesModule | null = null;
let stepFacesApiPromise: Promise<StepFacesModule> | null = null;

function stepFacePickingEnabled(): boolean {
  // On by default (plan A-M4); VITE_WASM_MESHING=0 opt-out builds disable it.
  return import.meta.env.VITE_WASM_MESHING !== "0";
}

/** Kick off (or reuse) the face-registry build for a STEP payload; resolves when picking is ready. */
export function warmStepFaceRegistry(contentBase64: string | undefined): Promise<void> | null {
  if (!stepFacePickingEnabled() || !contentBase64) return null;
  stepFacesApiPromise ??= loadModule(() => import("../../../stepFaces")).then((module) => {
    stepFacesApi = module;
    return module;
  }).catch((error: unknown) => {
    // A kept rejection would leave face picking off until the page reloads.
    stepFacesApiPromise = null;
    throw error;
  });
  return stepFacesApiPromise
    .then((module) => module.stepFaceRegistryFromBase64(contentBase64))
    .then(() => undefined)
    .catch(() => undefined);
}

export function stepFaceHitFromEvent(
  event: ThreeEvent<PointerEvent> | ThreeEvent<MouseEvent>,
  displayModel: DisplayModel,
  preferHoleWall: boolean,
  allowExactFallback = true
): ModelSelectionHit | null {
  const api = stepFacesApi;
  const contentBase64 = displayModel.nativeCad?.contentBase64;
  if (!api || !contentBase64 || displayModel.nativeCad?.format !== "step") return null;
  const registry = api.peekStepFaceRegistryForBase64(contentBase64);
  if (!registry) return null;
  const point = viewerPointToModelSpace(event.point, displayModel).toArray() as [number, number, number];
  const faceId = resolveStepPickFaceId(api, registry, {
    object: event.object,
    faceIndex: event.faceIndex,
    exactFallback: () => {
      const worldNormal = event.face?.normal.clone().transformDirection(event.object.matrixWorld).normalize() ?? new THREE.Vector3(0, 0, 1);
      return { point, normal: viewerNormalToModelSpace(worldNormal, displayModel).toArray() as [number, number, number] };
    }
  }, { preferHoleWall, allowExactFallback });
  if (!faceId) return null;
  const face = displayModel.faces.find((candidate) => candidate.id === faceId)
    ?? registry.displayFaces.find((candidate) => candidate.id === faceId);
  if (!face) return null;
  return { face, point, at: point };
}

/**
 * The target over the opening of a hole lies in front of all there is in the
 * hole. A wall, seat or floor that is seen in there was hit instead.
 */
export function eventThroughHoleOpening(
  event: ThreeEvent<PointerEvent> | ThreeEvent<MouseEvent>,
  displayModel: DisplayModel
): ThreeEvent<PointerEvent> | ThreeEvent<MouseEvent> {
  const registry = stepFacesApi?.peekStepFaceRegistryForBase64(displayModel.nativeCad?.contentBase64 ?? "");
  if (!registry || !stepFaceIdFromPickObject(event.object)) return event;
  const seen = event.intersections.find(({ object }) => stepPreviewMeshIndexFor(object) !== null);
  // The cut face of a section has no triangle.
  if (typeof seen?.faceIndex !== "number") return event;
  return isInHole(viewerPointToModelSpace(seen.point, displayModel).toArray(), registry) ? { ...event, ...seen } : event;
}

export function hasLiveStepFaceRegistry(displayModel: DisplayModel): boolean {
  const contentBase64 = displayModel.nativeCad?.contentBase64;
  return Boolean(
    stepFacesApi &&
    contentBase64 &&
    displayModel.nativeCad?.format === "step" &&
    stepFacesApi.peekStepFaceRegistryForBase64(contentBase64)
  );
}

export function uploadedFaceHitFromEvent(event: ThreeEvent<PointerEvent> | ThreeEvent<MouseEvent>, displayModel: DisplayModel): ModelSelectionHit | null {
  const worldNormal = event.face?.normal.clone().transformDirection(event.object.matrixWorld).normalize() ?? new THREE.Vector3(0, 0, 1);
  const normal = viewerNormalToModelSpace(worldNormal, displayModel);
  const point = viewerPointToModelSpace(event.point, displayModel).toArray() as [number, number, number];
  return {
    face: {
      id: uploadedFaceId(point, normal),
      label: labelForNormal(normal),
      color: "#4da3ff",
      center: point,
      normal: normal.toArray() as [number, number, number],
      stressValue: 72
    },
    point,
    at: point
  };
}

function uploadedFaceId(point: [number, number, number], normal: THREE.Vector3) {
  const values = [...point, normal.x, normal.y, normal.z].map((value) => value.toFixed(2).replace("-", "m").replace(".", "p"));
  return `face-upload-picked-${values.join("-")}`;
}

function labelForNormal(normal: THREE.Vector3) {
  const axis = [
    { label: "Left face", value: normal.x },
    { label: "Right face", value: -normal.x },
    { label: "Front face", value: normal.y },
    { label: "Back face", value: -normal.y },
    { label: "Top face", value: normal.z },
    { label: "Bottom face", value: -normal.z }
  ].sort((left, right) => right.value - left.value)[0];
  return axis?.value && axis.value > 0.72 ? axis.label : "Picked face";
}
