import type { ThreeEvent } from "@react-three/fiber";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import type * as THREE from "three";
import { PAYLOAD_FACE_ID } from "../../blockSampleGeometry";
import { viewerPointToModelSpace } from "../../modelOrientation";
import { faceForModelHit } from "../../modelSelection";
import type { SnapResult } from "../../snapping/types";
import { isSnapOverlayObject, SnapVisualization } from "../../snapping/Visualization";
import { takesPickedFaces } from "../../state/steps";
import { SectionCulled } from "../sectionView";
import { LoadGlyph, loadMarkerAnchor, PickedLoadLocationMarker } from "./annotations/loadGlyphs";
import { PrintLayerOverlay } from "./annotations/printLayers";
import { SUPPORT_GLYPH_EMPHASIS, SupportGlyph } from "./annotations/supportGlyphs";
import { modelKindForDisplayModel } from "./model/displayModelBounds";
import { BEAM_UNDER_PAYLOAD } from "./model/sampleGeometry";
import { SampleSolid } from "./model/SampleSolids";
import { SolidBodyVisibility } from "./model/SolidBodyVisibility";
import { payloadHighlightObjectId, payloadObjectFromEvent } from "./picking/payloadPicking";
import { pointForPlacementSnap, snapResultFromEvent } from "./picking/snapToModel";
import type { ResultSurfaceMesh } from "./results/ResultSurfaceMesh";
import type { SolvedFaces } from "./results/solvedFaces";
import { SurfaceFollower } from "./results/surfaceMarks";
import { eventThroughHoleOpening, hasLiveStepFaceRegistry, stepFaceHitFromEvent, uploadedFaceHitFromEvent } from "./picking/stepPicking";
import { isSectionCutHit } from "./section/sectionClipping";
import { isPickClick, type PickIntent, pickIntentForModifiers, shouldCreateUploadedFacePlaceholder } from "./selection";
import { useSceneColors } from "./viewerContexts";
import type { CadViewerProps, ModelPickHandlers, ModelSelectionHit } from "./viewerTypes";

type ModelSceneProps = Pick<CadViewerProps,
  | "displayModel"
  | "activeStep"
  | "selectedFaceId"
  | "additionalSelectedFaceIds"
  | "assignedFaceTints"
  | "payloadObjectSelectionMode"
  | "holeWallPicking"
  | "selectedPayloadObject"
  | "highlightedBodyId"
  | "onSelectFace"
  | "viewMode"
  | "loadMarkers"
  | "supportMarkers"
  | "onMeasureDisplayModelDimensions"
  | "printLayerOrientation"
> & {
  /** The solver surface while it is on screen in place of the display solid, the faces found on it, and the way into its coordinates. */
  result: { surface: RefObject<ResultSurfaceMesh | null>; solved: SolvedFaces | null; displayToSurface: THREE.Matrix4 } | null;
  /** The element mesh is on screen in place of the display solid, which stays pickable. */
  bodyHidden: boolean;
  bounds: THREE.Box3 | null;
  markerScale: number;
  onUploadedPreviewBounds: (bounds: THREE.Box3) => void;
};

/** The display solid with its boundary-condition glyphs, face picking and snapping. */
export function ModelScene({
  displayModel,
  activeStep,
  selectedFaceId,
  additionalSelectedFaceIds,
  assignedFaceTints,
  payloadObjectSelectionMode,
  holeWallPicking = false,
  selectedPayloadObject,
  highlightedBodyId,
  onSelectFace,
  viewMode,
  loadMarkers,
  supportMarkers,
  onMeasureDisplayModelDimensions,
  printLayerOrientation,
  result,
  bodyHidden,
  bounds,
  markerScale,
  onUploadedPreviewBounds
}: ModelSceneProps) {
  const [hoveredHit, setHoveredHit] = useState<ModelSelectionHit | null>(null);
  const [selectedHit, setSelectedHit] = useState<ModelSelectionHit | null>(null);
  const [snapResult, setSnapResult] = useState<SnapResult | null>(null);
  const bodyRef = useRef<THREE.Group>(null);
  const modelKind = modelKindForDisplayModel(displayModel);
  const isResultView = viewMode === "results";
  const canPickFaces = !isResultView && takesPickedFaces(activeStep, displayModel);
  // Only a support or load has a place on its face to snap to.
  const placementMode = activeStep === "loads" || activeStep === "supports";
  const { solved = null, displayToSurface } = result ?? {};
  const loads = useMemo(() => loadMarkers.flatMap((marker) => {
    const face = displayModel.faces.find((item) => item.id === marker.faceId);
    if (!face) return [];
    // The payload block of the beam sample is not on the solved surface: its load stands on the beam below.
    if (displayToSurface && modelKind === "plate" && face.id === PAYLOAD_FACE_ID) return [{ marker, face: { ...face, center: BEAM_UNDER_PAYLOAD } }];
    // The place of a load on a hole or pin comes from its axis, and a remote force or a mass has one of its own.
    if (!solved || face.surfaceAxis || marker.type === "remote_force" || marker.type === "gravity") return [{ marker, face }];
    const place = solved.freePoint(face.id, marker.point ?? face.center, 0.1 * markerScale);
    return [marker.point ? { marker: { ...marker, point: place }, face } : { marker, face: { ...face, center: place } }];
  }), [displayModel.faces, displayToSurface, loadMarkers, markerScale, modelKind, solved]);
  const colors = useSceneColors();
  const payloadObjectId = payloadHighlightObjectId(payloadObjectSelectionMode, selectedPayloadObject ?? hoveredHit?.payloadObject ?? null);

  useEffect(() => {
    if (!selectedFaceId) {
      setSelectedHit(null);
      return;
    }
    if (selectedHit?.face.id === selectedFaceId) return;
    const face = displayModel.faces.find((candidate) => candidate.id === selectedFaceId);
    setSelectedHit(face ? { face, point: face.center } : null);
  }, [displayModel.faces, selectedFaceId, selectedHit?.face.id]);

  function hitFromEvent(pickEvent: ThreeEvent<PointerEvent> | ThreeEvent<MouseEvent>, allowExactFallback: boolean): ModelSelectionHit | null {
    if (!canPickFaces || isSectionCutHit(pickEvent)) return null;
    const event = eventThroughHoleOpening(pickEvent, displayModel);
    if (modelKind === "uploaded") {
      // Real B-rep face picking for STEP imports (A-M3); ad-hoc point/normal
      // faces remain the fallback for other uploads or a cold registry.
      const stepHit = stepFaceHitFromEvent(event, displayModel, holeWallPicking, allowExactFallback);
      const liveStepRegistry = hasLiveStepFaceRegistry(displayModel);
      // Once the STEP registry is live, never manufacture another
      // "face-upload-picked-*" placeholder. If triangle attribution misses,
      // stepFaceHitFromEvent uses the picked point to resolve a real B-rep
      // face; if that also fails, ignore the hit instead of persisting a
      // selection that can never mesh.
      const hit = stepHit ?? (shouldCreateUploadedFacePlaceholder(displayModel.nativeCad?.format, liveStepRegistry)
        ? uploadedFaceHitFromEvent(event, displayModel)
        : null);
      if (!hit) return null;
      const snap = placementMode ? snapResultFromEvent(event, displayModel, hit.face, activeStep) : null;
      return {
        ...hit,
        point: pointForPlacementSnap(hit.point, snap, event.nativeEvent.altKey),
        snapResult: snap,
        payloadObject: payloadObjectSelectionMode ? payloadObjectFromEvent(event, displayModel, modelKind, hit.face) : undefined
      };
    }
    const modelPoint = viewerPointToModelSpace(event.point, displayModel);
    const face = faceForModelHit(modelKind, displayModel.faces, modelPoint);
    if (!face) return null;
    const snap = placementMode ? snapResultFromEvent(event, displayModel, face, activeStep) : null;
    return {
      face,
      point: pointForPlacementSnap(modelPoint.toArray() as [number, number, number], snap, event.nativeEvent.altKey),
      snapResult: snap,
      payloadObject: payloadObjectSelectionMode ? payloadObjectFromEvent(event, displayModel, modelKind, face) : undefined
    };
  }

  // A plain pick moves the primary selection (and its snapped point); a
  // Ctrl/Cmd toggle only adds or removes a face, so the primary hit stays.
  function commitPick(hit: ModelSelectionHit, intent: PickIntent) {
    if (intent === "replace") setSelectedHit(hit);
    onSelectFace(hit.face, hit.point, hit.payloadObject, { intent });
  }

  const pickHandlers: ModelPickHandlers = {
    onPointerMove: (event) => {
      if (isSectionCutHit(event)) event.stopPropagation();
      const hit = hitFromEvent(event, false);
      setHoveredHit(hit);
      setSnapResult(hit?.snapResult ?? null);
    },
    onPointerOut: () => {
      setHoveredHit(null);
      setSnapResult(null);
    },
    onClick: (event) => {
      // R3F dispatches onClick to any object hit at both pointer-down and
      // pointer-up regardless of travel, so an orbit drag that starts and ends
      // on the same face would place a support. Treat travel as a drag.
      if (!isPickClick(event.delta)) return;
      if (isSectionCutHit(event)) event.stopPropagation();
      const hit = hitFromEvent(event, true);
      if (!hit) return;
      event.stopPropagation();
      commitPick(hit, pickIntentForModifiers(event.nativeEvent));
    }
  };
  const overlayFallbackPickHandlers: ModelPickHandlers = {
    onPointerMove: (event) => {
      if (!isSnapOverlayObject(event.object)) return;
      event.stopPropagation();
    },
    onClick: (event) => {
      if (!isSnapOverlayObject(event.object)) return;
      if (!isPickClick(event.delta)) return;
      const hit = hoveredHit ?? selectedHit;
      if (!hit) return;
      event.stopPropagation();
      commitPick(hit, pickIntentForModifiers(event.nativeEvent));
    }
  };
  return (
    <group {...(isResultView ? {} : overlayFallbackPickHandlers)}>
      {!result && (
        <group ref={bodyRef} userData={{ openfeaSectionClippable: true }}>
          <SolidBodyVisibility root={bodyRef} hidden={bodyHidden} />
          <SampleSolid
            kind={modelKind}
            displayModel={displayModel}
            pickHandlers={canPickFaces ? pickHandlers : undefined}
            enableHoleWallPicking={holeWallPicking}
            highlightedObjectId={payloadObjectId ?? highlightedBodyId ?? undefined}
            // The full text colour would hide the shape of a whole body.
            highlightColor={payloadObjectId ? colors.load : colors.muted}
            selectedFaceId={selectedFaceId}
            additionalSelectedFaceIds={additionalSelectedFaceIds}
            assignedFaceTints={assignedFaceTints}
            onMeasureDisplayModelDimensions={onMeasureDisplayModelDimensions}
            onUploadedPreviewBounds={onUploadedPreviewBounds}
          />
        </group>
      )}
      {printLayerOrientation && !isResultView && (
        <PrintLayerOverlay
          bounds={bounds}
          orientation={printLayerOrientation}
          displayModel={displayModel}
        />
      )}
      {placementMode && !isResultView && <SnapVisualization result={snapResult} mode={activeStep === "supports" ? "supports" : "loads"} />}
      {loads.map(({ marker, face }) => {
        const anchor = loadMarkerAnchor(marker, face);
        const glyph = marker.preview
          ? <PickedLoadLocationMarker marker={marker} face={face} scale={markerScale} />
          : <LoadGlyph marker={marker} face={face} scale={markerScale} />;
        const culled = <SectionCulled key={marker.id} anchor={anchor}>{glyph}</SectionCulled>;
        return result ? <SurfaceFollower key={marker.id} surface={result.surface} displayToSurface={result.displayToSurface} at={anchor}>{culled}</SurfaceFollower> : culled;
      })}
      {/* On a result the rim of the held faces is marked instead, see HeldRim. */}
      {!result && supportMarkers.map((marker) => {
        const face = displayModel.faces.find((item) => item.id === marker.faceId);
        return face ? <SectionCulled key={marker.id} anchor={face.center}><SupportGlyph kind={modelKind} marker={marker} face={face} scale={markerScale * SUPPORT_GLYPH_EMPHASIS} /></SectionCulled> : null;
      })}
    </group>
  );
}
