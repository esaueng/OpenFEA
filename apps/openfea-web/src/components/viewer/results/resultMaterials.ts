import * as THREE from "three";
import {
  RESULT_ABOVE_RANGE_COLOR,
  RESULT_BELOW_RANGE_COLOR,
  RESULT_COLOR_LOOKUP_SIZE,
  RESULT_RANGE_TOLERANCE,
  resultColorLookup,
  type ResolvedResultColorScale
} from "../../../resultColorScale";
import { PAPER_COLORS } from "../sceneColors";

/**
 * Shader state of one result surface. The contour surface, its edge lines and the section
 * cap's stencil passes hold the same objects, so one write moves or recolours all of them.
 */
export interface ResultSurfaceUniforms {
  deformationScale: { value: number };
  resultMin: { value: number };
  resultInverseSpan: { value: number };
  resultIsReciprocal: { value: number };
  resultMarksRange: { value: number };
  resultLookup: { value: THREE.DataTexture };
  resultBelowColor: { value: THREE.Color };
  resultAboveColor: { value: THREE.Color };
  /** How far the hatching reaches from a sharp corner and from a held edge, in millimetres; below zero for none. */
  hatchedWithin: { value: THREE.Vector2 };
  /** From one stroke to the next, in pixels of the picture. */
  hatchSpacing: { value: number };
}

/** In the pixels of the page. */
export const HATCH_SPACING = 8;

export function createResultSurfaceUniforms(): ResultSurfaceUniforms {
  const lookup = new THREE.DataTexture(new Uint8Array(RESULT_COLOR_LOOKUP_SIZE * 4), RESULT_COLOR_LOOKUP_SIZE, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  lookup.colorSpace = THREE.SRGBColorSpace;
  // Nearest, so a band edge in the table is a band edge on the surface.
  lookup.minFilter = THREE.NearestFilter;
  lookup.magFilter = THREE.NearestFilter;
  return {
    deformationScale: { value: 0 },
    resultMin: { value: 0 },
    resultInverseSpan: { value: 1 },
    resultIsReciprocal: { value: 0 },
    resultMarksRange: { value: 0 },
    resultLookup: { value: lookup },
    resultBelowColor: { value: new THREE.Color(RESULT_BELOW_RANGE_COLOR) },
    resultAboveColor: { value: new THREE.Color(RESULT_ABOVE_RANGE_COLOR) },
    hatchedWithin: { value: new THREE.Vector2(-1, -1) },
    hatchSpacing: { value: HATCH_SPACING }
  };
}

export function applyResultColorScale(uniforms: ResultSurfaceUniforms, scale: ResolvedResultColorScale): void {
  const { min, max, texels } = resultColorLookup(scale);
  const span = max - min;
  uniforms.resultMin.value = min;
  uniforms.resultInverseSpan.value = Number.isFinite(span) && span > 0 ? 1 / span : 0;
  uniforms.resultIsReciprocal.value = scale.type === "safety_factor" ? 1 : 0;
  uniforms.resultMarksRange.value = scale.markOutOfRange === "above" ? 2 : scale.markOutOfRange ? 1 : 0;
  (uniforms.resultLookup.value.image.data as Uint8Array).set(texels);
  uniforms.resultLookup.value.needsUpdate = true;
}

const DEFORMATION_VERTEX_HEADER = `
attribute vec3 resultDisplacement;
uniform float deformationScale;
`;

/** Makes a built-in material draw the shape at `uniforms.deformationScale`. */
export function deformWithResult<TMaterial extends THREE.Material>(material: TMaterial, uniforms: ResultSurfaceUniforms): TMaterial {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.deformationScale = uniforms.deformationScale;
    shader.vertexShader = DEFORMATION_VERTEX_HEADER + injectAfter(
      shader.vertexShader,
      "#include <begin_vertex>",
      "transformed += deformationScale * resultDisplacement;"
    );
  };
  material.customProgramCacheKey = () => "openfea-result-deformed";
  return material;
}

/**
 * The contour surface. The interpolated quantity is the result value; its colour is looked up
 * per pixel, so every colour drawn is one the legend shows and iso-lines are straight within
 * an element. Lambert shading only scales that colour, it never shifts its hue.
 */
export function createContourMaterial(uniforms: ResultSurfaceUniforms): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({
    side: THREE.DoubleSide,
    toneMapped: false,
    // Leaves room in the depth buffer for the edge lines lying on the surface.
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1
  });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    const displaced = injectAfter(shader.vertexShader, "#include <begin_vertex>", `
transformed += deformationScale * resultDisplacement;
resultValue = resultScalar;
hatchDistance = resultDistances;`);
    shader.vertexShader = `${DEFORMATION_VERTEX_HEADER}
attribute float resultScalar;
attribute vec2 resultDistances;
attribute vec3 resultNormalLinear;
attribute vec3 resultNormalQuadratic;
varying float resultValue;
varying vec2 hatchDistance;
${injectAfter(displaced, "#include <beginnormal_vertex>", `
vec3 deformedNormal = objectNormal + deformationScale * (resultNormalLinear + deformationScale * resultNormalQuadratic);
if (dot(deformedNormal, deformedNormal) > 0.0) objectNormal = normalize(deformedNormal);`)}`;
    shader.fragmentShader = `
uniform float resultMin;
uniform float resultInverseSpan;
uniform float resultIsReciprocal;
uniform float resultMarksRange;
uniform sampler2D resultLookup;
uniform vec3 resultBelowColor;
uniform vec3 resultAboveColor;
varying float resultValue;
uniform vec2 hatchedWithin;
uniform float hatchSpacing;
varying vec2 hatchDistance;
const vec3 HATCH_DARK = ${glslColor(PAPER_COLORS.text)};
const vec3 HATCH_LIGHT = ${glslColor(PAPER_COLORS.ground)};
${injectAfter(shader.fragmentShader, "#include <color_fragment>", `
float contourValue = resultIsReciprocal > 0.5 ? 1.0 / max(resultValue, 1e-6) : resultValue;
float contourPosition = (contourValue - resultMin) * resultInverseSpan;
diffuseColor.rgb = texture2D(resultLookup, vec2(clamp(contourPosition, 0.0, 1.0), 0.5)).rgb;
if (resultMarksRange > 0.5) {
  if (resultMarksRange < 1.5 && contourPosition < -${RESULT_RANGE_TOLERANCE.toFixed(6)}) diffuseColor.rgb = resultBelowColor;
  if (contourPosition > 1.0 + ${RESULT_RANGE_TOLERANCE.toFixed(6)}) diffuseColor.rgb = resultAboveColor;
}
vec2 hatchInside = hatchedWithin - hatchDistance;
vec2 hatchPixel = max(fwidth(hatchDistance), vec2(1e-9));
if (max(hatchInside.x, hatchInside.y) > 0.0) {
  // A dark stroke with a light one beside it shows on every color of the scale, and in grey.
  float hatchAcross = fract((gl_FragCoord.x + gl_FragCoord.y) * 0.7071 / hatchSpacing) * hatchSpacing;
  float hatchWidth = hatchSpacing * 0.17;
  float hatchRim = max(hatchInside.x / hatchPixel.x, hatchInside.y / hatchPixel.y);
  diffuseColor.rgb = mix(diffuseColor.rgb, HATCH_LIGHT, 0.8 * (1.0 - smoothstep(hatchWidth - 0.5, hatchWidth + 0.5, abs(hatchAcross - 2.0 * hatchWidth))));
  diffuseColor.rgb = mix(diffuseColor.rgb, HATCH_DARK, 1.0 - smoothstep(0.5 * hatchWidth - 0.5, 0.5 * hatchWidth + 0.5, abs(hatchAcross - hatchWidth)));
  diffuseColor.rgb = mix(diffuseColor.rgb, HATCH_DARK, 1.0 - smoothstep(hatchWidth, hatchWidth + 1.0, hatchRim));
}`)}`;
  };
  material.customProgramCacheKey = () => "openfea-result-contour";
  return material;
}

function glslColor(hex: string): string {
  const { r, g, b } = new THREE.Color(hex);
  return `vec3(${[r, g, b].map((share) => share.toFixed(5)).join(", ")})`;
}

function injectAfter(source: string, anchor: string, addition: string): string {
  // A three.js upgrade that renames a chunk must fail loudly, not draw an uncoloured part.
  if (!source.includes(anchor)) throw new Error(`Result shader anchor ${anchor} is missing.`);
  return source.replace(anchor, `${anchor}\n${addition}\n`);
}
