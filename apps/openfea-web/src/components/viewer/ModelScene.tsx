import type { ThreeEvent } from "@react-three/fiber";
import { type ReactNode, type RefObject, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { PAYLOAD_FACE_ID } from "../../blockSampleGeometry";
import { COARSE_POINTER_QUERY, matchesMedia } from "../../hooks/useMediaQuery";
import { modelToViewerMatrix, viewerPointToModelSpace } from "../../modelOrientation";
import { faceForModelHit } from "../../modelSelection";
import type { SolverSurfaceMesh } from "../../projectFile";
import type { SnapResult } from "../../snapping/types";
import { SnapVisualization } from "../../snapping/Visualization";
import type { StepFaceRegistry } from "../../stepFaces";
import { isPointCutAwayBySection, SectionCulled, SectionPlaneContext } from "../sectionView";
import { LoadGlyph, loadMarkerAnchor } from "./annotations/loadGlyphs";
import { MarkButton } from "./annotations/marks";
import { PrintLayerOverlay } from "./annotations/printLayers";
import { SUPPORT_GLYPH_EMPHASIS, SupportGlyph } from "./annotations/supportGlyphs";
import { type FaceMark, FaceMarks, shapesOnPart } from "./FaceMarks";
import { modelKindForDisplayModel } from "./model/displayModelBounds";
import { BEAM_PAYLOAD_CENTER, BEAM_UNDER_PAYLOAD, sampleFaceIds } from "./model/sampleGeometry";
import { BeamPayload, SampleSolid } from "./model/SampleSolids";
import { HoleOpening } from "./picking/HoleOpening";
import { holeOpenings } from "./picking/holeOpenings";
import { facesOnLine } from "./picking/partSight";
import { payloadHighlightObjectId, payloadObjectFromEvent } from "./picking/payloadPicking";
import { eventOnPart } from "./picking/pickOnResult";
import { pointForPlacementSnap, snapResultFromEvent } from "./picking/snapToModel";
import type { ResultSurfaceMesh } from "./results/ResultSurfaceMesh";
import type { PartFaces, SolvedFaces } from "./results/solvedFaces";
import { SurfaceFollower } from "./results/surfaceMarks";
import { surfaceProbeAnchorFromEvent } from "./results/surfaceProbes";
import { eventThroughHoleOpening, hasLiveStepFaceRegistry, stepFaceHitFromEvent, uploadedFaceHitFromEvent } from "./picking/stepPicking";
import { isSectionCutHit } from "./section/sectionClipping";
import { isPickClick, pickIntentForModifiers, shouldCreateUploadedFacePlaceholder } from "./selection";
import { SolidShownContext, useSceneColors } from "./viewerContexts";
import type { CadViewerProps, ModelPickHandlers, ModelSelectionHit } from "./viewerTypes";

type ModelSceneProps = Pick<CadViewerProps,
  | "displayModel"
  | "activeStep"
  | "payloadObjectSelectionMode"
  | "holeWallPicking"
  | "selectedPayloadObject"
  | "highlightedBodyId"
  | "onSelectFace"
  | "onOpenEntry"
  | "onAddResultProbe"
  | "pulledLoadId"
  | "loadMarkers"
  | "supportMarkers"
  | "onMeasureDisplayModelDimensions"
  | "printLayerOrientation"
> & {
  /** The solver surface while it is on screen in place of the display solid. */
  result: {
    surface: RefObject<ResultSurfaceMesh | null>;
    surfaceMesh: SolverSurfaceMesh;
    /** What a click on it does, for the surface to call. */
    handlers: RefObject<ModelPickHandlers | null>;
    /** The faces found on it. */
    solved: SolvedFaces | null;
    /** The way into its coordinates. */
    displayToSurface: THREE.Matrix4;
  } | null;
  /** The element mesh is on screen in place of the display solid, which stays pickable. */
  bodyHidden: boolean;
  /** Null while the faces of the part are not known. */
  part: PartFaces | null;
  stepFaces: StepFaceRegistry | null;
  marks: readonly FaceMark[];
  /** Faces to show through the part. */
  through: readonly FaceMark[];
  pickedFaceIds: readonly string[];
  bounds: THREE.Box3 | null;
  markerScale: number;
  /** Shows where a click would snap to. */
  followsPointer: boolean;
  /** Then a click on the result picks the face too. */
  addingFaces: boolean;
  /** Then there is nothing to place, and where a click would snap to is not shown. */
  isEntryOpen?: boolean;
  onUploadedPreviewBounds: (bounds: THREE.Box3) => void;
  /** Where the card of the picked faces stands. */
  cardAt?: readonly [number, number, number];
  cardAnchor?: ReactNode;
};

/** Not every browser says of a click what made it. */
function isTouch(event: MouseEvent): boolean {
  return "pointerType" in event ? event.pointerType === "touch" : matchesMedia(COARSE_POINTER_QUERY);
}

const PAYLOAD_PICKED: FaceMark[] = [{ faceIds: [PAYLOAD_FACE_ID], kind: "picked" }];

/** The display solid with its boundary-condition glyphs, face picking and snapping. */
export function ModelScene({
  displayModel,
  activeStep,
  payloadObjectSelectionMode,
  holeWallPicking = false,
  selectedPayloadObject,
  highlightedBodyId,
  onSelectFace,
  onOpenEntry,
  onAddResultProbe,
  loadMarkers,
  supportMarkers,
  onMeasureDisplayModelDimensions,
  printLayerOrientation,
  result,
  bodyHidden,
  part,
  stepFaces,
  marks,
  through,
  pickedFaceIds,
  bounds,
  markerScale,
  followsPointer,
  addingFaces,
  isEntryOpen = false,
  onUploadedPreviewBounds,
  pulledLoadId,
  cardAt,
  cardAnchor
}: ModelSceneProps) {
  const [hoveredHit, setHoveredHit] = useState<ModelSelectionHit | null>(null);
  const [snapResult, setSnapResult] = useState<SnapResult | null>(null);
  const solid = useRef<THREE.Group>(null);
  const sectionPlane = useContext(SectionPlaneContext);
  const modelKind = modelKindForDisplayModel(displayModel);
  const solidShown = !result && !bodyHidden;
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

  const partShapes = useMemo(() => part && shapesOnPart(part), [part]);
  const openings = useMemo(() => (holeWallPicking && stepFaces ? holeOpenings(stepFaces) : []), [holeWallPicking, stepFaces]);

  function hitFromEvent(pickEvent: ThreeEvent<PointerEvent> | ThreeEvent<MouseEvent>, clicked: boolean): ModelSelectionHit | null {
    const findsObject = clicked || payloadObjectSelectionMode;
    if (isSectionCutHit(pickEvent)) {
      pickEvent.stopPropagation();
      return null;
    }
    const surface = result?.surface.current;
    const eventOnSolid = surface ? solid.current && eventOnPart(pickEvent, surface, solid.current) : pickEvent;
    if (!eventOnSolid) return null;
    // What the bent shape carries along is not where the snapping looks for it.
    const snaps = placementMode && (!surface || pickEvent.object === surface);
    const event = eventThroughHoleOpening(eventOnSolid, displayModel);
    if (modelKind === "uploaded") {
      // Real B-rep face picking for STEP imports (A-M3); ad-hoc point/normal
      // faces remain the fallback for other uploads or a cold registry.
      const stepHit = stepFaceHitFromEvent(event, displayModel, holeWallPicking, clicked);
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
      const snap = snaps ? snapResultFromEvent(event, displayModel, hit.face, activeStep) : null;
      return {
        ...hit,
        point: pointForPlacementSnap(hit.point, snap, event.nativeEvent.altKey),
        snapResult: snap,
        payloadObject: findsObject ? payloadObjectFromEvent(event, displayModel, modelKind, hit.face) : undefined
      };
    }
    const modelPoint = viewerPointToModelSpace(event.point, displayModel);
    const at = modelPoint.toArray();
    const face = faceForModelHit(modelKind, displayModel.faces, modelPoint, sampleFaceIds((event.object as THREE.Mesh).geometry)[event.faceIndex!]);
    if (!face) return null;
    const snap = snaps ? snapResultFromEvent(event, displayModel, face, activeStep) : null;
    return {
      face,
      at,
      point: pointForPlacementSnap(at, snap, event.nativeEvent.altKey),
      snapResult: snap,
      payloadObject: findsObject ? payloadObjectFromEvent(event, displayModel, modelKind, face) : undefined
    };
  }

  /** What a straight line through the click meets, from the front to the back. */
  function facesAlong({ ray }: ThreeEvent<MouseEvent>): Array<string | undefined> {
    const surface = result?.surface.current;
    if (surface) {
      const hits: THREE.Intersection[] = [];
      surface.raycast(new THREE.Raycaster(ray.origin, ray.direction), hits);
      return hits.sort((left, right) => left.distance - right.distance).map(({ faceIndex }) => (typeof faceIndex === "number" ? result.solved?.faceOf(faceIndex) : undefined));
    }
    const toView = modelToViewerMatrix(displayModel);
    const isSeen = (point: THREE.Vector3) => !isPointCutAwayBySection(sectionPlane, point.applyMatrix4(toView));
    return part ? facesOnLine(part, ray.clone().applyMatrix4(toView.clone().invert()), isSeen) : [];
  }

  function valueAt(event: ThreeEvent<MouseEvent>) {
    const surface = result?.surface.current;
    return surface && event.object === surface ? surfaceProbeAnchorFromEvent(event, result.surfaceMesh, surface.drawnGeometry()) : null;
  }

  function pick(event: ThreeEvent<MouseEvent>, asksForCard: boolean) {
    // R3F calls this for any object hit at both pointer-down and pointer-up regardless of
    // travel, so a drag that starts and ends on the same face would pick it.
    if (!isPickClick(event.delta)) return;
    const inResults = activeStep === "results" && result !== null && !addingFaces;
    const probe = (inResults && onAddResultProbe && valueAt(event)) || undefined;
    // A finger covers what it touches, so on a result it gets the card, which offers the reading.
    const menu = asksForCard || (inResults && isTouch(event.nativeEvent));
    const hit = inResults && !menu ? null : hitFromEvent(event, true);
    if (!hit) {
      if (!inResults || asksForCard || !probe) return;
      event.stopPropagation();
      onAddResultProbe?.(probe);
      return;
    }
    event.stopPropagation();
    const { face, point, payloadObject, at } = hit;
    const behind = [...new Set(facesAlong(event))].filter((faceId): faceId is string => faceId !== undefined && faceId !== face.id);
    onSelectFace(face, point, payloadObject, {
      intent: !menu ? pickIntentForModifiers(event.nativeEvent) : pickedFaceIds.includes(face.id) ? "keep" : "replace",
      // A side of a connection is chosen by the click itself.
      card: menu || activeStep !== "connections" ? { at, behind, probe } : null
    });
  }

  const pickHandlers: ModelPickHandlers = {
    ...(followsPointer ? {
      onPointerMove: (event) => {
        const hit = hitFromEvent(event, false);
        setHoveredHit(hit);
        setSnapResult(hit?.snapResult ?? null);
      },
      onPointerOut: () => {
        setHoveredHit(null);
        setSnapResult(null);
      }
    } : {}),
    onClick: (event) => pick(event, false),
    onContextMenu: (event) => pick(event, true)
  };
  const surfaceHandlers = result?.handlers;
  useLayoutEffect(() => {
    if (surfaceHandlers) surfaceHandlers.current = pickHandlers;
  });
  useEffect(() => {
    if (!placementMode) {
      setHoveredHit(null);
      setSnapResult(null);
    }
  }, [placementMode]);

  /** Moves what stands on the part with the result. */
  const carried = (key: string, at: readonly [number, number, number], content: ReactNode) => (
    result ? <SurfaceFollower key={key} surface={result.surface} displayToSurface={result.displayToSurface} at={at}>{content}</SurfaceFollower> : content
  );
  return (
    <>
      <SolidShownContext.Provider value={solidShown}>
        {/* Kept behind what stands for it, which is picked through it. */}
        <group ref={solid} visible={solidShown} userData={{ openfeaSectionClippable: !result }}>
          <SampleSolid
            kind={modelKind}
            displayModel={displayModel}
            pickHandlers={result ? undefined : pickHandlers}
            highlightedObjectId={payloadObjectId ?? highlightedBodyId ?? undefined}
            // The full text colour would hide the shape of a whole body.
            highlightColor={payloadObjectId ? colors.load : colors.muted}
            onMeasureDisplayModelDimensions={onMeasureDisplayModelDimensions}
            onUploadedPreviewBounds={onUploadedPreviewBounds}
          />
        </group>
      </SolidShownContext.Provider>
      <group userData={{ openfeaSectionClippable: true }}>
        <group {...pickHandlers}>
          {openings.map((disk, index) => carried(`${disk.faceId}-${index}`, disk.center, <HoleOpening key={`${disk.faceId}-${index}`} disk={disk} />))}
          {result && modelKind === "plate" && (payloadObjectSelectionMode || loadMarkers.some((marker) => marker.type === "gravity" && marker.payloadObject)) && carried("payload", BEAM_PAYLOAD_CENTER, (
            <>
              <BeamPayload />
              {partShapes && pickedFaceIds.includes(PAYLOAD_FACE_ID) && <FaceMarks marks={PAYLOAD_PICKED} shapeOf={partShapes} />}
            </>
          ))}
        </group>
        {partShapes && !result && <FaceMarks marks={marks} shapeOf={partShapes} />}
        {partShapes && !result && <FaceMarks marks={through} shapeOf={partShapes} />}
      </group>
      {printLayerOrientation && !result && (
        <PrintLayerOverlay
          bounds={bounds}
          orientation={printLayerOrientation}
          displayModel={displayModel}
        />
      )}
      {cardAt && carried("card", cardAt, cardAnchor)}
      {placementMode && !isEntryOpen && snapResult && carried("snap", snapResult.rawSnapPoint, <SnapVisualization result={snapResult} mode={activeStep === "supports" ? "supports" : "loads"} />)}
      {loads.map(({ marker, face }) => {
        const anchor = loadMarkerAnchor(marker, face);
        return carried(marker.id, anchor, (
          <SectionCulled key={marker.id} anchor={anchor}>
            <MarkButton onOpen={() => onOpenEntry("load", marker.id)}><LoadGlyph marker={marker} face={face} scale={markerScale} hasHandle={marker.id === pulledLoadId} /></MarkButton>
          </SectionCulled>
        ));
      })}
      {/* On a result the rim of the held faces is marked instead, see HeldRim. */}
      {!result && supportMarkers.map((marker) => {
        const face = displayModel.faces.find((item) => item.id === marker.faceId);
        return face ? (
          <SectionCulled key={marker.id} anchor={face.center}>
            <MarkButton onOpen={() => onOpenEntry("support", marker.id)}><SupportGlyph kind={modelKind} marker={marker} face={face} scale={markerScale * SUPPORT_GLYPH_EMPHASIS} /></MarkButton>
          </SectionCulled>
        ) : null;
      })}
    </>
  );
}
