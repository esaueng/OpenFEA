import { useContext, useEffect, useMemo } from "react";
import * as THREE from "three";
import type { SolverSurfaceMesh } from "../../../projectFile";
import { SceneThemeContext } from "../viewerContexts";
import { ResultSurfaceGeometry } from "./resultSurfaceGeometry";

const ignoreRaycast = () => null;

/** The generated volume mesh's boundary with every element edge, for the mesh view. */
export function MeshPreviewSurface({ surfaceMesh }: { surfaceMesh: SolverSurfaceMesh }) {
  const light = useContext(SceneThemeContext) === "light";
  const geometry = useMemo(() => new ResultSurfaceGeometry(surfaceMesh), [surfaceMesh]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <group userData={{ openfeaSectionClippable: true }}>
      {/* Picks go to the display solid behind it, which carries the face identities. */}
      <mesh geometry={geometry.surface} raycast={ignoreRaycast}>
        <meshStandardMaterial color="#8fa3b8" metalness={0.05} roughness={0.8} side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} />
      </mesh>
      <lineSegments geometry={geometry.elementEdges} raycast={ignoreRaycast}>
        <lineBasicMaterial color={light ? "#22364a" : "#0f1c2a"} transparent opacity={0.75} toneMapped={false} />
      </lineSegments>
      <lineSegments geometry={geometry.featureEdges} raycast={ignoreRaycast}>
        <lineBasicMaterial color={light ? "#0b1a2a" : "#dbe7f3"} toneMapped={false} />
      </lineSegments>
    </group>
  );
}
