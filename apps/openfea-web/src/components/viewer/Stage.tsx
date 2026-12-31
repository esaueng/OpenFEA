import { useMemo } from "react";
import * as THREE from "three";
import type { ThemeMode } from "../../workspaceViewTypes";
import { STAGE_COLORS } from "./sceneColors";

/** How far the floor reaches, in lengths of the part. */
const REACH = 2.6;
/** Lines of the floor across the longest side of the part. They are there for depth and measure nothing. */
const LINES_ACROSS = 8;
/** A click on the stage is a click beside the part. */
const NO_RAYS = () => undefined;
const EXCLUDED = { openfeaCaptureExclude: true };

const BACKDROP_VERTEX = /* glsl */ `
  varying vec2 vAt;
  void main() {
    vAt = position.xy;
    gl_Position = vec4(position.xy, 1.0, 1.0);
  }
`;

const BACKDROP_FRAGMENT = /* glsl */ `
  uniform vec3 uInner;
  uniform vec3 uOuter;
  varying vec2 vAt;
  void main() {
    float away = length((vAt - vec2(0.0, 0.12)) * vec2(0.72, 0.86));
    gl_FragColor = vec4(mix(uInner, uOuter, smoothstep(0.08, 1.15, away)), 1.0);
    #include <colorspace_fragment>
  }
`;

const FLOOR_VERTEX = /* glsl */ `
  varying vec2 vFloor;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vFloor = world.xy;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const FLOOR_FRAGMENT = /* glsl */ `
  uniform vec2 uCenter;
  uniform vec2 uHalf;
  uniform float uSize;
  uniform vec3 uLine;
  uniform vec3 uShadow;
  uniform float uLineOpacity;
  uniform float uShadowOpacity;
  varying vec2 vFloor;

  float lines(vec2 at) {
    vec2 width = max(fwidth(at), vec2(1e-5));
    vec2 near = abs(fract(at - 0.5) - 0.5) / width;
    // Where they would run together, far away, they fade.
    float room = 1.0 - smoothstep(0.25, 0.6, max(width.x, width.y));
    return (1.0 - min(min(near.x, near.y), 1.0)) * room;
  }

  void main() {
    vec2 from = vFloor - uCenter;
    float fade = 1.0 - smoothstep(0.25, 1.0, length(from) / (uSize * ${REACH.toFixed(1)}));
    vec2 at = from / uSize * ${LINES_ACROSS.toFixed(1)};
    float line = max(lines(at) * 0.55, lines(at / 4.0)) * uLineOpacity * fade;
    vec2 beside = abs(from) - uHalf;
    float distance = length(max(beside, 0.0)) + min(max(beside.x, beside.y), 0.0);
    float soft = 1.0 - smoothstep(-0.08 * uSize, 0.42 * uSize, distance);
    float shadow = soft * soft * uShadowOpacity;
    float opacity = shadow + line * (1.0 - shadow);
    if (opacity < 0.002) discard;
    gl_FragColor = vec4(mix(uLine, uShadow, shadow / opacity), opacity);
    #include <colorspace_fragment>
  }
`;

/** What the part stands on in a wide window: a ground that is lighter behind it, a floor, and its shadow there. No picture of an export has it. */
export function Stage({ bounds, isCut, themeMode }: { /** Of the part in the scene, whose Z is up. */ bounds: THREE.Box3 | null; /** A part that is cut open is not all there, and has no shadow. */ isCut: boolean; themeMode: ThemeMode }) {
  const colors = STAGE_COLORS[themeMode];
  const backdrop = useMemo(() => ({ uInner: { value: new THREE.Color(colors.inner) }, uOuter: { value: new THREE.Color(colors.outer) } }), [colors]);
  const floor = useMemo(() => {
    if (!bounds || bounds.isEmpty()) return null;
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const longest = Math.max(size.x, size.y, size.z);
    if (!(longest > 0)) return null;
    return {
      reach: longest * REACH,
      // Just under the part, so that its lower face does not flicker through the lines.
      position: [center.x, center.y, bounds.min.z - longest * 0.004] as const,
      uniforms: {
        uCenter: { value: new THREE.Vector2(center.x, center.y) },
        uHalf: { value: new THREE.Vector2(size.x / 2, size.y / 2) },
        uSize: { value: longest },
        uLine: { value: new THREE.Color(colors.line) },
        uShadow: { value: new THREE.Color(colors.shadow) },
        uLineOpacity: { value: colors.lineOpacity },
        uShadowOpacity: { value: isCut ? 0 : colors.shadowOpacity }
      }
    };
  }, [bounds, colors, isCut]);
  return (
    <group name="stage" userData={EXCLUDED}>
      <mesh renderOrder={-1000} frustumCulled={false} raycast={NO_RAYS} userData={EXCLUDED}>
        <planeGeometry args={[2, 2]} />
        <shaderMaterial key={themeMode} vertexShader={BACKDROP_VERTEX} fragmentShader={BACKDROP_FRAGMENT} uniforms={backdrop} depthTest={false} depthWrite={false} toneMapped={false} />
      </mesh>
      {floor ? (
        <mesh position={floor.position} renderOrder={-999} raycast={NO_RAYS} userData={EXCLUDED}>
          <circleGeometry args={[floor.reach, 64]} />
          {/* Only from above: seen from below it would lie over the part. */}
          <shaderMaterial key={`${themeMode} ${isCut}`} vertexShader={FLOOR_VERTEX} fragmentShader={FLOOR_FRAGMENT} uniforms={floor.uniforms} transparent depthWrite={false} toneMapped={false} />
        </mesh>
      ) : null}
    </group>
  );
}
