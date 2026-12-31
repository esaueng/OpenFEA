import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { applyViewerCameraPose, amidCovered, cameraDistanceForBounds, cameraForProjection, cameraVerticalSpanAtTarget, cameraViewForAxis, defaultHomeViewTarget, fitOrthographicCamera, LEAN_HOME_FIT_MARGIN, orbitTurn, orthographicVerticalSpanForBounds, panCamera, resizeProjectionCamera, viewerCameraResetPose } from "./cameraPoses";

function expectVectorCloseTo(actual: THREE.Vector3, expected: number[]) {
  expect(actual.x).toBeCloseTo(expected[0] ?? 0);
  expect(actual.y).toBeCloseTo(expected[1] ?? 0);
  expect(actual.z).toBeCloseTo(expected[2] ?? 0);
}

describe("setting a pose", () => {
  test("is exact while a turn still runs out", () => {
    const camera = new THREE.PerspectiveCamera();
    const left = new THREE.Vector3(1, 2, 0);
    // As the controls do it: what is left of a drag goes to the camera, and with damping some of it stays.
    const controls = {
      enableDamping: true,
      target: new THREE.Vector3(),
      update(this: { enableDamping: boolean }) {
        camera.position.add(left);
        left.multiplyScalar(this.enableDamping ? 0.9 : 0);
      }
    };
    applyViewerCameraPose(camera, controls as never, { position: new THREE.Vector3(5, 6, 7), up: new THREE.Vector3(0, 0, 1), target: new THREE.Vector3(1, 1, 1) });
    controls.update();
    expectVectorCloseTo(camera.position, [5, 6, 7]);
    expectVectorCloseTo(controls.target, [1, 1, 1]);
    expect(controls.enableDamping).toBe(true);
  });
});

describe("the way up", () => {
  const pose = (direction: number[], up: number[]) => ({ position: new THREE.Vector3(...direction).multiplyScalar(50).add(new THREE.Vector3(7, 8, 9)), up: new THREE.Vector3(...up), target: new THREE.Vector3(7, 8, 9) });
  test.each([
    ["the top", [0, 0, 1], [-1, 0, 0]],
    ["the top with another side up", [0, 0, 1], [0.6, 0.8, 0]],
    ["below", [0, 0, -1], [-1, 0, 0]],
    ["below with another side up", [0, 0, -1], [0, 1, 0]],
    ["a side", [0, 1, 0], [0, 0, 1]]
  ])("from %s is as asked, and the camera stands upright", (_, direction, up) => {
    const camera = new THREE.PerspectiveCamera();
    applyViewerCameraPose(camera, null, pose(direction, up));
    expect(camera.up.toArray()).toEqual([0, 0, 1]);
    const seen = (axis: number[]) => new THREE.Vector3(...axis).applyQuaternion(camera.quaternion);
    expect(seen([0, 1, 0]).distanceTo(new THREE.Vector3(...up))).toBeLessThan(1e-4);
    expect(seen([0, 0, 1]).distanceTo(new THREE.Vector3(...direction))).toBeLessThan(1e-4);
    // The same view, set again from what the camera says of itself.
    const { position, quaternion } = camera.clone();
    applyViewerCameraPose(camera, null, { position: position.clone(), up: camera.up.clone(), target: new THREE.Vector3(7, 8, 9) });
    expect(camera.quaternion.angleTo(quaternion)).toBeLessThan(1e-6);
  });
});

describe("projection switching", () => {
  test("projection switching preserves the target, direction, and apparent scale", () => {
    const target = new THREE.Vector3(1, -2, 0.5);
    const perspective = new THREE.PerspectiveCamera(42, 1.6, 0.1, 1000);
    perspective.position.set(9, 6, 7);
    perspective.up.set(0, 0, 1);
    perspective.lookAt(target);
    perspective.updateMatrixWorld();
    const originalDirection = perspective.position.clone().sub(target).normalize();
    const originalSpan = cameraVerticalSpanAtTarget(perspective, target);

    const orthographic = cameraForProjection(perspective, target, "orthographic", 1.6);
    expect(orthographic).toBeInstanceOf(THREE.OrthographicCamera);
    expect((orthographic as THREE.OrthographicCamera & { manual?: boolean }).manual).toBe(true);
    expect(cameraVerticalSpanAtTarget(orthographic, target)).toBeCloseTo(originalSpan, 10);
    expect(orthographic.position.clone().sub(target).normalize().angleTo(originalDirection)).toBeLessThan(1e-9);

    const roundTrip = cameraForProjection(orthographic, target, "perspective", 1.6);
    expect(roundTrip).toBeInstanceOf(THREE.PerspectiveCamera);
    expect(cameraVerticalSpanAtTarget(roundTrip, target)).toBeCloseTo(originalSpan, 10);
    expect(roundTrip.position.clone().sub(target).normalize().angleTo(originalDirection)).toBeLessThan(1e-9);
    expect(roundTrip.up.angleTo(perspective.up)).toBeLessThan(1e-9);
  });

  test("orthographic fit and resize preserve a finite frustum and scale", () => {
    const bounds = new THREE.Box3(new THREE.Vector3(-2, -1, -0.5), new THREE.Vector3(2, 1, 0.5));
    const target = bounds.getCenter(new THREE.Vector3());
    const direction = new THREE.Vector3(1, 1, 1).normalize();
    const up = new THREE.Vector3(0, 0, 1);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
    camera.position.copy(target).addScaledVector(direction, 10);
    camera.up.copy(up);
    camera.lookAt(target);

    const expectedSpan = orthographicVerticalSpanForBounds(bounds, target, direction, up, 2, 1.28);
    fitOrthographicCamera(camera, bounds, target, direction, up, 2, 1.28);
    expect(camera.top - camera.bottom).toBeCloseTo(expectedSpan, 10);
    expect(camera.right - camera.left).toBeCloseTo(expectedSpan * 2, 10);

    resizeProjectionCamera(camera, 0.5);
    expect(camera.top - camera.bottom).toBeCloseTo(expectedSpan, 10);
    expect(camera.right - camera.left).toBeCloseTo(expectedSpan * 0.5, 10);
    expect(Number.isFinite(camera.projectionMatrix.elements[0])).toBe(true);
  });

  test("shift-pan uses the visible orthographic frustum instead of camera distance", () => {
    const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 1000);
    camera.zoom = 2;
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const target = new THREE.Vector3();

    panCamera(camera, target, 0, 10, 100);

    expect(target.y).toBeCloseTo(0.2, 10);
    expect(camera.position.y).toBeCloseTo(0.2, 10);
  });
});

describe("camera poses", () => {
  test("maps gizmo Z clicks to a clockwise square top view", () => {
    const topView = cameraViewForAxis("z");

    expect(topView.direction.toArray()).toEqual([0, 0, 1]);
    expect(topView.up.toArray()).toEqual([-1, 0, 0]);
  });

  test("fits camera distance to the projected bounds width", () => {
    const bounds = new THREE.Box3(new THREE.Vector3(-5, -0.5, -0.5), new THREE.Vector3(5, 0.5, 0.5));
    const distance = cameraDistanceForBounds(
      bounds,
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(0, 1, 0),
      42,
      1,
      1.2
    );

    expect(distance).toBeCloseTo((0.5 + 5 / Math.tan(THREE.MathUtils.degToRad(21))) * 1.2);
  });

  test("fits camera distance to long model depth in side view", () => {
    const bounds = new THREE.Box3(new THREE.Vector3(-5, -0.5, -0.5), new THREE.Vector3(5, 0.5, 0.5));
    const distance = cameraDistanceForBounds(
      bounds,
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(0, 0, 1),
      42,
      1,
      1.2
    );

    expect(distance).toBeCloseTo((5 + 0.5 / Math.tan(THREE.MathUtils.degToRad(21))) * 1.2);
  });

  test("fits isometric reset distance to the projected diagonal height", () => {
    const bounds = new THREE.Box3(new THREE.Vector3(-5, -5, -5), new THREE.Vector3(5, 5, 5));
    const view = {
      direction: new THREE.Vector3(1, 1, 1).normalize(),
      up: new THREE.Vector3(0, 0, 1).projectOnPlane(new THREE.Vector3(1, 1, 1).normalize()).normalize()
    };

    const distance = cameraDistanceForBounds(bounds, view.direction, view.up, 42, 1, 1.28);

    expect(distance).toBeCloseTo(30.92, 1);
  });

  test("pans the default home target lower so the model appears higher in the viewport", () => {
    const bounds = new THREE.Box3(new THREE.Vector3(-5, -5, -5), new THREE.Vector3(5, 5, 5));
    const direction = new THREE.Vector3(1, 1, 1).normalize();
    const up = new THREE.Vector3(0, 0, 1).projectOnPlane(direction).normalize();
    const center = bounds.getCenter(new THREE.Vector3());
    const target = defaultHomeViewTarget(bounds, direction, up);

    expect(target.clone().sub(center).dot(up)).toBeLessThan(0);
    expect(target.clone().sub(center).dot(up)).toBeCloseTo(-1.47, 1);
  });

  test("computes an idempotent home camera pose for repeated reset clicks", () => {
    const bounds = new THREE.Box3(new THREE.Vector3(-5, -1, -0.5), new THREE.Vector3(5, 1, 0.5));
    const center = bounds.getCenter(new THREE.Vector3());
    const firstPose = viewerCameraResetPose(bounds, center, 10, null, 42, 16 / 9);
    const secondPose = viewerCameraResetPose(bounds, center, 10, null, 42, 16 / 9);

    expect(firstPose.position.toArray()).toEqual(secondPose.position.toArray());
    expect(firstPose.target.toArray()).toEqual(secondPose.target.toArray());
    expect(firstPose.up.toArray()).toEqual(secondPose.up.toArray());
  });

  const BAR = { top: 116 / 620, right: 0, bottom: 0, left: 0 };
  const ALL_ROUND = { top: 70 / 620, right: 64 / 1100, bottom: 112 / 620, left: 284 / 1100 };
  test.each([["perspective", BAR], ["orthographic", BAR], ["perspective", ALL_ROUND], ["orthographic", ALL_ROUND]] as const)("the part stands whole in the middle of what nothing covers of a low %s view, %o", (projection, covered) => {
    const bounds = new THREE.Box3(new THREE.Vector3(-60, -20, 0), new THREE.Vector3(60, 20, 90));
    const aspect = 1100 / 620;
    const pose = viewerCameraResetPose(bounds, bounds.getCenter(new THREE.Vector3()), 400, null, 42, aspect, LEAN_HOME_FIT_MARGIN, covered);
    const distance = pose.position.distanceTo(pose.target);
    const camera = projection === "perspective" ? new THREE.PerspectiveCamera(42, aspect, 0.1, 5_000) : new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 5_000);
    let span = 2 * distance * Math.tan(THREE.MathUtils.degToRad(42) / 2);
    if (camera instanceof THREE.OrthographicCamera) {
      fitOrthographicCamera(camera, bounds, pose.target, pose.position.clone().sub(pose.target), pose.up, aspect, LEAN_HOME_FIT_MARGIN, covered);
      span = camera.top - camera.bottom;
    }
    const placed = amidCovered(pose, span, aspect, covered);
    applyViewerCameraPose(camera, null, placed);
    camera.updateMatrixWorld(true);
    const heights: number[] = [];
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
      const corner = new THREE.Vector3(x, y, z).project(camera);
      expect(corner.x).toBeGreaterThan(-1 + 2 * covered.left);
      expect(corner.x).toBeLessThan(1 - 2 * covered.right);
      heights.push(corner.y);
    }
    // From -1 at the bottom to 1 at the top of the view.
    expect(Math.max(...heights)).toBeLessThan(1 - 2 * covered.top);
    expect(Math.min(...heights)).toBeGreaterThan(-1 + 2 * covered.bottom);
    const middle = bounds.getCenter(new THREE.Vector3()).project(camera);
    expect(middle.y).toBeCloseTo(covered.bottom - covered.top);
    expect(middle.x).toBeCloseTo(covered.left - covered.right);
  });

  test("computes corner gizmo camera poses from signed diagonal directions", () => {
    const bounds = new THREE.Box3(new THREE.Vector3(-5, -5, -5), new THREE.Vector3(5, 5, 5));
    const center = bounds.getCenter(new THREE.Vector3());
    const pose = viewerCameraResetPose(bounds, center, 10, { direction: [-1, 1, 1] }, 42, 1);
    const direction = pose.position.clone().sub(pose.target).normalize();
    const expectedDirection = new THREE.Vector3(-1, 1, 1).normalize();
    const expectedUp = new THREE.Vector3(0, 0, 1).projectOnPlane(expectedDirection).normalize();

    expectVectorCloseTo(direction, expectedDirection.toArray());
    expectVectorCloseTo(pose.up, expectedUp.toArray());
    expect(pose.target.toArray()).toEqual(center.toArray());
    expect(pose.position.distanceTo(pose.target)).toBeCloseTo(cameraDistanceForBounds(bounds, expectedDirection, expectedUp, 42, 1, 1.28));
  });
});

describe("a turn to what is hidden", () => {
  test("keeps the target and the distance, goes no further than it has to, and ends where the place is seen", () => {
    const target = new THREE.Vector3(1, 0, 0);
    const camera = new THREE.PerspectiveCamera(45, 1);
    camera.up.set(0, 0, 1);
    camera.position.set(1, 10, 1);
    camera.lookAt(target);
    const controls = { target: target.clone(), update: () => {} } as unknown as Parameters<ReturnType<typeof orbitTurn>["apply"]>[1];
    const seenFrom = (eye: THREE.Vector3) => eye.x > 6;
    const turn = orbitTurn(camera, target, seenFrom);

    turn.apply(camera, controls, 0);
    expectVectorCloseTo(camera.position, [1, 10, 1]);
    turn.apply(camera, controls, 1);
    expect(seenFrom(camera.position)).toBe(true);
    expect(camera.position.distanceTo(target)).toBeCloseTo(Math.hypot(10, 1));
    expect(camera.position.y).toBeGreaterThan(0);
    expect(controls.target.toArray()).toEqual(target.toArray());
  });
});
