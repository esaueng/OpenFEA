import { useMemo } from "react";
import * as THREE from "three";
import type { HoleOpeningDisk } from "./holeOpenings";

/** The unseen target over the opening of a hole, which stands for the wall of that hole. */
export function HoleOpening({ disk }: { disk: HoleOpeningDisk }) {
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
      visible={false}
    >
      <circleGeometry args={[disk.radius, 48]} />
      <meshBasicMaterial side={THREE.DoubleSide} />
    </mesh>
  );
}
