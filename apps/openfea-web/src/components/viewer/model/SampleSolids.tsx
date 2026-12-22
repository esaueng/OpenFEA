import type { DisplayModel } from "@openfea/schema";
import { Edges } from "@react-three/drei";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { BlockSampleId } from "../../../blockSampleGeometry";
import type { SampleModelKind } from "../../../modelSelection";
import type { ViewerLoadMarker } from "../../../workspaceViewTypes";
import { ASSIGNED_FACE_OPACITY, createFaceHighlightMesh } from "../picking/stepPicking";
import { highlightedSelectionFaceIds } from "../selection";
import type { ModelPickHandlers, ViewerFaceTint } from "../viewerTypes";
import { BEAM_PAYLOAD_LABEL, BEAM_PAYLOAD_OBJECT_ID, createBeamPayloadGeometry, createBlockGeometry, createBracketGeometry, sampleFaceGeometry } from "./sampleGeometry";
import { UploadedSolid } from "./UploadedSolids";

const RESULT_PAYLOAD_MATERIAL_COLOR = "#8f9aa5";

export function SampleSolid({
  kind,
  color,
  displayModel,
  pickHandlers,
  enableHoleWallPicking,
  activePayloadObjectId,
  selectedFaceId,
  additionalSelectedFaceIds,
  assignedFaceTints,
  onMeasureDisplayModelDimensions,
  onUploadedPreviewBounds
}: {
  kind: SampleModelKind;
  color: string;
  displayModel?: DisplayModel;
  pickHandlers?: ModelPickHandlers;
  enableHoleWallPicking?: boolean;
  activePayloadObjectId?: string;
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
        color={color}
        pickHandlers={pickHandlers}
        enableHoleWallPicking={enableHoleWallPicking}
        activePayloadObjectId={activePayloadObjectId}
        selectedFaceId={selectedFaceId}
        additionalSelectedFaceIds={additionalSelectedFaceIds}
        assignedFaceTints={assignedFaceTints}
        onMeasureDisplayModelDimensions={onMeasureDisplayModelDimensions}
        onUploadedPreviewBounds={onUploadedPreviewBounds}
      />
    );
  }
  return <SampleSolids kind={kind} color={color} pickHandlers={pickHandlers} selectedFaceId={selectedFaceId} additionalSelectedFaceIds={additionalSelectedFaceIds} assignedFaceTints={assignedFaceTints} />;
}

type SampleSolidsProps = Pick<Parameters<typeof SampleSolid>[0], "color" | "pickHandlers" | "selectedFaceId" | "additionalSelectedFaceIds" | "assignedFaceTints"> & { kind: "bracket" | BlockSampleId };

function SampleSolids({ kind, color, pickHandlers, selectedFaceId, additionalSelectedFaceIds, assignedFaceTints }: SampleSolidsProps) {
  const part = useMemo(() => (kind === "bracket" ? createBracketGeometry() : createBlockGeometry(kind)), [kind]);
  const payload = useMemo(() => (kind === "plate" ? createBeamPayloadGeometry() : null), [kind]);
  const highlights = useMemo(() => {
    const selected = highlightedSelectionFaceIds(selectedFaceId, additionalSelectedFaceIds);
    const highlight = (faceId: string, color?: string, opacity?: number) => [part, payload].flatMap((geometry) => {
      const face = geometry && sampleFaceGeometry(geometry, faceId);
      return face ? [createFaceHighlightMesh(face, color, opacity)] : [];
    });
    return [
      ...(assignedFaceTints ?? []).filter(({ faceId }) => !selected.includes(faceId)).flatMap(({ faceId, color }) => highlight(faceId, color, ASSIGNED_FACE_OPACITY)),
      ...selected.flatMap((faceId) => highlight(faceId))
    ];
  }, [additionalSelectedFaceIds, assignedFaceTints, part, payload, selectedFaceId]);
  useEffect(() => () => {
    for (const { geometry, material } of highlights) {
      geometry.dispose();
      (material as THREE.Material).dispose();
    }
  }, [highlights]);
  return (
    <group {...pickHandlers}>
      <mesh geometry={part}>
        <meshStandardMaterial color={color} metalness={0.22} roughness={0.52} />
        <Edges color="#aebdca" threshold={15} />
      </mesh>
      {payload && (
        <mesh geometry={payload} userData={{ openfeaObjectId: BEAM_PAYLOAD_OBJECT_ID, openfeaObjectLabel: BEAM_PAYLOAD_LABEL }}>
          <meshStandardMaterial color="#8f9aa5" metalness={0.12} roughness={0.58} />
          <Edges color="#d1d8df" threshold={15} />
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
      <meshStandardMaterial color={RESULT_PAYLOAD_MATERIAL_COLOR} metalness={0.12} roughness={0.58} />
      <Edges color="#596472" threshold={18} />
    </mesh>
  );
}
