import { forceDensityNewtonsPerCubicMeter, pressureActionForLoad, STANDARD_GRAVITY } from "@openfea/core-adapter";
import type { Load, Study } from "@openfea/schema";
import { LOAD_DEFINITIONS, selectionRefsFor } from "@openfea/study-core";
import { pressureToSolverStress } from "@openfea/units";
import { selectionFaceIds } from "./namedSelections";
import { cross, dot, isFlat, minus, unit, type FaceShape, type PartShape, type Vec3 } from "./partShape";

/** What a load does to one body as a whole: its force in newtons, and the moment of that about the origin. */
export interface Push {
  body: number;
  force: Vec3;
  moment: Vec3;
  /** All of the load, also where it balances itself. */
  size: number;
  /** Where it acts. */
  points: readonly Vec3[];
  /** How far the mesh of a round face can be off: the middle of the face, and the share of a pressure on it. */
  doubt: { arm: number; share: number };
}

/** A load with no size yet pushes with 1. Null when the load or the part does not say enough. */
export function pushesOf(study: Study, load: Load, shape: PartShape, contactFace: string | undefined): Push[] | null {
  if (load.type === "temperature") return [];
  const value = Number(load.parameters.value ?? 1);
  const stored = vector(load.parameters.direction);
  const direction = stored && Math.hypot(...stored) > 0 ? unit(shape.toGlobal(stored)) : null;
  if (LOAD_DEFINITIONS[load.type].selection === "body") return direction && weight(value, load, direction, shape);

  const refs = selectionRefsFor(load);
  const faces = facesOf(contactFace ? [contactFace] : refs.flatMap((ref) => selectionFaceIds(study, ref)), shape);
  if (!faces) return null;
  const area = faces.reduce((sum, face) => sum + face.area, 0);
  const alongDirection = (total: number) => direction && faces.map((face) => forceAt(face, face.centroid, scaled(direction, total * face.area / area)));

  switch (load.type) {
    case "force":
      return alongDirection(value);
    case "gravity":
      return alongDirection(value * STANDARD_GRAVITY);
    case "surface_traction":
      return alongDirection(pressureToSolverStress(value, load.parameters.units, "mm-N-s-MPa") * area);
    case "pressure": {
      const pressure = pressureToSolverStress(value, load.parameters.units, "mm-N-s-MPa");
      const primary = facesOf(selectionFaceIds(study, refs[0]!), shape) ?? [];
      const facetsOf = (some: readonly FaceShape[]) => some.flatMap(({ facets }) => facets);
      const action = pressureActionForLoad({ direction, directionMode: load.parameters.directionMode, facets: facetsOf(faces), primaryFacets: facetsOf(primary) });
      if (action.kind === "traction") return alongDirection(pressure * area);
      return faces.map((face) => ({
        ...forceAt(face, face.centroid, scaled(face.normalSum, -action.sense * pressure)),
        moment: scaled(face.normalMoment, -action.sense * pressure),
        size: pressure * face.area,
        doubt: { arm: doubtOf(face).arm, share: isFlat(face) || isClosed([face]) ? 0 : 0.02 }
      }));
    }
    case "remote_force": {
      const point = vector(load.parameters.remotePoint);
      return direction && point && isOneBody(faces) ? [{ ...forceAt(faces[0]!, shape.toGlobal(point), scaled(direction, value)), points: faces.flatMap(({ points }) => points) }] : null;
    }
    case "bearing_load": {
      const { round } = faces[0]!;
      // On part of a hole it may push sideways as well.
      if (!direction || !round || !isOneBody(faces) || !isClosed(faces)) return null;
      const middle = faces.reduce((total, face) => total + dot(minus(face.centroid, round.center), round.axis) * face.area / area, 0);
      return [{ ...forceAt(faces[0]!, minus(round.center, round.axis, -middle), scaled(direction, value)), points: faces.flatMap(({ points }) => points), doubt: NONE }];
    }
    case "bolt_preload": {
      const opposing = facesOf(selectionFaceIds(study, String(load.parameters.secondarySelectionRef)), shape);
      const towards = alongDirection(value);
      if (!direction || !towards || !opposing) return null;
      const total = opposing.reduce((sum, face) => sum + face.area, 0);
      return [...towards, ...opposing.map((face) => forceAt(face, face.centroid, scaled(direction, -value * face.area / total)))];
    }
    default:
      return null;
  }
}

const NONE = { arm: 0, share: 0 };

/** The normals of a hole cancel when its faces go all the way round. */
function isClosed(faces: readonly FaceShape[]): boolean {
  const sum = faces.reduce<Vec3>((total, face) => minus(total, face.normalSum, -1), [0, 0, 0]);
  return faces.every(({ round }) => round) && Math.hypot(...sum) < 0.01 * faces.reduce((area, face) => area + face.area, 0);
}

function forceAt(face: FaceShape, point: Vec3, force: Vec3): Push {
  return { body: face.body, force, moment: cross(point, force), size: Math.hypot(...force), points: face.points, doubt: doubtOf(face) };
}

function doubtOf(face: FaceShape): Push["doubt"] {
  if (isFlat(face)) return NONE;
  const reach = Math.max(...face.points.map((corner) => Math.hypot(...minus(corner, face.centroid))));
  return { arm: (isClosed([face]) ? 1e-4 : 1e-3) * reach, share: 0 };
}

/** A force on the volume needs the one body and its middle. */
function weight(value: number, load: Load, direction: Vec3, { bodies }: PartShape): Push[] | null {
  const [[body, { min, max, volume }]] = [...bodies] as [[number, { min: Vec3; max: Vec3; volume?: { mm3: number; centroid: Vec3 } }]];
  if (bodies.size !== 1 || !volume) return null;
  const force = scaled(direction, forceDensityNewtonsPerCubicMeter(value, load.parameters.units) * volume.mm3 * 1e-9);
  return [{ body, force, moment: cross(volume.centroid, force), size: Math.hypot(...force), points: [min, max], doubt: NONE }];
}

function facesOf(ids: readonly string[], shape: PartShape): FaceShape[] | null {
  const faces = [...new Set(ids)].map(shape.face);
  return faces.length && faces.every((face) => face !== undefined) ? faces : null;
}

function isOneBody(faces: readonly FaceShape[]): boolean {
  return faces.every(({ body }) => body === faces[0]!.body);
}

function vector(value: unknown): Vec3 | null {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite) ? value as Vec3 : null;
}

function scaled([x, y, z]: Vec3, factor: number): Vec3 {
  return [x * factor, y * factor, z * factor];
}
