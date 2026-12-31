import type { NormalizedOpenFEAModel } from "@openfea/core";
import { collectElementCoordinates } from "./element";
import { computeTet10PhysicalGradients, TET10_GAUSS_POINTS, TET10_GAUSS_WEIGHT, TET10_NODE_COUNT } from "./element-tet10";
import { computeTet4Geometry } from "./geometry";
import type { CpuSolverError } from "./types";

/** Edge node between two corners of a Tet10; a corner itself on the diagonal. */
const BETWEEN = [0, 4, 6, 7, 4, 1, 5, 8, 6, 5, 2, 9, 7, 8, 9, 3];
const [[NEAR, FAR]] = TET10_GAUSS_POINTS;
/** Corner gradients of a straight-sided Tet10 that agree this well are the same but for rounding. */
const SAME_GRADIENT = 1e-9;

export type StressMoment = {
  /** Highest von Mises stress in the part. */
  stress: number;
  /** The highest one relative to the yield strength where it is; 0 without a strength. */
  utilization: number;
};

/**
 * The highest von Mises stress of each element over every step of a run, at a
 * fraction of what recovering all stresses takes.
 *
 * It is the `vonMisesPeak` of `recoverElementResults`: that stress is linear in
 * the element, and von Mises stress is convex, so it is highest at a corner. As
 * it does not depend on the pressure, the shear modulus and the gradient of the
 * displacement are all it needs.
 */
export class StressHistory {
  /** Squared until read, which leaves out one root per element and step. */
  private readonly squares: Float64Array;
  private readonly times: Float64Array;
  /** Physical gradients of the last three barycentric coordinates: once for a straight-sided element, at each Gauss point for a curved one. */
  private readonly gradients: Float64Array;
  private readonly curved: Uint8Array;

  private constructor(private readonly model: NormalizedOpenFEAModel, { gradients, curved }: ElementGradients) {
    this.gradients = gradients;
    this.curved = curved;
    this.squares = new Float64Array(model.counts.elements);
    this.times = new Float64Array(model.counts.elements);
  }

  static create(model: NormalizedOpenFEAModel): { ok: true; history: StressHistory } | { ok: false; error: CpuSolverError } {
    const found = elementGradients(model);
    return found.ok ? { ok: true, history: new StressHistory(model, found) } : found;
  }

  /** Takes in the displacement at one moment and returns what is highest then. */
  follow(displacement: Float64Array, timeSeconds: number): StressMoment {
    const { model, gradients, curved, squares, times } = this;
    /** Slopes along the last three barycentric coordinates, per corner; and what the gradient of the displacement is there. */
    const slopes = new Float64Array(36);
    const gradient = new Float64Array(36);
    let element = 0;
    let base = 0;
    let highest = 0;
    let utilization = 0;
    for (const { type, connectivity, materialIndex } of model.elementBlocks) {
      const { youngModulus, poissonRatio, yieldStrength } = model.materials[materialIndex];
      const shearSquared = (youngModulus / (2 * (1 + poissonRatio))) ** 2;
      const nodeCount = type === "Tet4" ? 4 : TET10_NODE_COUNT;
      const corners = type === "Tet4" ? 1 : 4;
      let highestHere = 0;
      for (let offset = 0; offset < connectivity.length; offset += nodeCount, element += 1) {
        base = cornerGradients(gradient, slopes, displacement, connectivity, offset, corners, curved[element] === 1, gradients, base);
        let square = 0;
        for (let at = 0; at < corners * 9; at += 9) {
          const x = gradient[at], y = gradient[at + 4], z = gradient[at + 8];
          const xy = gradient[at + 1] + gradient[at + 3], yz = gradient[at + 5] + gradient[at + 7], xz = gradient[at + 2] + gradient[at + 6];
          const value = 2 * ((x - y) * (x - y) + (y - z) * (y - z) + (z - x) * (z - x)) + 3 * (xy * xy + yz * yz + xz * xz);
          if (value > square) square = value;
        }
        square *= shearSquared;
        if (square > highestHere) highestHere = square;
        if (square > squares[element]) {
          squares[element] = square;
          times[element] = timeSeconds;
        }
      }
      highest = Math.max(highest, highestHere);
      if (yieldStrength) utilization = Math.max(utilization, Math.sqrt(highestHere) / yieldStrength);
    }
    return { stress: Math.sqrt(highest), utilization };
  }

  /** The highest stress of each element so far, in solver units, and when it was reached. */
  peaks(): { vonMises: Float64Array; timeSeconds: Float64Array } {
    return { vonMises: this.squares.map(Math.sqrt), timeSeconds: this.times };
  }
}

export interface ElementGradients {
  /** Physical gradients of the last three barycentric coordinates: once for a straight-sided element, at each Gauss point for a curved one. */
  gradients: Float64Array;
  curved: Uint8Array;
  volumes: Float64Array;
}

export function elementGradients(model: NormalizedOpenFEAModel): ({ ok: true } & ElementGradients) | { ok: false; error: CpuSolverError } {
  const curved = new Uint8Array(model.counts.elements);
  const volumes = new Float64Array(model.counts.elements);
  const gradients: number[] = [];
  let element = 0;
  for (const { type, connectivity } of model.elementBlocks) {
    const nodeCount = type === "Tet4" ? 4 : TET10_NODE_COUNT;
    for (let offset = 0; offset < connectivity.length; offset += nodeCount, element += 1) {
      const coordinates = collectElementCoordinates(model.nodes.coordinates, connectivity, offset, nodeCount);
      if (type === "Tet4") {
        const geometry = computeTet4Geometry(coordinates);
        if (!geometry.ok) return geometry;
        volumes[element] = geometry.volume;
        for (let entry = 3; entry < 12; entry += 1) gradients.push(geometry.gradients[entry]);
        continue;
      }
      const own: number[] = [];
      for (const point of TET10_GAUSS_POINTS) {
        const geometry = computeTet10PhysicalGradients(coordinates, point);
        if (!geometry.ok) return geometry;
        volumes[element] += TET10_GAUSS_WEIGHT * geometry.detJ;
        // The gradient of a corner's shape function is 4L - 1 times that of its barycentric coordinate L.
        for (let entry = 3; entry < 12; entry += 1) own.push(geometry.gradients[entry] / (4 * point[Math.floor(entry / 3)] - 1));
      }
      const size = Math.max(...own.map(Math.abs));
      curved[element] = own.some((value, entry) => Math.abs(value - own[entry % 9]) > SAME_GRADIENT * size) ? 1 : 0;
      for (const value of curved[element] ? own : own.slice(0, 9)) gradients.push(value);
    }
  }
  return { ok: true, gradients: Float64Array.from(gradients), curved, volumes };
}

/**
 * The gradient of the displacement, as [component][coordinate], at the corners of one element (one for a Tet4), from
 * its gradients at `base`. `slopes` is scratch. Returns where the gradients of the next element start.
 */
export function cornerGradients(out: Float64Array, slopes: Float64Array, displacement: Float64Array, connectivity: ArrayLike<number>, offset: number, corners: number, isCurved: boolean, gradients: Float64Array, base: number): number {
  if (corners === 1) tet4Slopes(slopes, displacement, connectivity, offset);
  else tet10Slopes(slopes, displacement, connectivity, offset);
  if (isCurved) {
    curvedGradients(out, slopes, gradients, base);
    return base + 36;
  }
  for (let corner = 0; corner < corners; corner += 1) multiply(out, corner * 9, slopes, corner * 9, gradients, base);
  return base + 9;
}

/** Row-major, as [component][coordinate], at one place because the slope is the same everywhere. */
function tet4Slopes(out: Float64Array, u: Float64Array, connectivity: ArrayLike<number>, offset: number): void {
  const first = connectivity[offset] * 3;
  for (let coordinate = 0; coordinate < 3; coordinate += 1) {
    const node = connectivity[offset + coordinate + 1] * 3;
    for (let component = 0; component < 3; component += 1) out[component * 3 + coordinate] = u[node + component] - u[first + component];
  }
}

/** At corner i the displacement changes with coordinate k as 4 u(edge ik) - u(k). `BETWEEN` makes that 3 u(i) for its own. */
function tet10Slopes(out: Float64Array, u: Float64Array, connectivity: ArrayLike<number>, offset: number): void {
  const first = connectivity[offset] * 3;
  for (let corner = 0; corner < 4; corner += 1) {
    const edge = connectivity[offset + BETWEEN[corner * 4]] * 3;
    const x = 4 * u[edge] - u[first], y = 4 * u[edge + 1] - u[first + 1], z = 4 * u[edge + 2] - u[first + 2];
    for (let coordinate = 1; coordinate < 4; coordinate += 1) {
      const between = connectivity[offset + BETWEEN[corner * 4 + coordinate]] * 3;
      const node = connectivity[offset + coordinate] * 3;
      const at = corner * 9 + coordinate - 1;
      out[at] = 4 * u[between] - u[node] - x;
      out[at + 3] = 4 * u[between + 1] - u[node + 1] - y;
      out[at + 6] = 4 * u[between + 2] - u[node + 2] - z;
    }
  }
}

/** As the recovery does: the gradient at the Gauss points, from there linearly to the corners. */
function curvedGradients(out: Float64Array, slopes: Float64Array, gradients: Float64Array, base: number): void {
  const atPoint = new Float64Array(9);
  const inPoints = new Float64Array(36);
  for (let point = 0; point < 4; point += 1) {
    for (let entry = 0; entry < 9; entry += 1) {
      atPoint[entry] = FAR * (slopes[entry] + slopes[entry + 9] + slopes[entry + 18] + slopes[entry + 27]) + (NEAR - FAR) * slopes[point * 9 + entry];
    }
    multiply(inPoints, point * 9, atPoint, 0, gradients, base + point * 9);
  }
  for (let entry = 0; entry < 9; entry += 1) {
    const sum = inPoints[entry] + inPoints[entry + 9] + inPoints[entry + 18] + inPoints[entry + 27];
    for (let corner = 0; corner < 36; corner += 9) out[corner + entry] = (inPoints[corner + entry] - FAR * sum) / (NEAR - FAR);
  }
}

/** The product of two 3x3 matrices, row-major. */
function multiply(out: Float64Array, to: number, left: Float64Array, l: number, right: Float64Array, r: number): void {
  for (let row = 0; row < 9; row += 3) {
    const a = left[l + row], b = left[l + row + 1], c = left[l + row + 2];
    out[to + row] = a * right[r] + b * right[r + 3] + c * right[r + 6];
    out[to + row + 1] = a * right[r + 1] + b * right[r + 4] + c * right[r + 7];
    out[to + row + 2] = a * right[r + 2] + b * right[r + 5] + c * right[r + 8];
  }
}
