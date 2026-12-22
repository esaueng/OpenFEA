import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { createContourMaterial, createResultSurfaceUniforms, deformWithResult } from "./resultMaterials";

function compile(material: THREE.Material, shader: { vertexShader: string; fragmentShader: string }) {
  const program = { ...shader, uniforms: {} as Record<string, unknown> };
  material.onBeforeCompile(program as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
  return program;
}

describe("result shaders", () => {
  test("extend the installed three.js shaders and share one set of uniforms", () => {
    const uniforms = createResultSurfaceUniforms();
    const contour = compile(createContourMaterial(uniforms), THREE.ShaderLib.lambert);
    const edges = compile(deformWithResult(new THREE.LineBasicMaterial(), uniforms), THREE.ShaderLib.basic);

    // One write to the scale moves the surface and its edges together.
    expect(contour.uniforms.deformationScale).toBe(uniforms.deformationScale);
    expect(edges.uniforms.deformationScale).toBe(uniforms.deformationScale);
    // Lighting and clipping stay three.js's own.
    expect(contour.fragmentShader).toContain("#include <clipping_planes_fragment>");
    expect(contour.fragmentShader).toContain("#include <lights_fragment_begin>");
  });

  test("fail loudly when a three.js upgrade moves an anchor", () => {
    const uniforms = createResultSurfaceUniforms();
    expect(() => compile(createContourMaterial(uniforms), { vertexShader: "void main() {}", fragmentShader: "void main() {}" })).toThrow(/anchor/);
  });

  test("samples the colour table without blending across a band edge", () => {
    const { resultLookup } = createResultSurfaceUniforms();
    expect(resultLookup.value.magFilter).toBe(THREE.NearestFilter);
    expect(resultLookup.value.minFilter).toBe(THREE.NearestFilter);
    expect(resultLookup.value.colorSpace).toBe(THREE.SRGBColorSpace);
  });

  test("leaves depth room for the edge lines on the surface", () => {
    const material = createContourMaterial(createResultSurfaceUniforms());
    expect(material.polygonOffset).toBe(true);
    expect(material.polygonOffsetFactor).toBeGreaterThan(0);
  });
});
