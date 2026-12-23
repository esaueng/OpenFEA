import type { ResultField } from "@openfea/schema";
import { type ThreeEvent, useThree } from "@react-three/fiber";
import { type RefObject, useContext, useEffect, useLayoutEffect, useMemo } from "react";
import type { SolverSurfaceMesh } from "../../../projectFile";
import type { SurfaceDeformation } from "../../../resultDeformation";
import type { PackedPreparedPlaybackCache } from "../../../resultPlaybackCache";
import type { LeftOutWithin } from "../../../state/answer";
import type { ResultMode, ResultPlaybackFrameController } from "../../../workspaceViewTypes";
import { resultColorScaleForField } from "../legend/legendMath";
import { type FaceMark, FaceMarks, shapesOnResult } from "../FaceMarks";
import { ResultColorScaleContext, StressComponentContext, useSceneColors } from "../viewerContexts";
import type { ModelPickHandlers } from "../viewerTypes";
import { applyResultColorScale, HATCH_SPACING } from "./resultMaterials";
import type { ResultSurfaceMesh } from "./ResultSurfaceMesh";
import { packedSurfaceScalarSlot, ResultSurfaceView } from "./resultSurfaceView";
import type { SolvedFaces } from "./solvedFaces";

const ignoreRaycast = () => null;
const NO_MARKS: readonly FaceMark[] = [];
const NOTHING_LEFT_OUT: LeftOutWithin = {};

/**
 * Contours on the solver surface mesh. Paused and playing draw through the same buffers and
 * shaders; they differ only in where a frame's values come from.
 */
export function SolverSurfaceResult({
  surfaceMesh,
  scalarField,
  displacementField,
  resultMode,
  deformation,
  showElementEdges,
  sectionCapSupplied,
  playbackController,
  playbackCache,
  surface,
  handlers,
  followsPointer = false,
  solved = null,
  marks = NO_MARKS,
  through = NO_MARKS,
  notJudgedWithin = NOTHING_LEFT_OUT
}: {
  surfaceMesh: SolverSurfaceMesh;
  scalarField: ResultField;
  displacementField?: ResultField;
  resultMode: ResultMode;
  deformation: SurfaceDeformation;
  showElementEdges: boolean;
  /** The cut face is drawn from volume data, so the plain stencil cap must not cover it. */
  sectionCapSupplied: boolean;
  playbackController?: ResultPlaybackFrameController;
  playbackCache?: PackedPreparedPlaybackCache | null;
  /** Hands out the drawn surface, for the marks that follow it. */
  surface?: RefObject<ResultSurfaceMesh | null>;
  handlers?: RefObject<ModelPickHandlers | null>;
  /** The handlers want each move over the surface, too. */
  followsPointer?: boolean;
  solved?: SolvedFaces | null;
  marks?: readonly FaceMark[];
  /** Faces to show through the part. */
  through?: readonly FaceMark[];
  notJudgedWithin?: LeftOutWithin;
}) {
  const invalidate = useThree((state) => state.invalidate);
  const pixelRatio = useThree((state) => state.viewport.dpr);
  const stressComponent = useContext(StressComponentContext);
  const contextColorScale = useContext(ResultColorScaleContext);
  const colorScale = useMemo(
    () => contextColorScale ?? resultColorScaleForField(scalarField, resultMode),
    [contextColorScale, resultMode, scalarField]
  );
  const view = useMemo(() => new ResultSurfaceView(surfaceMesh), [surfaceMesh]);
  useEffect(() => () => view.dispose(), [view]);

  // Derived stress measures and contours recovered from element values have no packed nodal
  // values; those follow the selected frame's field instead of the playback clock.
  const packedController = playbackController && playbackCache
    && packedSurfaceScalarSlot(playbackCache, 0, resultMode, stressComponent, surfaceMesh)
    ? playbackController
    : null;
  const { vectorScale } = deformation;
  const deformed = vectorScale > 0;

  useLayoutEffect(() => {
    view.setDeformationScale(vectorScale);
    invalidate();
  }, [invalidate, vectorScale, view]);

  useLayoutEffect(() => {
    applyResultColorScale(view.uniforms, colorScale);
    invalidate();
  }, [colorScale, invalidate, view]);

  useLayoutEffect(() => {
    view.hatchWithin(notJudgedWithin);
    view.uniforms.hatchSpacing.value = HATCH_SPACING * pixelRatio;
    invalidate();
  }, [invalidate, notJudgedWithin, pixelRatio, view]);

  useLayoutEffect(() => {
    if (packedController) return;
    view.showFields(scalarField, displacementField);
    invalidate();
    // `deformed`: the displacement is only loaded while it is drawn.
  }, [deformed, displacementField, invalidate, packedController, scalarField, view]);

  useLayoutEffect(() => {
    if (!packedController) return undefined;
    const showFrame = (snapshot: ReturnType<ResultPlaybackFrameController["getSnapshot"]>) => {
      if (snapshot && view.showPackedFrame(snapshot.cache, snapshot.framePosition, resultMode, stressComponent)) invalidate();
    };
    showFrame(packedController.getSnapshot());
    return packedController.subscribe(showFrame);
  }, [deformed, invalidate, packedController, resultMode, stressComponent, view]);

  const shapes = useMemo(() => solved && shapesOnResult(view.mesh, solved), [solved, view]);
  const { text: undeformedColor } = useSceneColors();
  return (
    <group userData={{ openfeaSectionClippable: true }}>
      {deformed && (
        <lineSegments geometry={view.geometry.featureEdges} renderOrder={8} raycast={ignoreRaycast}>
          <lineBasicMaterial color={undeformedColor} transparent opacity={0.72} depthTest={false} depthWrite={false} toneMapped={false} />
        </lineSegments>
      )}
      <primitive
        ref={surface}
        object={view.mesh}
        userData={{ openfeaSectionCapSupplied: sectionCapSupplied }}
        onClick={(event: ThreeEvent<MouseEvent>) => handlers?.current?.onClick?.(event)}
        onContextMenu={(event: ThreeEvent<MouseEvent>) => handlers?.current?.onContextMenu?.(event)}
        {...(followsPointer ? {
          onPointerMove: (event: ThreeEvent<PointerEvent>) => handlers?.current?.onPointerMove?.(event),
          onPointerOut: () => handlers?.current?.onPointerOut?.()
        } : {})}
      />
      {shapes && <FaceMarks marks={marks} shapeOf={shapes} />}
      {shapes && <FaceMarks marks={through} shapeOf={shapes} />}
      <lineSegments geometry={view.geometry.featureEdges} material={view.featureEdgeMaterial} frustumCulled={false} raycast={ignoreRaycast} />
      {showElementEdges && (
        <lineSegments geometry={view.geometry.elementEdges} material={view.elementEdgeMaterial} frustumCulled={false} raycast={ignoreRaycast} />
      )}
    </group>
  );
}
