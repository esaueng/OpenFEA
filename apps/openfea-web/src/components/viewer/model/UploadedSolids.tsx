import type { DisplayModel } from "@openfea/schema";
import { Edges } from "@react-three/drei";
import { Html } from "../Html";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { SUPPORTED_GEOMETRY_FORMAT_LABEL } from "../../../geometryFormats";
import { highlightPayloadObjectMeshes } from "../../../payloadObjectHighlight";
import { stepPreviewFromBase64 } from "../../../stepPreview";
import { ASSIGNED_FACE_OPACITY, createStepFaceHighlightMesh, stepFacesApi, warmStepFaceRegistry } from "../picking/stepPicking";
import { highlightedSelectionFaceIds } from "../selection";
import type { ModelPickHandlers, ViewerFaceTint } from "../viewerTypes";
import { base64ToArrayBuffer, disposeObjectTree, uploadedStlGeometryFromBase64, volumeM3FromThreeGeometry } from "./threeGeometry";

export function UploadedSolid({
  displayModel,
  color,
  pickHandlers,
  enableHoleWallPicking,
  activePayloadObjectId,
  selectedFaceId,
  additionalSelectedFaceIds,
  assignedFaceTints,
  onMeasureDisplayModelDimensions,
  onUploadedPreviewBounds
}: {
  displayModel?: DisplayModel;
  color: string;
  pickHandlers?: ModelPickHandlers;
  enableHoleWallPicking?: boolean;
  activePayloadObjectId?: string;
  selectedFaceId?: string | null;
  additionalSelectedFaceIds?: readonly string[];
  assignedFaceTints?: ViewerFaceTint[];
  onMeasureDisplayModelDimensions?: (dimensions: NonNullable<DisplayModel["dimensions"]>) => void;
  onUploadedPreviewBounds?: (bounds: THREE.Box3) => void;
}) {
  if (displayModel?.nativeCad) {
    return (
      <UploadedNativeCadModel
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
  if (!displayModel?.visualMesh) return <UnsupportedUploadedModelNotice filename={displayModel?.name ?? "Uploaded model"} />;
  if (displayModel.visualMesh.format === "obj") return <UploadedObjModel displayModel={displayModel} pickHandlers={pickHandlers} activePayloadObjectId={activePayloadObjectId} />;
  return <UploadedStlModel displayModel={displayModel} color={color} pickHandlers={pickHandlers} activePayloadObjectId={activePayloadObjectId} />;
}

function UploadedNativeCadModel({
  displayModel,
  color,
  pickHandlers,
  enableHoleWallPicking,
  activePayloadObjectId,
  selectedFaceId,
  additionalSelectedFaceIds,
  assignedFaceTints,
  onMeasureDisplayModelDimensions,
  onUploadedPreviewBounds
}: {
  displayModel: DisplayModel;
  color: string;
  pickHandlers?: ModelPickHandlers;
  enableHoleWallPicking?: boolean;
  activePayloadObjectId?: string;
  selectedFaceId?: string | null;
  additionalSelectedFaceIds?: readonly string[];
  assignedFaceTints?: ViewerFaceTint[];
  onMeasureDisplayModelDimensions?: (dimensions: NonNullable<DisplayModel["dimensions"]>) => void;
  onUploadedPreviewBounds?: (bounds: THREE.Box3) => void;
}) {
  const filename = displayModel.nativeCad?.filename ?? displayModel.name;
  const [preview, setPreview] = useState<{ status: "loading" | "ready" | "error"; object?: THREE.Group; message?: string }>({ status: "loading" });
  const [stepRegistryVersion, setStepRegistryVersion] = useState(0);

  // Warm the B-rep face registry (A-M3) so raycast picking and the selected
  // face highlight have synchronous access; bump a version so the highlight
  // effect re-runs once the registry resolves.
  const nativeCadContentBase64 = displayModel.nativeCad?.contentBase64;
  const holeWallPickDisks = useMemo(() => {
    if (!enableHoleWallPicking || !nativeCadContentBase64 || !stepFacesApi) return [];
    const registry = stepFacesApi.peekStepFaceRegistryForBase64(nativeCadContentBase64);
    return registry ? stepFacesApi.stepHoleWallPickDisks(registry) : [];
  }, [enableHoleWallPicking, nativeCadContentBase64, stepRegistryVersion]);
  useEffect(() => {
    let cancelled = false;
    const warm = warmStepFaceRegistry(nativeCadContentBase64);
    void warm?.then(() => {
      if (!cancelled) setStepRegistryVersion((version) => version + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [nativeCadContentBase64]);

  // Faces that carry a support or load stay tinted in the marker colour, so
  // an assignment is visible on the model itself and not only as a callout
  // label; before, only the transient selection was highlighted (2026-09 review F2).
  // Every face in the working selection (the primary pick plus Ctrl/Cmd-click
  // and checklist additions) is highlighted; its assignment tint steps aside.
  const selectedFaceIds = useMemo(
    () => highlightedSelectionFaceIds(selectedFaceId, additionalSelectedFaceIds),
    [additionalSelectedFaceIds, selectedFaceId]
  );
  const selectedFaceIdsKey = selectedFaceIds.join("\n");
  useEffect(() => {
    const api = stepFacesApi;
    const target = preview.object;
    if (!api || !nativeCadContentBase64 || !target || !assignedFaceTints?.length) return undefined;
    const registry = api.peekStepFaceRegistryForBase64(nativeCadContentBase64);
    if (!registry) return undefined;
    const selected = new Set(selectedFaceIdsKey ? selectedFaceIdsKey.split("\n") : []);
    const attached: Array<{ parent: THREE.Mesh; highlight: THREE.Mesh }> = [];
    for (const tint of assignedFaceTints) {
      if (!api.isStepFaceId(tint.faceId) || selected.has(tint.faceId)) continue;
      const record = api.stepFaceRecordForId(registry, tint.faceId);
      if (!record) continue;
      const parent = target.children[record.meshIndex];
      if (!(parent instanceof THREE.Mesh)) continue;
      const highlight = createStepFaceHighlightMesh(registry, record, tint.color, ASSIGNED_FACE_OPACITY);
      parent.add(highlight);
      attached.push({ parent, highlight });
    }
    return () => {
      for (const { parent, highlight } of attached) {
        parent.remove(highlight);
        highlight.geometry.dispose();
        (highlight.material as THREE.Material).dispose();
      }
    };
  }, [assignedFaceTints, nativeCadContentBase64, preview.object, selectedFaceIdsKey, stepRegistryVersion]);

  useEffect(() => {
    const api = stepFacesApi;
    const target = preview.object;
    if (!api || !nativeCadContentBase64 || !target || !selectedFaceIdsKey) return undefined;
    const registry = api.peekStepFaceRegistryForBase64(nativeCadContentBase64);
    if (!registry) return undefined;
    const attached: Array<{ parent: THREE.Mesh; highlight: THREE.Mesh }> = [];
    for (const faceId of selectedFaceIdsKey.split("\n")) {
      if (!api.isStepFaceId(faceId)) continue;
      const record = api.stepFaceRecordForId(registry, faceId);
      if (!record) continue;
      const parent = target.children[record.meshIndex];
      if (!(parent instanceof THREE.Mesh)) continue;
      const highlight = createStepFaceHighlightMesh(registry, record);
      parent.add(highlight);
      attached.push({ parent, highlight });
    }
    return () => {
      for (const { parent, highlight } of attached) {
        parent.remove(highlight);
        highlight.geometry.dispose();
        (highlight.material as THREE.Material).dispose();
      }
    };
  }, [nativeCadContentBase64, preview.object, selectedFaceIdsKey, stepRegistryVersion]);

  useEffect(() => {
    let cancelled = false;
    setPreview({ status: "loading" });
    stepPreviewFromBase64(displayModel.nativeCad?.contentBase64 ?? "", color)
      .then((nextPreview) => {
        if (cancelled) return;
        setPreview({ status: "ready", object: nextPreview.object });
        onMeasureDisplayModelDimensions?.(nextPreview.dimensions);
        onUploadedPreviewBounds?.(nextPreview.normalizedBounds);
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "STEP preview could not be generated.";
        if (!cancelled) setPreview({ status: "error", message });
      });
    return () => {
      cancelled = true;
    };
  }, [color, displayModel.nativeCad?.contentBase64, onMeasureDisplayModelDimensions, onUploadedPreviewBounds]);

  useEffect(() => {
    if (preview.object) highlightPayloadObjectMeshes(preview.object, activePayloadObjectId, { baseColor: color, highlightColor: "#34d399" });
  }, [activePayloadObjectId, color, preview.object]);

  const previewObject = preview.object;
  useEffect(() => {
    if (!previewObject) return undefined;
    return () => disposeObjectTree(previewObject);
  }, [previewObject]);

  if (preview.status === "loading") {
    return (
      <Html center position={[0, 0.35, 0]} className="model-notice">
        <strong>Loading STEP preview</strong>
        <span>{filename}</span>
      </Html>
    );
  }

  if (preview.status === "error" || !preview.object) {
    return <UnsupportedUploadedModelNotice filename={`${filename} ${preview.message ?? ""}`.trim()} />;
  }

  return (
    <group {...pickHandlers}>
      <primitive object={preview.object} />
      {holeWallPickDisks.map((disk, index) => (
        <StepHoleWallPickTarget key={`${disk.faceId}-${index}`} disk={disk} />
      ))}
    </group>
  );
}

function StepHoleWallPickTarget({ disk }: { disk: import("../../../stepFaces").StepHoleWallPickDisk }) {
  const [nx, ny, nz] = disk.normal;
  const quaternion = useMemo(
    () => new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(nx, ny, nz).normalize()),
    [nx, ny, nz]
  );
  return (
    <mesh
      name={`Pick ${disk.faceId} cylindrical hole wall`}
      position={disk.center}
      quaternion={quaternion}
      userData={{ openfeaStepFaceId: disk.faceId }}
    >
      <circleGeometry args={[disk.radius, 48]} />
      <meshBasicMaterial
        colorWrite={false}
        depthTest={false}
        depthWrite={false}
        opacity={0}
        side={THREE.DoubleSide}
        toneMapped={false}
        transparent
      />
    </mesh>
  );
}

function UploadedStlModel({ displayModel, color, pickHandlers, activePayloadObjectId }: { displayModel: DisplayModel; color: string; pickHandlers?: ModelPickHandlers; activePayloadObjectId?: string }) {
  const meshRef = useRef<THREE.Mesh | null>(null);
  const geometry = useMemo(() => {
    const nextGeometry = uploadedStlGeometryFromBase64(displayModel.visualMesh?.contentBase64 ?? "");
    if (!nextGeometry) return null;
    nextGeometry.userData.openfeaObjectLabel = displayModel.name.replace(" uploaded model", "");
    nextGeometry.userData.openfeaObjectId = "uploaded-stl-object";
    return nextGeometry;
  }, [displayModel.visualMesh?.contentBase64]);

  useEffect(() => {
    if (meshRef.current) highlightPayloadObjectMeshes(meshRef.current, activePayloadObjectId, { baseColor: color, highlightColor: "#34d399" });
  }, [activePayloadObjectId, color]);

  useEffect(() => {
    if (!geometry) return undefined;
    return () => geometry.dispose();
  }, [geometry]);

  if (!geometry) return <UnsupportedUploadedModelNotice filename={displayModel.name} />;

  return (
    <mesh ref={meshRef} geometry={geometry} userData={geometry.userData} {...pickHandlers}>
      <meshStandardMaterial color={color} metalness={0.18} roughness={0.54} />
      <Edges color="#c8d3df" threshold={15} />
    </mesh>
  );
}

function UploadedObjModel({ displayModel, pickHandlers, activePayloadObjectId }: { displayModel: DisplayModel; pickHandlers?: ModelPickHandlers; activePayloadObjectId?: string }) {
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
        child.material = new THREE.MeshStandardMaterial({ color: "#9aa7b4", metalness: 0.18, roughness: 0.54 });
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    return parsed;
  }, [displayModel.visualMesh?.contentBase64]);

  useEffect(() => {
    if (object) highlightPayloadObjectMeshes(object, activePayloadObjectId, { baseColor: "#9aa7b4", highlightColor: "#34d399" });
  }, [activePayloadObjectId, object]);

  useEffect(() => {
    if (!object) return undefined;
    return () => disposeObjectTree(object);
  }, [object]);

  if (!object) return <UnsupportedUploadedModelNotice filename={displayModel.name} />;

  return <primitive object={object} {...pickHandlers} />;
}

function UnsupportedUploadedModelNotice({ filename }: { filename: string }) {
  return (
    <group>
      <mesh visible={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial transparent opacity={0} />
      </mesh>
      <Html center position={[0, 0.35, 0]} className="model-notice">
        <strong>Preview unavailable</strong>
        <span>{filename.replace(" uploaded model", "")}</span>
        <small>This local viewer can import {SUPPORTED_GEOMETRY_FORMAT_LABEL} files. Replace this model with a supported file.</small>
      </Html>
    </group>
  );
}
