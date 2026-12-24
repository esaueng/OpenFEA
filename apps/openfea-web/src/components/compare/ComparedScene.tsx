import { OrbitControls, useBounds } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { type RefObject, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { surfaceDeformation } from "../../resultDeformation";
import { solverSurfaceResultFields } from "../../solverSurfaceFields";
import type { ComparedPicture } from "../../state/comparePictures";
import { otherSide, type ComparedSideId } from "../../state/comparison";
import type { Store } from "../../state/store";
import type { SolverSurfaceMesh } from "../../projectFile";
import { type LabelView, ViewLabelTracker } from "../viewer/annotations/ViewLabels";
import { ShiftPanControls } from "../viewer/camera/CameraControllers";
import { applyViewerCameraPose, resizeProjectionCamera, type ViewerOrbitControls } from "../viewer/camera/cameraPoses";
import type { PictureSet } from "../viewer/capture/reportCapture";
import { NotJudgedLabels, placesNotJudged } from "../viewer/results/notJudged";
import type { ResultSurfaceMesh } from "../viewer/results/ResultSurfaceMesh";
import { SolverSurfaceResult } from "../viewer/results/SolverSurfaceResult";
import { ResultPeakCallout } from "../viewer/results/surfaceProbes";
import { SceneThemeContext, StressComponentContext } from "../viewer/viewerContexts";
import type { CadViewerProps } from "../viewer/viewerTypes";
import { placesOf, type ComparedView } from "./comparedView";
import { loadModule } from "../../lib/loadModule";

interface ComparedSceneProps {
  compared: ComparedView;
  /** The picture that the viewer draws as its own result. */
  own: RefObject<THREE.Group | null>;
  /** Where the right picture is copied to, while it stands beside the left one. */
  copy: HTMLCanvasElement | null;
  labels: Store<LabelView>;
  pictures: RefObject<PictureSet | null>;
  controlsRef: RefObject<ViewerOrbitControls | null>;
  footprintOf: (surfaceMesh: SolverSurfaceMesh) => { scale: number; position: [number, number, number] };
  view: Pick<CadViewerProps, "deformationScaleMode" | "stressExaggeration" | "showDeformed" | "showElementEdges">;
  isNarrow: boolean;
  isCompact: boolean;
  hasViewCube: boolean;
  isTurning: boolean;
  reducedMotion: boolean;
  onInteractionChange: (interacting: boolean) => void;
}

/**
 * Both results stand in the one scene at the same place, and one of them is there at a time. The canvas of
 * the scene shows the one, and a frame of the other is copied beside it: a second WebGL context would hold
 * every surface twice.
 */
export function ComparedScene({ compared, own, copy, labels, pictures, controlsRef, footprintOf, view, isNarrow, isCompact, hasViewCube, isTurning, reducedMotion, onInteractionChange }: ComparedSceneProps) {
  const { gl, scene, camera, invalidate } = useThree();
  const { shown, own: ownSide } = compared;
  const { inScene, isSplit } = placesOf(compared, isNarrow);
  const other = useRef<THREE.Group>(null);
  const beside = useRef<ViewerOrbitControls>(null);
  const theme = useContext(SceneThemeContext);
  const isCopied = isSplit && inScene === "left" && shown.right.picture !== null;

  const show = useCallback((side: ComparedSideId) => {
    if (own.current) own.current.visible = side === ownSide;
    if (other.current) other.current.visible = side !== ownSide;
  }, [own, ownSide]);
  const within = useCallback(<Result,>(side: ComparedSideId, work: () => Result): Result => {
    // The one from before a change can still be called after it, so it puts back what it found.
    const groups = [own.current, other.current].flatMap((group) => (group ? [{ group, visible: group.visible }] : []));
    show(side);
    try {
      return work();
    } finally {
      for (const { group, visible } of groups) group.visible = visible;
    }
  }, [own, show]);
  const withinRight = useCallback(<Result,>(work: () => Result) => within("right", work), [within]);

  useLayoutEffect(() => {
    show(inScene);
    invalidate();
  }, [inScene, invalidate, show, shown, copy, theme]);
  useLayoutEffect(() => {
    const group = own.current;
    return () => { if (group) group.visible = true; };
  }, [own]);

  useLayoutEffect(() => {
    pictures.current = {
      photograph: (take) => (["left", "right"] as const).map((side) => (shown[side].picture ? within(side, take) : null)),
      compose: async (taken) => (await loadModule(() => import("./comparedPng"))).comparedPng(shown, taken)
    };
    return () => { pictures.current = null; };
  }, [pictures, shown, within]);

  useFrame(() => {
    // Both turn about the same point, whichever of the two was dragged.
    if (beside.current && controlsRef.current) beside.current.target = controlsRef.current.target;
  }, -2);

  // Before the view cube, which draws the scene under itself. With a priority the scene is not drawn by itself.
  useFrame(() => {
    if (copy && isCopied) {
      withinRight(() => gl.render(scene, camera));
      const { width, height } = gl.domElement;
      if (copy.width !== width || copy.height !== height) Object.assign(copy, { width, height });
      copy.getContext("2d")!.drawImage(gl.domElement, 0, 0);
    }
    if (!hasViewCube) gl.render(scene, camera);
  }, 0.5);

  useCameraOfHalves(controlsRef);
  const otherPicture = shown[otherSide(ownSide)].picture;
  return (
    <>
      {otherPicture ? <OtherPicture key={otherPicture.data.surfaceMesh!.id} picture={otherPicture} mode={shown.mode} group={other} footprintOf={footprintOf} view={view} isSmall={isCompact && !isNarrow} /> : null}
      {copy && isCopied ? (
        <>
          <OrbitControls ref={beside} domElement={copy} enableDamping={!reducedMotion} dampingFactor={0.08} zoomToCursor onChange={() => invalidate()} onStart={() => onInteractionChange(true)} onEnd={() => onInteractionChange(false)} />
          <ShiftPanControls controlsRef={beside} pane={copy} onInteractionChange={onInteractionChange} />
          <ViewLabelTracker store={labels} compact={isCompact} playing={false} interacting={isTurning} reducedMotion={reducedMotion} controlsRef={beside} box={NO_BOX} hasViewCube={false} pane={copy} within={withinRight} />
        </>
      ) : null}
    </>
  );
}

const NO_BOX: RefObject<HTMLDivElement | null> = { current: null };

function OtherPicture({ picture, mode, group, footprintOf, view, isSmall }: Pick<ComparedSceneProps, "footprintOf" | "view"> & { picture: ComparedPicture; mode: ComparedView["shown"]["mode"]; group: RefObject<THREE.Group | null>; isSmall: boolean }) {
  const { fields, mark, notJudgedWithin, data } = picture;
  const surfaceMesh = data.surfaceMesh!;
  const stressComponent = useContext(StressComponentContext);
  const surface = useRef<ResultSurfaceMesh>(null);
  const drawn = useMemo(() => solverSurfaceResultFields(surfaceMesh, fields, mode, stressComponent), [fields, mode, stressComponent, surfaceMesh]);
  const footprint = useMemo(() => footprintOf(surfaceMesh), [footprintOf, surfaceMesh]);
  const { deformationScaleMode, stressExaggeration, showDeformed, showElementEdges = false } = view;
  const deformation = useMemo(() => surfaceDeformation({
    surfaceMesh,
    displacementField: drawn?.displacementField,
    displacementPeakMagnitude: drawn?.displacementPeakMagnitude ?? 0,
    emphasis: stressExaggeration,
    showDeformed,
    mode: deformationScaleMode
  }), [deformationScaleMode, drawn, showDeformed, stressExaggeration, surfaceMesh]);
  if (!drawn) return null;
  return (
    <group ref={group} visible={false}>
      <group scale={footprint.scale} position={footprint.position}>
        <SolverSurfaceResult surfaceMesh={surfaceMesh} scalarField={drawn.scalarField} displacementField={drawn.displacementField} resultMode={mode} deformation={deformation} showElementEdges={showElementEdges} sectionCapSupplied={false} surface={surface} notJudgedWithin={notJudgedWithin} />
        {isSmall ? null : <NotJudgedLabels places={placesNotJudged(notJudgedWithin, surfaceMesh)} surface={surface} surfaceMesh={surfaceMesh} />}
      </group>
      {mark ? <ResultPeakCallout id={mark.label} label={mark.label} location={mark.location} surfaceMesh={surfaceMesh} overLimit={false} footprint={footprint} displacementField={drawn.displacementField} vectorScale={deformation.vectorScale} /> : null}
    </group>
  );
}

/** How much farther away the camera goes with each step until all of the part is in a narrower view. */
const STEP_BACK = 1.04;

/** A part that was in sight as a whole stays so in half of the view. Afterwards the camera is where it was. */
function useCameraOfHalves(controlsRef: RefObject<ViewerOrbitControls | null>): void {
  const bounds = useBounds();
  const { camera, size, invalidate } = useThree();
  const latest = useRef({ camera, invalidate });
  useLayoutEffect(() => { latest.current = { camera, invalidate }; });
  const width = useRef(size.width / size.height);

  useLayoutEffect(() => {
    const before = latest.current.camera;
    if (!controlsRef.current) return undefined;
    const pose = { position: before.position.clone(), up: before.up.clone(), target: controlsRef.current.target.clone() };
    const zoom = before instanceof THREE.OrthographicCamera ? before.zoom : null;
    return () => {
      const { camera: now, invalidate: draw } = latest.current;
      applyViewerCameraPose(now, controlsRef.current, pose);
      if (zoom !== null && now instanceof THREE.OrthographicCamera) {
        now.zoom = zoom;
        now.updateProjectionMatrix();
      }
      draw();
    };
  }, [controlsRef]);

  useEffect(() => {
    const aspect = size.width / size.height;
    const { box } = bounds.refresh().getSize();
    const wasWhole = isWhole(camera, box, width.current);
    width.current = aspect;
    resizeProjectionCamera(camera, aspect);
    const controls = controlsRef.current;
    if (!wasWhole || !controls) return;
    for (let step = 0; step < 60 && !isWhole(camera, box, aspect); step += 1) {
      if (camera instanceof THREE.OrthographicCamera) camera.zoom /= STEP_BACK;
      else camera.position.sub(controls.target).multiplyScalar(STEP_BACK).add(controls.target);
      camera.updateMatrixWorld();
    }
    applyViewerCameraPose(camera, controls, { position: camera.position.clone(), up: camera.up.clone(), target: controls.target.clone() });
    invalidate();
  }, [bounds, camera, controlsRef, invalidate, size]);
}

/** Whether all corners of the box are in a view of this shape. */
function isWhole(camera: THREE.Camera, { min, max }: THREE.Box3, aspect: number): boolean {
  resizeProjectionCamera(camera, aspect);
  camera.updateMatrixWorld();
  return [min.x, max.x].every((x) => [min.y, max.y].every((y) => [min.z, max.z].every((z) => {
    const corner = new THREE.Vector3(x, y, z).project(camera);
    return Math.abs(corner.x) <= 1 && Math.abs(corner.y) <= 1;
  })));
}
