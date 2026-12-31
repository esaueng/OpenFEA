import * as THREE from "three";
import { convexOutline, type LabelToPlace, type PlacedLabel, type ScreenPoint } from "../../../calloutLabelLayout";
import { RESULT_ABOVE_RANGE_COLOR } from "../../../resultColorScale";
import { ResultSurfaceMesh } from "../results/ResultSurfaceMesh";
import type { SCENE_COLORS } from "../sceneColors";

export type SceneColors = typeof SCENE_COLORS["dark"];
type Vec3 = [number, number, number];

export interface SceneLabel {
  id: string;
  /** Written in bold before the text: "L1". */
  name?: string;
  text?: string;
  tone?: "load" | "muted" | "over" | "warning";
  /** The highest value of the result. It is placed first, and a ring marks its place, which has no other mark. */
  peak?: boolean;
  /** Its place is inside a body, with a mark that shows through it, so it is never behind. */
  inside?: boolean;
  /** Someone asked for the value at this place, so it is never left out. */
  asked?: boolean;
  /** Is about the view as a whole, so no line leads to its place. */
  caption?: boolean;
}

/**
 * What a label is about, as a point in the scene. The text stands beside the part, where
 * `calloutLabelLayout` finds room for all of them. Several places of one label are ends to
 * choose from: its line goes to one that is in sight.
 */
export function LabelPlace({ position, label }: { position: Vec3; label: SceneLabel }) {
  return <object3D position={position} userData={{ openfeaLabel: label }} />;
}

interface LabelText {
  label: SceneLabel;
  behind: boolean;
  /** It does not say in words that it is behind, for which there is no room. Its ring and its title still do. */
  isShort?: boolean;
  /** The whole text, when not all of it is written. */
  title?: string;
}
export type PlacedSceneLabel = PlacedLabel & LabelText;

/** Which end of a label is meant, and whether the part hides it. */
export type LabelSight = ReadonlyMap<string, { end: number; behind: boolean }>;

interface LabelEnds { label: SceneLabel; ends: THREE.Object3D[] }

export function labelsOf(scene: THREE.Object3D): Map<string, LabelEnds> {
  const labels = new Map<string, LabelEnds>();
  scene.traverseVisible((object) => {
    const label = object.userData.openfeaLabel as SceneLabel | undefined;
    if (!label) return;
    const known = labels.get(label.id);
    if (known) known.ends.push(object);
    else labels.set(label.id, { label, ends: [object] });
  });
  return labels;
}

interface Viewport { width: number; height: number }

const scratch = new THREE.Vector3();
/** Close enough that no box fits between two of them. */
const POINTS_ON_ARROW = [0, 0.2, 0.4, 0.6, 0.8, 1];

/** Points along every arrow, as seen on screen. */
export function arrowsOnScreen(scene: THREE.Object3D, camera: THREE.Camera, viewport: Viewport): ScreenPoint[] {
  const points: ScreenPoint[] = [];
  scene.traverseVisible((object) => {
    const arrow = object.userData.openfeaArrow as [THREE.Vector3, THREE.Vector3] | undefined;
    if (!arrow) return;
    for (const along of POINTS_ON_ARROW) {
      object.localToWorld(scratch.lerpVectors(...arrow, along));
      const point = onScreen(camera, viewport);
      if (point) points.push(point);
    }
  });
  return points;
}

/** Where an object is seen, which may be beside the picture; null when it is behind the camera. */
export function placeOnScreen(object: THREE.Object3D, camera: THREE.Camera, viewport: Viewport): ScreenPoint | null {
  object.getWorldPosition(scratch);
  return onScreen(camera, viewport);
}

function onScreen(camera: THREE.Camera, { width, height }: Viewport): ScreenPoint | null {
  scratch.project(camera);
  return Math.abs(scratch.z) <= 1 ? { x: (scratch.x + 1) / 2 * width, y: (1 - scratch.y) / 2 * height } : null;
}

/** With less of the view for each label than this, in square pixels, the labels that have a name show only that. */
const AREA_FOR_TEXT = 14_000;
/** In a view as wide as half of a phone a value that is cut tells nothing, so the word for the far side goes first. */
const NARROW_VIEW = 400;

/** The labels whose place is in the picture, ready for the layout. */
export function labelsOnScreen(labels: ReturnType<typeof labelsOf>, sight: LabelSight, camera: THREE.Camera, viewport: Viewport, widest = Infinity) {
  const crowded = viewport.width * viewport.height < labels.size * AREA_FOR_TEXT;
  return [...labels.values()].flatMap(({ label: full, ends }): Array<LabelToPlace & LabelText> => {
    const label = crowded && full.name && !full.asked ? { ...full, text: undefined } : full;
    const seen = sight.get(label.id);
    const place = placeOnScreen(ends[seen?.end ?? 0] ?? ends[0]!, camera, viewport);
    if (!place || place.x < 0 || place.y < 0 || place.x > viewport.width || place.y > viewport.height) return [];
    const behind = seen?.behind === true;
    const isShort = behind && viewport.width < NARROW_VIEW && labelWidth(label, true) > widest;
    const width = labelWidth(label, behind && !isShort);
    const title = label !== full || width > widest ? labelTitle(full) : undefined;
    return [{ id: label.id, label, behind, isShort, title, place, width: Math.min(widest, width), height: LABEL_HEIGHT, first: label.peak }];
  });
}

/** The outline on screen of everything drawn in the scene: the part, its arrows and its marks. */
export function drawnOutline(scene: THREE.Object3D, camera: THREE.Camera, viewport: Viewport): ScreenPoint[] {
  const points: ScreenPoint[] = [];
  const add = (object: THREE.Object3D) => {
    if (!object.visible || object.userData.openfeaCaptureExclude === true || object.userData.openfeaSectionExclude === true) return;
    if ((object as THREE.Mesh).isMesh) {
      const mesh = object as THREE.Mesh;
      for (const point of outerPoints(mesh)) {
        scratch.copy(point).applyMatrix4(mesh.matrixWorld);
        const drawn = onScreen(camera, viewport);
        if (drawn) points.push(drawn);
      }
    }
    object.children.forEach(add);
  };
  add(scene);
  return convexOutline(points);
}

/** Directions spread evenly over a sphere. */
const DIRECTIONS = Array.from({ length: 48 }, (_, index) => {
  const z = 1 - (2 * index + 1) / 48;
  const angle = index * Math.PI * (3 - Math.sqrt(5));
  return new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0).multiplyScalar(Math.sqrt(1 - z * z)).setZ(z);
});
const outerVertices = new WeakMap<THREE.BufferGeometry, number[]>();

/** The vertices that stand out furthest, which are enough to outline a mesh from any side. */
function outerPoints(mesh: THREE.Mesh): THREE.Vector3[] {
  const { geometry } = mesh;
  if ((geometry as THREE.InstancedBufferGeometry).isInstancedBufferGeometry) {
    // A thick line repeats one small quad; only its bounds tell where it runs.
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox!;
    return [min, max].flatMap(({ x }) => [min, max].flatMap(({ y }) => [min, max].map(({ z }) => new THREE.Vector3(x, y, z))));
  }
  const position = geometry.getAttribute("position");
  let vertices = outerVertices.get(geometry);
  if (!vertices) {
    const furthest = DIRECTIONS.map(() => ({ vertex: 0, reach: -Infinity }));
    for (let vertex = 0; vertex < position.count; vertex += 1) {
      scratch.fromBufferAttribute(position, vertex);
      DIRECTIONS.forEach((direction, index) => {
        const reach = scratch.dot(direction);
        if (reach > furthest[index]!.reach) furthest[index] = { vertex, reach };
      });
    }
    vertices = position.count ? [...new Set(furthest.map(({ vertex }) => vertex))] : [];
    outerVertices.set(geometry, vertices);
  }
  return vertices.map((vertex) => {
    const point = new THREE.Vector3().fromBufferAttribute(position, vertex);
    return mesh instanceof ResultSurfaceMesh ? point.add(mesh.shiftOf(vertex, scratch)) : point;
  });
}

const raycaster = new THREE.Raycaster();

/** Whether the part stands between an eye and a point on or near its surface. */
export function isHidden(point: THREE.Vector3, eye: THREE.Vector3, scene: THREE.Object3D): boolean {
  const distance = point.distanceTo(eye);
  raycaster.set(eye, scratch.copy(point).sub(eye).normalize());
  // The surface the point lies on is no obstacle.
  raycaster.far = distance * 0.995;
  const parts: THREE.Object3D[] = [];
  scene.traverseVisible((object) => {
    if (object.userData.openfeaSectionClippable === true) parts.push(object);
  });
  return raycaster.intersectObjects(parts, true).some(({ object }) => (object as THREE.Mesh).isMesh && object.visible);
}

/** Where a camera sees a point from; the rays of a parallel projection have no common eye. */
function eyeFor(point: THREE.Vector3, camera: THREE.Camera): THREE.Vector3 {
  if (!(camera instanceof THREE.OrthographicCamera)) return camera.position;
  return camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(-camera.position.distanceTo(point)).add(point);
}

/** A ray through a fine mesh takes milliseconds, so only the likeliest ends are asked. */
const ENDS_ASKED = 6;

/** Looks for an end of each label that is in sight, first the one it has, then the nearest. */
export function sightOf(labels: ReturnType<typeof labelsOf>, scene: THREE.Object3D, camera: THREE.Camera, before: LabelSight = new Map()): LabelSight {
  return new Map([...labels].map(([id, { label, ends }]) => {
    const current = before.get(id)?.end;
    const points = ends.map((end, index) => ({ index, point: end.getWorldPosition(new THREE.Vector3()) }))
      .sort((a, b) => Number(b.index === current) - Number(a.index === current) || a.point.distanceTo(camera.position) - b.point.distanceTo(camera.position));
    const seen = label.inside ? points[0] : points.slice(0, ENDS_ASKED).find(({ point }) => !isHidden(point, eyeFor(point, camera), scene));
    return [id, { end: (seen ?? points[0]!).index, behind: !seen }];
  }));
}

/** 13px, like --fs-xs. The width is measured here, so the text is laid out before it is drawn. */
const LABEL_FONT_SIZE = 13;
const LABEL_HEIGHT = 24;
const LABEL_PADDING = 8;
const RUN_GAP = 6;

export function labelRuns({ name, text }: SceneLabel, behind: boolean): Array<{ part: "name" | "text" | "note"; text: string }> {
  return [...(name ? [{ part: "name" as const, text: name }] : []), ...(text ? [{ part: "text" as const, text }] : []), ...(behind ? [{ part: "note" as const, text: "behind" }] : [])];
}

export function labelTitle({ name, text }: SceneLabel): string {
  return [name, text].filter(Boolean).join(" ");
}

let textMeasure: CanvasRenderingContext2D | null | undefined;

const fontOf = (part: ReturnType<typeof labelRuns>[number]["part"]) => `${part === "name" ? 650 : 400} ${LABEL_FONT_SIZE}px Archivo, system-ui, sans-serif`;

function labelWidth(label: SceneLabel, behind: boolean): number {
  if (textMeasure === undefined) textMeasure = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  const runs = labelRuns(label, behind);
  return Math.ceil(runs.reduce((width, { text, part }) => {
    if (!textMeasure) return width + text.length * 7;
    textMeasure.font = fontOf(part);
    return width + textMeasure.measureText(text).width;
  }, 2 * LABEL_PADDING + 2 + RUN_GAP * (runs.length - 1)));
}

export function labelColor({ tone }: SceneLabel, colors: SceneColors): string {
  return tone === "over" ? RESULT_ABOVE_RANGE_COLOR : colors[tone ?? "text"];
}

const RING_RADIUS = 5;

/** The line from a label to its place, short of the ring around it. */
export function leaderOf({ label, lineStart, place }: PlacedSceneLabel): [ScreenPoint, ScreenPoint] {
  if (label.caption) return [lineStart, lineStart];
  const length = Math.hypot(place.x - lineStart.x, place.y - lineStart.y);
  const drawn = label.peak && length > RING_RADIUS ? (length - RING_RADIUS) / length : 1;
  return [lineStart, { x: lineStart.x + (place.x - lineStart.x) * drawn, y: lineStart.y + (place.y - lineStart.y) * drawn }];
}

/** Draws the labels into a picture as the view shows them. */
export function paintLabels(context: CanvasRenderingContext2D, labels: readonly PlacedSceneLabel[], colors: SceneColors): void {
  for (const label of labels) {
    const [start, end] = leaderOf(label);
    for (const [color, width] of [[colors.ground, 3.5], [labelColor(label.label, colors), 1.25]] as const) {
      context.strokeStyle = color;
      context.lineWidth = width;
      context.beginPath();
      context.moveTo(start.x, start.y);
      context.lineTo(end.x, end.y);
      context.stroke();
      if (!label.label.peak) continue;
      context.setLineDash(label.behind ? [3, 3] : []);
      context.beginPath();
      context.arc(label.place.x, label.place.y, RING_RADIUS, 0, 2 * Math.PI);
      context.stroke();
      context.setLineDash([]);
    }
  }
  context.textBaseline = "middle";
  for (const { label, behind, isShort, x, y, width, height } of labels) {
    context.fillStyle = colors.ground;
    context.strokeStyle = labelColor(label, colors);
    context.lineWidth = 1;
    context.fillRect(x, y, width, height);
    context.strokeRect(x + 0.5, y + 0.5, width - 1, height - 1);
    let at = x + LABEL_PADDING + 1;
    for (const { part, text } of labelRuns(label, behind && !isShort)) {
      context.font = fontOf(part);
      context.fillStyle = part === "name" ? labelColor(label, colors) : part === "note" ? colors.muted : colors.text;
      context.fillText(text, at, y + height / 2 + 0.5);
      at += context.measureText(text).width + RUN_GAP;
    }
  }
}
