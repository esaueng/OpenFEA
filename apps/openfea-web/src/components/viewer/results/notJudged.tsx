import { type RefObject, useMemo, useRef } from "react";
import * as THREE from "three";
import type { SolverSurfaceMesh } from "../../../projectFile";
import type { LeftOutWithin, OpenPointId } from "../../../state/answer";
import { SectionCulled } from "../../sectionView";
import { LabelPlace } from "../annotations/sceneLabels";
import type { ResultSurfaceMesh } from "./ResultSurfaceMesh";
import { useDrawnShape } from "./surfaceMarks";

const PLACE_WORDS: Record<OpenPointId, string> = { corner: "sharp corner", held_edge: "edge of held face" };
/** At most how many places the line of the label can lead to. */
const LABEL_ENDS = 16;
const HERE: [number, number, number] = [0, 0, 0];

/** The places on this surface around which some of the stress is not judged. */
export function placesNotJudged(within: LeftOutWithin | undefined, { distancesMm }: Pick<SolverSurfaceMesh, "distancesMm">): OpenPointId[] {
  return (["corner", "held_edge"] as const).filter((place) => {
    const mm = within?.[place];
    return mm !== undefined && distancesMm?.[place]?.some((past) => past < mm);
  });
}

export const notJudgedText = (places: readonly OpenPointId[]) => `Not judged, ${places.map((place) => PLACE_WORDS[place]).join(" and ")}`;

/** The elements at a place differ in size, and with it the least distances of its nodes. */
const NEAREST_SPREAD = 1.5;

/** Says what the hatching on the part is. Its line leads to the corner or edge itself. */
export function NotJudgedLabels({ places, surface, surfaceMesh }: { places: readonly OpenPointId[]; surface: RefObject<ResultSurfaceMesh | null>; surfaceMesh: SolverSurfaceMesh }) {
  return places.map((place) => <NotJudgedLabel key={place} place={place} surface={surface} surfaceMesh={surfaceMesh} />);
}

function NotJudgedLabel({ place, surface, surfaceMesh }: { place: OpenPointId; surface: RefObject<ResultSurfaceMesh | null>; surfaceMesh: SolverSurfaceMesh }) {
  const ends = useRef<THREE.Group>(null);
  const nodes = useMemo(() => {
    const distances = surfaceMesh.distancesMm![place]!;
    const nearest = distances.reduce((least, distance) => Math.min(least, distance), Infinity);
    const onPlace = distances.flatMap((distance, node) => (distance <= NEAREST_SPREAD * nearest ? [node] : []));
    return onPlace.filter((_, index) => index % Math.ceil(onPlace.length / LABEL_ENDS) === 0);
  }, [place, surfaceMesh]);
  const follow = useMemo(() => (mesh: ResultSurfaceMesh) => {
    const { vertexNode } = mesh.buffers.topology;
    nodes.forEach((node, index) => {
      const { position } = ends.current!.children[index]!;
      mesh.shiftOf(vertexNode.indexOf(node), position).add(new THREE.Vector3(...surfaceMesh.nodes[node]!));
    });
  }, [nodes, surfaceMesh]);
  useDrawnShape(surface, follow);
  const label = { id: `not-judged:${place}`, text: notJudgedText([place]) };
  return (
    <group ref={ends} userData={{ openfeaSectionClippable: true }}>
      {nodes.map((node) => <group key={node} position={surfaceMesh.nodes[node]}><SectionCulled anchor={HERE}><LabelPlace position={HERE} label={label} /></SectionCulled></group>)}
    </group>
  );
}
