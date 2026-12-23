import type { DisplayModel } from "@openfea/schema";
import type { ReactNode } from "react";
import * as THREE from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import { BEAM_PAYLOAD, BLOCK_SAMPLE_BOXES, PAYLOAD_FACE_ID } from "../../../blockSampleGeometry";
import { createLocalSampleProject } from "../../../localProjectFactory";
import { modelToViewerMatrix } from "../../../modelOrientation";
import type { Vec3 } from "../../../snapping/types";
import { boundaryMarkerScale, dimensionBoundsForDisplayModel } from "../model/displayModelBounds";
import { createBeamPayloadGeometry } from "../model/sampleGeometry";
import { mountScene, type TestScene } from "../sceneTestHarness";
import { boundaryLabelKey, boundaryLabelLayout } from "./boundaryLabels";
import { ModelDimensionOverlay } from "./dimensions";
import { SUPPORT_GLYPH_EMPHASIS } from "./supportGlyphs";

// Keeps the text and drops the glyphs, whose layout needs a document.
vi.mock("../../SceneLabelText", () => ({
  SceneLabelText: ({ children, fontSize }: { children: ReactNode; fontSize: number }) => <group userData={{ label: children, fontSize }} />
}));

/** The width of a character for a letter height of 1. */
const GLYPH_WIDTH = 0.6;

let scene: TestScene | undefined;
afterEach(async () => {
  await scene?.unmount();
  scene = undefined;
});

/** The drawn extent of each dimension line without and with its text, and the size the text gives, by the letter it starts with. */
async function dimensionLines(displayModel: DisplayModel) {
  scene = await mountScene(<ModelDimensionOverlay displayModel={displayModel} uploadedPreviewBounds={null} />);
  const lines = new Map<string, { extent: THREE.Box3; withText: THREE.Box3; length: number; size: number }>();
  scene.state.scene.traverse((object) => {
    const label = object.userData.label as string | undefined;
    if (!label) return;
    const extent = new THREE.Box3();
    // The text sits in a group of its own, next to the pieces of its line.
    for (const piece of object.parent!.parent!.children) {
      const { geometry } = piece as THREE.Mesh;
      if (!geometry?.getAttribute("instanceStart")) continue;
      geometry.computeBoundingBox();
      extent.union(geometry.boundingBox!);
    }
    const [letter, size] = label.split(" ");
    const along = extent.getSize(new THREE.Vector3());
    const halfText = along.clone().normalize().multiplyScalar((label.length * GLYPH_WIDTH * object.userData.fontSize) / 2);
    const middle = object.parent!.position;
    const withText = extent.clone().expandByPoint(middle.clone().add(halfText)).expandByPoint(middle.clone().sub(halfText));
    lines.set(letter!, { extent, withText, length: along.length(), size: Number(size) });
  });
  return lines;
}

describe("dimension overlay lines", () => {
  test.each(["plate", "cantilever", "column", "bracket"] as const)("draws the lines of the %s sample as long as the sizes on them", async (sample) => {
    const { displayModel } = await createLocalSampleProject(sample);
    const lines = await dimensionLines(displayModel);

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
    const lines = await dimensionLines(displayModel);
    const ends = (letter: string, axis: 0 | 1 | 2) => [lines.get(letter)!.extent.min.getComponent(axis), lines.get(letter)!.extent.max.getComponent(axis)];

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
    const lines = await dimensionLines(displayModel);
    const toWorld = modelToViewerMatrix(displayModel);
    const camera = new THREE.PerspectiveCamera();
    // A little nearer than the view that fits the part, where perspective spreads the payload over more of its surroundings.
    camera.position.set(...from).setLength(6);
    camera.up.set(...up);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    const payload = createBeamPayloadGeometry().applyMatrix4(toWorld);
    payload.computeBoundingBox();
    const scale = boundaryMarkerScale(dimensionBoundsForDisplayModel(displayModel));
    const layout = boundaryLabelLayout(
      displayModel,
      [{ id: "load", faceId: PAYLOAD_FACE_ID, type: "gravity", value: 1, units: "kg", direction: [0, -1, 0], directionLabel: "-Z", labelIndex: 0, stackIndex: 0, payloadObject: { id: "payload", label: "end payload mass", center: BEAM_PAYLOAD.center } }],
      [{ id: "support", faceId: "face-base-left", type: "fixed", displayLabel: "FS 1", label: "Fixed end face", stackIndex: 0 }]
    );
    const labels = [["L1 end payload mass", boundaryLabelKey("load", "load"), scale], ["FS 1", boundaryLabelKey("support", "support"), scale * SUPPORT_GLYPH_EMPHASIS]] as const;
    // In camera space, at a distance of 1.
    const onScreen = (point: THREE.Vector3) => {
      const { x, y, z } = point.clone().applyMatrix4(camera.matrixWorldInverse);
      return new THREE.Vector2(x, y).divideScalar(-z);
    };

    for (const [letter, { withText }] of lines) {
      for (let step = 0; step <= 100; step += 1) {
        const point = withText.min.clone().lerp(withText.max, step / 100).applyMatrix4(toWorld);
        const hit = new THREE.Ray(camera.position, point.clone().sub(camera.position).normalize()).intersectBox(payload.boundingBox!, new THREE.Vector3());
        expect(hit, `${letter} line at ${step}%, against the payload`).toBeNull();
        const seen = onScreen(point);
        for (const [text, key, labelScale] of labels) {
          const middle = new THREE.Vector3(...layout.get(key)!).applyMatrix4(toWorld);
          const height = (0.12 * labelScale) / middle.clone().applyMatrix4(camera.matrixWorldInverse).negate().z;
          const label = new THREE.Box2().setFromCenterAndSize(onScreen(middle), new THREE.Vector2(text.length * GLYPH_WIDTH * height, height));
          expect(label.containsPoint(seen), `${letter} line at ${step}%, against "${text}"`).toBe(false);
        }
      }
    }
  });
});
