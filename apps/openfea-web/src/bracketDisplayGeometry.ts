import type { DisplayFace } from "@openfea/schema";
import { BRACKET_CORE_CLOUD_GEOMETRY } from "./bracketGeometryMigration";

/**
 * The Bracket Demo as the setup view draws it, derived from the dimensions the solver meshes,
 * so the part on screen before a run is the part in the results. Display coordinates are Y-up:
 * X along the base, Y up the upright, Z across the width.
 */
const DISPLAY_UNITS_PER_MM = 0.0325;
const DISPLAY_ORIGIN_X = -1.55;
const DISPLAY_ORIGIN_Y = -0.24;

const { base, upright, gusset, holes } = BRACKET_CORE_CLOUD_GEOMETRY.descriptor;

const alongX = (mm: number) => DISPLAY_ORIGIN_X + mm * DISPLAY_UNITS_PER_MM;
const alongY = (mm: number) => DISPLAY_ORIGIN_Y + mm * DISPLAY_UNITS_PER_MM;
const acrossZ = (mm: number) => (base.width / 2 - mm) * DISPLAY_UNITS_PER_MM;

/** A solver point (mm, Z-up, origin at the base corner) in display coordinates. */
export function bracketDisplayPoint([x, y, z]: readonly [number, number, number]): [number, number, number] {
  return [alongX(x), alongY(z), acrossZ(y)];
}

// The mesher drills a hole through the base when its centre lies in the base, and across the
// upright otherwise (bracketHoles in bracketGeo.ts).
const isBaseHole = ({ center }: { center: number[] }) => center[2]! <= base.height;

export const BRACKET_DISPLAY = {
  unitsPerMm: DISPLAY_UNITS_PER_MM,
  outerX: alongX(0),
  innerX: alongX(upright.width),
  endX: alongX(base.length),
  bottomY: alongY(0),
  baseTopY: alongY(base.height),
  topY: alongY(upright.height),
  halfWidth: acrossZ(0),
  ribEndX: alongX(upright.width + gusset.length),
  ribTopY: alongY(base.height + gusset.height),
  ribHalfWidth: (gusset.thickness / 2) * DISPLAY_UNITS_PER_MM,
  /** Vertical, through the base plate. */
  baseHoles: holes.filter(isBaseHole).map(({ center, diameter }) => ({
    x: alongX(center[0]!),
    z: acrossZ(center[1]!),
    radius: (diameter / 2) * DISPLAY_UNITS_PER_MM
  })),
  /** Horizontal, across the width of the upright. */
  uprightHoles: holes.filter((hole) => !isBaseHole(hole)).map(({ center, diameter }) => ({
    x: alongX(center[0]!),
    y: alongY(center[2]!),
    radius: (diameter / 2) * DISPLAY_UNITS_PER_MM
  }))
};

const BODY_COLOR = "#64748b";
const midX = upright.width / 2;
const midY = base.width / 2;
const ribSlope = Math.hypot(gusset.length, gusset.height);

const boreMm2 = (hole: { diameter: number }) => Math.PI * hole.diameter ** 2 / 4;
const sumMm2 = (values: number[]) => values.reduce((total, value) => total + value, 0);
const baseHoles = holes.filter(isBaseHole);
const baseBoresMm2 = sumMm2(baseHoles.map(boreMm2));
const uprightHoles = holes.filter((hole) => !isBaseHole(hole));

/** In mm², as the solver meshes each face. */
const FACE_AREAS: Record<string, number> = {
  "face-base-left": base.length * base.width - baseBoresMm2,
  "face-load-top": upright.width * base.width,
  "face-web-front": gusset.length * gusset.height / 2,
  "face-base-bottom": (base.length - upright.width) * base.width - gusset.length * gusset.thickness - baseBoresMm2,
  "face-upright-hole": sumMm2(uprightHoles.map((hole) => Math.PI * hole.diameter * base.width)),
  "face-upright-front": upright.width * (upright.height - base.height) - sumMm2(uprightHoles.map(boreMm2)),
  "face-upright-left": base.width * (upright.height - base.height),
  "face-upright-right": base.width * (upright.height - base.height) - gusset.height * gusset.thickness,
  "face-upright-back": upright.width * (upright.height - base.height) - sumMm2(uprightHoles.map(boreMm2)),
  "face-web-back": gusset.length * gusset.height / 2,
  "face-base-front": base.length * base.height,
  "face-base-back": base.length * base.height,
  "face-base-heel": base.width * base.height,
  ...Object.fromEntries(baseHoles.map((hole, index) => [`face-base-hole-${index + 1}`, Math.PI * hole.diameter * base.height])),
  "face-base-end": base.width * base.height,
  "face-rib-side": ribSlope * gusset.thickness
};

/** The wall of a through hole. Its normal is that of one mouth, as the mean of the wall's own normals is zero. */
const bore = (center: [number, number, number], surfaceAxis: [number, number, number], surfaceRadius: number, surfaceLength: number) =>
  ({ center, normal: surfaceAxis, surfaceType: "cylindrical" as const, surfaceAxis, surfaceRadius, surfaceLength, interiorSurface: true });

/** Selectable faces, each with its centre and its outward normal. All but the holes are flat. */
export const BRACKET_DISPLAY_FACES: DisplayFace[] = ([
  { id: "face-base-left", label: "Base mounting face", color: "#4da3ff", center: bracketDisplayPoint([base.length / 2, midY, 0]), normal: [0, -1, 0], stressValue: 36 },
  { id: "face-load-top", label: "Top load face", color: "#f59e0b", center: bracketDisplayPoint([midX, midY, upright.height]), normal: [0, 1, 0], stressValue: 142 },
  { id: "face-web-front", label: "Brace face", color: "#22c55e", center: bracketDisplayPoint([upright.width + gusset.length / 3, midY - gusset.thickness / 2, base.height + gusset.height / 3]), normal: [0, 0, 1], stressValue: 96 },
  { id: "face-base-bottom", label: "Base top face", color: "#8b949e", center: bracketDisplayPoint([84, midY, base.height]), normal: [0, 1, 0], stressValue: 54 },
  { id: "face-upright-hole", label: "Upright through hole", color: "#4da3ff", ...bore([BRACKET_DISPLAY.uprightHoles[0]!.x, BRACKET_DISPLAY.uprightHoles[0]!.y, 0], [0, 0, 1], BRACKET_DISPLAY.uprightHoles[0]!.radius, 2 * BRACKET_DISPLAY.halfWidth), stressValue: 76 },
  { id: "face-upright-front", label: "Upright front face", color: BODY_COLOR, center: bracketDisplayPoint([midX, 0, 34]), normal: [0, 0, 1], stressValue: 78 },
  { id: "face-upright-left", label: "Upright outer side", color: BODY_COLOR, center: bracketDisplayPoint([0, midY, (base.height + upright.height) / 2]), normal: [-1, 0, 0], stressValue: 68 },
  { id: "face-upright-right", label: "Upright inner side", color: BODY_COLOR, center: bracketDisplayPoint([upright.width, midY, (base.height + gusset.height + upright.height) / 2]), normal: [1, 0, 0], stressValue: 86 },
  { id: "face-base-front", label: "Base front face", color: BODY_COLOR, center: bracketDisplayPoint([(upright.width + base.length) / 2, 0, base.height / 2]), normal: [0, 0, 1], stressValue: 52 },
  { id: "face-base-end", label: "Base end face", color: BODY_COLOR, center: bracketDisplayPoint([base.length, midY, base.height / 2]), normal: [1, 0, 0], stressValue: 44 },
  { id: "face-rib-side", label: "Brace sloped face", color: "#22c55e", center: bracketDisplayPoint([upright.width + gusset.length / 2, midY, base.height + gusset.height / 2]), normal: [gusset.height / ribSlope, gusset.length / ribSlope, 0], stressValue: 92 },
  { id: "face-web-back", label: "Brace back face", color: "#22c55e", center: bracketDisplayPoint([upright.width + gusset.length / 3, midY + gusset.thickness / 2, base.height + gusset.height / 3]), normal: [0, 0, -1], stressValue: 0 },
  { id: "face-upright-back", label: "Upright back face", color: BODY_COLOR, center: bracketDisplayPoint([midX, base.width, 34]), normal: [0, 0, -1], stressValue: 0 },
  { id: "face-base-back", label: "Base back face", color: BODY_COLOR, center: bracketDisplayPoint([(upright.width + base.length) / 2, base.width, base.height / 2]), normal: [0, 0, -1], stressValue: 0 },
  { id: "face-base-heel", label: "Base heel face", color: BODY_COLOR, center: bracketDisplayPoint([0, midY, base.height / 2]), normal: [-1, 0, 0], stressValue: 0 },
  ...BRACKET_DISPLAY.baseHoles.map(({ x, z, radius }, index) => ({
    id: `face-base-hole-${index + 1}`, label: `Base hole ${index + 1}`, color: "#4da3ff", stressValue: 0,
    ...bore([x, (BRACKET_DISPLAY.bottomY + BRACKET_DISPLAY.baseTopY) / 2, z], [0, 1, 0], radius, BRACKET_DISPLAY.baseTopY - BRACKET_DISPLAY.bottomY)
  }))
] satisfies DisplayFace[]).map((face) => ({ surfaceType: "planar", ...face, area: FACE_AREAS[face.id] }));

const ON_SURFACE = 0.01;
/** A bore seen end-on is mostly a gap, so a click on its rim counts as a click on the hole. */
const HOLE_RIM_REACH = 1.65;
/** The holes of the base are larger, and the faces around them carry loads and supports of their own. */
const BASE_HOLE_RIM_REACH = 1.15;

/** The bracket face a display-space surface point lies on, or null for a point off the surface. */
export function bracketFaceIdAt({ x, y, z }: { x: number; y: number; z: number }): string | null {
  const b = BRACKET_DISPLAY;
  const on = (value: number, plane: number) => Math.abs(value - plane) <= ON_SURFACE;
  const onFront = on(z, b.halfWidth);
  const onBack = on(z, -b.halfWidth);
  for (const hole of b.uprightHoles) {
    const distance = Math.hypot(x - hole.x, y - hole.y);
    if (distance <= hole.radius + ON_SURFACE || ((onFront || onBack) && distance <= hole.radius * HOLE_RIM_REACH)) return "face-upright-hole";
  }
  const baseHole = y <= b.baseTopY + ON_SURFACE ? b.baseHoles.findIndex((hole) => Math.hypot(x - hole.x, z - hole.z) <= hole.radius * BASE_HOLE_RIM_REACH) : -1;
  if (baseHole >= 0) return `face-base-hole-${baseHole + 1}`;
  if (onFront) return y > b.baseTopY ? "face-upright-front" : "face-base-front";
  if (onBack) return y > b.baseTopY ? "face-upright-back" : "face-base-back";
  if (on(y, b.topY)) return "face-load-top";
  if (on(y, b.bottomY)) return "face-base-left";
  if (on(x, b.outerX)) return y > b.baseTopY ? "face-upright-left" : "face-base-heel";
  if (on(x, b.endX)) return "face-base-end";
  if (Math.abs(z) <= b.ribHalfWidth + ON_SURFACE && y > b.baseTopY + ON_SURFACE && x > b.innerX + ON_SURFACE) {
    const acrossSlope = (x - b.innerX) / (b.ribEndX - b.innerX) + (y - b.baseTopY) / (b.ribTopY - b.baseTopY);
    if (acrossSlope >= 1 - ON_SURFACE) return "face-rib-side";
    return z > 0 ? "face-web-front" : "face-web-back";
  }
  if (on(y, b.baseTopY)) return "face-base-bottom";
  if (on(x, b.innerX)) return "face-upright-right";
  return null;
}
