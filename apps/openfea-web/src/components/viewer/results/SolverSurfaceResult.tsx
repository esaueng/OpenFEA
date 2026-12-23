import type { ResultField } from "@openfea/schema";
import { useThree } from "@react-three/fiber";
import { type RefObject, useContext, useEffect, useLayoutEffect, useMemo } from "react";
import type { SolverSurfaceMesh } from "../../../projectFile";
import type { SurfaceDeformation } from "../../../resultDeformation";
import type { PackedPreparedPlaybackCache } from "../../../resultPlaybackCache";
import type { ResultProbeAnchor } from "../../../resultSelection";
import type { ResultMode, ResultPlaybackFrameController } from "../../../workspaceViewTypes";
import { resultColorScaleForField } from "../legend/legendMath";
import { ResultColorScaleContext, StressComponentContext, useSceneColors } from "../viewerContexts";
import { applyResultColorScale } from "./resultMaterials";
import type { ResultSurfaceMesh } from "./ResultSurfaceMesh";
import { packedSurfaceScalarSlot, ResultSurfaceView } from "./resultSurfaceView";
import { surfaceProbeAnchorFromEvent } from "./surfaceProbes";

const ignoreRaycast = () => null;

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
  resultPlaybackPlaying,
  playbackController,
  playbackCache,
  onAddResultProbe,
  surface
}: {
  surfaceMesh: SolverSurfaceMesh;
  scalarField: ResultField;
  displacementField?: ResultField;
  resultMode: ResultMode;
  deformation: SurfaceDeformation;
  showElementEdges: boolean;
  /** The cut face is drawn from volume data, so the plain stencil cap must not cover it. */
  sectionCapSupplied: boolean;
  resultPlaybackPlaying: boolean;
  playbackController?: ResultPlaybackFrameController;
  playbackCache?: PackedPreparedPlaybackCache | null;
  onAddResultProbe?: (anchor: ResultProbeAnchor) => void;
  /** Hands out the drawn surface, for the marks that follow it. */
  surface?: RefObject<ResultSurfaceMesh | null>;
}) {
  const invalidate = useThree((state) => state.invalidate);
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
        onClick={(event: Parameters<typeof surfaceProbeAnchorFromEvent>[0]) => {
          if (!onAddResultProbe || resultPlaybackPlaying) return;
          const anchor = surfaceProbeAnchorFromEvent(event, surfaceMesh, view.mesh.drawnGeometry());
          if (!anchor) return;
          event.stopPropagation();
          onAddResultProbe(anchor);
        }}
      />
      <lineSegments geometry={view.geometry.featureEdges} material={view.featureEdgeMaterial} frustumCulled={false} raycast={ignoreRaycast} />
      {showElementEdges && (
        <lineSegments geometry={view.geometry.elementEdges} material={view.elementEdgeMaterial} frustumCulled={false} raycast={ignoreRaycast} />
      )}
    </group>
  );
}
