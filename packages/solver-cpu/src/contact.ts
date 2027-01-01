import type { NormalizedOpenFEAModel } from "@openfea/core";
import type { ContactPair, ContactPoints } from "./contact-geometry";

export type ContactPairResult = {
  source: string;
  target: string;
  /** Force the target puts on the source. */
  force: [number, number, number];
  /** Its two parts: what the contact pressure pushes, and what friction holds along the surface; the latter absent without friction. */
  normalForce: [number, number, number];
  frictionForce?: [number, number, number];
  areaInContact: number;
  totalArea: number;
  maximumPressure: number;
  maximumPenetration: number;
  /** Largest remaining gap between points that face each other. */
  maximumGap: number;
  /** Share of the contact area that slides; absent without friction. */
  slidingFraction?: number;
  /** Largest gap or overlap treated as touching at the start. */
  initialAdjustment: number;
};

/**
 * Contact stiffness relative to E / facet size, with E of the softer of the two parts. Augmentation makes the answer independent of it.
 * A point that faces the other surface with only part of its surroundings gets as much more as it has less area. Otherwise each pass
 * takes away only a small part of its overlap, and one such point keeps all passes going.
 */
const PENALTY = 10;
/** Below this share of its surroundings a point only holds a sliver beside the rim of the other surface. */
const SLIVER = 0.1;
/** Points whose normals differ by more than this lie on faces that meet at an edge. */
const SAME_FACE_COSINE = Math.cos(Math.PI / 6);
/** Pressures below this share of contact stiffness times displacement are rounding errors. */
const ROUNDING = 1e-12;
/** Friction on points without pressure, as a share of that of their pair, which is rounding error. */
const LOOSE = 1e-6;
/** Friction of one pair, as a share of all friction, that matters to the result. */
const SMALL_PAIR = 1e-3;
/** Friction of a pair that turned back in several of this many passes swings between two states. It then changes by half as much. */
const PASSES_PER_DAMPING = 8;
const SWINGS_TO_DAMP = 3;

/** Contact tractions carried between passes and load steps. */
type ContactState = { pressure: Float64Array; shear: Float64Array; bound: Float64Array; slipOrigin: Float64Array; sliding: Uint8Array };

/**
 * Forces between surfaces that can close, open and slide.
 *
 * Friction is Coulomb's law. Its bound uses the pressure of the previous pass,
 * so within a pass the tractions derive from a convex energy.
 */
export class ContactForces {
  private readonly penalty: Float64Array;
  /** Pressure and sliding traction carried over from the previous pass. */
  private pressure: Float64Array;
  private shear: Float64Array;
  /** Largest sliding traction friction can carry. */
  private bound: Float64Array;
  /** Tangential offset at the start of the load step, from which slip counts. */
  private slipOrigin: Float64Array;
  /** 1 where friction reached its limit in the last pass. */
  private sliding: Uint8Array;
  /** Passes of the load step, and per pair how much of its change the friction bound takes and how often it turned back. */
  private passes = 0;
  private readonly share: Float64Array;
  private readonly swings: Float64Array;
  private readonly lastChange: Float64Array;
  /** Limit under which the last pass held, or the friction it took where there was none. */
  private readonly heldLimit: Float64Array;
  private readonly nodeCount: number;
  /** The neighbours of each point that holds a sliver. */
  private readonly besides: Map<number, Share[]>;

  constructor(model: NormalizedOpenFEAModel, private readonly pairs: ContactPair[], readonly points: ContactPoints) {
    const modulus = softestAtNodes(model);
    this.nodeCount = model.counts.nodes;
    this.penalty = points.facetSize.map((size, point) => (PENALTY * points.nodes[point].reduce((least, node) => Math.min(least, modulus[node]), Infinity)) / (size * points.coverage[point]));
    this.besides = neighboursOfSlivers(points);
    this.pressure = new Float64Array(points.count);
    this.shear = new Float64Array(points.count * 3);
    this.slipOrigin = new Float64Array(points.count * 3);
    this.sliding = new Uint8Array(points.count);
    this.share = new Float64Array(pairs.length).fill(1);
    this.swings = new Float64Array(pairs.length);
    this.lastChange = new Float64Array(points.count);
    this.heldLimit = new Float64Array(points.count);
    this.bound = Float64Array.from(points.pair, (pair, point) => ((pairs[pair].friction ?? 0) > 0 && points.gap[point] <= 0 ? Infinity : 0));
  }

  save(): ContactState {
    return { pressure: this.pressure.slice(), shear: this.shear.slice(), bound: this.bound.slice(), slipOrigin: this.slipOrigin.slice(), sliding: this.sliding.slice() };
  }

  restore(state: ContactState): void {
    this.pressure.set(state.pressure);
    this.shear.set(state.shear);
    this.bound.set(state.bound);
    this.slipOrigin.set(state.slipOrigin);
    this.sliding.set(state.sliding);
  }

  /** The pressure under the next load is not known yet, so surfaces that touch hold as strong as it takes until the first pass finds it. */
  startStep(): void {
    this.bound = this.bound.map((bound) => bound > 0 ? Infinity : 0);
    this.passes = 0;
    this.share.fill(1);
    this.swings.fill(0);
    this.lastChange.fill(0);
  }

  /** Slip of the next load step counts from `displacement`. */
  finishStep(displacement: Float64Array): void {
    const relative = this.relativeDisplacement(displacement);
    const { normal, count } = this.points;
    for (let offset = 0; offset < count * 3; offset += 3) {
      const along = dot3(normal, offset, relative, offset);
      for (let axis = 0; axis < 3; axis += 1) this.slipOrigin[offset + axis] = relative[offset + axis] - along * normal[offset + axis];
    }
  }

  /** Nodal forces at `displacement`. */
  forces(displacement: Float64Array): Float64Array {
    const { count, nodes, weights, area } = this.points;
    const relative = this.relativeDisplacement(displacement);
    const force = new Float64Array(displacement.length);
    const traction = [0, 0, 0];
    for (let point = 0; point < count; point += 1) {
      this.traction(point, relative[point * 3], relative[point * 3 + 1], relative[point * 3 + 2], traction);
      for (let local = 0; local < nodes[point].length; local += 1) {
        const weight = area[point] * weights[point][local];
        for (let axis = 0; axis < 3; axis += 1) force[nodes[point][local] * 3 + axis] += weight * traction[axis];
      }
    }
    return force;
  }

  /** Power of the contact forces along a line: `length` ↦ forces(u + length·d) · d. */
  powerAlong(displacement: Float64Array, direction: Float64Array): (length: number) => number {
    const { points } = this;
    const current = this.relativeDisplacement(displacement);
    const change = this.relativeDisplacement(direction);
    const traction = [0, 0, 0];
    return (length) => {
      let total = 0;
      for (let point = 0; point < points.count; point += 1) {
        const [x, y, z] = [point * 3, point * 3 + 1, point * 3 + 2];
        this.traction(point, current[x] + length * change[x], current[y] + length * change[y], current[z] + length * change[z], traction);
        total += points.area[point] * (traction[0] * change[x] + traction[1] * change[y] + traction[2] * change[z]);
      }
      return total;
    };
  }

  /** Displacement of the source relative to the target at every constraint. */
  relativeDisplacement(displacement: Float64Array): Float64Array {
    const { count, nodes, weights } = this.points;
    const relative = new Float64Array(count * 3);
    for (let point = 0; point < count; point += 1) {
      for (let local = 0; local < nodes[point].length; local += 1) {
        const dof = nodes[point][local] * 3;
        for (let axis = 0; axis < 3; axis += 1) relative[point * 3 + axis] += weights[point][local] * displacement[dof + axis];
      }
    }
    return relative;
  }

  /** Traction on the source surface. Returns its pressure part. */
  private traction(point: number, x: number, y: number, z: number, out: number[]): number {
    const { normal, gap } = this.points;
    const [nx, ny, nz] = [normal[point * 3], normal[point * 3 + 1], normal[point * 3 + 2]];
    const along = nx * x + ny * y + nz * z;
    const stiffness = this.penalty[point];
    const pressure = Math.max(0, this.pressure[point] - stiffness * (gap[point] + along));
    out[0] = pressure * nx;
    out[1] = pressure * ny;
    out[2] = pressure * nz;
    const bound = this.bound[point];
    if (bound > 0) {
      const { slipOrigin } = this;
      const sx = this.shear[point * 3] - stiffness * (x - along * nx - slipOrigin[point * 3]);
      const sy = this.shear[point * 3 + 1] - stiffness * (y - along * ny - slipOrigin[point * 3 + 1]);
      const sz = this.shear[point * 3 + 2] - stiffness * (z - along * nz - slipOrigin[point * 3 + 2]);
      const size = Math.hypot(sx, sy, sz);
      const factor = size > bound ? bound / size : 1;
      out[0] += factor * sx;
      out[1] += factor * sy;
      out[2] += factor * sz;
    }
    return pressure;
  }

  /** Derivative of −traction by the relative displacement, as xx, xy, xz, yy, yz, zz. False when it is zero. */
  tangent(point: number, relative: Float64Array, touching: boolean, out: Float64Array): boolean {
    const { normal, gap } = this.points;
    const [nx, ny, nz] = [normal[point * 3], normal[point * 3 + 1], normal[point * 3 + 2]];
    const [x, y, z] = [relative[point * 3], relative[point * 3 + 1], relative[point * 3 + 2]];
    const along = nx * x + ny * y + nz * z;
    const stiffness = this.penalty[point];
    const pressing = this.pressure[point] - stiffness * (gap[point] + along);
    const closed = pressing > 0 || (touching && gap[point] <= 0);
    const bound = this.bound[point];
    if (!closed && !(bound > 0)) return false;
    const pressureStiffness = closed ? stiffness : 0;
    let shearStiffness = 0;
    let [tx, ty, tz] = [0, 0, 0];
    let slip = 0;
    if (bound > 0) {
      shearStiffness = stiffness;
      const { slipOrigin } = this;
      tx = this.shear[point * 3] - stiffness * (x - along * nx - slipOrigin[point * 3]);
      ty = this.shear[point * 3 + 1] - stiffness * (y - along * ny - slipOrigin[point * 3 + 1]);
      tz = this.shear[point * 3 + 2] - stiffness * (z - along * nz - slipOrigin[point * 3 + 2]);
      const size = Math.hypot(tx, ty, tz);
      if (size > bound) {
        shearStiffness = (stiffness * bound) / size;
        slip = shearStiffness / (size * size);
      }
    }
    const across = pressureStiffness - shearStiffness;
    out[0] = across * nx * nx + shearStiffness - slip * tx * tx;
    out[1] = across * nx * ny - slip * tx * ty;
    out[2] = across * nx * nz - slip * tx * tz;
    out[3] = across * ny * ny + shearStiffness - slip * ty * ty;
    out[4] = across * ny * nz - slip * ty * tz;
    out[5] = across * nz * nz + shearStiffness - slip * tz * tz;
    return true;
  }

  /**
   * Carries the tractions into the next pass and reports how far the pass was
   * from exact contact: the deepest penetration, and the pair whose friction
   * changed most for its size, or is furthest beyond its limits. `moved` is
   * the size of the motion that rounding errors grow with.
   */
  augment(displacement: Float64Array, moved: number): { penetration: number; boundChange: number } {
    const { points } = this;
    const relative = this.relativeDisplacement(displacement);
    const traction = [0, 0, 0];
    let penetration = 0;
    const changes = new Float64Array(points.count);
    const beyond = new Float64Array(this.pairs.length);
    const loose = new Float64Array(this.pairs.length);
    const size = new Float64Array(this.pairs.length);
    const rounding = new Float64Array(this.pairs.length);
    const turned = new Float64Array(this.pairs.length);
    for (let point = 0; point < points.count; point += 1) {
      const offset = point * 3;
      const pair = points.pair[point];
      const pressure = this.traction(point, relative[offset], relative[offset + 1], relative[offset + 2], traction);
      const gap = points.gap[point] + dot3(points.normal, offset, relative, offset);
      if (pressure > 0) penetration = Math.max(penetration, -gap);
      this.pressure[point] = pressure;
      const friction = this.pairs[pair].friction ?? 0;
      if (friction > 0) {
        for (let axis = 0; axis < 3; axis += 1) this.shear[offset + axis] = traction[axis] - pressure * points.normal[offset + axis];
        const bound = friction * pressure;
        const limit = this.bound[point];
        const shear = Math.hypot(this.shear[offset], this.shear[offset + 1], this.shear[offset + 2]);
        this.sliding[point] = pressure > 0 && shear >= limit * (1 - 1e-6) ? 1 : 0;
        this.heldLimit[point] = limit < Infinity ? limit : Math.max(bound, shear);
        const before = Math.min(limit, 1e300);
        changes[point] = points.area[point] * (bound - before);
        beyond[pair] += points.area[point] * Math.max(0, shear - bound);
        if (pressure === 0) loose[pair] += points.area[point] * shear;
        const step = limit < Infinity ? bound - limit : 0;
        turned[pair] += points.area[point] * step * this.lastChange[point];
        this.lastChange[point] = step;
        size[pair] += points.area[point] * bound;
        rounding[pair] += points.area[point] * friction * ROUNDING * this.penalty[point] * moved;
        this.bound[point] = this.share[pair] < 1 && limit < Infinity ? limit + this.share[pair] * (bound - limit) : bound;
      }
    }
    this.damp(turned);
    // A sliver and the points beside it average over nearly the same places. Force can go back and forth between them for dozens of passes
    // and change nothing else, so it counts where it leaves them as a whole. A point without pressure has no part in that.
    for (const [sliver, besides] of this.besides) {
      if (this.pressure[sliver] === 0) continue;
      const near = besides.filter(({ point }) => this.pressure[point] > 0);
      const total = near.reduce((sum, { share }) => sum + share, 0);
      if (total === 0) continue;
      for (const { point, share } of near) changes[point] += (share / total) * changes[sliver];
      changes[sliver] = 0;
    }
    const change = new Float64Array(this.pairs.length);
    changes.forEach((value, point) => { change[points.pair[point]] += Math.abs(value); });
    // A pair that hardly touches counts against a small share of all friction.
    // Where all contact is lost, the friction of the last pass still has to go.
    const least = SMALL_PAIR * size.reduce((sum, value) => sum + value, 0);
    const boundChange = change.reduce((most, grouped, pair) => {
      const all = Math.max(size[pair], least);
      // Also within such a group each point may hold only what its own pressure allows, and nothing once it is open.
      if (loose[pair] > rounding[pair] && loose[pair] > LOOSE * all) return Infinity;
      const value = Math.max(grouped, beyond[pair]);
      return Math.max(most, value > rounding[pair] ? value / all : 0);
    }, 0);
    return { penetration, boundChange };
  }

  /** Moves the friction limit halfway back to the one that held, after a pass in which it let a part go. */
  ease(): void {
    this.bound = this.bound.map((bound, point) => (bound + this.heldLimit[point]) / 2);
  }

  private damp(turned: Float64Array): void {
    this.passes += 1;
    turned.forEach((value, pair) => { if (value < 0) this.swings[pair] += 1; });
    if (this.passes % PASSES_PER_DAMPING !== 0) return;
    this.swings.forEach((swings, pair) => { if (swings >= SWINGS_TO_DAMP) this.share[pair] /= 2; });
    this.swings.fill(0);
  }

  results(displacement: Float64Array): { pairs: ContactPairResult[]; nodalPressure: Float64Array } {
    const { points, pairs } = this;
    const relative = this.relativeDisplacement(displacement);
    const results: ContactPairResult[] = pairs.map((pair, index) => ({
      source: pair.source,
      target: pair.target,
      force: [0, 0, 0],
      normalForce: [0, 0, 0],
      areaInContact: 0,
      totalArea: 0,
      maximumPressure: 0,
      maximumPenetration: 0,
      maximumGap: 0,
      initialAdjustment: points.largestAdjustment[index],
      ...(pair.friction ? { frictionForce: [0, 0, 0], slidingFraction: 0 } : {})
    }));
    const contactPressure = new Float64Array(this.nodeCount);
    const meanPressure = this.meanPressure();
    for (let point = 0; point < points.count; point += 1) {
      const offset = point * 3;
      const result = results[points.pair[point]];
      const area = points.area[point];
      const pressure = this.pressure[point];
      const gap = points.gap[point] + dot3(points.normal, offset, relative, offset);
      result.totalArea += area;
      result.maximumGap = Math.max(result.maximumGap, gap);
      for (let axis = 0; axis < 3; axis += 1) {
        const pushed = area * pressure * points.normal[offset + axis];
        const held = area * this.shear[offset + axis];
        result.normalForce[axis] += pushed;
        if (result.frictionForce) result.frictionForce[axis] += held;
        result.force[axis] += pushed + held;
      }
      if (pressure > 0) {
        result.areaInContact += area;
        result.maximumPressure = Math.max(result.maximumPressure, meanPressure[point]);
        result.maximumPenetration = Math.max(result.maximumPenetration, -gap);
        if (result.slidingFraction !== undefined && this.sliding[point]) result.slidingFraction += area;
      }
      contactPressure[points.owner[point]] = Math.max(contactPressure[points.owner[point]], meanPressure[point]);
    }
    for (const result of results) {
      if (result.slidingFraction !== undefined && result.areaInContact > 0) result.slidingFraction /= result.areaInContact;
    }
    for (const { node, point, share } of points.targetPressure) contactPressure[node] += share * meanPressure[point];
    for (const { node, ends } of points.midsides) contactPressure[node] = (contactPressure[ends[0]] + contactPressure[ends[1]]) / 2;
    return { pairs: results, nodalPressure: contactPressure };
  }

  /**
   * Pressure at each constraint. Where the rim of the target cuts off more than half of its surroundings, a small force on a sliver
   * would pass for a high pressure. As far as that half is missing, its force and its area count to the constraints around it that hold
   * more, which the force may have left for the sliver, and it shows their pressure. How much counts to one of them goes to zero as it
   * holds no more than the sliver, so that it does not matter which of two alike holds more by rounding.
   */
  private meanPressure(): Float64Array {
    const { pair, owner, nodes, area, coverage, count } = this.points;
    const pointAt = this.pairs.map(() => new Map<number, number>());
    owner.forEach((node, point) => pointAt[pair[point]].set(node, point));
    const force = this.pressure.map((pressure, point) => pressure * area[point]);
    const seen = area.slice();
    const passed: Array<{ point: number; part: number; near: Share[] }> = [];
    for (let point = 0; point < count; point += 1) {
      if (coverage[point] >= 0.5) continue;
      const ahead = (other: number) => 1 - (coverage[point] / coverage[other]) ** 2;
      const near = Array.from(nodes[point]).flatMap((node) => pointAt[pair[point]].get(node) ?? []).filter((other) => ahead(other) > 0);
      if (!near.length) continue;
      const total = near.reduce((sum, other) => sum + area[other] * ahead(other), 0);
      passed.push({
        point,
        part: (1 - 2 * coverage[point]) * near.reduce((most, other) => Math.max(most, ahead(other)), 0),
        near: near.map((other) => ({ point: other, share: (area[other] * ahead(other)) / total }))
      });
    }
    // The smallest first, so that what they leave to others goes on from there.
    passed.sort((left, right) => coverage[left.point] - coverage[right.point]);
    for (const { point, part, near } of passed) {
      for (const { point: other, share } of near) {
        force[other] += part * share * force[point];
        seen[other] += part * share * seen[point];
      }
      force[point] *= 1 - part;
      seen[point] *= 1 - part;
    }
    const shown = force.map((value, point) => value / seen[point]);
    for (const { point, part, near } of passed.reverse()) {
      shown[point] = (1 - part) * shown[point] + part * near.reduce((sum, { point: other, share }) => sum + share * shown[other], 0);
    }
    return shown;
  }
}

/** A point, and how much of another one counts to it. */
type Share = { point: number; share: number };

/** For each point that holds a sliver those on the same facets that hold more, by their area. */
function neighboursOfSlivers({ count, pair, owner, nodes, normal, area, coverage }: ContactPoints): Map<number, Share[]> {
  const pointAt = new Map<string, number>();
  owner.forEach((node, point) => pointAt.set(`${pair[point]} ${node}`, point));
  const found = new Map<number, Share[]>();
  for (let sliver = 0; sliver < count; sliver += 1) {
    if (coverage[sliver] >= SLIVER) continue;
    const near = Array.from(nodes[sliver]).flatMap((node) => pointAt.get(`${pair[sliver]} ${node}`) ?? [])
      .filter((point) => coverage[point] >= SLIVER && dot3(normal, 3 * sliver, normal, 3 * point) > SAME_FACE_COSINE);
    const total = near.reduce((sum, point) => sum + area[point], 0);
    if (near.length) found.set(sliver, near.map((point) => ({ point, share: area[point] / total })));
  }
  return found;
}

/** Young's modulus of the softest element at each node. */
function softestAtNodes(model: NormalizedOpenFEAModel): Float64Array {
  const softest = new Float64Array(model.counts.nodes).fill(Infinity);
  for (const block of model.elementBlocks) {
    const { youngModulus } = model.materials[block.materialIndex];
    for (const node of block.connectivity) softest[node] = Math.min(softest[node], youngModulus);
  }
  return softest;
}

function dot3(left: Float64Array, leftOffset: number, right: Float64Array, rightOffset: number): number {
  return left[leftOffset] * right[rightOffset] + left[leftOffset + 1] * right[rightOffset + 1] + left[leftOffset + 2] * right[rightOffset + 2];
}
