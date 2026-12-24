import type { DisplayModel } from "@openfea/schema";
import type { ReactNode } from "react";
import * as THREE from "three";
import { afterEach, describe, expect, test } from "vitest";
import { BEAM_PAYLOAD, BLOCK_SAMPLE_BOXES } from "../../../blockSampleGeometry";
import { layoutLabels } from "../../../calloutLabelLayout";
import { createLocalSampleProject } from "../../../localProjectFactory";
import { modelToViewerMatrix } from "../../../modelOrientation";
import type { Vec3 } from "../../../snapping/types";
import { dimensionBoundsForDisplayModel } from "../model/displayModelBounds";
import { createBeamPayloadGeometry, createBlockGeometry } from "../model/sampleGeometry";
import { mountScene, type TestScene } from "../sceneTestHarness";
import { ModelDimensionOverlay } from "./dimensions";
import { drawnOutline, LabelPlace, labelsOf, labelsOnScreen } from "./sceneLabels";

let scene: TestScene | undefined;
afterEach(async () => {
  await scene?.unmount();
  scene = undefined;
});

type Line = { start: THREE.Vector3; end: THREE.Vector3; length: number; size: number };

/** The dimension lines as drawn from a camera, in the frame of the model, by the letter their label starts with. */
async function dimensionLines(displayModel: DisplayModel, { from = [1, 1, 1], up = [0, 0, 1], beside }: { from?: Vec3; up?: Vec3; beside?: ReactNode } = {}) {
  scene = await mountScene(
    <group ref={(group) => { group?.applyMatrix4(modelToViewerMatrix(displayModel)); }}>
      <ModelDimensionOverlay displayModel={displayModel} uploadedPreviewBounds={null} />
      {beside}
    </group>
  );
  return { camera: lookFrom(from, up), lines: await drawnLines() };
}

function lookFrom(from: Vec3, up: Vec3 = [0, 0, 1]): THREE.PerspectiveCamera {
  const camera = scene!.state.camera as THREE.PerspectiveCamera;
  // A little nearer than the view that fits the part, where perspective spreads the payload over more of its surroundings.
  camera.position.set(...from).setLength(6);
  camera.up.set(...up);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

async function drawnLines(): Promise<Map<string, Line>> {
  await scene!.frame();
  scene!.state.scene.updateMatrixWorld();
  const lines = new Map<string, Line>();
  for (const { label, ends: [place] } of labelsOf(scene!.state.scene).values()) {
    const line = place!.parent!.children.map((piece) => (piece as THREE.Mesh).geometry?.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute | undefined).find(Boolean);
    if (!line) continue;
    const [start, end] = [0, 3].map((at) => new THREE.Vector3().fromArray(line.data.array, at));
    const [letter, size] = label.text!.split(" ");
    lines.set(letter!, { start: start!, end: end!, length: start!.distanceTo(end!), size: Number(size) });
  }
  return lines;
}

describe("dimension overlay lines", () => {
  test.each(["plate", "cantilever", "column", "bracket"] as const)("draws the lines of the %s sample as long as the sizes on them", async (sample) => {
    const { displayModel } = await createLocalSampleProject(sample);
    const { lines } = await dimensionLines(displayModel);

    expect([...lines.keys()].sort()).toEqual(["X", "Y", "Z"]);
    const longest = [...lines.values()].reduce((best, line) => (line.size > best.size ? line : best));
    for (const [letter, { length, size }] of lines) {
      // A label shows one decimal.
      expect(Math.abs((length * longest.size) / longest.length - size), `${letter} line of ${size} mm`).toBeLessThan(0.06);
    }
  });

  test("measures the beam of the Beam Demo from end to end, without the payload on it", async () => {
    const { displayModel } = await createLocalSampleProject("plate");
    const { size } = BLOCK_SAMPLE_BOXES.plate;
    const { lines } = await dimensionLines(displayModel);
    const ends = (letter: string, axis: 0 | 1 | 2) => [lines.get(letter)!.start.getComponent(axis), lines.get(letter)!.end.getComponent(axis)];

    // Drawn Y up: the height is labelled Z, and the width Y.
    for (const [letter, axis, from, to] of [["X", 0, -size[0] / 2, size[0] / 2], ["Z", 1, 0, size[1]], ["Y", 2, -size[2] / 2, size[2] / 2]] as const) {
      expect(ends(letter, axis)[0], `${letter} line start`).toBeCloseTo(from);
      expect(ends(letter, axis)[1], `${letter} line end`).toBeCloseTo(to);
    }
  });

  // Not along X, where the beam hides its own far end.
  test.each<[view: string, from: Vec3, up: Vec3]>([
    ["home", [1, 1, 1], [0, 0, 1]],
    ["Y", [0, 1, 0], [0, 0, 1]],
    ["Z", [0, 0, 1], [-1, 0, 0]]
  ])("keeps the lines of the Beam Demo clear of the payload and of the other labels in the %s view", async (_view, from, up) => {
    const { displayModel } = await createLocalSampleProject("plate");
    const { camera, lines } = await dimensionLines(displayModel, { from, up, beside: (
      <>
        <mesh geometry={createBlockGeometry("plate")} />
        <mesh geometry={createBeamPayloadGeometry()} />
        <LabelPlace position={BEAM_PAYLOAD.center} label={{ id: "load", name: "L1", text: "end payload mass" }} />
        <LabelPlace position={displayModel.faces.find(({ id }) => id === "face-base-left")!.center} label={{ id: "support", name: "FS 1" }} />
      </>
    ) });
    const toWorld = modelToViewerMatrix(displayModel);
    const viewport = { width: 1200, height: 800 };
    const payload = createBeamPayloadGeometry().applyMatrix4(toWorld);
    payload.computeBoundingBox();
    const drawn = scene!.state.scene;
    const labels = layoutLabels(labelsOnScreen(labelsOf(drawn), new Map(), camera, viewport), { ...viewport, outline: drawnOutline(drawn, camera, viewport), obstacles: [] });
    // The size along the view has no line.
    expect(labels.map(({ label }) => label.name ?? label.text![0]).sort()).toEqual([...lines.keys(), "FS 1", "L1"].sort());
    expect(lines.size).toBeGreaterThan(1);

    for (const [letter, { start, end }] of lines) {
      for (let step = 0; step <= 100; step += 1) {
        const point = start.clone().lerp(end, step / 100).applyMatrix4(toWorld);
        const hit = new THREE.Ray(camera.position, point.clone().sub(camera.position).normalize()).intersectBox(payload.boundingBox!, new THREE.Vector3());
        expect(hit, `${letter} line at ${step}%, against the payload`).toBeNull();
        const seen = point.project(camera);
        const [x, y] = [(seen.x + 1) / 2 * viewport.width, (1 - seen.y) / 2 * viewport.height];
        for (const label of labels) {
          const covered = x > label.x && x < label.x + label.width && y > label.y && y < label.y + label.height;
          expect(covered, `${letter} line at ${step}%, against "${label.label.name ?? label.label.text}"`).toBe(false);
        }
      }
    }
  });

  test("moves the lines to where they stand clear of the part, whichever side is looked at", async () => {
    const { displayModel } = await createLocalSampleProject("bracket");
    await dimensionLines(displayModel);
    const part = dimensionBoundsForDisplayModel(displayModel)!.applyMatrix4(modelToViewerMatrix(displayModel));
    for (const from of [[1, 1, 1], [-1, 2, 1], [-2, -1, 0.5], [1, -1, -1], [3, -1, 2]] as Vec3[]) {
      const camera = lookFrom(from);
      const lines = await drawnLines();
      expect([...lines.keys()].sort(), String(from)).toEqual(["X", "Y", "Z"]);
      for (const [letter, { start, end }] of lines) {
        const middle = start.clone().lerp(end, 0.5).applyMatrix4(modelToViewerMatrix(displayModel));
        const ray = (point: THREE.Vector3) => new THREE.Ray(camera.position, point.clone().sub(camera.position).normalize());
        expect(ray(middle).intersectBox(part, new THREE.Vector3()), `${letter} from ${from}`).toBeNull();
      }
    }
  });
});
