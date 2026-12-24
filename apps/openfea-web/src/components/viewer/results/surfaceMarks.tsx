import type { DisplayFace } from "@openfea/schema";
import { Line } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { type ComponentRef, type ReactNode, type RefObject, useMemo, useRef } from "react";
import * as THREE from "three";
import type { SolverSurfaceMesh } from "../../../projectFile";
import type { ViewerSupportMarker } from "../../../workspaceViewTypes";
import { SectionCulled } from "../../sectionView";
import { ignoreRays, MarkButton } from "../annotations/marks";
import { LabelPlace } from "../annotations/sceneLabels";
import { useSceneColors } from "../viewerContexts";
import type { ResultSurfaceMesh } from "./ResultSurfaceMesh";
import { faceRim, type SolvedFaces } from "./solvedFaces";

/** Marks on a result follow the shape as it is drawn. They read it before each frame, so playback needs no render of React. */
type Follow = (mesh: ResultSurfaceMesh) => void;

export function useDrawnShape(surface: RefObject<ResultSurfaceMesh | null>, follow: Follow) {
  const last = useRef<{ mesh?: ResultSurfaceMesh; shape?: string; follow?: Follow }>({});
  useFrame(() => {
    const mesh = surface.current;
    if (!mesh || (mesh === last.current.mesh && mesh.shapeKey === last.current.shape && follow === last.current.follow)) return;
    last.current = { mesh, shape: mesh.shapeKey, follow };
    follow(mesh);
  });
}

/** Moves its content with the point of the result surface nearest to `at`, both in display coordinates. */
export function SurfaceFollower({ surface, at, displayToSurface, children }: {
  surface: RefObject<ResultSurfaceMesh | null>;
  at: readonly [number, number, number];
  displayToSurface: THREE.Matrix4;
  children: ReactNode;
}) {
  const group = useRef<THREE.Group>(null);
  const follow = useMemo(() => {
    const point = new THREE.Vector3(...at).applyMatrix4(displayToSurface);
    const toDisplay = new THREE.Matrix3().setFromMatrix4(displayToSurface.clone().invert());
    let bound: { mesh: ResultSurfaceMesh; vertex: number } | null = null;
    return (mesh: ResultSurfaceMesh) => {
      if (bound?.mesh !== mesh) bound = { mesh, vertex: nearestVertex(mesh, point) };
      const { position } = group.current!;
      mesh.shiftOf(bound.vertex, position).applyMatrix3(toDisplay);
    };
  }, [at, displayToSurface]);
  useDrawnShape(surface, follow);
  return <group ref={group}>{children}</group>;
}

function nearestVertex(mesh: ResultSurfaceMesh, point: THREE.Vector3): number {
  const positions = mesh.geometry.getAttribute("position");
  const corner = new THREE.Vector3();
  let nearest = 0;
  let distance = Infinity;
  for (let vertex = 0; vertex < positions.count; vertex += 1) {
    const candidate = corner.fromBufferAttribute(positions, vertex).distanceToSquared(point);
    if (candidate < distance) [nearest, distance] = [vertex, candidate];
  }
  return nearest;
}

/** Of the hatching, at marker scale 1 and in display units. */
const TICK_LENGTH = 0.13;
const TICK_SPACING = 0.085;
/** Off the surface, so that the line along the rim is not half inside the part. */
const LIFT = 0.012;
/** At most how many places along the rim the label can point to. */
const LABEL_ENDS = 16;
const HERE: [number, number, number] = [0, 0, 0];

/** A point on an edge between two surface nodes, and how far off it the mark is drawn. */
interface RimPoint { from: number; to: number; share: number; offset: THREE.Vector3 }

/** Hatching along the rim of the faces a support holds. The faces stay free, for the result on them. Drawn in the coordinates of the surface. */
export function HeldRim({ marker, faces, solved, surface, surfaceMesh, displayToSurface, scale, compact, onOpen }: {
  marker: ViewerSupportMarker;
  faces: readonly DisplayFace[];
  /** Null while the faces of the part are not known: then there is only the label. */
  solved: SolvedFaces | null;
  surface: RefObject<ResultSurfaceMesh | null>;
  surfaceMesh: SolverSurfaceMesh;
  displayToSurface: THREE.Matrix4;
  scale: number;
  /** The view is small: fewer and thinner ticks, or they would cover a small face. */
  compact: boolean;
  onOpen: () => void;
}) {
  const { ground, text } = useSceneColors();
  const lines = useRef<Array<ComponentRef<typeof Line> | null>>([]);
  const ends = useRef<THREE.Group>(null);
  const { hatching, band, labelled, fallback } = useMemo(() => {
    const held = faces.filter(({ id }) => marker.faceIds.includes(id));
    const marks = solved ? held.map((face) => rimMarks(surfaceMesh, solved, face, displayToSurface, scale, compact ? 2 : 1)) : [];
    const ticks = marks.flatMap((mark) => mark.ticks);
    return {
      hatching: marks.flatMap((mark) => mark.hatching),
      band: marks.flatMap((mark) => mark.band),
      labelled: ticks.filter((_, index) => index % Math.ceil(ticks.length / LABEL_ENDS) === 0),
      fallback: held[0] && new THREE.Vector3(...held[0].center).applyMatrix4(displayToSurface)
    };
  }, [compact, displayToSurface, faces, marker.faceIds, scale, solved, surfaceMesh]);
  const rest = useMemo(() => hatching.map((point) => placeOf(point, surfaceMesh)), [hatching, surfaceMesh]);
  /** What a click on the hatching hits. */
  const target = useMemo(() => new THREE.BufferGeometry().setFromPoints(band.map((point) => placeOf(point, surfaceMesh))), [band, surfaceMesh]);

  const follow = useMemo(() => {
    const vertexOf = new Uint32Array(surfaceMesh.nodes.length);
    let bound: ResultSurfaceMesh | null = null;
    return (mesh: ResultSurfaceMesh) => {
      if (bound !== mesh) mesh.buffers.topology.vertexNode.forEach((node, vertex) => { vertexOf[node] = vertex; });
      bound = mesh;
      const shift = (node: number) => mesh.shiftOf(vertexOf[node]!, new THREE.Vector3());
      const drawn = hatching.flatMap((point) => placeOf(point, surfaceMesh, shift).toArray());
      for (const line of lines.current) {
        if (!line) continue;
        const { data } = line.geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute;
        data.set(drawn);
        data.needsUpdate = true;
        line.geometry.boundingBox = null;
      }
      target.setFromPoints(band.map((point) => placeOf(point, surfaceMesh, shift)));
      [target.boundingBox, target.boundingSphere] = [null, null];
      labelled.forEach((point, index) => ends.current!.children[index]!.position.copy(placeOf(point, surfaceMesh, shift)));
    };
  }, [band, hatching, labelled, surfaceMesh, target]);
  useDrawnShape(surface, follow);

  const label = { id: `support:${marker.id}`, name: marker.displayLabel };
  if (!hatching.length) return fallback ? <LabelPlace position={fallback.toArray()} label={label} /> : null;
  return (
    <group userData={{ openfeaSectionClippable: true }}>
      {[{ color: ground, lineWidth: compact ? 2 : 3.5 }, { color: text, lineWidth: compact ? 1 : 1.5 }].map((style, index) => (
        <Line key={index} ref={(line) => { lines.current[index] = line; }} segments points={rest} {...style} transparent depthWrite={false} renderOrder={20 + index} frustumCulled={false} raycast={ignoreRays} />
      ))}
      <MarkButton onOpen={onOpen}>
        <mesh visible={false} geometry={target}>
          <meshBasicMaterial side={THREE.DoubleSide} />
        </mesh>
      </MarkButton>
      <group ref={ends}>
        {labelled.map((point, index) => (
          <group key={index} position={placeOf(point, surfaceMesh).toArray()}>
            <SectionCulled anchor={HERE}><LabelPlace position={HERE} label={label} /></SectionCulled>
          </group>
        ))}
      </group>
    </group>
  );
}

function placeOf({ from, to, share, offset }: RimPoint, { nodes }: SolverSurfaceMesh, shift?: (node: number) => THREE.Vector3): THREE.Vector3 {
  const start = new THREE.Vector3(...nodes[from]!);
  const end = new THREE.Vector3(...nodes[to]!);
  if (shift) {
    start.add(shift(from));
    end.add(shift(to));
  }
  return start.lerp(end, share).add(offset);
}

/** The rim as pairs of line ends: its edges, and ticks that slant away from the part. The band is what the ticks stand on, as triangles. */
function rimMarks(surfaceMesh: SolverSurfaceMesh, solved: SolvedFaces, face: DisplayFace, displayToSurface: THREE.Matrix4, scale: number, apart: number): { hatching: RimPoint[]; ticks: RimPoint[]; band: RimPoint[] } {
  const unit = displayToSurface.getMaxScaleOnAxis();
  const tick = Math.min(TICK_LENGTH * scale, face.interiorSurface && face.surfaceRadius ? face.surfaceRadius * 0.4 : Infinity) * unit;
  const hatching: RimPoint[] = [];
  const ticks: RimPoint[] = [];
  const band: RimPoint[] = [];
  for (const run of faceRim(solved.facetsOf(face.id))) {
    const edges = run.map((edge) => {
      const along = new THREE.Vector3(...surfaceMesh.nodes[edge.to]!).sub(new THREE.Vector3(...surfaceMesh.nodes[edge.from]!));
      return { ...edge, length: along.length(), along: along.normalize() };
    });
    const total = edges.reduce((sum, { length }) => sum + length, 0);
    const spacing = total / Math.max(1, Math.round(total / (TICK_SPACING * apart * scale * unit)));
    let next = spacing / 2;
    for (const { from, to, out, length, along } of edges) {
      const lift = out.clone().multiplyScalar(LIFT * scale * unit);
      const [start, end] = [{ from, to, share: 0, offset: lift }, { from, to, share: 1, offset: lift }];
      const reach = lift.clone().addScaledVector(out, tick * 0.8);
      hatching.push(start, end);
      band.push(start, end, { ...end, offset: reach }, start, { ...end, offset: reach }, { ...start, offset: reach });
      for (; next <= length; next += spacing) {
        const foot = { from, to, share: next / length, offset: lift };
        ticks.push(foot);
        hatching.push(foot, { ...foot, offset: reach.clone().addScaledVector(along, -tick * 0.6) });
      }
      next -= length;
    }
  }
  return { hatching, ticks, band };
}
