import type { DisplayFace } from "@openfea/schema";
import { Billboard, Line } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useContext, useRef } from "react";
import * as THREE from "three";
import { stepFaceLabelForUnits } from "../../../stepFaceLabels";
import type { UnitSystem } from "../../../unitDisplay";
import { SceneLabelText } from "../../SceneLabelText";
import { SceneThemeContext, useSceneColors } from "../viewerContexts";

/**
 * A face name as the viewer shows it, in the project's units. STEP face labels
 * store their area suffix in mm²; a US project shows it in in², through the same
 * helper the side panels use.
 */
export function viewerFaceLabel(face: Pick<DisplayFace, "label" | "area">, unitSystem: UnitSystem): string {
  return stepFaceLabelForUnits(face.label, face.area, unitSystem);
}

const LABEL_FONT_SIZE = 0.12;
/** Labels are sized with the part, so a phone or a far view would shrink them until nobody can read them. */
const SMALLEST_LABEL_PX = 11;

/** How much to enlarge a label whose text would be `fontSize` high in the scene. */
export function readableLabelScale(fontSize: number, pixelsPerUnit: number): number {
  const pixels = fontSize * pixelsPerUnit;
  return pixels > 0 ? Math.max(1, SMALLEST_LABEL_PX / pixels) : 1;
}

/** Screen pixels for one unit of length at a distance from the camera. */
export function pixelsPerSceneUnit(camera: THREE.Camera, distance: number, viewportHeight: number): number {
  if (camera instanceof THREE.OrthographicCamera) return viewportHeight * camera.zoom / (camera.top - camera.bottom);
  if (camera instanceof THREE.PerspectiveCamera) return viewportHeight * camera.zoom / (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
  return 0;
}

export function SceneLabel({
  label,
  position,
  tone,
  scale = 1
}: {
  label: string;
  position: [number, number, number];
  /** A load is written in its arrow's colour. A probe sits on a result colour and takes a stronger halo. */
  tone?: "load" | "probe";
  scale?: number;
}) {
  const labelWidth = Math.max(1.02, label.length * 0.098);
  const themeMode = useContext(SceneThemeContext);
  const colors = useSceneColors();
  // On the light ground a 70%-opaque pale halo all but vanished, which left the thin dark
  // glyphs looking ghosted ("FS 1"). Light labels take a full, slightly wider halo.
  const solidHalo = tone === "probe" || themeMode === "light";
  const sizedRef = useRef<THREE.Group>(null);
  useFrame(({ camera, size }) => {
    const group = sizedRef.current;
    if (!group?.parent) return;
    const distance = group.parent.getWorldPosition(scratch).distanceTo(camera.position);
    const drawnSize = LABEL_FONT_SIZE * scale * group.parent.getWorldScale(scratch).y;
    group.scale.setScalar(readableLabelScale(drawnSize, pixelsPerSceneUnit(camera, distance, size.height)));
  });
  return (
    <Billboard position={position}>
      <group ref={sizedRef}>
        <SceneLabelText
          // On the text itself: Billboard nests a second group, which resets a group's order.
          renderOrder={50}
          anchorX="center"
          anchorY="middle"
          color={tone === "load" ? colors.load : colors.text}
          material-depthTest={false}
          material-depthWrite={false}
          material-toneMapped={false}
          fontSize={LABEL_FONT_SIZE * scale}
          letterSpacing={0.01}
          maxWidth={(labelWidth - 0.16) * scale}
          outlineColor={colors.ground}
          outlineOpacity={solidHalo ? 1 : 0.7}
          outlineWidth={(tone === "probe" ? 0.02 : themeMode === "light" ? 0.016 : 0.011) * scale}
        >
          {label}
        </SceneLabelText>
      </group>
    </Billboard>
  );
}

const scratch = new THREE.Vector3();

export function BoundaryLabelLeader({ anchor, labelPosition, color, scale = 1 }: { anchor: [number, number, number]; labelPosition: [number, number, number]; color: string; scale?: number }) {
  const anchorVector = new THREE.Vector3(...anchor);
  const labelVector = new THREE.Vector3(...labelPosition);
  const leaderEnd = labelVector.clone().add(anchorVector.clone().sub(labelVector).normalize().multiplyScalar(0.2 * scale));
  return <Line points={[anchor, leaderEnd.toArray()]} color={color} transparent opacity={0.42} lineWidth={1} />;
}

export function rotationForNormal(normal: [number, number, number]): [number, number, number] {
  if (Math.abs(normal[0]) > 0.5) return [0, Math.PI / 2, 0];
  if (Math.abs(normal[1]) > 0.5) return [Math.PI / 2, 0, 0];
  return [0, 0, 0];
}
