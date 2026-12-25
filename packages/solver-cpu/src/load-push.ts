import { assembleNodalLoadVectorWithDiagnostics, type NormalizedOpenFEAModel } from "@openfea/core";
import { stripBeside, type CadFaces, type FaceEdge } from "./cad-faces";
import type { FreeMotion } from "./free-motion";
import { cross, distance, dot, scaled, subtract, unit, type Vec3 } from "./vectors";

type Load = NormalizedOpenFEAModel["loads"][number];

/** What a load does along a motion of the part beyond what its nodal forces do, and how much of that is not known. */
type Beyond = { power: number; doubt: number };

const NOTHING: Beyond = { power: 0, doubt: 0 };

/** Share of the load that may act along a motion and still count as none: what a mesh that follows the part leaves. */
const LOAD_TOLERANCE = 1e-3;
/** What is left of loads that cancel is rounding. */
const ROUNDING = 1e-9;

/**
 * Whether the loads push a part along a motion that nothing resists.
 *
 * The forces on the mesh do not tell. The two ends of a bore need not have the
 * same area in it, so that a pressure in the bore seems to push along the
 * axis, and the few facets of a small round face have their middle off its
 * axis. So the push is taken on the faces as they are in the part.
 */
export function drivesFreeMotion(
  model: NormalizedOpenFEAModel,
  faces: CadFaces,
  motions: readonly FreeMotion[],
  terms: ReadonlyArray<{ name: string; factor: number }>
): boolean {
  if (!motions.length) return false;
  const forces = new Float64Array(model.nodes.coordinates.length);
  const loads: Array<{ load: Load; factor: number; vector: Float64Array }> = [];
  let applied = 0;
  for (const { name, factor } of terms) {
    const load = model.loads.find((candidate) => candidate.name === name);
    // Heat strains the part with forces that balance in themselves. Beside them a push could go unnoticed.
    if (!load || load.type === "temperature" || factor === 0) continue;
    const { vector } = assembleNodalLoadVectorWithDiagnostics(model, [name]);
    loads.push({ load, factor, vector });
    for (let dof = 0; dof < forces.length; dof += 1) forces[dof] += factor * vector[dof];
    for (let dof = 0; dof < forces.length; dof += 3) applied += Math.abs(factor) * Math.hypot(vector[dof], vector[dof + 1], vector[dof + 2]);
  }
  return motions.some((motion) => {
    const { displacement } = motion;
    let [power, most, doubt] = [0, 0, 0];
    for (let dof = 0; dof < forces.length; dof += 3) {
      power += forces[dof] * displacement[dof] + forces[dof + 1] * displacement[dof + 1] + forces[dof + 2] * displacement[dof + 2];
      most += Math.hypot(forces[dof], forces[dof + 1], forces[dof + 2]) * Math.hypot(displacement[dof], displacement[dof + 1], displacement[dof + 2]);
    }
    for (const { load, factor, vector } of loads) {
      const beyond = beyondForces(model, faces, motion, load, vector);
      power += factor * beyond.power;
      doubt += Math.abs(factor) * beyond.doubt;
    }
    return Math.abs(power) > Math.max(LOAD_TOLERANCE, motion.tolerance) * most + doubt + ROUNDING * applied;
  });
}

function beyondForces(model: NormalizedOpenFEAModel, faces: CadFaces, motion: FreeMotion, load: Load, forces: ArrayLike<number>): Beyond {
  switch (load.type) {
    case "pressure":
      return load.direction ? beyondTraction(faces, motion, load.surfaceSet, scaled(unit(load.direction), load.pressure)) : beyondPressure(model, faces, motion, load.surfaceSet, load.pressure);
    case "surfaceTraction":
      return beyondTraction(faces, motion, load.surfaceSet, load.traction);
    case "surfaceForce":
      return beyondForce(faces, motion, load.surfaceSet, load.totalForce);
    case "equivalentBoltPreload": {
      const force = scaled(unit(load.axis), load.preloadForce);
      const [one, other] = [beyondForce(faces, motion, load.surfaceSetA, force), beyondForce(faces, motion, load.surfaceSetB, scaled(force, -1))];
      return { power: one.power + other.power, doubt: one.doubt + other.doubt };
    }
    case "bodyGravity":
    case "bodyForceDensity":
      return beyondWeight(model, faces, motion, load, forces);
    // These have their resultant whatever the mesh is.
    default:
      return NOTHING;
  }
}

/**
 * A rigid motion does not change the volume, so what a pressure does along it
 * depends only on the rim of the face, and not on how the mesh fills it.
 */
function beyondPressure(model: NormalizedOpenFEAModel, faces: CadFaces, motion: FreeMotion, surface: string, pressure: number): Beyond {
  const parts = faces.facesOfSurface(surface);
  const outward = outwardSigns(model, faces, parts.flatMap(({ edges }) => edges.map(({ facet }) => facet)));
  let [power, doubt] = [0, 0];
  for (const { edges } of parts) for (const edge of edges) {
    const part = motion.partOf[faces.nodesOf(edge.facet)[0]];
    for (const { area, middle } of stripBeside(edge)) power -= pressure * outward.get(edge.facet)! * dot(area, motion.at(part, middle));
    if (!edge.stray) continue;
    const moved = motion.at(part, middleOf(edge));
    doubt += Math.abs(pressure) * areaBeside(edge) * (edge.normal ? Math.abs(dot(edge.normal, moved)) : Math.hypot(...moved));
  }
  return { power, doubt };
}

/** What a traction of 1 along `direction` does on a face as it is, and on its mesh, with the two areas. */
type Traction = { exact: number; exactArea: number; drawn: number; drawnArea: number; doubt: number };

function tractionOn(faces: CadFaces, motion: FreeMotion, surface: string, direction: Vec3): Traction {
  const total: Traction = { exact: 0, exactArea: 0, drawn: 0, drawnArea: 0, doubt: 0 };
  const parts = faces.facesOfSurface(surface);
  const alongForce = (part: number, point: ArrayLike<number>) => dot(direction, motion.at(part, point));
  for (const { facets } of parts) for (const facet of facets) {
    const part = motion.partOf[faces.nodesOf(facet)[0]];
    const [drawn, exact] = [faces.drawnPatch(facet), faces.truePatch(facet)];
    total.drawnArea += drawn.area;
    total.drawn += drawn.area * alongForce(part, drawn.centroid);
    total.exactArea += exact.area;
    total.exact += exact.area * alongForce(part, exact.centroid);
  }
  // A larger or smaller face does not turn the force around: only where its middle is can be in doubt.
  const mean = total.drawnArea > 0 ? total.drawn / total.drawnArea : 0;
  for (const { flat, cylinder, facets, edges } of parts) {
    if (!flat) {
      if (!cylinder) for (const facet of facets) total.doubt += faces.drawnPatch(facet).area * faces.strayOf(facet) * motion.turn(motion.partOf[faces.nodesOf(facet)[0]]);
      continue;
    }
    for (const edge of edges) {
      const nodes = faces.nodesOf(edge.facet);
      const part = motion.partOf[nodes[0]];
      const [a, b, c] = [0, 1, 2].map((corner) => faces.position(nodes[corner]));
      const normal = unit(cross(subtract(b, a), subtract(c, a)));
      for (const { area, middle } of stripBeside(edge)) {
        const size = dot(area, normal);
        total.exactArea += size;
        total.exact += size * alongForce(part, middle);
      }
      if (edge.stray) total.doubt += areaBeside(edge) * Math.abs(alongForce(part, middleOf(edge)) - mean);
    }
  }
  return total;
}

function beyondTraction(faces: CadFaces, motion: FreeMotion, surface: string, traction: Vec3): Beyond {
  const size = Math.hypot(...traction);
  if (!(size > 0)) return NOTHING;
  const { exact, drawn, doubt } = tractionOn(faces, motion, surface, unit(traction));
  return { power: size * (exact - drawn), doubt: size * doubt };
}

/** The force is the same on either area, so only where its middle is can differ. */
function beyondForce(faces: CadFaces, motion: FreeMotion, surface: string, force: Vec3): Beyond {
  const size = Math.hypot(...force);
  if (!(size > 0)) return NOTHING;
  const { exact, exactArea, drawn, drawnArea, doubt } = tractionOn(faces, motion, surface, unit(force));
  return exactArea > 0 && drawnArea > 0 ? { power: size * (exact / exactArea - drawn / drawnArea), doubt: size * doubt / exactArea } : NOTHING;
}

/**
 * The mesh lacks the volume between its facets and the faces. That makes the
 * part lighter, which does not matter here, and moves its middle, which does.
 */
function beyondWeight(model: NormalizedOpenFEAModel, faces: CadFaces, motion: FreeMotion, load: Extract<Load, { type: "bodyGravity" | "bodyForceDensity" }>, forces: ArrayLike<number>): Beyond {
  const { elementBlocks, materials, elementSets } = model;
  const pull = load.type === "bodyForceDensity" ? load.forceDensity : load.acceleration;
  const direction = unit(pull);
  // The nodal forces of a weight act where the weight does.
  const weight = new Map<number, number>();
  const moved = new Map<number, number>();
  for (let dof = 0; dof < forces.length; dof += 3) {
    const share = forces[dof] * direction[0] + forces[dof + 1] * direction[1] + forces[dof + 2] * direction[2];
    if (!share) continue;
    const part = motion.partOf[dof / 3];
    weight.set(part, (weight.get(part) ?? 0) + share);
    moved.set(part, (moved.get(part) ?? 0) + share * dot(direction, motion.at(part, faces.position(dof / 3))));
  }
  const ends = elementBlocks.reduce<number[]>((sums, block) => [...sums, (sums[sums.length - 1] ?? 0) + block.connectivity.length / (block.type === "Tet10" ? 10 : 4)], []);
  const loaded = load.type === "bodyForceDensity" ? new Set(elementSets.find(({ name }) => name === load.elementSet)?.elements) : undefined;
  let doubt = 0;
  for (const { id, element, nodes } of model.surfaceFacets) {
    const part = motion.partOf[nodes[0]];
    if ((loaded && !loaded.has(element)) || !weight.get(part) || !motion.turn(part)) continue;
    const stray = faces.strayOf(id);
    if (!stray) continue;
    const density = load.type === "bodyForceDensity" ? 1 : materials[elementBlocks[ends.findIndex((end) => element < end)]?.materialIndex]?.density ?? 0;
    const { area, centroid } = faces.drawnPatch(id);
    doubt += density * Math.hypot(...pull) * area * stray * Math.abs(dot(direction, motion.at(part, centroid)) - moved.get(part)! / weight.get(part)!);
  }
  return { power: 0, doubt };
}

const middleOf = ({ exact }: FaceEdge) => exact[exact.length >> 1];

/** The area between the curve and where it can still be. */
function areaBeside({ exact, stray }: FaceEdge): number {
  return (2 / 3) * stray * distance(exact[0], exact[exact.length - 1]);
}

/** 1 for a facet that is wound to face out of the part, -1 for one that faces in. */
function outwardSigns(model: NormalizedOpenFEAModel, faces: CadFaces, facets: readonly number[]): Map<number, number> {
  const wanted = new Set(facets);
  const elements = new Map(model.surfaceFacets.filter(({ id }) => wanted.has(id)).map(({ id, element }) => [element, id]));
  const middles = new Map<number, Vec3>();
  let first = 0;
  for (const { type, connectivity } of model.elementBlocks) {
    const size = type === "Tet10" ? 10 : 4;
    const count = connectivity.length / size;
    for (const element of elements.keys()) {
      if (element < first || element >= first + count) continue;
      const corners = [0, 1, 2, 3].map((corner) => faces.position(connectivity[(element - first) * size + corner]));
      middles.set(element, [0, 1, 2].map((axis) => corners.reduce((sum, corner) => sum + corner[axis] / 4, 0)) as Vec3);
    }
    first += count;
  }
  return new Map(model.surfaceFacets.filter(({ id }) => wanted.has(id)).map(({ id, element, nodes }) => {
    const [a, b, c] = [0, 1, 2].map((corner) => faces.position(nodes[corner]));
    const middle = middles.get(element);
    return [id, middle && dot(cross(subtract(b, a), subtract(c, a)), subtract(a, middle)) < 0 ? -1 : 1];
  }));
}
