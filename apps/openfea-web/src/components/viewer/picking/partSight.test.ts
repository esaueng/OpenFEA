import * as THREE from "three";
import { describe, expect, test } from "vitest";
import type { PartFaces } from "../results/solvedFaces";
import { facesOnLine, facesTurnedAway } from "./partSight";

/** A block at x = 2, whose sides are named for the way they face. */
function block(...size: [number, number, number]): PartFaces {
  const box = new THREE.BoxGeometry(...size);
  return {
    tessellation: {
      positions: box.getAttribute("position").array,
      indices: box.index!.array,
      triangleFaceIndex: Array.from({ length: 12 }, (_, triangle) => Math.floor(triangle / 2)),
      faceIds: ["+x", "-x", "+y", "-y", "+z", "-z"],
      unitScale: 1
    },
    offset: [2, 0, 0]
  } as unknown as PartFaces;
}
const cube = block(1, 1, 1);
const everywhere = () => true;

describe("the faces on a line", () => {
  test("are those it meets, from the front to the back", () => {
    expect(facesOnLine(cube, new THREE.Ray(new THREE.Vector3(9, 0.2, 0.3), new THREE.Vector3(-1, 0, 0)), everywhere)).toEqual(["+x", "-x"]);
    expect(facesOnLine(cube, new THREE.Ray(new THREE.Vector3(2.2, 0.1, -9), new THREE.Vector3(0, 0, 1)), everywhere)).toEqual(["-z", "+z"]);
    expect(facesOnLine(cube, new THREE.Ray(new THREE.Vector3(0, 0, 9), new THREE.Vector3(0, 0, -1)), everywhere)).toEqual([]);
  });

  test("are not those a section has cut away", () => {
    expect(facesOnLine(cube, new THREE.Ray(new THREE.Vector3(9, 0.2, 0.3), new THREE.Vector3(-1, 0, 0)), ({ x }) => x < 2)).toEqual(["-x"]);
  });
});

describe("the faces turned away", () => {
  test("are those no part of which looks at the camera", () => {
    expect(facesTurnedAway(cube, new THREE.Vector4(9, 9, 9, 1)).sort()).toEqual(["-x", "-y", "-z"]);
    // From just before one side, all the others are.
    expect(facesTurnedAway(cube, new THREE.Vector4(2, 0, 0.6, 1)).sort()).toEqual(["+x", "+y", "-x", "-y", "-z"]);
    // Without perspective a side seen edge on is out of sight as well.
    expect(facesTurnedAway(cube, new THREE.Vector4(0, 0, 1, 0))).toHaveLength(5);
  });

  test("come with the largest first", () => {
    expect(facesTurnedAway(block(3, 1, 2), new THREE.Vector4(9, 9, 9, 1))).toEqual(["-y", "-z", "-x"]);
  });
});
