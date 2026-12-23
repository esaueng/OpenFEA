import type { DisplayModel } from "@openfea/schema";
import { Edges } from "@react-three/drei";
import { useContext, useEffect, useMemo } from "react";
import * as THREE from "three";
import type { BlockSampleId } from "../../../blockSampleGeometry";
import type { SampleModelKind } from "../../../modelSelection";
import type { ViewerLoadMarker } from "../../../workspaceViewTypes";
import { createFaceHighlightMesh } from "../picking/stepPicking";
import { PART_COLOR, PART_EDGE_COLOR } from "../sceneColors";
import { highlightedSelectionFaceIds } from "../selection";
import { SceneThemeContext } from "../viewerContexts";
import type { ModelPickHandlers, ViewerFaceTint } from "../viewerTypes";
import { BEAM_PAYLOAD_LABEL, BEAM_PAYLOAD_OBJECT_ID, createBeamPayloadGeometry, createBlockGeometry, createBracketGeometry, sampleFaceGeometry } from "./sampleGeometry";
import { disposeObjectTree } from "./threeGeometry";
import { UploadedSolid } from "./UploadedSolids";

export function SampleSolid({
  kind,
  displayModel,
  pickHandlers,
  enableHoleWallPicking,
  highlightedObjectId,
  highlightColor,
  selectedFaceId,
  additionalSelectedFaceIds,
  assignedFaceTints,
  onMeasureDisplayModelDimensions,
  onUploadedPreviewBounds
}: {
  kind: SampleModelKind;
  displayModel?: DisplayModel;
  pickHandlers?: ModelPickHandlers;
  enableHoleWallPicking?: boolean;
  highlightedObjectId?: string;
  highlightColor: string;
  selectedFaceId?: string | null;
  additionalSelectedFaceIds?: readonly string[];
  assignedFaceTints?: ViewerFaceTint[];
  onMeasureDisplayModelDimensions?: (dimensions: NonNullable<DisplayModel["dimensions"]>) => void;
  onUploadedPreviewBounds?: (bounds: THREE.Box3) => void;
}) {
  if (kind === "blank") return null;
  if (kind === "uploaded") {
    return (
      <UploadedSolid
        displayModel={displayModel}
        pickHandlers={pickHandlers}
        enableHoleWallPicking={enableHoleWallPicking}
        highlightedObjectId={highlightedObjectId}
        highlightColor={highlightColor}
        selectedFaceId={selectedFaceId}
        additionalSelectedFaceIds={additionalSelectedFaceIds}
        assignedFaceTints={assignedFaceTints}
        onMeasureDisplayModelDimensions={onMeasureDisplayModelDimensions}
        onUploadedPreviewBounds={onUploadedPreviewBounds}
      />
    );
  }
  return <SampleSolids kind={kind} pickHandlers={pickHandlers} selectedFaceId={selectedFaceId} additionalSelectedFaceIds={additionalSelectedFaceIds} assignedFaceTints={assignedFaceTints} />;
}

type SampleSolidsProps = Pick<Parameters<typeof SampleSolid>[0], "pickHandlers" | "selectedFaceId" | "additionalSelectedFaceIds" | "assignedFaceTints"> & { kind: "bracket" | BlockSampleId };

function SampleSolids({ kind, pickHandlers, selectedFaceId, additionalSelectedFaceIds, assignedFaceTints }: SampleSolidsProps) {
  const part = useMemo(() => (kind === "bracket" ? createBracketGeometry() : createBlockGeometry(kind)), [kind]);
  const payload = useMemo(() => (kind === "plate" ? createBeamPayloadGeometry() : null), [kind]);
  const themeMode = useContext(SceneThemeContext);
  const highlights = useMemo(() => {
    const selected = highlightedSelectionFaceIds(selectedFaceId, additionalSelectedFaceIds);
    const marks = [
      ...(assignedFaceTints ?? []).filter(({ faceId }) => !selected.includes(faceId)),
      ...selected.map((faceId) => ({ faceId, kind: "picked" as const }))
    ];
    return marks.flatMap(({ faceId, kind: mark }) => [part, payload].flatMap((geometry) => {
      const face = geometry && sampleFaceGeometry(geometry, faceId);
      return face ? [createFaceHighlightMesh(face, mark, themeMode)] : [];
    }));
  }, [additionalSelectedFaceIds, assignedFaceTints, part, payload, selectedFaceId, themeMode]);
  useEffect(() => () => highlights.forEach(disposeObjectTree), [highlights]);
  return (
    <group {...pickHandlers}>
      <mesh geometry={part}>
        <meshStandardMaterial color={PART_COLOR} metalness={0.22} roughness={0.52} />
        <Edges color={PART_EDGE_COLOR} threshold={15} />
      </mesh>
      {payload && (
        <mesh geometry={payload} userData={{ openfeaObjectId: BEAM_PAYLOAD_OBJECT_ID, openfeaObjectLabel: BEAM_PAYLOAD_LABEL }}>
          <meshStandardMaterial color={PART_COLOR} metalness={0.12} roughness={0.58} />
          <Edges color={PART_EDGE_COLOR} threshold={15} />
        </mesh>
      )}
      {highlights.map((highlight) => <primitive key={highlight.uuid} object={highlight} />)}
    </group>
  );
}

export function SolverSurfacePayloadMass({ kind, loadMarkers }: { kind: SampleModelKind; loadMarkers: ViewerLoadMarker[] }) {
  const payloadGeometry = useMemo(() => kind === "plate" ? createBeamPayloadGeometry() : null, [kind]);
  const hasPayloadMass = loadMarkers.some((marker) => marker.type === "gravity" && marker.payloadObject);
  if (!payloadGeometry || !hasPayloadMass) return null;
  return (
    <mesh geometry={payloadGeometry} userData={{ openfeaObjectId: BEAM_PAYLOAD_OBJECT_ID, openfeaObjectLabel: BEAM_PAYLOAD_LABEL }}>
      <meshStandardMaterial color={PART_COLOR} metalness={0.12} roughness={0.58} />
      <Edges color="#5a6168" threshold={18} />
    </mesh>
  );
}
