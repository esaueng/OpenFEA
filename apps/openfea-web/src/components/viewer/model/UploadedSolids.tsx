import type { DisplayModel } from "@openfea/schema";
import { Edges } from "@react-three/drei";
import { Html } from "../Html";
import { type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { SUPPORTED_GEOMETRY_FORMAT_LABEL } from "../../../geometryFormats";
import { highlightPayloadObjectMeshes } from "../../../payloadObjectHighlight";
import { stepPreviewFromBase64 } from "../../../stepPreview";
import { StepReaderStopped } from "../../../workers/stepDisplayWorkerClient";
import { warmStepFaceRegistry } from "../picking/stepPicking";
import { PART_COLOR, PART_EDGE_COLOR } from "../sceneColors";
import { SolidShownContext } from "../viewerContexts";
import type { ModelPickHandlers } from "../viewerTypes";
import { base64ToArrayBuffer, disposeObjectTree, uploadedStlGeometryFromBase64, volumeM3FromThreeGeometry } from "./threeGeometry";

export function UploadedSolid({
  displayModel,
  pickHandlers,
  highlightedObjectId,
  highlightColor,
  onMeasureDisplayModelDimensions,
  onUploadedPreviewBounds
}: {
  displayModel?: DisplayModel;
  pickHandlers?: ModelPickHandlers;
  highlightedObjectId?: string;
  highlightColor: string;
  onMeasureDisplayModelDimensions?: (dimensions: NonNullable<DisplayModel["dimensions"]>) => void;
  onUploadedPreviewBounds?: (bounds: THREE.Box3) => void;
}) {
  if (displayModel?.nativeCad) {
    return (
      <UploadedNativeCadModel
        displayModel={displayModel}
        pickHandlers={pickHandlers}
        highlightedObjectId={highlightedObjectId}
        highlightColor={highlightColor}
        onMeasureDisplayModelDimensions={onMeasureDisplayModelDimensions}
        onUploadedPreviewBounds={onUploadedPreviewBounds}
      />
    );
  }
  if (!displayModel?.visualMesh) return <UnsupportedUploadedModelNotice filename={displayModel?.name ?? "Uploaded model"} />;
  if (displayModel.visualMesh.format === "obj") return <UploadedObjModel displayModel={displayModel} pickHandlers={pickHandlers} highlightedObjectId={highlightedObjectId} highlightColor={highlightColor} />;
  return <UploadedStlModel displayModel={displayModel} pickHandlers={pickHandlers} highlightedObjectId={highlightedObjectId} highlightColor={highlightColor} />;
}

function UploadedNativeCadModel({
  displayModel,
  pickHandlers,
  highlightedObjectId,
  highlightColor,
  onMeasureDisplayModelDimensions,
  onUploadedPreviewBounds
}: {
  displayModel: DisplayModel;
  pickHandlers?: ModelPickHandlers;
  highlightedObjectId?: string;
  highlightColor: string;
  onMeasureDisplayModelDimensions?: (dimensions: NonNullable<DisplayModel["dimensions"]>) => void;
  onUploadedPreviewBounds?: (bounds: THREE.Box3) => void;
}) {
  const filename = displayModel.nativeCad?.filename ?? displayModel.name;
  const [preview, setPreview] = useState<{ status: "loading" | "ready" | "error"; object?: THREE.Group; reason?: string; isOfFile?: boolean }>({ status: "loading" });

  // Picking reads the faces at once, so they have to be there before the first click.
  useEffect(() => void warmStepFaceRegistry(displayModel.nativeCad?.contentBase64), [displayModel.nativeCad?.contentBase64]);

  useEffect(() => {
    let cancelled = false;
    setPreview({ status: "loading" });
    stepPreviewFromBase64(displayModel.nativeCad?.contentBase64 ?? "", PART_COLOR)
      .then((nextPreview) => {
        if (cancelled) return;
        setPreview({ status: "ready", object: nextPreview.object });
        onMeasureDisplayModelDimensions?.(nextPreview.dimensions);
        onUploadedPreviewBounds?.(nextPreview.normalizedBounds);
      })
      .catch((error: unknown) => {
        if (!cancelled) setPreview({ status: "error", reason: error instanceof Error ? error.message : undefined, isOfFile: !(error instanceof StepReaderStopped) });
      });
    return () => {
      cancelled = true;
    };
  }, [displayModel.nativeCad?.contentBase64, onMeasureDisplayModelDimensions, onUploadedPreviewBounds]);

  useEffect(() => {
    if (preview.object) highlightPayloadObjectMeshes(preview.object, highlightedObjectId, highlightColor);
  }, [highlightedObjectId, highlightColor, preview.object]);

  const previewObject = preview.object;
  useEffect(() => {
    if (!previewObject) return undefined;
    return () => disposeObjectTree(previewObject);
  }, [previewObject]);

  if (preview.status === "loading") {
    return (
      <ModelNotice>
        <strong>Reading the part</strong>
        <span>{filename}</span>
      </ModelNotice>
    );
  }

  if (preview.status === "error" || !preview.object) {
    return <UnsupportedUploadedModelNotice filename={filename} reason={preview.reason} isOfFile={preview.isOfFile} />;
  }

  return <primitive object={preview.object} {...pickHandlers} />;
}

function UploadedStlModel({ displayModel, pickHandlers, highlightedObjectId, highlightColor }: { displayModel: DisplayModel; pickHandlers?: ModelPickHandlers; highlightedObjectId?: string; highlightColor: string }) {
  const meshRef = useRef<THREE.Mesh | null>(null);
  const geometry = useMemo(() => {
    const nextGeometry = uploadedStlGeometryFromBase64(displayModel.visualMesh?.contentBase64 ?? "");
    if (!nextGeometry) return null;
    nextGeometry.userData.openfeaObjectLabel = displayModel.name.replace(" uploaded model", "");
    nextGeometry.userData.openfeaObjectId = "uploaded-stl-object";
    return nextGeometry;
  }, [displayModel.visualMesh?.contentBase64]);

  useEffect(() => {
    if (meshRef.current) highlightPayloadObjectMeshes(meshRef.current, highlightedObjectId, highlightColor);
  }, [highlightedObjectId, highlightColor]);

  useEffect(() => {
    if (!geometry) return undefined;
    return () => geometry.dispose();
  }, [geometry]);

  if (!geometry) return <UnsupportedUploadedModelNotice filename={displayModel.name} />;

  return (
    <mesh ref={meshRef} geometry={geometry} userData={geometry.userData} {...pickHandlers}>
      <meshStandardMaterial color={PART_COLOR} metalness={0.18} roughness={0.54} />
      <Edges color={PART_EDGE_COLOR} threshold={15} />
    </mesh>
  );
}

function UploadedObjModel({ displayModel, pickHandlers, highlightedObjectId, highlightColor }: { displayModel: DisplayModel; pickHandlers?: ModelPickHandlers; highlightedObjectId?: string; highlightColor: string }) {
  const object = useMemo(() => {
    let parsed: THREE.Group;
    try {
      const text = new TextDecoder().decode(base64ToArrayBuffer(displayModel.visualMesh?.contentBase64 ?? ""));
      parsed = new OBJLoader().parse(text);
    } catch {
      return null;
    }
    let positionCount = 0;
    parsed.traverse((child) => {
      if (child instanceof THREE.Mesh) positionCount += child.geometry.getAttribute("position")?.count ?? 0;
    });
    if (positionCount > 1_000_000) {
      disposeObjectTree(parsed);
      return null;
    }
    const box = new THREE.Box3().setFromObject(parsed);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDimension = Math.max(size.x, size.y, size.z, 0.001);
    const scale = 2.4 / maxDimension;
    parsed.scale.setScalar(scale);
    parsed.position.copy(center.multiplyScalar(-scale));
    parsed.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.userData.openfeaObjectId = child.name || child.uuid;
        child.userData.openfeaObjectLabel = child.name || displayModel.name.replace(" uploaded model", "");
        const volumeM3 = volumeM3FromThreeGeometry(child.geometry);
        if (volumeM3) {
          child.userData.openfeaVolumeM3 = volumeM3;
          child.userData.openfeaVolumeSource = "mesh";
          child.userData.openfeaVolumeStatus = "available";
        }
        child.material = new THREE.MeshStandardMaterial({ color: PART_COLOR, metalness: 0.18, roughness: 0.54 });
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    return parsed;
  }, [displayModel.visualMesh?.contentBase64]);

  useEffect(() => {
    if (object) highlightPayloadObjectMeshes(object, highlightedObjectId, highlightColor);
  }, [highlightedObjectId, object, highlightColor]);

  useEffect(() => {
    if (!object) return undefined;
    return () => disposeObjectTree(object);
  }, [object]);

  if (!object) return <UnsupportedUploadedModelNotice filename={displayModel.name} />;

  return <primitive object={object} {...pickHandlers} />;
}

/** `isOfFile`: another file could help. */
function UnsupportedUploadedModelNotice({ filename, reason, isOfFile = true }: { filename: string; reason?: string; isOfFile?: boolean }) {
  return (
    <group>
      <mesh visible={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial transparent opacity={0} />
      </mesh>
      <ModelNotice>
        <strong>The part cannot be shown</strong>
        <span>{filename.replace(" uploaded model", "")}</span>
        {reason ? <small>{reason}</small> : null}
        {isOfFile ? <small>Replace it with a file of the kind {SUPPORTED_GEOMETRY_FORMAT_LABEL}.</small> : null}
      </ModelNotice>
    </group>
  );
}

/** Says why there is no part to see. A result stands for a part that is not drawn. */
function ModelNotice({ children }: { children: ReactNode }) {
  if (!useContext(SolidShownContext)) return null;
  return <Html center position={[0, 0.35, 0]} className="model-notice">{children}</Html>;
}
