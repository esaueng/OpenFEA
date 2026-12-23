import { useThree } from "@react-three/fiber";
import { useContext, useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import type { ThemeMode } from "../../workspaceViewTypes";
import { ignoreRays } from "./annotations/marks";
import { deformWithResult, type ResultSurfaceUniforms } from "./results/resultMaterials";
import type { ResultSurfaceMesh } from "./results/ResultSurfaceMesh";
import { faceRim, faceTriangles, type PartFaces, type SolvedFaces } from "./results/solvedFaces";
import { SCENE_COLORS } from "./sceneColors";
import { SceneThemeContext } from "./viewerContexts";
import type { ViewerFaceTint } from "./viewerTypes";

export interface FaceMark {
  faceIds: readonly string[];
  /** `through`: also seen where the part is in front of it. */
  kind: "picked" | "through" | ViewerFaceTint["kind"];
}

/** Some faces of the part, or of its result, which moves its vertices on the GPU. */
export interface FaceShape {
  fill: THREE.BufferGeometry;
  rim: THREE.BufferGeometry;
  bentWith?: ResultSurfaceUniforms;
}
export type FaceShapes = (faceIds: readonly string[]) => FaceShape | null;

export function shapesOnPart(part: PartFaces): FaceShapes {
  return (faceIds) => {
    const fill = faceTriangles(part, faceIds);
    return fill && { fill, rim: new THREE.EdgesGeometry(fill, 180) };
  };
}

export function shapesOnResult({ buffers, uniforms }: ResultSurfaceMesh, solved: SolvedFaces): FaceShapes {
  const vertexOf = new Map(Array.from(buffers.topology.vertexNode, (node, vertex) => [node, vertex]));
  const sharing = (nodes: readonly number[]) => buffers.sharing(new Uint32Array(nodes.map((node) => vertexOf.get(node)!)));
  return (faceIds) => {
    const facets = faceIds.map(solved.facetsOf);
    return facets.some(({ length }) => length > 0)
      ? {
          fill: sharing(facets.flat().flatMap(({ triangle }) => triangle)),
          rim: sharing(facets.flatMap((ofFace) => faceRim(ofFace).flat().flatMap(({ from, to }) => [from, to]))),
          bentWith: uniforms
        }
      : null;
  };
}

/** Fills the given faces, or those of them that the shape has. */
export function FaceMarks({ marks, shapeOf }: { marks: readonly FaceMark[]; shapeOf: FaceShapes }) {
  const themeMode = useContext(SceneThemeContext);
  const invalidate = useThree((state) => state.invalidate);
  const group = useRef<THREE.Group>(null);
  useLayoutEffect(() => {
    const drawn = marks.flatMap(({ faceIds, kind }) => {
      const shape = shapeOf(faceIds);
      return shape ? [createFaceMark(shape, kind, themeMode)] : [];
    });
    const { current } = group;
    if (drawn.length) current!.add(...drawn);
    invalidate();
    return () => {
      current!.remove(...drawn);
      drawn.forEach(disposeFaceMark);
    };
  }, [invalidate, marks, shapeOf, themeMode]);
  return <group ref={group} />;
}

/**
 * A picked face is filled in the text colour and edged in the colour of the view's ground,
 * so it stands out from the grey part, from any result colour and in both themes. A loaded
 * face takes the colour of loads; a supported face is hatched, as a fixed face is on a drawing.
 */
export function createFaceMark({ fill, rim, bentWith }: FaceShape, kind: FaceMark["kind"], themeMode: ThemeMode): THREE.Mesh {
  const colors = SCENE_COLORS[themeMode];
  const material = new THREE.MeshBasicMaterial({
    color: kind === "load" ? colors.load : colors.text,
    transparent: true,
    // The colours of a result still show through.
    opacity: { load: 0.42, support: 0.74, picked: bentWith ? 0.4 : 0.6, through: 0.4 }[kind],
    depthTest: kind !== "through",
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    toneMapped: false
  });
  const mesh = new THREE.Mesh(fill, material);
  if (kind === "support") {
    // In CSS pixels: the view is drawn coarser while it turns, and the lines must not jump.
    const pixelRatio = { value: 1 };
    material.onBeforeCompile = (shader) => {
      shader.uniforms.pixelRatio = pixelRatio;
      shader.fragmentShader = `uniform float pixelRatio;\n${shader.fragmentShader}`.replace("#include <color_fragment>", "if (mod(gl_FragCoord.x + gl_FragCoord.y, 9.0 * pixelRatio) > 2.0 * pixelRatio) discard;\n#include <color_fragment>");
    };
    material.customProgramCacheKey = () => "openfea-hatch";
    mesh.onBeforeRender = (renderer) => { pixelRatio.value = renderer.getPixelRatio(); };
  }
  if (kind === "picked" || kind === "through") {
    const edge = new THREE.LineBasicMaterial({ color: kind === "picked" ? colors.ground : colors.text, depthTest: kind === "picked", toneMapped: false });
    if (bentWith) [material, edge].forEach((each) => deformWithResult<THREE.Material>(each, bentWith));
    mesh.add(new THREE.LineSegments(rim, edge));
  }
  for (const [order, part] of [mesh, ...mesh.children].entries()) {
    part.renderOrder = 6 + order;
    part.raycast = ignoreRays;
    // A result moves its vertices where three.js does not see it.
    part.frustumCulled = !bentWith;
  }
  return mesh;
}

function disposeFaceMark(mark: THREE.Mesh) {
  for (const { geometry, material } of [mark, ...mark.children] as THREE.Mesh[]) {
    // Those of a result are still drawn.
    if (geometry.hasAttribute("resultDisplacement")) for (const name of ["position", "resultDisplacement"]) geometry.deleteAttribute(name);
    geometry.dispose();
    (material as THREE.Material).dispose();
  }
}
