import type { DisplayModel } from "@openfea/schema";
import type { ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import { viewerNormalToModelSpace, viewerPointToModelSpace } from "../../../modelOrientation";
import type { ThemeMode } from "../../../workspaceViewTypes";
import { resolveStepPickFaceId, stepFaceIdFromPickObject, stepPreviewMeshIndexFor } from "../selection";
import { SCENE_COLORS } from "../sceneColors";
import type { ModelSelectionHit, ViewerFaceTint } from "../viewerTypes";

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
  stepFacesApiPromise ??= import("../../../stepFaces").then((module) => {
    stepFacesApi = module;
    return module;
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
  return { face, point };
}

/**
 * The target over the opening of a hole lies in front of all there is in the
 * hole. Where the wall of a hole is seen through it, that wall was hit.
 */
export function eventThroughHoleOpening(
  event: ThreeEvent<PointerEvent> | ThreeEvent<MouseEvent>,
  displayModel: DisplayModel
): ThreeEvent<PointerEvent> | ThreeEvent<MouseEvent> {
  const api = stepFacesApi;
  const registry = api?.peekStepFaceRegistryForBase64(displayModel.nativeCad?.contentBase64 ?? "");
  if (!api || !registry || !stepFaceIdFromPickObject(event.object)) return event;
  // An edge line is hit up to a millimetre beside it, in front of the face that is seen there, and has no triangle.
  const seen = event.intersections.find(({ object, faceIndex }) => typeof faceIndex === "number" && stepPreviewMeshIndexFor(object) !== null);
  if (!seen) return event;
  const faceId = api.stepFaceIdForMeshTriangle(registry, stepPreviewMeshIndexFor(seen.object)!, seen.faceIndex!);
  return faceId && api.stepFaceRecordForId(registry, faceId)?.cylinder?.interior ? { ...event, ...seen } : event;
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

/**
 * Marks one face of a part. A picked face is filled in the text colour and edged in the
 * colour of the view's ground, so it stands out from the grey part, from any result
 * colour and in both themes. A loaded face takes the colour of loads; a supported face
 * is hatched, as a fixed face is on a drawing.
 */
export function createFaceHighlightMesh(geometry: THREE.BufferGeometry, kind: "picked" | ViewerFaceTint["kind"], themeMode: ThemeMode): THREE.Mesh {
  const colors = SCENE_COLORS[themeMode];
  const material = new THREE.MeshBasicMaterial({
    color: kind === "load" ? colors.load : colors.text,
    transparent: true,
    opacity: kind === "load" ? 0.42 : kind === "picked" ? 0.6 : 0.74,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    toneMapped: false
  });
  const mesh = new THREE.Mesh(geometry, material);
  if (kind === "support") {
    // In CSS pixels: the view is drawn coarser while it turns, and the lines must not jump.
    const pixelRatio = { value: 1 };
    material.onBeforeCompile = (shader) => {
      shader.uniforms.pixelRatio = pixelRatio;
      shader.fragmentShader = `uniform float pixelRatio;\n${shader.fragmentShader}`.replace("#include <color_fragment>", "if (mod(gl_FragCoord.x + gl_FragCoord.y, 9.0 * pixelRatio) > 2.0 * pixelRatio) discard;\n#include <color_fragment>");
    };
    material.customProgramCacheKey = () => "openfea-hatch";
    mesh.onBeforeRender = (renderer) => { pixelRatio.value = renderer.getPixelRatio(); };
  }
  mesh.renderOrder = 6;
  mesh.userData.openfeaFaceHighlight = true;
  // The highlight overlay must never swallow raycasts meant for the model.
  mesh.raycast = () => undefined;
  if (kind === "picked") {
    const outline = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 180), new THREE.LineBasicMaterial({ color: colors.ground, toneMapped: false }));
    outline.renderOrder = 7;
    outline.userData.openfeaFaceHighlight = true;
    outline.raycast = () => undefined;
    mesh.add(outline);
  }
  return mesh;
}

export function createStepFaceHighlightMesh(registry: import("../../../stepFaces").StepFaceRegistry, record: import("../../../stepFaces").StepFaceRecord, kind: "picked" | ViewerFaceTint["kind"], themeMode: ThemeMode): THREE.Mesh {
  const meshData = registry.meshes[record.meshIndex]!;
  const [first, last] = record.triangleRange;
  const triangleCount = last - first + 1;
  const positions = new Float32Array(triangleCount * 9);
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    for (let corner = 0; corner < 3; corner += 1) {
      const vertex = meshData.indices[(first + triangle) * 3 + corner]!;
      positions[triangle * 9 + corner * 3] = meshData.positions[vertex * 3]!;
      positions[triangle * 9 + corner * 3 + 1] = meshData.positions[vertex * 3 + 1]!;
      positions[triangle * 9 + corner * 3 + 2] = meshData.positions[vertex * 3 + 2]!;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  return createFaceHighlightMesh(geometry, kind, themeMode);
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
    point
  };
}

function uploadedFaceId(point: [number, number, number], normal: THREE.Vector3) {
  const values = [...point, normal.x, normal.y, normal.z].map((value) => value.toFixed(2).replace("-", "m").replace(".", "p"));
  return `face-upload-picked-${values.join("-")}`;
}

function labelForNormal(normal: THREE.Vector3) {
  const axis = [
    { label: "Right face", value: normal.x },
    { label: "Left face", value: -normal.x },
    { label: "Back face", value: normal.y },
    { label: "Front face", value: -normal.y },
    { label: "Top face", value: normal.z },
    { label: "Bottom face", value: -normal.z }
  ].sort((left, right) => right.value - left.value)[0];
  return axis?.value && axis.value > 0.72 ? axis.label : "Selected model face";
}
