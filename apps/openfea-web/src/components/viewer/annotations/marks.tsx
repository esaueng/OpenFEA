import { Billboard, Line } from "@react-three/drei";
import { getRootState, type ThreeEvent, useFrame, useThree } from "@react-three/fiber";
import { type ReactNode, useEffect, useRef } from "react";
import * as THREE from "three";
import { isPickClick } from "../selection";
import { useSceneColors } from "../viewerContexts";

const RIM = 0.01;

/** A mark is only seen. The part behind it stays what a click picks. */
export const ignoreRays = () => undefined;

/** The marks of a load or support, which open it. What lies behind them is not picked. */
export function MarkButton({ onOpen, children }: { onOpen: () => void; children: ReactNode }) {
  const canvas = useThree((state) => state.gl.domElement);
  const raycaster = useThree((state) => state.raycaster);
  const interaction = useThree((state) => state.internal.interaction);
  useEffect(() => () => { canvas.style.cursor = ""; }, [canvas]);

  /** The part can lie in front of the mark, and is then what a click picks. The view cube has a raycaster of its own. */
  function isFirst(mark: THREE.Object3D): boolean {
    let object: THREE.Object3D | null | undefined = raycaster.intersectObjects(interaction.filter((each) => getRootState(each)?.raycaster === raycaster))[0]?.object;
    while (object && object !== mark) object = object.parent;
    return Boolean(object);
  }

  return (
    <group
      onClick={(event) => {
        if (!isPickClick(event.delta)) return;
        event.stopPropagation();
        onOpen();
      }}
      onPointerMove={(event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
        if (!event.nativeEvent.buttons) canvas.style.cursor = isFirst(event.eventObject) ? "pointer" : "";
      }}
      onPointerOut={() => { canvas.style.cursor = ""; }}
    >
      {children}
    </group>
  );
}

interface MarkStyle {
  tone?: "load" | "text";
  opacity?: number;
  depthTest?: boolean;
}

/** A line that lies on the part. Its rim has the colour of the view's ground, so it reads on grey, on a picked face and on a result. */
export function MarkLine({ points, lineWidth, tone = "text", opacity = 1, depthTest = true }: MarkStyle & { points: [number, number, number][]; lineWidth: number }) {
  const colors = useSceneColors();
  return (
    <>
      <Line points={points} color={colors.ground} lineWidth={lineWidth + 2} transparent opacity={opacity} depthTest={depthTest} renderOrder={20} raycast={ignoreRays} />
      <Line points={points} color={colors[tone]} lineWidth={lineWidth} transparent opacity={opacity} depthTest={depthTest} renderOrder={21} raycast={ignoreRays} />
    </>
  );
}

/** How long one CSS pixel is at a place of the scene. */
export function worldPerPixel(camera: THREE.Camera, at: THREE.Vector3, viewHeight: number): number {
  if (camera instanceof THREE.OrthographicCamera) return (camera.top - camera.bottom) / camera.zoom / viewHeight;
  if (!(camera instanceof THREE.PerspectiveCamera)) return 1;
  camera.updateMatrixWorld();
  const depth = -at.clone().applyMatrix4(camera.matrixWorldInverse).z;
  return 2 * Math.max(depth, camera.near) * Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2) / viewHeight;
}

/** Faces the viewer and measures in CSS pixels, so text in it can be read at any zoom and on a part of any size. */
export function InPixels({ position, children }: { position: [number, number, number]; children: ReactNode }) {
  const group = useRef<THREE.Group>(null);
  useFrame(({ camera, size }) => {
    const { parent } = group.current!;
    const pixel = worldPerPixel(camera, group.current!.getWorldPosition(new THREE.Vector3()), size.height);
    group.current!.scale.setScalar(pixel / parent!.getWorldScale(new THREE.Vector3()).x);
  });
  return <group ref={group} position={position}><Billboard>{children}</Billboard></group>;
}

/** A ring with the same rim; an inner radius of 0 makes it a dot. */
export function MarkRing({ inner, outer, tone = "text", opacity = 0.95, depthTest = false }: MarkStyle & { inner: number; outer: number }) {
  const colors = useSceneColors();
  return (
    <>
      <mesh renderOrder={20} raycast={ignoreRays}>
        <ringGeometry args={[Math.max(0, inner - RIM), outer + RIM, 36]} />
        <meshBasicMaterial color={colors.ground} side={THREE.DoubleSide} depthTest={depthTest} depthWrite={false} toneMapped={false} transparent opacity={opacity} />
      </mesh>
      <mesh renderOrder={21} raycast={ignoreRays}>
        <ringGeometry args={[inner, outer, 36]} />
        <meshBasicMaterial color={colors[tone]} side={THREE.DoubleSide} depthTest={depthTest} depthWrite={false} toneMapped={false} transparent opacity={opacity} />
      </mesh>
    </>
  );
}
