import type { DisplayFace, DisplayModel } from "@openfea/schema";
import * as THREE from "three";
import { goesAllRound, otherFacesOfCylinder } from "../../bearingFaces";
import { modelDirectionToViewerSpace } from "../../modelOrientation";
import { remotePointFrame } from "../../remotePointFrame";
import type { StepFaceRegistry } from "../../stepFaces";
import { formatArea, formatDisplayNumber, formatLength, lengthForUnits, type UnitSystem } from "../../unitDisplay";
import { getViewCubeFaceDescriptors } from "./gizmo/viewCubeLayout";
import { faceTriangles, type PartFaces } from "./results/solvedFaces";
import { viewerFaceLabel } from "./viewerText";

export interface FaceName {
  name: string;
  size?: string;
  /** What the lists of the panels call it. */
  label: string;
}

type ToMm = (point: [number, number, number]) => [number, number, number];

interface NamedPart {
  displayModel: DisplayModel;
  part: PartFaces | null;
  registry: Pick<StepFaceRegistry, "normalization"> | null;
  unitSystem: UnitSystem;
}

/** What the faces are called at the view, by their place and shape, and how large they are. The faces of the samples have names of their own. */
export function faceNames({ displayModel, part, registry, unitSystem }: NamedPart): (face: DisplayFace) => FaceName {
  const toMm = remotePointFrame(displayModel, registry?.normalization)?.toMm;
  const known = new Map<string, FaceName>();
  return (face) => {
    const name = known.get(face.id) ?? { name: registry ? nameByShape(face, displayModel, part) : face.label, size: sizeOf(face, part, toMm, unitSystem), label: viewerFaceLabel(face, unitSystem) };
    known.set(face.id, name);
    return name;
  };
}

export function faceNameText({ name, size }: Omit<FaceName, "label">): string {
  return size ? `${name}, ${size}` : name;
}

function sizeOf({ id, area, surfaceType, surfaceRadius: radius }: DisplayFace, part: PartFaces | null, toMm: ToMm | undefined, unitSystem: UnitSystem): string | undefined {
  if (radius && toMm) return `${formatLength(2 * distance(toMm([radius, 0, 0]), toMm([0, 0, 0])), "mm", unitSystem)} wide`;
  const extents = part && toMm && (!surfaceType || surfaceType === "planar") ? flatExtents(part, id, toMm) : null;
  if (!extents) return area ? formatArea(area, "mm^2", unitSystem) : undefined;
  const [length, width] = extents.map((extent) => formatDisplayNumber(lengthForUnits(extent, "mm", unitSystem).value));
  const { units } = lengthForUnits(0, "mm", unitSystem);
  return width ? `${length} × ${width} ${units}` : `${length} ${units} wide`;
}

function nameByShape(face: DisplayFace, displayModel: DisplayModel, part: PartFaces | null): string {
  if (face.surfaceType === "planar") return sideName(face, displayModel, part) ?? "Flat face";
  if (!face.surfaceRadius) return "Curved face";
  const shape = face.interiorSurface ? "Hole" : "Pin";
  if (goesAllRound(face)) return shape;
  const others = otherFacesOfCylinder([face], displayModel.faces).length;
  return others ? `${others === 1 ? "Half" : "Part"} of a ${shape.toLowerCase()}` : "Rounded face";
}

/** The face an arrow key leads to, in the order of the model. Null when the key does not walk. */
export function nextFace<Face extends { id: string }>(key: string, faces: readonly Face[], fromId: string | null): Face | null {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[key];
  if (!step || !faces.length) return null;
  const from = faces.findIndex(({ id }) => id === fromId);
  return faces[from < 0 && step < 0 ? faces.length - 1 : (from + step + faces.length) % faces.length]!;
}

/** The word on the side of the view cube the face has, when it is the outermost one there. */
function sideName(face: DisplayFace, displayModel: DisplayModel, part: PartFaces | null): string | undefined {
  const inView = modelDirectionToViewerSpace(new THREE.Vector3(...face.normal), displayModel);
  const side = getViewCubeFaceDescriptors().find(({ normal }) => inView.dot(new THREE.Vector3(...normal)) > 0.999)?.label;
  if (!side || !part) return side;
  const { tessellation: { positions, unitScale }, offset } = part;
  const [x, y, z] = face.normal;
  const height = (point: ArrayLike<number>, at = 0, scale = 1, [dx, dy, dz]: readonly [number, number, number] = [0, 0, 0]) => (
    x * (point[at]! * scale + dx) + y * (point[at + 1]! * scale + dy) + z * (point[at + 2]! * scale + dz)
  );
  let [low, high] = [Infinity, -Infinity];
  for (let at = 0; at < positions.length; at += 3) {
    const along = height(positions, at, unitScale, offset);
    low = Math.min(low, along);
    high = Math.max(high, along);
  }
  return high - height(face.center) < 1e-3 * (high - low) ? side : undefined;
}

/** A corner of the face counts twice among the ends of its rim, and a circle is drawn with more corners than this. */
const ROUND_RIM_ENDS = 24;

/** The size of a flat face along its longest straight edge and across it, the longer first, or its one width when it is round. */
function flatExtents(part: PartFaces, faceId: string, toMm: ToMm): number[] | null {
  const triangles = faceTriangles(part, [faceId]);
  if (!triangles) return null;
  const inMm = (geometry: THREE.BufferGeometry) => {
    const position = geometry.getAttribute("position");
    return Array.from({ length: position.count }, (_, index) => new THREE.Vector3(...toMm([position.getX(index), position.getY(index), position.getZ(index)])));
  };
  const corners = inMm(triangles);
  const rim = inMm(new THREE.EdgesGeometry(triangles, 180));
  // The payload of the beam sample is a whole block.
  if (!rim.length) return null;
  const middle = rim.reduce((sum, end) => sum.add(end), new THREE.Vector3()).divideScalar(rim.length);
  const reaches = rim.map((end) => end.distanceTo(middle));
  const reach = reaches.reduce((most, next) => Math.max(most, next), 0);
  if (reaches.filter((next) => next > 0.999 * reach).length >= ROUND_RIM_ENDS) return [2 * reach];
  const along = new THREE.Vector3();
  const edge = new THREE.Vector3();
  for (let index = 0; index < rim.length; index += 2) {
    if (edge.subVectors(rim[index + 1]!, rim[index]!).lengthSq() > along.lengthSq()) along.copy(edge);
  }
  const normal = new THREE.Triangle(corners[0], corners[1], corners[2]).getNormal(new THREE.Vector3());
  const extent = (direction: THREE.Vector3) => {
    const heights = corners.map((corner) => corner.dot(direction));
    return heights.reduce((most, height) => Math.max(most, height), -Infinity) - heights.reduce((least, height) => Math.min(least, height), Infinity);
  };
  const [length, width] = [extent(along.normalize()), extent(normal.cross(along))];
  return length > width ? [length, width] : [width, length];
}

function distance(from: readonly [number, number, number], to: readonly [number, number, number]): number {
  return Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
}
