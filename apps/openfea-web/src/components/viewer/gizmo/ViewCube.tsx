import { Billboard, Line } from "@react-three/drei";
import { type ThreeEvent, useFrame, useThree } from "@react-three/fiber";
import { useContext, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { SceneLabelText } from "../../SceneLabelText";
import { type GizmoViewRequest, type GizmoViewTarget, gizmoViewTargetToRequest, type ViewCubeCornerDirection, type ViewCubeFaceLabel } from "../camera/cameraPoses";
import { SceneThemeContext } from "../viewerContexts";
import { getViewCubeCornerDescriptors, getViewCubeFaceDescriptors, GIZMO_AXES, shouldShowViewCubeFaceLabel, viewCubeFaceToGizmoTarget, viewCubePalette, VIEWER_AXIS_HEAD_RADIUS, VIEWER_AXIS_LABEL_BADGE_RADIUS, VIEWER_AXIS_LABEL_FONT_SIZE, VIEWER_AXIS_LABEL_FONT_WEIGHT, VIEWER_AXIS_LABEL_OUTLINE_WIDTH, VIEWER_GIZMO_AXIS_LENGTH, VIEWER_GIZMO_LABEL_DISTANCE, VIEWER_GIZMO_SCALE, VIEWER_VIEW_CUBE_BODY_OPACITY, VIEWER_VIEW_CUBE_CORNER_HIT_RADIUS, VIEWER_VIEW_CUBE_CORNER_RADIUS, VIEWER_VIEW_CUBE_FACE_HOVER_OPACITY, VIEWER_VIEW_CUBE_FACE_LABEL_FONT_SIZE, VIEWER_VIEW_CUBE_FACE_OPACITY, VIEWER_VIEW_CUBE_SIZE, viewerGizmoLayout } from "./viewCubeLayout";

export function CleanAxisGizmo({ onSelectView, scale = VIEWER_GIZMO_SCALE, withCube = true }: { onSelectView: (view: GizmoViewRequest) => void; scale?: number; withCube?: boolean }) {
  const layout = viewerGizmoLayout();

  return (
    <group scale={scale}>
      <group position={layout.contentOffset}>
        {withCube ? <PositiveOctantViewCube onSelectView={onSelectView} /> : null}
        {GIZMO_AXES.map((axis) => (
          <GizmoAxis key={axis.label} {...axis} onSelectView={onSelectView} />
        ))}
        <IsoOriginButton onSelectView={onSelectView} />
      </group>
    </group>
  );
}

function GizmoAxis({
  label,
  target,
  direction,
  onSelectView
}: {
  label: "X" | "Y" | "Z";
  target: GizmoViewTarget;
  direction: [number, number, number];
  onSelectView: (view: GizmoViewRequest) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const palette = viewCubePalette(useContext(SceneThemeContext));
  const origin = viewerGizmoLayout().origin;
  const lineEnd = direction.map((value) => value * VIEWER_GIZMO_AXIS_LENGTH) as [number, number, number];
  const capPosition = direction.map((value) => value * VIEWER_GIZMO_LABEL_DISTANCE) as [number, number, number];

  return (
    <group>
      <Line points={[origin, lineEnd]} color={palette.axis} lineWidth={hovered ? 4 : 3} transparent opacity={hovered ? 1 : 0.85} depthTest={false} />
      <AxisCap
        label={label}
        position={capPosition}
        target={target}
        hovered={hovered}
        onHoverChange={setHovered}
        onSelectView={onSelectView}
      />
    </group>
  );
}

function AxisCap({
  label,
  position,
  target,
  hovered,
  onHoverChange,
  onSelectView
}: {
  label: "X" | "Y" | "Z";
  position: [number, number, number];
  target: GizmoViewTarget;
  hovered: boolean;
  onHoverChange: (hovered: boolean) => void;
  onSelectView: (view: GizmoViewRequest) => void;
}) {
  const title = `View +${label}`;
  const palette = viewCubePalette(useContext(SceneThemeContext));

  return (
    <Billboard
      name={title}
      position={position}
      scale={hovered ? 1.08 : 1}
      userData={{ title, ariaLabel: title }}
      onPointerDown={(event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
      }}
      onClick={(event: ThreeEvent<MouseEvent>) => {
        event.stopPropagation();
        onSelectView(gizmoViewTargetToRequest(target));
      }}
      onPointerOver={(event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
        onHoverChange(true);
      }}
      onPointerOut={(event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
        onHoverChange(false);
      }}
    >
      {hovered && (
        <mesh position={[0, 0, -0.002]}>
          <ringGeometry args={[VIEWER_AXIS_HEAD_RADIUS * 1.02, VIEWER_AXIS_HEAD_RADIUS * 1.18, 40]} />
          <meshBasicMaterial color={palette.label} depthTest={false} transparent opacity={0.38} toneMapped={false} />
        </mesh>
      )}
      <mesh>
        <ringGeometry args={[VIEWER_AXIS_LABEL_BADGE_RADIUS, VIEWER_AXIS_HEAD_RADIUS, 40]} />
        <meshBasicMaterial color={palette.axis} depthTest={false} toneMapped={false} />
      </mesh>
      <mesh position={[0, 0, 0.004]}>
        <circleGeometry args={[VIEWER_AXIS_LABEL_BADGE_RADIUS, 36]} />
        <meshBasicMaterial color={palette.labelOutline} depthTest={false} toneMapped={false} />
      </mesh>
      <SceneLabelText
        anchorX="center"
        anchorY="middle"
        color={palette.label}
        fontSize={VIEWER_AXIS_LABEL_FONT_SIZE}
        fontWeight={VIEWER_AXIS_LABEL_FONT_WEIGHT}
        letterSpacing={0}
        outlineColor={palette.labelOutline}
        outlineWidth={VIEWER_AXIS_LABEL_OUTLINE_WIDTH}
        position={[0, 0, 0.01]}
      >
        {label}
      </SceneLabelText>
      <SceneLabelText
        anchorX="center"
        anchorY="middle"
        color={palette.label}
        fontSize={0.105}
        letterSpacing={0}
        outlineColor={palette.labelOutline}
        outlineWidth={0.01}
        position={[0, -0.095, 0.011]}
      >
        +
      </SceneLabelText>
    </Billboard>
  );
}

function PositiveOctantViewCube({ onSelectView }: { onSelectView: (view: GizmoViewRequest) => void }) {
  const cubeSize = VIEWER_VIEW_CUBE_SIZE;
  const half = VIEWER_VIEW_CUBE_SIZE / 2;
  const faces = useMemo(() => getViewCubeFaceDescriptors(), []);
  const corners = useMemo(() => getViewCubeCornerDescriptors(), []);
  const palette = viewCubePalette(useContext(SceneThemeContext));

  return (
    <group name="Positive-octant triad view cube">
      <mesh position={[half, half, half]} renderOrder={1}>
        <boxGeometry args={[cubeSize, cubeSize, cubeSize]} />
        <meshBasicMaterial color={palette.body} depthTest={true} transparent={false} opacity={VIEWER_VIEW_CUBE_BODY_OPACITY} depthWrite toneMapped={false} />
      </mesh>
      <ViewCubeEdges />
      {faces.map((face) => (
        <ViewCubeFace key={face.label} {...face} onSelectView={onSelectView} />
      ))}
      {corners.map((corner) => (
        <ViewCubeCorner key={corner.title} {...corner} onSelectView={onSelectView} />
      ))}
    </group>
  );
}

function ViewCubeEdges() {
  const palette = viewCubePalette(useContext(SceneThemeContext));
  const cubeSize = VIEWER_VIEW_CUBE_SIZE;
  const edgeInset = 0.004;
  const min = -edgeInset;
  const max = cubeSize + edgeInset;
  const edgeSegments: Array<[[number, number, number], [number, number, number]]> = [
    [[min, min, min], [max, min, min]],
    [[min, max, min], [max, max, min]],
    [[min, min, max], [max, min, max]],
    [[min, max, max], [max, max, max]],
    [[min, min, min], [min, max, min]],
    [[max, min, min], [max, max, min]],
    [[min, min, max], [min, max, max]],
    [[max, min, max], [max, max, max]],
    [[min, min, min], [min, min, max]],
    [[max, min, min], [max, min, max]],
    [[min, max, min], [min, max, max]],
    [[max, max, min], [max, max, max]]
  ];

  return (
    <group renderOrder={2}>
      {edgeSegments.map((segment, index) => (
        <Line
          key={index}
          points={segment}
          color={palette.edge}
          lineWidth={1}
          transparent
          opacity={0.56}
          depthTest={true}
        />
      ))}
    </group>
  );
}

function ViewCubeFace({
  label,
  position,
  rotation,
  normal,
  onSelectView
}: {
  label: ViewCubeFaceLabel;
  position: [number, number, number];
  rotation: [number, number, number];
  normal: [number, number, number];
  onSelectView: (view: GizmoViewRequest) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const palette = viewCubePalette(useContext(SceneThemeContext));
  const { camera } = useThree();
  const faceRef = useRef<THREE.Group | null>(null);
  const labelRef = useRef<THREE.Group | null>(null);
  const localNormal = useMemo(() => new THREE.Vector3(...normal), [normal]);
  const faceNormalWorldRef = useRef(new THREE.Vector3());
  const toCameraWorldRef = useRef(new THREE.Vector3());
  const normalMatrixRef = useRef(new THREE.Matrix3());
  const title = `${label} view`;
  useFrame(() => {
    const labelObject = labelRef.current;
    const cubeRootObject = faceRef.current?.parent;
    if (!labelObject || !cubeRootObject) return;
    const faceNormalWorld = faceNormalWorldRef.current.copy(localNormal).applyNormalMatrix(normalMatrixRef.current.getNormalMatrix(cubeRootObject.matrixWorld)).normalize();
    const toCameraWorld = camera.getWorldDirection(toCameraWorldRef.current).negate().normalize();
    labelObject.visible = shouldShowViewCubeFaceLabel(faceNormalWorld, toCameraWorld);
  });

  return (
    <group
      ref={faceRef}
      name={title}
      position={position}
      rotation={rotation}
      userData={{ title, ariaLabel: title }}
      onPointerDown={(event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
      }}
      onClick={(event: ThreeEvent<MouseEvent>) => {
        event.stopPropagation();
        onSelectView(gizmoViewTargetToRequest(viewCubeFaceToGizmoTarget(label)));
      }}
      onPointerOver={(event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
        setHovered(true);
      }}
      onPointerOut={(event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
        setHovered(false);
      }}
    >
      <mesh renderOrder={3}>
        <planeGeometry args={[VIEWER_VIEW_CUBE_SIZE * 0.82, VIEWER_VIEW_CUBE_SIZE * 0.82]} />
        <meshBasicMaterial color={hovered ? palette.faceHover : palette.face} depthTest transparent opacity={hovered ? VIEWER_VIEW_CUBE_FACE_HOVER_OPACITY : VIEWER_VIEW_CUBE_FACE_OPACITY} depthWrite={false} toneMapped={false} />
      </mesh>
      <group ref={labelRef} position={[0, 0, 0.075]} renderOrder={4}>
        <GizmoTextLabel
          color={palette.label}
          outlineColor={palette.labelOutline}
          fontSize={VIEWER_VIEW_CUBE_FACE_LABEL_FONT_SIZE}
          opacity={hovered ? 1 : 0.95}
          depthTest
        >
          {label}
        </GizmoTextLabel>
      </group>
    </group>
  );
}

function ViewCubeCorner({
  title,
  position,
  direction,
  onSelectView
}: {
  title: string;
  position: [number, number, number];
  direction: ViewCubeCornerDirection;
  onSelectView: (view: GizmoViewRequest) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const palette = viewCubePalette(useContext(SceneThemeContext));

  return (
    <Billboard
      name={title}
      position={position}
      scale={hovered ? 1.22 : 1}
      userData={{ title, ariaLabel: title }}
      onPointerDown={(event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
      }}
      onClick={(event: ThreeEvent<MouseEvent>) => {
        event.stopPropagation();
        onSelectView({ kind: "corner", direction });
      }}
      onPointerOver={(event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
        setHovered(true);
      }}
      onPointerOut={(event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
        setHovered(false);
      }}
    >
      <mesh renderOrder={3}>
        <sphereGeometry args={[VIEWER_VIEW_CUBE_CORNER_HIT_RADIUS, 18, 18]} />
        <meshBasicMaterial color="#ffffff" depthTest={false} transparent opacity={0} toneMapped={false} />
      </mesh>
      <mesh renderOrder={5}>
        <sphereGeometry args={[VIEWER_VIEW_CUBE_CORNER_RADIUS, 18, 18]} />
        <meshBasicMaterial color={hovered ? palette.label : palette.axis} depthTest={false} transparent opacity={hovered ? 0.96 : 0.78} toneMapped={false} />
      </mesh>
      {hovered && (
        <mesh renderOrder={4}>
          <sphereGeometry args={[VIEWER_VIEW_CUBE_CORNER_RADIUS * 1.7, 18, 18]} />
          <meshBasicMaterial color={palette.label} depthTest={false} transparent opacity={0.22} toneMapped={false} />
        </mesh>
      )}
    </Billboard>
  );
}

function IsoOriginButton({ onSelectView }: { onSelectView: (view: GizmoViewRequest) => void }) {
  const [hovered, setHovered] = useState(false);
  const half = VIEWER_VIEW_CUBE_SIZE / 2;
  const palette = viewCubePalette(useContext(SceneThemeContext));

  return (
    <Billboard
      name="Isometric view"
      position={[half, half, half]}
      userData={{ title: "Isometric view", ariaLabel: "Isometric view" }}
      onPointerDown={(event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
      }}
      onClick={(event: ThreeEvent<MouseEvent>) => {
        event.stopPropagation();
        onSelectView(gizmoViewTargetToRequest("iso"));
      }}
      onPointerOver={(event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
        setHovered(true);
      }}
      onPointerOut={(event: ThreeEvent<PointerEvent>) => {
        event.stopPropagation();
        setHovered(false);
      }}
    >
      {hovered && (
        <mesh>
          <ringGeometry args={[0.075, 0.105, 28]} />
          <meshBasicMaterial color={palette.label} depthTest={false} transparent opacity={0.42} toneMapped={false} />
        </mesh>
      )}
      <mesh>
        <sphereGeometry args={[0.065, 18, 18]} />
        <meshBasicMaterial color={palette.label} depthTest={false} toneMapped={false} />
      </mesh>
      {hovered && (
        <GizmoTextLabel color={palette.label} outlineColor={palette.labelOutline} fontSize={0.095} position={[0, -0.16, 0.01]}>
          Iso
        </GizmoTextLabel>
      )}
    </Billboard>
  );
}

function GizmoTextLabel({
  children,
  color,
  fontSize,
  depthTest = false,
  opacity = 1,
  position = [0, 0, 0.01],
  outlineColor
}: {
  children: string;
  color: string;
  fontSize: number;
  outlineColor: string;
  depthTest?: boolean;
  opacity?: number;
  position?: [number, number, number];
}) {
  return (
    <SceneLabelText
      anchorX="center"
      anchorY="middle"
      color={color}
      fillOpacity={opacity}
      fontSize={fontSize}
      frustumCulled={false}
      letterSpacing={0}
      material-depthTest={depthTest}
      material-side={THREE.DoubleSide}
      material-toneMapped={false}
      outlineColor={outlineColor}
      outlineOpacity={opacity}
      outlineWidth={0.014}
      position={position}
      renderOrder={5}
    >
      {children}
    </SceneLabelText>
  );
}
