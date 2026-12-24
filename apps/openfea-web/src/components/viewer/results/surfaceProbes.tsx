import type { ResultField, ResultPeakLocation } from "@openfea/schema";
import type { ThreeEvent } from "@react-three/fiber";
import { useContext, useMemo } from "react";
import * as THREE from "three";
import type { SolverSurfaceMesh } from "../../../projectFile";
import { resultColorForValue as colorForScaleValue } from "../../../resultColorScale";
import { formatResultValue } from "../../../resultFields";
import { barycentricPoint, type ResolvedResultProbe, resolveResultProbe, type ResultProbeAnchor, type ResultProbePin } from "../../../resultSelection";
import { solverSurfaceResultFields } from "../../../solverSurfaceFields";
import type { ResultMode, ResultPlaybackFrameController, StressComponent } from "../../../workspaceViewTypes";
import { SectionCulled } from "../../sectionView";
import { LabelPlace } from "../annotations/sceneLabels";
import { ResultColorScaleContext, useSceneColors } from "../viewerContexts";
import type { CadViewerProps } from "../viewerTypes";
import { usePlaybackProbeFields } from "./playbackProbeFields";
import { finiteOr0 } from "./resultSurfaceGeometry";

/** The picked point as weights on a solver triangle. `geometry` is the surface as drawn, with
 *  one index triple per solver triangle. */
export function surfaceProbeAnchorFromEvent(
  event: ThreeEvent<MouseEvent>,
  surfaceMesh: SolverSurfaceMesh,
  geometry: THREE.BufferGeometry
): Extract<ResultProbeAnchor, { kind: "surface" }> | null {
  const faceIndex = event.faceIndex;
  if (typeof faceIndex !== "number" || !Number.isInteger(faceIndex) || faceIndex < 0) return null;
  const triangle = surfaceMesh.triangles[faceIndex];
  if (!triangle) return null;
  const positions = geometry.getAttribute("position");
  const index = geometry.getIndex();
  if (!(positions instanceof THREE.BufferAttribute) || !index) return null;
  const a = new THREE.Vector3().fromBufferAttribute(positions, index.getX(faceIndex * 3));
  const b = new THREE.Vector3().fromBufferAttribute(positions, index.getX(faceIndex * 3 + 1));
  const c = new THREE.Vector3().fromBufferAttribute(positions, index.getX(faceIndex * 3 + 2));
  const localPoint = event.object.worldToLocal(event.point.clone());
  const weights = new THREE.Triangle(a, b, c).getBarycoord(localPoint, new THREE.Vector3());
  if (!weights) return null;
  if (![weights.x, weights.y, weights.z].every(Number.isFinite)) return null;
  const epsilon = 1e-8;
  if (weights.x < -epsilon || weights.y < -epsilon || weights.z < -epsilon) return null;
  const clamped = [Math.max(0, weights.x), Math.max(0, weights.y), Math.max(0, weights.z)] as [number, number, number];
  const total = clamped[0] + clamped[1] + clamped[2];
  if (!(total > epsilon)) return null;
  return {
    kind: "surface",
    surfaceMeshId: surfaceMesh.id,
    triangle: [...triangle] as [number, number, number],
    barycentric: clamped.map((weight) => weight / total) as [number, number, number]
  };
}

/** Where an anchored point is drawn, in mesh coordinates, at the surface's deformation. */
export function solverSurfaceProbePoint({
  surfaceMesh,
  anchor,
  displacementField,
  vectorScale
}: {
  surfaceMesh: SolverSurfaceMesh;
  anchor: Extract<ResultProbeAnchor, { kind: "surface" }>;
  displacementField?: ResultField;
  vectorScale: number;
}): [number, number, number] | null {
  if (anchor.surfaceMeshId !== surfaceMesh.id) return null;
  const corners = anchor.triangle.map((nodeIndex): [number, number, number] => {
    const node = surfaceMesh.nodes[nodeIndex];
    if (!node) return [Number.NaN, Number.NaN, Number.NaN];
    const vector = displacementField?.vectors?.[nodeIndex];
    return [
      finiteOr0(node[0]) + finiteOr0(vector?.[0]) * vectorScale,
      finiteOr0(node[1]) + finiteOr0(vector?.[1]) * vectorScale,
      finiteOr0(node[2]) + finiteOr0(vector?.[2]) * vectorScale
    ];
  });
  return barycentricPoint(corners, [0, 1, 2], anchor.barycentric);
}

interface SurfaceResultProbeMarkersProps {
  fallbackFields: ResultField[];
  surfaceMesh: SolverSurfaceMesh;
  footprint: { scale: number; position: [number, number, number] } | null;
  pins: ResultProbePin[];
  resultMode: ResultMode;
  stressComponent: StressComponent;
  vectorScale: number;
  playbackController?: ResultPlaybackFrameController;
  /** A click on the result pins a value there, so one on a pin must not reach it. Elsewhere it picks the face below. */
  clickPins: boolean;
}

/** Following playback unpacks every field of a frame, so nothing subscribes without a pin. */
export function SurfaceResultProbeMarkers(props: SurfaceResultProbeMarkersProps) {
  return props.pins.length ? <PinnedSurfaceProbes {...props} /> : null;
}

function PinnedSurfaceProbes({
  fallbackFields,
  surfaceMesh,
  footprint,
  pins,
  resultMode,
  stressComponent,
  vectorScale,
  playbackController,
  clickPins
}: SurfaceResultProbeMarkersProps) {
  const fields = usePlaybackProbeFields(fallbackFields, playbackController);
  const selected = useMemo(
    () => solverSurfaceResultFields(surfaceMesh, fields, resultMode, stressComponent),
    [fields, resultMode, stressComponent, surfaceMesh]
  );
  if (!selected) return null;
  const scale = footprint?.scale ?? 1;
  const offset = footprint?.position ?? [0, 0, 0];
  return pins.flatMap((pin, index) => {
    if (pin.anchor.kind !== "surface") return [];
    const reading = resolveResultProbe(pin, selected.scalarField, surfaceMesh);
    if (!reading) return [];
    const localPoint = solverSurfaceProbePoint({
      surfaceMesh,
      anchor: pin.anchor,
      displacementField: selected.displacementField,
      vectorScale
    });
    if (!localPoint) return [];
    const point = [
      localPoint[0] * scale + offset[0],
      localPoint[1] * scale + offset[1],
      localPoint[2] * scale + offset[2]
    ] as [number, number, number];
    return [<SectionCulled key={reading.id} anchor={point}><UserResultProbeMarker reading={reading} point={point} index={index} clickPins={clickPins} /></SectionCulled>];
  });
}

/** The located peak for the visible result, or none: other modes and stress components have none. */
export function resultPeakLocationForMode(
  locations: CadViewerProps["resultPeakLocations"],
  resultMode: ResultMode,
  stressComponent: StressComponent
): ResultPeakLocation | undefined {
  if (resultMode === "stress") return stressComponent === "von_mises" ? locations?.stress : undefined;
  if (resultMode === "displacement") return locations?.displacement;
  return undefined;
}

/**
 * Display-space point of a peak located at a solver surface node. It goes through the
 * same deformation and footprint mapping as result probes, so the callout sits on the
 * rendered surface; a location on another mesh or outside this one maps to nothing.
 */
export function resultPeakCalloutPoint({
  surfaceMesh,
  location,
  footprint,
  displacementField,
  vectorScale
}: {
  surfaceMesh: SolverSurfaceMesh;
  location: ResultPeakLocation | undefined;
  footprint: { scale: number; position: [number, number, number] } | null;
  displacementField?: ResultField;
  vectorScale: number;
}): [number, number, number] | null {
  if (!location || location.surfaceMeshId !== surfaceMesh.id) return null;
  const nodeIndex = location.surfaceNodeIndex;
  if (!Number.isInteger(nodeIndex) || nodeIndex < 0 || nodeIndex >= surfaceMesh.nodes.length) return null;
  const triangle = surfaceMesh.triangles.find((candidate) => candidate.includes(nodeIndex));
  if (!triangle) return null;
  const vertex = triangle.indexOf(nodeIndex);
  const localPoint = solverSurfaceProbePoint({
    surfaceMesh,
    anchor: {
      kind: "surface",
      surfaceMeshId: surfaceMesh.id,
      triangle: [...triangle] as [number, number, number],
      barycentric: [vertex === 0 ? 1 : 0, vertex === 1 ? 1 : 0, vertex === 2 ? 1 : 0]
    },
    displacementField,
    vectorScale
  });
  if (!localPoint || !localPoint.every(Number.isFinite)) return null;
  const scale = footprint?.scale ?? 1;
  const offset = footprint?.position ?? [0, 0, 0];
  return [
    localPoint[0] * scale + offset[0],
    localPoint[1] * scale + offset[1],
    localPoint[2] * scale + offset[2]
  ];
}

export function ResultPeakCallout({
  id = "peak",
  label,
  overLimit,
  ...placement
}: Parameters<typeof resultPeakCalloutPoint>[0] & { id?: string; label?: string; overLimit: boolean }) {
  const point = label ? resultPeakCalloutPoint(placement) : null;
  if (!point) return null;
  return (
    <SectionCulled anchor={point}>
      <LabelPlace position={point} label={{ id, text: overLimit ? `${label} over the limit` : label, tone: overLimit ? "over" : undefined, peak: true }} />
    </SectionCulled>
  );
}

function UserResultProbeMarker({ reading, point, index, clickPins }: { reading: ResolvedResultProbe; point: [number, number, number]; index: number; clickPins: boolean }) {
  const resultColorScale = useContext(ResultColorScaleContext);
  const { text: ring } = useSceneColors();
  const markerColor = resultColorScale ? colorForScaleValue(reading.value, resultColorScale) : ring;
  const text = reading.judged ?? `${formatResultValue(reading.value)}${reading.units ? ` ${reading.units}` : ""}`;
  // In the contour colour alone a probe on a yellow or green region had no visible dot
  // (measured 1.2:1). The core keeps the value colour; a neutral ring carries the contrast.
  return (
    <group>
      <mesh position={point} renderOrder={51} onClick={clickPins ? (event) => event.stopPropagation() : undefined}>
        <sphereGeometry args={[0.058, 18, 18]} />
        <meshBasicMaterial color={ring} depthTest={false} toneMapped={false} />
      </mesh>
      <mesh position={point} renderOrder={52}>
        <sphereGeometry args={[0.04, 18, 18]} />
        <meshBasicMaterial color={markerColor} depthTest={false} toneMapped={false} />
      </mesh>
      <LabelPlace position={point} label={{ id: `probe:${reading.id}`, name: `P${index + 1}`, text, asked: true }} />
    </group>
  );
}
