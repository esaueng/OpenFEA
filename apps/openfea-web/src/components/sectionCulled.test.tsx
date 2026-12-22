import * as THREE from "three";
import { afterEach, expect, test } from "vitest";
import { SectionCulled, SectionPlaneContext } from "./sectionView";
import { mountScene, type TestScene } from "./viewer/sceneTestHarness";

let scene: TestScene | undefined;
afterEach(async () => {
  await scene?.unmount();
  scene = undefined;
});

function Marker({ plane }: { plane: THREE.Plane | null }) {
  return (
    <SectionPlaneContext.Provider value={plane}>
      <group rotation={[0, 0, Math.PI / 2]}>
        <SectionCulled anchor={[1, 0, 0]}><group name="marker" /></SectionCulled>
      </group>
    </SectionPlaneContext.Provider>
  );
}

test("a marker disappears with the half its anchor sits on, wherever its parent puts it", async () => {
  const shown = () => scene!.state.scene.getObjectByName("marker") !== undefined;
  scene = await mountScene(<Marker plane={null} />);
  await scene.frame();
  expect(shown()).toBe(true);

  // The parent turns the anchor to world (0, 1, 0).
  await scene.render(<Marker plane={new THREE.Plane(new THREE.Vector3(0, -1, 0), 0.5)} />);
  await scene.frame();
  expect(shown()).toBe(false);

  await scene.render(<Marker plane={new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.5)} />);
  await scene.frame();
  expect(shown()).toBe(true);
});
