import * as THREE from "three";
import {
  RESULT_ABOVE_RANGE_COLOR,
  RESULT_BELOW_RANGE_COLOR,
  RESULT_COLOR_LOOKUP_SIZE,
  RESULT_RANGE_TOLERANCE,
  resultColorLookup,
  type ResolvedResultColorScale
} from "../../../resultColorScale";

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
}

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
    resultAboveColor: { value: new THREE.Color(RESULT_ABOVE_RANGE_COLOR) }
  };
}

export function applyResultColorScale(uniforms: ResultSurfaceUniforms, scale: ResolvedResultColorScale): void {
  const { min, max, texels } = resultColorLookup(scale);
  const span = max - min;
  uniforms.resultMin.value = min;
  uniforms.resultInverseSpan.value = Number.isFinite(span) && span > 0 ? 1 / span : 0;
  uniforms.resultIsReciprocal.value = scale.type === "safety_factor" ? 1 : 0;
  uniforms.resultMarksRange.value = scale.markOutOfRange ? 1 : 0;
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
resultValue = resultScalar;`);
    shader.vertexShader = `${DEFORMATION_VERTEX_HEADER}
attribute float resultScalar;
attribute vec3 resultNormalLinear;
attribute vec3 resultNormalQuadratic;
varying float resultValue;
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
${injectAfter(shader.fragmentShader, "#include <color_fragment>", `
float contourValue = resultIsReciprocal > 0.5 ? 1.0 / max(resultValue, 1e-6) : resultValue;
float contourPosition = (contourValue - resultMin) * resultInverseSpan;
diffuseColor.rgb = texture2D(resultLookup, vec2(clamp(contourPosition, 0.0, 1.0), 0.5)).rgb;
if (resultMarksRange > 0.5) {
  if (contourPosition < -${RESULT_RANGE_TOLERANCE.toFixed(6)}) diffuseColor.rgb = resultBelowColor;
  if (contourPosition > 1.0 + ${RESULT_RANGE_TOLERANCE.toFixed(6)}) diffuseColor.rgb = resultAboveColor;
}`)}`;
  };
  material.customProgramCacheKey = () => "openfea-result-contour";
  return material;
}

function injectAfter(source: string, anchor: string, addition: string): string {
  // A three.js upgrade that renames a chunk must fail loudly, not draw an uncoloured part.
  if (!source.includes(anchor)) throw new Error(`Result shader anchor ${anchor} is missing.`);
  return source.replace(anchor, `${anchor}\n${addition}\n`);
}
