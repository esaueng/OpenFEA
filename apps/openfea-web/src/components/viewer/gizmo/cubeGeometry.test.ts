import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { type GizmoViewRequest, viewerCameraResetPose } from "../camera/cameraPoses";
import { ARROW_KEYS, type ArrowKey, CUBE_BOX, CUBE_FACETS, CUBE_SIDES, type CubePoint, type CubeSide, facetToward, projectCube } from "./cubeGeometry";

/** What the cube shows once the camera has gone where a press asks for. */
function seenFrom(view: GizmoViewRequest | null) {
  const pose = viewerCameraResetPose(new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1)), new THREE.Vector3(), 10, view, 42, 1.5);
  const camera = new THREE.PerspectiveCamera(42, 1.5);
  camera.position.copy(pose.position);
  camera.up.copy(pose.up);
  camera.lookAt(pose.target);
  return projectCube(camera.quaternion);
}
const index = (name: string) => CUBE_FACETS.findIndex((facet) => facet.name === name);
const shownNames = ({ facets }: ReturnType<typeof projectCube>) => CUBE_FACETS.filter((_, at) => facets[at]).map(({ name }) => name);
const size = (points: readonly CubePoint[]) => [0, 1].map((axis) => Math.max(...points.map((point) => point[axis]!)) - Math.min(...points.map((point) => point[axis]!)));

describe("the view cube", () => {
  test("names each side as the setup does, and its opposite next to it", () => {
    expect(Object.fromEntries(CUBE_SIDES.map(({ label, normal }) => [label, normal.join()]))).toEqual({
      Front: "0,1,0", Back: "0,-1,0", Left: "1,0,0", Right: "-1,0,0", Top: "0,0,1", Bottom: "0,0,-1"
    } satisfies Record<CubeSide, string>);
    for (const [at, { normal }] of CUBE_SIDES.entries()) expect(CUBE_SIDES[at ^ 1]!.normal.map((value) => 0 - value)).toEqual(normal.map((value) => value + 0));
  });

  // Back, Left and Bottom used to show Front, Right and Top.
  test.each(CUBE_SIDES)("a press on $label looks at that side with its name upright, and the next one at the side behind it", ({ label, normal, up }) => {
    const at = index(label.toLowerCase());
    const picture = seenFrom({ direction: normal, up });
    const side = picture.facets[at]!;
    expect(side.facing).toBeCloseTo(1);
    [1, 0, 0, 1, CUBE_BOX / 2, CUBE_BOX / 2].forEach((value, each) => expect(side.matrix![each]).toBeCloseTo(value));
    expect(CUBE_FACETS[side.leadsTo]!.side?.label).toBe(CUBE_SIDES[at ^ 1]!.label);
    // Around it only its four corners show.
    expect(shownNames(picture)).toHaveLength(5);
  });

  test("a press on a corner looks at it straight on, with the three sides around it", () => {
    for (const [at, { name, normal, side }] of CUBE_FACETS.entries()) {
      if (side) continue;
      const picture = seenFrom({ direction: normal });
      expect(picture.facets[at], name).toMatchObject({ facing: expect.closeTo(1), leadsTo: at });
      expect(shownNames(picture).filter((shown) => !shown.includes("corner")).every((shown) => name.includes(shown)), name).toBe(true);
    }
  });

  test("from the home view shows top, front and left, with each axis past its side of the cube", () => {
    const picture = seenFrom(null);
    expect(shownNames(picture).slice(0, 3)).toEqual(["front", "left", "top"]);
    const middle = CUBE_BOX / 2;
    const [x, y, z] = picture.axes.map(({ letter }) => letter);
    expect(x![0]).toBeLessThan(middle);
    expect(y![0]).toBeGreaterThan(middle);
    expect(z![1]).toBeLessThan(middle);
    // They start at the corner that is turned away, so the cube covers all but their ends.
    for (const { isInFront, opacity } of picture.axes) expect([isInFront, opacity]).toEqual([false, 1]);
  });

  test("hides the axis that points at the camera", () => {
    expect(seenFrom({ direction: [1, 0, 0] }).axes.map(({ opacity }) => opacity)).toEqual([0, 1, 1]);
  });

  test("gives every facet of the home view a target of 24 px, also at the smaller size, and its name 13 px at the full one", () => {
    const css = readFileSync(resolve(__dirname, "../../../styles/view-cube.css"), "utf8");
    const [full, compact] = [...css.matchAll(/--cube-size:\s*(\d+)px/g)].map(([, value]) => Number(value) / CUBE_BOX);
    const text = Number(css.match(/\.cube-name,[^}]*font-size:\s*([\d.]+)px/)![1]);
    expect(Math.round(text * full!)).toBeGreaterThanOrEqual(13);
    for (const [at, facet] of seenFrom(null).facets.entries()) {
      if (facet) for (const across of size(facet.target)) expect(across * compact!, CUBE_FACETS[at]!.name).toBeGreaterThanOrEqual(24);
    }
  });

  test("lets the arrow keys reach every facet that shows from every other, however the cube is turned", () => {
    const camera = (x: number, y: number, z: number, up: readonly [number, number, number] = [0, 0, 1]) => {
      const seen = new THREE.PerspectiveCamera();
      seen.position.set(x, y, z);
      seen.up.set(...up);
      seen.lookAt(0, 0, 0);
      return projectCube(seen.quaternion);
    };
    // A little off the top, one corner was out of reach.
    const views = [camera(0.02, 0.00078, 1), ...CUBE_SIDES.map(({ normal, up }) => camera(...normal, up))];
    // Spread evenly over all directions, and closer together round each side, from almost nothing to a sixth of a turn.
    for (let step = 0; step < 600; step += 1) {
      const z = 1 - (2 * step + 1) / 600;
      const [across, turn] = [Math.sqrt(1 - z * z), step * 2.399963];
      const away = [across * Math.cos(turn), across * Math.sin(turn), z] as const;
      const { normal, up } = CUBE_SIDES[step % 6]!;
      const [x, y, height] = normal.map((value, axis) => value + away[axis]! * 10 ** (-4 * (step % 11) / 10)) as [number, number, number];
      views.push(camera(...away), camera(x, y, height), camera(x, y, height, up));
    }
    for (const [view, picture] of views.entries()) {
      const shown = picture.facets.flatMap((facet, at) => (facet ? [at] : []));
      const leadsTo = new Map(shown.map((at) => [at, new Set(ARROW_KEYS.map((key) => facetToward(picture, at, key)))]));
      for (const start of shown) {
        const name = `view ${view} from ${CUBE_FACETS[start]!.name}`;
        const reached = new Set([start]);
        for (const at of reached) for (const next of leadsTo.get(at)!) if (next !== null) reached.add(next);
        expect(reached.size, name).toBe(shown.length);
      }
    }
  });

  test("goes from one facet to the next as they lie on the screen", () => {
    const picture = seenFrom(null);
    const from = (name: string, key: ArrowKey) => {
      const next = facetToward(picture, index(name), key);
      return next === null ? null : CUBE_FACETS[next]!.name;
    };
    expect(from("left", "ArrowUp")).toBe("top back left corner");
    expect(from("top back left corner", "ArrowRight")).toBe("top");
    expect(from("top front left corner", "ArrowUp")).toBe("top");
    expect(from("top front left corner", "ArrowLeft")).toBe("left");
    expect(from("top front left corner", "ArrowRight")).toBe("front");
    // Not one of its sides, but straight ahead.
    expect(from("top front left corner", "ArrowDown")).toBe("bottom front left corner");
    expect(from("top", "ArrowUp")).toBeNull();
  });
});
