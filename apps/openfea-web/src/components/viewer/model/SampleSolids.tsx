import type { DisplayModel } from "@openfea/schema";
import { Edges } from "@react-three/drei";
import { useMemo } from "react";
import * as THREE from "three";
import { COLUMN_DISPLAY_SIZE } from "../../../blockSampleGeometry";
import type { SampleModelKind } from "../../../modelSelection";
import type { ViewerLoadMarker } from "../../../workspaceViewTypes";
import type { ModelPickHandlers, ViewerFaceTint } from "../viewerTypes";
import { BEAM_PAYLOAD_LABEL, BEAM_PAYLOAD_OBJECT_ID, CANTILEVER_CENTER_Y, CANTILEVER_SIZE, createBeamGeometry, createBeamPayloadGeometry, createBracketGeometry } from "./sampleGeometry";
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
  if (kind === "plate") return <BeamSolid color={color} pickHandlers={pickHandlers} />;
  if (kind === "cantilever") return <BlockSolid size={CANTILEVER_SIZE} centerY={CANTILEVER_CENTER_Y} color={color} pickHandlers={pickHandlers} />;
  if (kind === "column") return <BlockSolid size={COLUMN_DISPLAY_SIZE} centerY={COLUMN_DISPLAY_SIZE[1] / 2} color={color} pickHandlers={pickHandlers} />;
  return <BracketSolid color={color} pickHandlers={pickHandlers} />;
}

function BracketSolid({ color, pickHandlers }: { color: string; pickHandlers?: ModelPickHandlers }) {
  const geometry = useMemo(() => createBracketGeometry(), []);
  return (
    <mesh {...pickHandlers}>
      <primitive attach="geometry" object={geometry} />
      <meshStandardMaterial color={color} metalness={0.22} roughness={0.52} />
      <Edges color="#aebdca" threshold={15} />
    </mesh>
  );
}

function BeamSolid({ color, pickHandlers }: { color: string; pickHandlers?: ModelPickHandlers }) {
  const beamGeometry = useMemo(() => createBeamGeometry(), []);
  const payloadGeometry = useMemo(() => createBeamPayloadGeometry(), []);
  return (
    <group {...pickHandlers}>
      <mesh geometry={beamGeometry}>
        <meshStandardMaterial color={color} metalness={0.22} roughness={0.5} />
        <Edges color="#c8d3df" threshold={15} />
      </mesh>
      <mesh geometry={payloadGeometry} userData={{ openfeaObjectId: BEAM_PAYLOAD_OBJECT_ID, openfeaObjectLabel: BEAM_PAYLOAD_LABEL }}>
        <meshStandardMaterial color="#8f9aa5" metalness={0.12} roughness={0.58} />
        <Edges color="#d1d8df" threshold={15} />
      </mesh>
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

function BlockSolid({ size, centerY, color, pickHandlers }: { size: readonly [number, number, number]; centerY: number; color: string; pickHandlers?: ModelPickHandlers }) {
  return (
    <mesh position={[0, centerY, 0]} {...pickHandlers}>
      <boxGeometry args={[...size]} />
      <meshStandardMaterial color={color} metalness={0.2} roughness={0.5} />
      <Edges color="#c8d3df" threshold={15} />
    </mesh>
  );
}
