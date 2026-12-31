import * as THREE from "three";
import type { ViewDirection } from "../camera/cameraPoses";

/*
 * The shape of the view cube, and what of it shows from a camera: a cube with cut corners and the three
 * axes along its edges. Ported from OpenZCAD (viewer/orientationCube.ts), with the names the sides have here.
 */

export type CubePoint = readonly [x: number, y: number];
export type CubeSide = "Front" | "Back" | "Left" | "Right" | "Top" | "Bottom";

/** The square the cube is drawn in, in units of its own. The axes can reach past it. */
export const CUBE_BOX = 88;
const MIDDLE = CUBE_BOX / 2;
const HALF_EDGE = 21;
/** The part of half an edge that is cut off at a corner. */
const CORNER_CUT = 0.42;
/** As deep as this a press still means the corner: what is drawn of it is too small to hit. Below 1 no two corners meet. */
const CORNER_REACH = 0.96;
/** How far that goes on past the outline of the cube, where a side beside the corner is turned away. */
const PAST_OUTLINE = 12;
/** Along an edge, whose ends are at -1 and 1. */
const AXIS_END = 1.5;
const AXIS_LETTER = 1.85;
/** With less than this turned to the camera a side is only a line. */
const EDGE_ON = 0.03;
const HEAD_ON = 0.999;

export interface CubeFacet {
  /** As in "Look from the front". */
  name: string;
  normal: ViewDirection;
  /** A side has its name on it, which is upright in the view that a press on it gives. */
  side?: { label: CubeSide; up: ViewDirection };
}

/** Opposite sides follow each other. */
export const CUBE_SIDES: readonly { label: CubeSide; normal: ViewDirection; up: ViewDirection }[] = [
  { label: "Front", normal: [0, 1, 0], up: [0, 0, 1] },
  { label: "Back", normal: [0, -1, 0], up: [0, 0, 1] },
  { label: "Left", normal: [1, 0, 0], up: [0, 0, 1] },
  { label: "Right", normal: [-1, 0, 0], up: [0, 0, 1] },
  { label: "Top", normal: [0, 0, 1], up: [-1, 0, 0] },
  { label: "Bottom", normal: [0, 0, -1], up: [1, 0, 0] }
];

const SIGNS = [1, -1] as const;

/** The sides, then the corners, which lie over them. */
export const CUBE_FACETS: readonly CubeFacet[] = [
  ...CUBE_SIDES.map(({ label, normal, up }) => ({ name: label.toLowerCase(), normal, side: { label, up } })),
  ...SIGNS.flatMap((z) => SIGNS.flatMap((y) => SIGNS.map((x) => ({
    name: `${z > 0 ? "top" : "bottom"} ${y > 0 ? "front" : "back"} ${x > 0 ? "left" : "right"} corner`,
    normal: [x, y, z] as const
  }))))
];

export interface ShownFacet {
  /** 1 is straight on, and next to 0 is from its edge. */
  facing: number;
  outline: CubePoint[];
  /** What takes the press. At a corner it is more than the outline. */
  target: CubePoint[];
  middle: CubePoint;
  /** Lays the name on a side, as the matrix of an SVG transform. */
  matrix?: number[];
  /** The facet that a press looks from. From a side that is seen straight on it is the one behind. */
  leadsTo: number;
}

export interface ShownAxis {
  /** Its edge is on the near side of the cube. Else the cube covers all but its end. */
  isInFront: boolean;
  from: CubePoint;
  to: CubePoint;
  letter: CubePoint;
  /** One that points at the camera has no length to show. */
  opacity: number;
}

export interface CubePicture {
  /** As in CUBE_FACETS, and null while turned away. */
  facets: (ShownFacet | null)[];
  /** X, Y and Z. */
  axes: ShownAxis[];
}

/** An octagon: a square whose corners are cut. Across and up on a side. */
const SIDE_OUTLINE: readonly CubePoint[] = (() => {
  const cut = 1 - CORNER_CUT;
  return [[cut, 1], [-cut, 1], [-1, cut], [-1, -cut], [-cut, -1], [cut, -1], [1, -cut], [1, cut]];
})();

/** Where a cut crosses the three edges of a corner. */
const cornerCut = ([x, y, z]: ViewDirection, depth: number): ViewDirection[] => [[x * (1 - depth), y, z], [x, y * (1 - depth), z], [x, y, z * (1 - depth)]];

/** The cube as a camera with this orientation sees it, without perspective. */
export function projectCube(orientation: THREE.Quaternion): CubePicture {
  const [right, up, back] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  new THREE.Matrix4().makeRotationFromQuaternion(orientation).extractBasis(right, up, back);
  const along = (axis: THREE.Vector3, [x, y, z]: ViewDirection) => axis.x * x + axis.y * y + axis.z * z;
  /** The screen counts down. */
  const flat = (vector: ViewDirection): CubePoint => [along(right, vector), -along(up, vector)];
  const at = (place: ViewDirection, past = 0): CubePoint => {
    const [x, y] = flat(place);
    const reach = HALF_EDGE + past / (Math.hypot(x, y) || 1);
    return [MIDDLE + x * reach, MIDDLE + y * reach];
  };
  const isShown = (normal: ViewDirection) => along(back, normal) > EDGE_ON;

  function side({ normal, side: { up: labelUp } }: CubeFacet & Required<Pick<CubeFacet, "side">>, index: number): ShownFacet {
    const facing = along(back, normal);
    const across = new THREE.Vector3(...labelUp).cross(new THREE.Vector3(...normal)).toArray();
    const outline = SIDE_OUTLINE.map(([a, b]) => at([0, 1, 2].map((axis) => normal[axis]! + a * across[axis]! + b * labelUp[axis]!) as [number, number, number]));
    const [labelAcross, labelRise, middle] = [flat(across), flat(labelUp), at(normal)];
    return {
      facing, outline, target: outline, middle,
      matrix: [...labelAcross, -labelRise[0], -labelRise[1], ...middle],
      leadsTo: facing > HEAD_ON ? index ^ 1 : index
    };
  }

  function corner({ normal }: CubeFacet, index: number): ShownFacet {
    const [x, y, z] = normal;
    const outline = cornerCut(normal, CORNER_CUT).map((place) => at(place));
    // Between two edges is a side. One that shows is crossed in a straight line, and round one that is turned away the way leads over the tip.
    const tip = at(normal, PAST_OUTLINE);
    const between = ([[0, 0, z], [x, 0, 0], [0, y, 0]] as const).map(isShown);
    const target = cornerCut(normal, CORNER_REACH).flatMap((place, edge) => [
      ...(between[(edge + 2) % 3] || between[edge] ? [at(place)] : []),
      ...(between[edge] ? [] : [tip])
    ]);
    const middle = [0, 1].map((axis) => outline.reduce((sum, point) => sum + point[axis]!, 0) / outline.length) as [number, number];
    return { facing: along(back, normal) / Math.sqrt(3), outline, target, middle, leadsTo: index };
  }

  const facets = CUBE_FACETS.map((facet, index) => {
    if (!isShown(facet.normal)) return null;
    return facet.side ? side({ ...facet, side: facet.side }, index) : corner(facet, index);
  });

  const axes = [0, 1, 2].map((axis): ShownAxis => {
    /** On the edge, which starts at the corner that the home view does not see. */
    const place = (distance: number) => at([0, 1, 2].map((each) => (each === axis ? distance : -1)) as [number, number, number]);
    const beside = [0, 1, 2].filter((each) => each !== axis).map((other) => [0, 1, 2].map((each) => (each === other ? -1 : 0)) as [number, number, number]);
    const length = Math.hypot(...flat([0, 1, 2].map((each) => (each === axis ? 1 : 0)) as [number, number, number]));
    return { isInFront: beside.some(isShown), from: place(-1), to: place(AXIS_END), letter: place(AXIS_LETTER), opacity: THREE.MathUtils.clamp((length - 0.3) / 0.25, 0, 1) };
  });

  return { facets, axes };
}

export const ARROW_KEYS: Readonly<Record<string, CubePoint>> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/**
 * The next facet in a direction on the screen, or null. From every facet that shows, the arrow keys reach every
 * other: the side in the middle comes before the corner beyond it, and of two that lie at the same angle to the
 * left and the right each key takes another, or one of the four corners round a side would be out of reach.
 */
export function facetToward({ facets }: CubePicture, from: number, [dx, dy]: CubePoint): number | null {
  const start = facets[from]?.middle;
  if (!start) return null;
  let best: { index: number; score: number } | null = null;
  for (const [index, facet] of facets.entries()) {
    if (!facet || index === from) continue;
    const [x, y] = [facet.middle[0] - start[0], facet.middle[1] - start[1]];
    const [ahead, aside] = [x * dx + y * dy, x * dy - y * dx];
    if (ahead <= 1 || Math.abs(aside) > 1.1 * ahead) continue;
    const score = ahead + 0.8 * Math.abs(aside) - 0.01 * aside;
    if (!best || score < best.score) best = { index, score };
  }
  return best?.index ?? null;
}
