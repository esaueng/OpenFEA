import type { DisplayFace } from "@openfea/schema";
import { Billboard, Line } from "@react-three/drei";
import { useContext } from "react";
import * as THREE from "three";
import { stepFaceLabelForUnits } from "../../../stepFaceLabels";
import type { UnitSystem } from "../../../unitDisplay";
import type { ThemeMode } from "../../../workspaceViewTypes";
import { SceneLabelText } from "../../SceneLabelText";
import { SceneThemeContext } from "../viewerContexts";

/**
 * A face name as the viewer shows it, in the project's units. STEP face labels
 * store their area suffix in mm²; a US project shows it in in², through the same
 * helper the side panels use.
 */
export function viewerFaceLabel(face: Pick<DisplayFace, "label" | "area">, unitSystem: UnitSystem): string {
  return stepFaceLabelForUnits(face.label, face.area, unitSystem);
}

type SceneLabelTone = "load" | "active-load" | "payload-mass" | "dimension" | "print" | "support" | "section" | "probe";

export function SceneLabel({
  label,
  position,
  tone,
  scale = 1
}: {
  label: string;
  position: [number, number, number];
  tone: SceneLabelTone;
  scale?: number;
}) {
  const labelWidth = Math.max(1.02, label.length * 0.098);
  const themeMode = useContext(SceneThemeContext);
  const colors = sceneLabelColors(tone, themeMode);
  // On the light ground a 70%-opaque pale halo all but vanished, which left the thin dark
  // glyphs looking ghosted ("FS 1"). Light labels take a full, slightly wider halo.
  const solidHalo = tone === "probe" || themeMode === "light";
  return (
    <Billboard position={position}>
      <SceneLabelText
        // On the text itself: Billboard nests a second group, which resets a group's order.
        renderOrder={50}
        anchorX="center"
        anchorY="middle"
        color={colors.text}
        material-depthTest={false}
        material-depthWrite={false}
        material-toneMapped={false}
        fontSize={0.12 * scale}
        letterSpacing={0.01}
        maxWidth={(labelWidth - 0.16) * scale}
        outlineColor={colors.outline}
        outlineOpacity={solidHalo ? 1 : 0.7}
        outlineWidth={(tone === "probe" ? 0.02 : themeMode === "light" ? 0.016 : 0.011) * scale}
      >
        {label}
      </SceneLabelText>
    </Billboard>
  );
}

/* Same hue per tone in both themes, so the load/support/dimension colour coding survives;
   only the light/dark roles swap. Measured on the light viewport ground (#f7f9fc) these
   run 8:1 or better, against roughly 1.7:1 before. */
const SCENE_LABEL_PALETTE: Record<SceneLabelTone, { dark: { outline: string; text: string }; light: { outline: string; text: string } }> = {
  dimension: { dark: { outline: "#03101d", text: "#8cc8ff" }, light: { outline: "#f0f9ff", text: "#0b4a7a" } },
  print: { dark: { outline: "#032018", text: "#a7f3d0" }, light: { outline: "#ecfdf5", text: "#065f46" } },
  "active-load": { dark: { outline: "#03101d", text: "#8cc8ff" }, light: { outline: "#f0f9ff", text: "#0b4a7a" } },
  "payload-mass": { dark: { outline: "#032018", text: "#6ee7c8" }, light: { outline: "#ecfdf5", text: "#065f46" } },
  support: { dark: { outline: "#042f2a", text: "#99f6e4" }, light: { outline: "#f0fdfa", text: "#134e4a" } },
  section: { dark: { outline: "#111827", text: "#f8fafc" }, light: { outline: "#ffffff", text: "#0f172a" } },
  // Probes sit on arbitrary contour colours, so they take the widest contrast pair.
  probe: { dark: { outline: "#05080c", text: "#ffffff" }, light: { outline: "#ffffff", text: "#0b1a2a" } },
  load: { dark: { outline: "#1f1300", text: "#ffe6a3" }, light: { outline: "#fffbeb", text: "#78350f" } }
};

export function sceneLabelColors(tone: SceneLabelTone, themeMode: ThemeMode = "dark") {
  const entry = SCENE_LABEL_PALETTE[tone];
  return themeMode === "light" ? entry.light : entry.dark;
}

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
