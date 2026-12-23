import type { DisplayModel } from "@openfea/schema";
import { Edges } from "@react-three/drei";
import { useMemo } from "react";
import type * as THREE from "three";
import type { BlockSampleId } from "../../../blockSampleGeometry";
import type { SampleModelKind } from "../../../modelSelection";
import { ignoreRays } from "../annotations/marks";
import { PART_COLOR, PART_EDGE_COLOR } from "../sceneColors";
import type { ModelPickHandlers } from "../viewerTypes";
import { BEAM_PAYLOAD_LABEL, BEAM_PAYLOAD_OBJECT_ID, createBeamPayloadGeometry, createBlockGeometry, createBracketGeometry } from "./sampleGeometry";
import { UploadedSolid } from "./UploadedSolids";

export function SampleSolid({
  kind,
  displayModel,
  pickHandlers,
  highlightedObjectId,
  highlightColor,
  onMeasureDisplayModelDimensions,
  onUploadedPreviewBounds
}: {
  kind: SampleModelKind;
  displayModel?: DisplayModel;
  pickHandlers?: ModelPickHandlers;
  highlightedObjectId?: string;
  highlightColor: string;
  onMeasureDisplayModelDimensions?: (dimensions: NonNullable<DisplayModel["dimensions"]>) => void;
  onUploadedPreviewBounds?: (bounds: THREE.Box3) => void;
}) {
  if (kind === "blank") return null;
  if (kind === "uploaded") {
    return (
      <UploadedSolid
        displayModel={displayModel}
        pickHandlers={pickHandlers}
        highlightedObjectId={highlightedObjectId}
        highlightColor={highlightColor}
        onMeasureDisplayModelDimensions={onMeasureDisplayModelDimensions}
        onUploadedPreviewBounds={onUploadedPreviewBounds}
      />
    );
  }
  return <SampleSolids kind={kind} pickHandlers={pickHandlers} />;
}

function SampleSolids({ kind, pickHandlers }: { kind: "bracket" | BlockSampleId; pickHandlers?: ModelPickHandlers }) {
  const part = useMemo(() => (kind === "bracket" ? createBracketGeometry() : createBlockGeometry(kind)), [kind]);
  return (
    <group {...pickHandlers}>
      <mesh geometry={part}>
        <meshStandardMaterial color={PART_COLOR} metalness={0.22} roughness={0.52} />
        <Edges color={PART_EDGE_COLOR} threshold={15} />
      </mesh>
      {kind === "plate" && <BeamPayload />}
    </group>
  );
}

/** The block on the end of the beam sample. */
export function BeamPayload() {
  const geometry = useMemo(createBeamPayloadGeometry, []);
  return (
    <mesh geometry={geometry} userData={{ openfeaObjectId: BEAM_PAYLOAD_OBJECT_ID, openfeaObjectLabel: BEAM_PAYLOAD_LABEL }}>
      <meshStandardMaterial color={PART_COLOR} metalness={0.12} roughness={0.58} />
      <Edges color={PART_EDGE_COLOR} threshold={15} raycast={ignoreRays} />
    </mesh>
  );
}
