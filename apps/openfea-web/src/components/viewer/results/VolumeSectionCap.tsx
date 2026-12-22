import { useThree } from "@react-three/fiber";
import { useContext, useEffect, useLayoutEffect, useMemo } from "react";
import * as THREE from "three";
import type { ResolvedResultColorScale } from "../../../resultColorScale";
import { SectionPlaneContext } from "../../sectionView";
import { applyResultColorScale, createContourMaterial, createResultSurfaceUniforms } from "./resultMaterials";
import { reciprocalSafetyFactor } from "../../../resultSelection";
import { sliceVolumeField, type ResultVolumeField, type SectionPlaneEquation } from "./volumeSection";

/** The section plane expressed in the coordinates of a mesh drawn with `meshToWorld`. */
export function sectionPlaneInMeshSpace(plane: THREE.Plane, meshToWorld: THREE.Matrix4): SectionPlaneEquation {
  const local = plane.clone().applyMatrix4(meshToWorld.clone().invert());
  return { normal: local.normal.toArray(), constant: local.constant };
}

const ignoreRaycast = () => null;

/** Same storage as the surface: a safety factor is cut and interpolated as its reciprocal. */
export function contourableVolumeField(field: ResultVolumeField, type: ResolvedResultColorScale["type"]): ResultVolumeField {
  return type === "safety_factor" ? { ...field, scalar: Float64Array.from(field.scalar, reciprocalSafetyFactor) } : field;
}

/** The cut face of the part, contoured with the values inside it. */
export function VolumeSectionCap({
  field,
  vectorScale,
  colorScale,
  meshToWorld
}: {
  field: ResultVolumeField;
  vectorScale: number;
  colorScale: ResolvedResultColorScale;
  meshToWorld: THREE.Matrix4;
}) {
  const invalidate = useThree((state) => state.invalidate);
  const plane = useContext(SectionPlaneContext);
  const uniforms = useMemo(() => createResultSurfaceUniforms(), []);
  const material = useMemo(() => createContourMaterial(uniforms), [uniforms]);
  useEffect(() => () => {
    material.dispose();
    uniforms.resultLookup.value.dispose();
  }, [material, uniforms]);

  const source = useMemo(() => contourableVolumeField(field, colorScale.type), [colorScale.type, field]);
  const geometry = useMemo(() => {
    if (!plane) return null;
    const equation = sectionPlaneInMeshSpace(plane, meshToWorld);
    const { positions, scalars } = sliceVolumeField(source, equation, vectorScale);
    const cut = new THREE.BufferGeometry();
    cut.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const normals = new Float32Array(positions.length);
    // Faces the removed half, which is where the viewer looks from.
    for (let index = 0; index < normals.length; index += 3) normals.set(equation.normal.map((value) => -value), index);
    cut.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    cut.setAttribute("resultScalar", new THREE.BufferAttribute(scalars, 1));
    return cut;
  }, [meshToWorld, plane, source, vectorScale]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  useLayoutEffect(() => {
    applyResultColorScale(uniforms, colorScale);
    invalidate();
  }, [colorScale, geometry, invalidate, uniforms]);

  if (!geometry) return null;
  return <mesh geometry={geometry} material={material} raycast={ignoreRaycast} userData={{ openfeaSectionExclude: true }} />;
}
