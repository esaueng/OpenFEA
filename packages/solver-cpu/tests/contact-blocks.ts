import type { OpenFEAModelJson } from "@openfea/core";
import { assembly, barModel, type BarOptions } from "./bar-model";

const PRESSING = 10_000;

export type Overhang = { width: number; height?: number; base: number; friction: number; shear: number; order?: BarOptions["order"] };

/** A block of `width` pressed with 10,000 N on a clamped one of 12 by 12 mm with `base` elements across. Its rim at y = `width` lies within that. */
export function overhang({ width, height = 12, base, friction, shear, order = "Tet4" }: Overhang): OpenFEAModelJson {
  return {
    ...assembly([
      { prefix: "base.", offset: [0, 0, 0], model: barModel({ size: [20, 12, 12], cells: [2, base, base], order }) },
      { prefix: "top.", offset: [20, 0, 0], model: barModel({ size: [20, width, height], cells: [2, 2, 2], order }) }
    ]),
    boundaryConditions: [{ name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] }],
    loads: [{ name: "push", type: "surfaceForce", surfaceSet: "top.right", totalForce: [-PRESSING, shear, 0] }],
    meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true, frictionCoefficient: friction }]
  };
}

/** `at`: where the resultant lies, as parts of half the width from the middle of the upper block. `cells`: its elements across. */
export type Tilted = { angle: number; width: number; order: BarOptions["order"]; cells: number; base: number; friction: number; at: [number, number] };

/** A square block, turned about its axis, pressed with 10,000 N on a clamped one of 12 by 12 mm, and pushed over. */
export function tilted({ angle, width, order, cells, base, friction, at }: Tilted): OpenFEAModelJson {
  const height = 12;
  const top = barModel({ size: [height, width, width], cells: [2, cells, cells], order });
  const { coordinates } = top.nodes;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  for (let index = 0; index < coordinates.length; index += 3) {
    const [y, z] = [coordinates[index + 1] - 6, coordinates[index + 2] - 6];
    coordinates[index + 1] = 6 + cos * y - sin * z;
    coordinates[index + 2] = 6 + sin * y + cos * z;
  }
  const model = assembly([
    { prefix: "base.", offset: [0, 0, 0], model: barModel({ size: [12, 12, 12], cells: [2, base, base], order }) },
    { prefix: "top.", offset: [12, 0, 0], model: top }
  ]);
  const moment = at.map((part) => PRESSING * part * width / 2);
  const loaded: OpenFEAModelJson = {
    ...model,
    boundaryConditions: [
      { name: "clamp", type: "fixed", nodeSet: "base.leftNodes", components: ["x", "y", "z"] },
      ...(friction ? [] : [{ name: "guide", type: "fixed" as const, nodeSet: "top.leftNodes", components: ["y" as const, "z" as const] }])
    ],
    loads: [{ name: "push", type: "surfaceForce", surfaceSet: "top.right", totalForce: friction ? [-PRESSING, moment[0] / height, moment[1] / height] : [-PRESSING, 0, 0] }],
    meshConnections: [{ type: "contact", source: "top.left", target: "base.right", separation: true, ...(friction ? { frictionCoefficient: friction } : {}) }]
  };
  if (friction) return loaded;
  // Forces along the block that grow over its far end and have these moments and no sum.
  const nodes = model.nodeSets.find((set) => set.name === "top.rightNodes")!.nodes;
  const middle = [1, 2].map((axis) => nodes.reduce((sum, node) => sum + model.nodes.coordinates[3 * node + axis], 0) / nodes.length);
  const places = nodes.map((node) => [1, 2].map((axis) => model.nodes.coordinates[3 * node + axis] - middle[axis - 1]));
  const product = (one: number, other: number) => places.reduce((sum, place) => sum + place[one] * place[other], 0);
  const [yy, yz, zz] = [product(0, 0), product(0, 1), product(1, 1)];
  const slope = [(moment[0] * zz - moment[1] * yz) / (yy * zz - yz * yz), (moment[1] * yy - moment[0] * yz) / (yy * zz - yz * yz)];
  return {
    ...loaded,
    nodeSets: [...loaded.nodeSets, ...nodes.map((node) => ({ name: `end ${node}`, nodes: [node] }))],
    loads: [...loaded.loads, ...nodes.map((node, index) => ({
      name: `moment ${node}`, type: "nodalForce" as const, nodeSet: `end ${node}`, vector: [-(slope[0] * places[index][0] + slope[1] * places[index][1]), 0, 0] as [number, number, number]
    }))]
  };
}
