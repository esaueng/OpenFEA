import { useFrame, useThree } from "@react-three/fiber";
import { type KeyboardEvent, type PointerEvent, type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import * as THREE from "three";
import type { GizmoViewRequest } from "../camera/cameraPoses";
import "../../../styles/view-cube.css";
import { ARROW_KEYS, CUBE_BOX, CUBE_FACETS, type CubePicture, type CubePoint, facetToward, projectCube } from "./cubeGeometry";

/** Shows the cube as a camera with this orientation sees it. */
export type TurnCube = (orientation: THREE.Quaternion) => void;

/** A press may waver by this many pixels before it is a drag. */
const STILL_A_PRESS = 4;
/** Each with the side at its end. */
const AXES = [{ axis: "x", side: "Left" }, { axis: "y", side: "Front" }, { axis: "z", side: "Top" }] as const;

const nameOf = (facet: number) => `Look from the ${CUBE_FACETS[facet]!.name}`;
const pointsOf = (points: readonly CubePoint[]) => points.map((point) => point.join()).join(" ");

const targetsIn = (cube: SVGSVGElement) => cube.querySelectorAll<SVGPolygonElement>(".cube-target");

/** The facet that the Tab key comes to, and the ring for it. */
function markStop(cube: SVGSVGElement, facet: number, picture: CubePicture | null) {
  for (const [index, target] of targetsIn(cube).entries()) target.setAttribute("tabindex", index === facet ? "0" : "-1");
  cube.querySelector(".cube-focus")!.setAttribute("points", pointsOf(picture?.facets[facet]?.outline ?? []));
}

/** In the scene: turns the cube with the camera. */
export function CubeCamera({ turn, place }: {
  turn: RefObject<TurnCube | null>;
  /** Changes when the cube comes to another place, which no frame would follow by itself. */
  place: string;
}) {
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => invalidate(), [invalidate, place]);
  useFrame(({ camera }) => turn.current?.(camera.quaternion));
  return null;
}

/**
 * The view cube of OpenZCAD: press a side or a corner to look from there, a side that is seen straight on for
 * the one behind it, or drag the cube to turn the view. It is drawn anew in every frame of a turn, so that goes
 * past React.
 */
export function OrientationCube({ turn, onSelectView, onDrag, onDragging }: {
  turn: RefObject<TurnCube | null>;
  onSelectView: (view: GizmoViewRequest) => void;
  /** By how many pixels the pointer went on. */
  onDrag: (x: number, y: number) => void;
  onDragging: (isDragging: boolean) => void;
}) {
  const root = useRef<SVGSVGElement>(null);
  const picture = useRef<CubePicture | null>(null);
  /** The one facet in the order of the Tab key. The arrow keys go on from there. */
  const stop = useRef(0);
  const press = useRef<{ id: number; x: number; y: number; isDrag: boolean } | null>(null);
  const wasDragged = useRef(false);

  useLayoutEffect(() => {
    const svg = root.current!;
    const groups = svg.querySelectorAll<SVGGElement>(".cube-facet");
    const axes = svg.querySelectorAll<SVGGElement>(".cube-axis");
    const letters = svg.querySelectorAll<SVGCircleElement>(".cube-letter");
    const [behind, inFront] = svg.querySelectorAll<SVGGElement>(".cube-axes");
    const shown = new THREE.Quaternion(0, 0, 0, 0);
    turn.current = (orientation) => {
      if (shown.equals(orientation)) return;
      shown.copy(orientation);
      const next = projectCube(orientation);
      picture.current = next;
      for (const [index, group] of groups.entries()) {
        const facet = next.facets[index];
        group.style.display = facet ? "" : "none";
        if (!facet) continue;
        group.style.setProperty("--cube-facing", facet.facing.toFixed(3));
        const target = group.querySelector(".cube-target")!;
        group.querySelector(".cube-face")!.setAttribute("points", pointsOf(facet.outline));
        target.setAttribute("points", pointsOf(facet.target));
        target.setAttribute("aria-label", nameOf(facet.leadsTo));
        group.querySelector(".cube-name")?.setAttribute("transform", `matrix(${facet.matrix!.join(" ")})`);
      }
      for (const [index, group] of axes.entries()) {
        const { isInFront, from, to, letter, opacity } = next.axes[index]!;
        const layer = isInFront ? inFront! : behind!;
        if (group.parentNode !== layer) layer.appendChild(group);
        group.setAttribute("opacity", String(opacity));
        for (const [name, value] of Object.entries({ x1: from[0], y1: from[1], x2: to[0], y2: to[1] })) group.querySelector("line")!.setAttribute(name, String(value));
        for (const [name, value] of Object.entries({ x: letter[0], y: letter[1] })) group.querySelector("text")!.setAttribute(name, String(value));
        for (const [name, value] of Object.entries({ cx: letter[0], cy: letter[1] })) letters[index]!.setAttribute(name, String(value));
        letters[index]!.style.display = opacity > 0 ? "" : "none";
      }
      if (next.facets[stop.current]) return markStop(svg, stop.current, next);
      // The facet with the focus has turned away, and the focus stays on the cube.
      const hadFocus = svg.contains(document.activeElement);
      const facing = next.facets.map((facet) => facet?.facing ?? 0);
      stop.current = facing.indexOf(Math.max(...facing));
      markStop(svg, stop.current, next);
      if (hadFocus) targetsIn(svg)[stop.current]!.focus({ preventScroll: true });
    };
    return () => { turn.current = null; };
  }, [turn]);

  const endPress = () => {
    const isDrag = press.current?.isDrag === true;
    press.current = null;
    if (!isDrag) return;
    // The click that ends a drag comes at once.
    window.setTimeout(() => { wasDragged.current = false; });
    onDragging(false);
  };
  const latestEnd = useRef(endPress);
  useLayoutEffect(() => { latestEnd.current = endPress; });
  useEffect(() => () => latestEnd.current(), []);

  /** Another finger does not end the drag. */
  const letGo = (event: PointerEvent) => {
    if (press.current?.id === event.pointerId) endPress();
  };

  const startPress = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    endPress();
    wasDragged.current = false;
    press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, isDrag: false };
    // On the facet, or its click would come to the whole cube.
    (event.target as Element).setPointerCapture(event.pointerId);
  };

  const movePress = (event: PointerEvent<SVGSVGElement>) => {
    const from = press.current;
    if (from?.id !== event.pointerId) return;
    const [x, y] = [event.clientX - from.x, event.clientY - from.y];
    if (!from.isDrag) {
      if (Math.hypot(x, y) < STILL_A_PRESS) return;
      from.isDrag = wasDragged.current = true;
      // The facet can turn away under the pointer.
      event.currentTarget.setPointerCapture(event.pointerId);
      onDragging(true);
    }
    [from.x, from.y] = [event.clientX, event.clientY];
    onDrag(x, y);
  };

  /** Not for the click that ends a drag. */
  const click = (facet: number) => {
    if (!wasDragged.current) lookFrom(facet);
  };

  const lookFrom = (facet: number) => {
    const { normal, side } = CUBE_FACETS[picture.current?.facets[facet]?.leadsTo ?? facet]!;
    onSelectView({ direction: normal, up: side?.up });
  };

  const handleKey = (event: KeyboardEvent, facet: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const direction = ARROW_KEYS[event.key];
    if (direction && picture.current) {
      const next = facetToward(picture.current, facet, direction);
      if (next !== null) targetsIn(root.current!)[next]!.focus();
    } else if (event.key === "Enter" || event.key === " ") {
      lookFrom(facet);
    } else {
      return;
    }
    event.preventDefault();
  };

  return (
    <div className="view-cube" role="toolbar" aria-label="View cube" title="Drag to turn the view. Click a side or a corner to look from there.">
      <svg
        ref={root}
        viewBox={`0 0 ${CUBE_BOX} ${CUBE_BOX}`}
        onPointerDown={startPress}
        onPointerMove={movePress}
        onPointerUp={letGo}
        onPointerCancel={letGo}
        onLostPointerCapture={(event) => { if (event.target === event.currentTarget) letGo(event); }}
      >
        {/* The letters lead to the side at the end of their axis. A facet that comes over one takes the press. */}
        {AXES.map(({ axis, side }) => <circle key={axis} className="cube-letter" r="10" aria-hidden="true" onClick={() => click(CUBE_FACETS.findIndex((facet) => facet.side?.label === side))} />)}
        {/* The facets cover what lies in this layer, up to the outline of the cube. */}
        <g className="cube-axes" aria-hidden="true">
          {AXES.map(({ axis }) => (
            <g key={axis} className={`cube-axis ${axis}`}>
              <line />
              <text>{axis.toUpperCase()}</text>
            </g>
          ))}
        </g>
        {CUBE_FACETS.map((facet, index) => (
          <g key={facet.name} className={`cube-facet${facet.side ? "" : " corner"}`} style={{ display: "none" }}>
            <polygon className="cube-face" />
            {facet.side ? <text className="cube-name" aria-hidden="true">{facet.side.label}</text> : null}
            <polygon
              className="cube-target"
              role="button"
              tabIndex={-1}
              aria-label={nameOf(index)}
              onClick={() => click(index)}
              onFocus={() => {
                stop.current = index;
                markStop(root.current!, index, picture.current);
              }}
              onKeyDown={(event) => handleKey(event, index)}
            />
          </g>
        ))}
        <g className="cube-axes" aria-hidden="true" />
        <polygon className="cube-focus" />
      </svg>
    </div>
  );
}
