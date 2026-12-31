import { addAfterEffect, useThree } from "@react-three/fiber";
import { type RefObject, useEffect, useLayoutEffect } from "react";
import * as THREE from "three";
import { layoutLabels } from "../../../calloutLabelLayout";
import type { ViewMode } from "../../../workspaceViewTypes";
import { drawnOutline, labelsOf, labelsOnScreen, paintLabels, type SceneColors, sightOf } from "../annotations/sceneLabels";
import { CAMERA_EPSILON, cameraDistanceForBounds, fitOrthographicCamera, ISO_CAMERA_DIRECTION, ISO_CAMERA_UP } from "../camera/cameraPoses";
import { HATCH_SPACING } from "../results/resultMaterials";
import { ResultSurfaceMesh } from "../results/ResultSurfaceMesh";
import { PAPER_COLORS, SCENE_COLORS } from "../sceneColors";

// Report figures land on a white PDF page, so captures re-render on white with a
// tighter fit than the interactive viewer before reading pixels.
export const REPORT_CAPTURE_BACKGROUND = PAPER_COLORS.ground;
export const REPORT_CAPTURE_FIT_MARGIN = 1.12;
/** Every picture is drawn at one size, whatever the window and the rows around the view leave the part. */
const CAPTURE_SIZE = { width: 1200, height: 1000 };

/** Takes several pictures of the scene for one image. */
export interface PictureSet {
  photograph: (take: () => string) => Array<string | null>;
  compose: (pictures: Array<string | null>) => Promise<string>;
}

export function CaptureBridge({ register, viewMode, onViewReady, pictures }: {
  register?: (capture: (() => Promise<string>) | null) => void;
  viewMode: ViewMode;
  onViewReady?: (viewMode: ViewMode) => void;
  pictures?: RefObject<PictureSet | null>;
}) {
  const { camera, gl, invalidate, scene } = useThree();
  // Runs once the scene of this view is built, which can be frames after the store changed.
  useLayoutEffect(() => { onViewReady?.(viewMode); }, [onViewReady, viewMode]);
  useEffect(() => {
    if (!register) return undefined;
    // This Canvas renders on demand. Reading it immediately after a React state
    // change can return the previous frame even when the requested frame metadata
    // has already advanced. Resolve captures from R3F's after-render phase so the
    // PNG and its report caption always describe the same rendered scene.
    const controller = createRenderedFrameCaptureController({
      invalidate,
      readPixels: () => {
        const take = () => renderReportCapture(gl, scene, camera);
        const set = pictures?.current;
        try {
          return atCaptureSize(gl, () => (set ? { set, pictures: set.photograph(take) } : take()));
        } finally {
          gl.render(scene, camera);
          // The report pass repaints the live frame itself, but not what follows a
          // frame, such as the other picture of a comparison: schedule a full one.
          invalidate();
        }
      },
      subscribeAfterRender: addAfterEffect
    });
    register(async () => {
      const taken = await controller.capture();
      return typeof taken === "string" ? taken : taken.set.compose(taken.pictures);
    });
    return () => {
      register(null);
      controller.dispose();
    };
  }, [camera, gl, invalidate, pictures, register, scene]);
  return null;
}

export function atCaptureSize<Result>(gl: Pick<THREE.WebGLRenderer, "getSize" | "getPixelRatio" | "setDrawingBufferSize">, draw: () => Result): Result {
  const { x: width, y: height } = gl.getSize(new THREE.Vector2());
  const pixelRatio = gl.getPixelRatio();
  gl.setDrawingBufferSize(CAPTURE_SIZE.width, CAPTURE_SIZE.height, 1);
  try {
    return draw();
  } finally {
    gl.setDrawingBufferSize(width, height, pixelRatio);
  }
}

export interface ReportCaptureRenderer {
  render: (scene: THREE.Scene, camera: THREE.Camera) => void;
  domElement: { toDataURL: (type: string) => string };
}

export interface CaptureCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// Anything at least this bright on every channel counts as report-page
// background. Troika label outlines and antialiased edges fade toward white, so
// the threshold sits just below it rather than at 255.
const CAPTURE_TRIM_WHITE_THRESHOLD = 247;
const CAPTURE_TRIM_PADDING_FRACTION = 0.015;
const CAPTURE_TRIM_MIN_PADDING = 4;

// Tight bounds of the non-background ink in a report capture. The camera fits
// the scene to the *canvas* aspect, so a model whose proportions differ from the
// canvas (and from the PDF frame it lands in) is ringed by white the PDF then
// scales down along with the model. Cropping to the ink lets the figure fill its
// frame regardless of the viewer window's shape.
export function opaqueContentCropRect(
  image: { data: Uint8ClampedArray | number[]; width: number; height: number },
  options: { threshold?: number; padding?: number } = {}
): CaptureCropRect | null {
  const { data, width, height } = image;
  if (!(width > 0) || !(height > 0) || data.length < width * height * 4) return null;
  const threshold = options.threshold ?? CAPTURE_TRIM_WHITE_THRESHOLD;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const isBackground = data[offset]! >= threshold && data[offset + 1]! >= threshold && data[offset + 2]! >= threshold;
      if (isBackground) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  // An all-background capture has no content to frame; the caller keeps the
  // uncropped frame rather than emitting a zero-size image.
  if (maxX < 0) return null;
  const contentWidth = maxX - minX + 1;
  const contentHeight = maxY - minY + 1;
  const padding = options.padding ?? Math.max(
    CAPTURE_TRIM_MIN_PADDING,
    Math.round(Math.min(contentWidth, contentHeight) * CAPTURE_TRIM_PADDING_FRACTION)
  );
  const x = Math.max(0, minX - padding);
  const y = Math.max(0, minY - padding);
  return {
    x,
    y,
    width: Math.min(width, maxX + padding + 1) - x,
    height: Math.min(height, maxY + padding + 1) - y
  };
}

/** Room beside the drawn part for its labels, in the pixels of the labels. */
const LABEL_MARGIN = { x: 250, y: 70 };
/** A picture is this many of those pixels high: a report makes it small, and its labels have to stay readable. */
const PICTURE_HEIGHT = 360;

// Best-effort crop of the just-rendered frame, with the labels of the view beside the part.
// The labels are no part of the WebGL scene. Returns null whenever the canvas
// cannot be read back (notably the plain object stubs used in tests), leaving
// the caller on the uncropped path.
function croppedReportCapturePng(domElement: ReportCaptureRenderer["domElement"], scene: THREE.Scene, camera: THREE.Camera): string | null {
  const source = domElement as Partial<HTMLCanvasElement>;
  if (typeof document === "undefined" || typeof source.width !== "number" || typeof source.height !== "number" || !source.width || !source.height) return null;
  try {
    const labels = labelsOf(scene);
    const scale = source.height / PICTURE_HEIGHT;
    const margin = labels.size ? LABEL_MARGIN : { x: 0, y: 0 };
    const width = Math.round(source.width + 2 * margin.x * scale);
    const height = Math.round(source.height + 2 * margin.y * scale);
    const readback = document.createElement("canvas");
    readback.width = width;
    readback.height = height;
    const readbackContext = readback.getContext("2d", { willReadFrequently: true });
    if (!readbackContext) return null;
    // Same synchronous tick as gl.render, so the drawing buffer is still intact
    // without preserveDrawingBuffer — the same guarantee toDataURL relies on.
    readbackContext.fillStyle = REPORT_CAPTURE_BACKGROUND;
    readbackContext.fillRect(0, 0, width, height);
    readbackContext.drawImage(source as CanvasImageSource, Math.round(margin.x * scale), Math.round(margin.y * scale));
    readbackContext.scale(scale, scale);
    const drawn = { width: source.width / scale, height: source.height / scale };
    const beside = <Point extends { x: number; y: number }>(point: Point) => ({ ...point, x: point.x + margin.x, y: point.y + margin.y });
    paintLabels(readbackContext, layoutLabels(
      labelsOnScreen(labels, sightOf(labels, scene, camera), camera, drawn).map((label) => ({ ...label, place: beside(label.place) })),
      { width: width / scale, height: height / scale, outline: drawnOutline(scene, camera, drawn).map(beside), obstacles: [] }
    ), PAPER_COLORS);
    const crop = opaqueContentCropRect(readbackContext.getImageData(0, 0, width, height));
    if (!crop || (crop.width === width && crop.height === height)) return null;
    const cropped = document.createElement("canvas");
    cropped.width = crop.width;
    cropped.height = crop.height;
    const croppedContext = cropped.getContext("2d");
    if (!croppedContext) return null;
    croppedContext.fillStyle = REPORT_CAPTURE_BACKGROUND;
    croppedContext.fillRect(0, 0, crop.width, crop.height);
    croppedContext.drawImage(readback, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
    return cropped.toDataURL("image/png");
  } catch {
    return null;
  }
}

// Renders the report figure frame — white background, camera fit tight on the
// visible result geometry along the current view direction — reads the PNG, then
// restores the scene and camera and repaints so the interactive viewer never
// shows the report styling.
export function renderReportCapture(gl: ReportCaptureRenderer, scene: THREE.Scene, camera: THREE.Camera): string {
  const previousBackground = scene.background;
  const previousPosition = camera.position.clone();
  const previousQuaternion = camera.quaternion.clone();
  const previousUp = camera.up.clone();
  const perspectiveCamera = camera instanceof THREE.PerspectiveCamera ? camera : null;
  const orthographicCamera = camera instanceof THREE.OrthographicCamera ? camera : null;
  const previousPerspective = perspectiveCamera ? { aspect: perspectiveCamera.aspect, fov: perspectiveCamera.fov, zoom: perspectiveCamera.zoom } : null;
  const previousOrthographic = orthographicCamera ? {
    bottom: orthographicCamera.bottom,
    left: orthographicCamera.left,
    right: orthographicCamera.right,
    top: orthographicCamera.top,
    zoom: orthographicCamera.zoom
  } : null;
  const canvas = gl.domElement as { width?: number; height?: number };
  const excludedObjects = captureExcludedObjects(scene);
  const restoreColors = paintForPaper(scene);
  const restoreHatching = hatchForPaper(scene, gl.domElement);
  try {
    for (const object of excludedObjects) object.visible = false;
    scene.background = new THREE.Color(REPORT_CAPTURE_BACKGROUND);
    if (perspectiveCamera && canvas.width && canvas.height) {
      perspectiveCamera.aspect = canvas.width / canvas.height;
      perspectiveCamera.updateProjectionMatrix();
    }
    const bounds = reportCaptureBounds(scene);
    if (bounds && perspectiveCamera) {
      const center = bounds.getCenter(new THREE.Vector3());
      const offset = camera.position.clone().sub(center);
      const viewDirection = offset.lengthSq() > 1e-12 ? offset.normalize() : ISO_CAMERA_DIRECTION.clone();
      const up = new THREE.Vector3().crossVectors(viewDirection, camera.up).lengthSq() > 1e-6
        ? camera.up
        : ISO_CAMERA_UP;
      const distance = cameraDistanceForBounds(
        bounds,
        viewDirection,
        up,
        perspectiveCamera.fov,
        perspectiveCamera.aspect,
        REPORT_CAPTURE_FIT_MARGIN
      );
      camera.position.copy(center).addScaledVector(viewDirection, distance);
      camera.lookAt(center);
      camera.updateMatrixWorld();
    } else if (bounds && orthographicCamera) {
      const center = bounds.getCenter(new THREE.Vector3());
      const offset = camera.position.clone().sub(center);
      const viewDirection = offset.lengthSq() > CAMERA_EPSILON * CAMERA_EPSILON ? offset.normalize() : ISO_CAMERA_DIRECTION.clone();
      const up = new THREE.Vector3().crossVectors(viewDirection, camera.up).lengthSq() > CAMERA_EPSILON * CAMERA_EPSILON
        ? camera.up
        : ISO_CAMERA_UP;
      const aspect = typeof canvas.width === "number" && typeof canvas.height === "number" && canvas.height > 0
        ? canvas.width / canvas.height
        : Math.abs(orthographicCamera.right - orthographicCamera.left) / Math.max(Math.abs(orthographicCamera.top - orthographicCamera.bottom), CAMERA_EPSILON);
      camera.position.copy(center).addScaledVector(viewDirection, Math.max(previousPosition.distanceTo(center), CAMERA_EPSILON));
      camera.up.copy(up);
      camera.lookAt(center);
      fitOrthographicCamera(orthographicCamera, bounds, center, viewDirection, up, aspect, REPORT_CAPTURE_FIT_MARGIN);
      camera.updateMatrixWorld();
    }
    gl.render(scene, camera);
    return croppedReportCapturePng(gl.domElement, scene, camera) ?? gl.domElement.toDataURL("image/png");
  } finally {
    scene.background = previousBackground;
    for (const object of excludedObjects) object.visible = true;
    restoreColors();
    restoreHatching();
    camera.position.copy(previousPosition);
    camera.quaternion.copy(previousQuaternion);
    camera.up.copy(previousUp);
    if (perspectiveCamera && previousPerspective) {
      perspectiveCamera.aspect = previousPerspective.aspect;
      perspectiveCamera.fov = previousPerspective.fov;
      perspectiveCamera.zoom = previousPerspective.zoom;
      perspectiveCamera.updateProjectionMatrix();
    }
    if (orthographicCamera && previousOrthographic) {
      orthographicCamera.bottom = previousOrthographic.bottom;
      orthographicCamera.left = previousOrthographic.left;
      orthographicCamera.right = previousOrthographic.right;
      orthographicCamera.top = previousOrthographic.top;
      orthographicCamera.zoom = previousOrthographic.zoom;
      orthographicCamera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
    gl.render(scene, camera);
  }
}

/** A picture is made smaller than the view, and its hatching has to stay as readable as its labels. */
function hatchForPaper(scene: THREE.Object3D, canvas: ReportCaptureRenderer["domElement"]): () => void {
  const spacings: Array<{ uniform: { value: number }; before: number }> = [];
  scene.traverseVisible((object) => {
    if (object instanceof ResultSurfaceMesh) spacings.push({ uniform: object.uniforms.hatchSpacing, before: object.uniforms.hatchSpacing.value });
  });
  const { height = PICTURE_HEIGHT } = canvas as Partial<HTMLCanvasElement>;
  for (const { uniform, before } of spacings) uniform.value = Math.max(before, HATCH_SPACING * height / PICTURE_HEIGHT);
  return () => spacings.forEach(({ uniform, before }) => { uniform.value = before; });
}

/** The marks have the colours of the open theme. On the white of a picture they need those of paper. */
function paintForPaper(scene: THREE.Object3D): () => void {
  const paper = new Map([SCENE_COLORS.dark, SCENE_COLORS.light].flatMap((theme) => Object.entries(theme)).map(([tone, color]) => [new THREE.Color(color).getHex(), PAPER_COLORS[tone as keyof SceneColors]]));
  const painted: Array<{ color: THREE.Color; before: THREE.Color }> = [];
  scene.traverseVisible((object) => {
    for (const material of [(object as THREE.Mesh).material].flat()) {
      const color = (material as { color?: THREE.Color } | undefined)?.color;
      const onPaper = color?.isColor ? paper.get(color.getHex()) : undefined;
      if (!color || !onPaper) continue;
      painted.push({ color, before: color.clone() });
      color.set(onPaper);
    }
  });
  return () => painted.forEach(({ color, before }) => color.copy(before));
}

export function captureExcludedObjects(root: THREE.Object3D): THREE.Object3D[] {
  const excluded: THREE.Object3D[] = [];
  root.traverse((object) => {
    if (object.visible && object.userData.openfeaCaptureExclude === true) excluded.push(object);
  });
  return excluded;
}

// Bounds of the visible rendered content only: Box3.setFromObject would include
// invisible subtrees, and stale geometry bounding boxes would miss moved vertices.
export function reportCaptureBounds(root: THREE.Object3D): THREE.Box3 | null {
  root.updateWorldMatrix(true, true);
  const bounds = new THREE.Box3();
  const objectBounds = new THREE.Box3();
  let hasContent = false;
  root.traverseVisible((object) => {
    const geometry = (object as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (!geometry?.isBufferGeometry) return;
    const ownBounds = object as { boundingBox?: THREE.Box3 | null; computeBoundingBox?: () => void };
    // A deformed result surface moves its vertices on the GPU and reports its own bounds.
    const reportsOwnBounds = ownBounds.boundingBox !== undefined && ownBounds.computeBoundingBox !== undefined;
    if (reportsOwnBounds) ownBounds.computeBoundingBox!();
    else geometry.computeBoundingBox();
    const geometryBounds = reportsOwnBounds ? ownBounds.boundingBox! : geometry.boundingBox;
    if (!geometryBounds || geometryBounds.isEmpty()) return;
    objectBounds.copy(geometryBounds).applyMatrix4(object.matrixWorld);
    if (![objectBounds.min, objectBounds.max].every((corner) => Number.isFinite(corner.x) && Number.isFinite(corner.y) && Number.isFinite(corner.z))) return;
    bounds.union(objectBounds);
    hasContent = true;
  });
  return hasContent ? bounds : null;
}

export interface RenderedFrameCaptureController<Pixels> {
  capture: () => Promise<Pixels>;
  dispose: () => void;
}

export function createRenderedFrameCaptureController<Pixels>({
  invalidate,
  readPixels,
  subscribeAfterRender
}: {
  invalidate: () => void;
  readPixels: () => Pixels;
  subscribeAfterRender: (callback: () => void) => () => void;
}): RenderedFrameCaptureController<Pixels> {
  let pending: { resolve: (pixels: Pixels) => void; reject: (error: Error) => void } | null = null;
  const unsubscribe = subscribeAfterRender(() => {
    if (!pending) return;
    const request = pending;
    pending = null;
    try {
      request.resolve(readPixels());
    } catch (error) {
      request.reject(error instanceof Error ? error : new Error("The picture of the result could not be taken."));
    }
  });

  return {
    capture: () => {
      if (pending) return Promise.reject(new Error("Another picture is being taken. Try again in a moment."));
      return new Promise((resolve, reject) => {
        pending = { resolve, reject };
        invalidate();
      });
    },
    dispose: () => {
      unsubscribe();
      pending?.reject(new Error("The part was closed before the picture was taken."));
      pending = null;
    }
  };
}
