import * as THREE from "three";
import { describe, expect, test, vi } from "vitest";
import { applyViewerCameraPose } from "../camera/cameraPoses";
import { ResultSurfaceView } from "../results/resultSurfaceView";
import { SCENE_COLORS } from "../sceneColors";
import { atCaptureSize, captureExcludedObjects, createRenderedFrameCaptureController, opaqueContentCropRect, REPORT_CAPTURE_BACKGROUND, renderReportCapture, reportCaptureBounds } from "./reportCapture";

function expectVectorCloseTo(actual: THREE.Vector3, expected: number[]) {
  expect(actual.x).toBeCloseTo(expected[0] ?? 0);
  expect(actual.y).toBeCloseTo(expected[1] ?? 0);
  expect(actual.z).toBeCloseTo(expected[2] ?? 0);
}

describe("report capture", () => {
  test("captures pixels only after the requested WebGL frame has rendered", async () => {
    let afterRender: (() => void) | null = null;
    let renderedPixels = "data:image/png;base64,initial-frame";
    const invalidate = vi.fn();
    const readPixels = vi.fn(() => renderedPixels);
    const unsubscribe = vi.fn();
    const controller = createRenderedFrameCaptureController({
      invalidate,
      readPixels,
      subscribeAfterRender: (callback) => {
        afterRender = callback;
        return unsubscribe;
      }
    });

    const capture = controller.capture();
    expect(invalidate).toHaveBeenCalledOnce();
    expect(readPixels).not.toHaveBeenCalled();

    renderedPixels = "data:image/png;base64,peak-frame";
    afterRender!();

    await expect(capture).resolves.toBe("data:image/png;base64,peak-frame");
    expect(readPixels).toHaveBeenCalledOnce();
    controller.dispose();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  test("report capture renders white-background tight-fit frames, then restores the live viewer", () => {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#070b10");
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 1));
    mesh.position.set(5, 0, 0);
    scene.add(mesh);
    const hidden = new THREE.Mesh(new THREE.BoxGeometry(80, 80, 80));
    hidden.visible = false;
    scene.add(hidden);
    const camera = new THREE.PerspectiveCamera(42, 1.6);
    camera.position.set(40, 40, 40);
    camera.lookAt(5, 0, 0);
    camera.updateMatrixWorld();
    const originalQuaternion = camera.quaternion.clone();

    const renderedFrames: Array<{ background: string | null; position: THREE.Vector3 }> = [];
    const gl = {
      render: vi.fn((renderScene: THREE.Scene, renderCamera: THREE.Camera) => {
        renderedFrames.push({
          background: renderScene.background instanceof THREE.Color ? `#${renderScene.background.getHexString()}` : null,
          position: renderCamera.position.clone()
        });
      }),
      domElement: { toDataURL: vi.fn(() => "data:image/png;base64,report-frame") }
    };

    const png = renderReportCapture(gl, scene, camera);

    expect(png).toBe("data:image/png;base64,report-frame");
    expect(renderedFrames).toHaveLength(2);
    // The captured frame renders on the report page background, framed tight on
    // the visible mesh (the invisible box must not inflate the fit).
    expect(renderedFrames[0]!.background).toBe(REPORT_CAPTURE_BACKGROUND);
    expect(renderedFrames[0]!.position.distanceTo(new THREE.Vector3(5, 0, 0))).toBeLessThan(6);
    // The repaint after the capture restores the interactive viewer exactly.
    expect(renderedFrames[1]!.background).toBe("#070b10");
    expectVectorCloseTo(renderedFrames[1]!.position, [40, 40, 40]);
    expect(scene.background instanceof THREE.Color && `#${scene.background.getHexString()}`).toBe("#070b10");
    expectVectorCloseTo(camera.position, [40, 40, 40]);
    expect(camera.quaternion.angleTo(originalQuaternion)).toBeCloseTo(0);
  });

  test("capture hides tagged view-gizmo objects while retaining model annotations", () => {
    const scene = new THREE.Scene();
    const model = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    const annotation = new THREE.Mesh(new THREE.SphereGeometry(0.1));
    annotation.userData.openfeaAnnotation = true;
    const gizmo = new THREE.Group();
    gizmo.userData.openfeaCaptureExclude = true;
    gizmo.add(new THREE.Mesh(new THREE.BoxGeometry(100, 100, 100)));
    scene.add(model, annotation, gizmo);
    const camera = new THREE.PerspectiveCamera(42, 1.6);
    camera.position.set(4, 4, 4);
    camera.lookAt(0, 0, 0);
    const visibility: Array<{ annotation: boolean; gizmo: boolean }> = [];
    const gl = {
      render: vi.fn(() => visibility.push({ annotation: annotation.visible, gizmo: gizmo.visible })),
      domElement: { toDataURL: vi.fn(() => "data:image/png;base64,capture") }
    };

    expect(captureExcludedObjects(scene)).toEqual([gizmo]);
    renderReportCapture(gl, scene, camera);
    expect(visibility).toEqual([
      { annotation: true, gizmo: false },
      { annotation: true, gizmo: true }
    ]);
  });

  test("draws marks for white paper whatever theme is open, and gives them back their colours", () => {
    const scene = new THREE.Scene();
    const [arrow, body] = [SCENE_COLORS.dark.load, "#8f979f"].map((color) => new THREE.MeshBasicMaterial({ color }));
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), arrow), new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), body));
    const colors = () => [arrow!, body!].map(({ color }) => `#${color.getHexString()}`);
    const drawn: string[][] = [];
    const gl = { render: vi.fn(() => drawn.push(colors())), domElement: { toDataURL: vi.fn(() => "data:image/png;base64,paper") } };
    renderReportCapture(gl, scene, new THREE.PerspectiveCamera(42, 1.6));
    expect(drawn).toEqual([[SCENE_COLORS.light.load, "#8f979f"], [SCENE_COLORS.dark.load, "#8f979f"]]);
  });

  test("draws at one size, whatever the window and its pixels, and gives the canvas its own back", () => {
    const sizeOf = (width: number, height: number, pixelRatio: number) => {
      const buffer = [width, height, pixelRatio];
      const gl = {
        getSize: (size: THREE.Vector2) => size.set(width, height),
        getPixelRatio: () => pixelRatio,
        setDrawingBufferSize: (...next: number[]) => { buffer.splice(0, 3, ...next); }
      };
      const drawn = atCaptureSize(gl, () => [...buffer]);
      expect(buffer).toEqual([width, height, pixelRatio]);
      expect(() => atCaptureSize(gl, () => { throw new Error("lost"); })).toThrow("lost");
      expect(buffer).toEqual([width, height, pixelRatio]);
      return drawn;
    };
    expect(sizeOf(390, 180, 3)).toEqual(sizeOf(1440, 900, 1));
  });

  test("fits the part to the proportions of the picture, not of the window", () => {
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(4, 1, 1)));
    const camera = new THREE.PerspectiveCamera(42, 3);
    camera.position.set(0, 0, 10);
    const aspects: number[] = [];
    renderReportCapture({ render: () => { aspects.push(camera.aspect); }, domElement: Object.assign({ toDataURL: () => "" }, { width: 1200, height: 1000 }) }, scene, camera);
    expect(aspects).toEqual([1.2, 3]);
  });

  test("writes the labels larger on a large canvas, because the page makes every picture small", () => {
    const scaleOn = (clientHeight: number, pixelRatio: number) => {
      const context = { scale: vi.fn(), fillRect: () => {}, drawImage: () => {}, getImageData: (_x: number, _y: number, width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) };
      vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
      const canvas = { width: 300 * pixelRatio, height: clientHeight * pixelRatio, clientWidth: 300, toDataURL: () => "" };
      renderReportCapture({ render: () => {}, domElement: canvas }, new THREE.Scene(), new THREE.PerspectiveCamera(42, 1));
      vi.unstubAllGlobals();
      return context.scale.mock.lastCall![0] / pixelRatio;
    };
    expect(scaleOn(360, 1)).toBe(1);
    expect(scaleOn(720, 1)).toBe(2);
    expect(scaleOn(720, 2)).toBe(2);
  });

  test("orthographic report capture restores position, orientation, and frustum", () => {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#070b10");
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(4, 2, 1)));
    const camera = new THREE.OrthographicCamera(-12, 12, 8, -8, 0.1, 1000);
    camera.zoom = 1.7;
    camera.position.set(10, 12, 8);
    camera.up.set(0, 0, 1);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const originalPosition = camera.position.clone();
    const originalQuaternion = camera.quaternion.clone();
    const originalFrustum = [camera.left, camera.right, camera.top, camera.bottom, camera.zoom];
    const capturedFrusta: number[][] = [];
    const gl = {
      render: vi.fn((_scene: THREE.Scene, renderCamera: THREE.Camera) => {
        const ortho = renderCamera as THREE.OrthographicCamera;
        capturedFrusta.push([ortho.left, ortho.right, ortho.top, ortho.bottom, ortho.zoom]);
      }),
      domElement: { width: 800, height: 500, toDataURL: vi.fn(() => "data:image/png;base64,ortho") }
    };

    expect(renderReportCapture(gl, scene, camera)).toBe("data:image/png;base64,ortho");
    expect(capturedFrusta[0]).not.toEqual(originalFrustum);
    expect(capturedFrusta[1]).toEqual(originalFrustum);
    expectVectorCloseTo(camera.position, originalPosition.toArray());
    expect(camera.quaternion.angleTo(originalQuaternion)).toBeCloseTo(0);
  });

  test.each([["perspective", 2], ["orthographic", 2], ["perspective", 15], ["orthographic", 15]])("a %s picture from straight above has the same side up as the view, also when the part is %i beside the middle", (projection, beside) => {
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(4, 2, 1)));
    const camera = projection === "perspective" ? new THREE.PerspectiveCamera(42, 1.6, 0.1, 1000) : new THREE.OrthographicCamera(-12, 12, 8, -8, 0.1, 1000);
    const target = new THREE.Vector3(1, beside, 0);
    applyViewerCameraPose(camera, null, { position: new THREE.Vector3(1, beside, 30), target, up: new THREE.Vector3(-1, 0, 0) });
    const upInPictures: number[] = [];
    const gl = {
      render: (_scene: THREE.Scene, eye: THREE.Camera) => void upInPictures.push(new THREE.Vector3(0, 1, 0).applyQuaternion(eye.quaternion).x),
      domElement: { width: 800, height: 500, toDataURL: () => "" }
    };
    renderReportCapture(gl, scene, camera);
    expect(upInPictures).toHaveLength(2);
    for (const up of upInPictures) expect(up).toBeLessThan(-0.99);
    expect(camera.up.toArray()).toEqual([0, 0, 1]);
  });

  test("report captures crop to their content so the PDF frame is not filled with page background", () => {
    // 6x4 page-white frame with a 2x2 block of ink at (2,1).
    const width = 6;
    const height = 4;
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (const [x, y] of [[2, 1], [3, 1], [2, 2], [3, 2]] as Array<[number, number]>) {
      const offset = (y * width + x) * 4;
      data[offset] = 20;
      data[offset + 1] = 30;
      data[offset + 2] = 40;
    }

    expect(opaqueContentCropRect({ data, width, height }, { padding: 0 })).toEqual({ x: 2, y: 1, width: 2, height: 2 });
    // Padding widens the crop but never past the frame it came from.
    expect(opaqueContentCropRect({ data, width, height }, { padding: 5 })).toEqual({ x: 0, y: 0, width: 6, height: 4 });
    // Antialiased near-white ink still reads as page background.
    const faint = new Uint8ClampedArray(width * height * 4).fill(255);
    faint[0] = 250;
    expect(opaqueContentCropRect({ data: faint, width, height }, { padding: 0 })).toBeNull();
    expect(opaqueContentCropRect({ data: faint, width, height }, { padding: 0, threshold: 252 })).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    // An all-background capture keeps the uncropped frame rather than a zero-size image.
    expect(opaqueContentCropRect({ data: new Uint8ClampedArray(width * height * 4).fill(255), width, height })).toBeNull();
    expect(opaqueContentCropRect({ data: new Uint8ClampedArray(0), width: 0, height: 0 })).toBeNull();
  });

  test("frames the deformed shape, which only the shader knows", () => {
    const view = new ResultSurfaceView({ id: "surface", nodes: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], triangles: [[0, 1, 2]] });
    view.setDeformationScale(10);
    view.geometry.setDisplacement([[0, 0, 1], [0, 0, 1], [0, 0, 1]]);
    view.mesh.invalidateBounds();
    const bounds = reportCaptureBounds(new THREE.Scene().add(view.mesh));

    expectVectorCloseTo(bounds!.min, [0, 0, 10]);
    expectVectorCloseTo(bounds!.max, [1, 1, 10]);
    expect(reportCaptureBounds(new THREE.Scene())).toBeNull();
  });
});
