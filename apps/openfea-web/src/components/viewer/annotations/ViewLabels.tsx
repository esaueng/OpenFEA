import { addAfterEffect, useFrame, useThree } from "@react-three/fiber";
import { Fragment, type RefObject, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { convexOutline, isRunOver, layoutLabels, placeBox, type ScreenBox, type ScreenPoint } from "../../../calloutLabelLayout";
import { COARSE_POINTER_QUERY, matchesMedia } from "../../../hooks/useMediaQuery";
import type { EntryKind } from "../../../state/outline";
import { type Store, useStore } from "../../../state/store";
import type { ThemeMode } from "../../../workspaceViewTypes";
import { orbitTurn, type OrbitTurn, type ViewerOrbitControls } from "../camera/cameraPoses";
import { viewCubeBox } from "../gizmo/viewCubeLayout";
import { SCENE_COLORS } from "../sceneColors";
import { arrowsOnScreen, drawnOutline, isHidden, labelColor, labelRuns, labelsOf, labelsOnScreen, type LabelSight, labelTitle, leaderOf, placeOnScreen, type PlacedSceneLabel, type SceneLabel, sightOf } from "./sceneLabels";

export interface LabelView {
  /** Where the canvas stands in the viewer. */
  frame: ScreenBox;
  labels: PlacedSceneLabel[];
  /** The place of the box that stands for one of the labels. */
  box?: ScreenPoint & { id: string };
  /** Turns the view until the place of a label is in sight. */
  turnTo?: (id: string) => void;
}
export const NO_LABELS: LabelView = { frame: { x: 0, y: 0, width: 0, height: 0 }, labels: [] };

/** Of two labels one over the other a finger then finds each: their targets, in results.css, end where the next label begins. */
const TOUCHED_LABEL_HEIGHT = 28;
const WIDEST_LABEL = 250;
/** How often the labels are asked whether the part hides their place while something moves. After one such time without a move the view rests. */
const LOOK_MS = 200;
const TURN_MS = 420;

const asItIs = <Result,>(work: () => Result) => work();

/** Lays the labels out after each frame in which the camera or the scene has changed. */
export function ViewLabelTracker({ store, compact, playing, interacting, reducedMotion, controlsRef, box, hasViewCube, pane, within = asItIs }: {
  store: Store<LabelView>;
  compact: boolean;
  /** While the part moves by itself the labels stand still where it does not reach them, and only their lines follow. */
  playing: boolean;
  /** Someone is turning the view, which ends a turn it makes by itself. */
  interacting: boolean;
  reducedMotion: boolean;
  controlsRef: RefObject<ViewerOrbitControls | null>;
  /** The box of the open entry. It takes the room of the label that it names. */
  box: RefObject<HTMLElement | null>;
  hasViewCube: boolean;
  /** Another canvas that shows a picture of this scene, which is there `within` a call only. */
  pane?: HTMLCanvasElement;
  within?: <Result>(work: () => Result) => Result;
}) {
  const { camera, gl, invalidate, scene } = useThree();
  const turn = useRef<OrbitTurn & { start: number | null } | null>(null);

  useEffect(() => {
    let sight: LabelSight = new Map();
    let inputs = "";
    let view = "";
    let shown = "";
    /** Where the part has been since it began to play. */
    let swept: ScreenPoint[] = [];
    let state: "moved" | "still" | "settled" = "settled";
    let timer: number | undefined;
    const canvas = pane ?? gl.domElement;
    const shell = canvas.closest<HTMLElement>(".viewer-shell");

    const update = (motion: "turning" | "resting") => {
      const found = labelsOf(scene);
      if ([...found.keys()].some((id) => !sight.has(id))) sight = sightOf(found, scene, camera, sight);
      const bounds = canvas.getBoundingClientRect();
      const viewport = { width: bounds.width, height: bounds.height };
      const floating = box.current;
      const boxId = floating?.dataset.label;
      const boxSize = { width: floating?.offsetWidth ?? 0, height: floating?.offsetHeight ?? 0 };
      const isTouched = matchesMedia(COARSE_POINTER_QUERY);
      const all = labelsOnScreen(found, sight, camera, viewport, Math.min(WIDEST_LABEL, viewport.width * 0.6))
        .map((label) => (isTouched ? { ...label, height: TOUCHED_LABEL_HEIGHT } : label));
      const boxed = all.find(({ id }) => id === boxId);
      const labels = all.filter((label) => label !== boxed);
      const obstacles = [...(shell ? obstaclesIn(shell, bounds, floating) : []), ...(hasViewCube ? [viewCubeBox(viewport, compact)] : [])];
      // Rounded, because the controls let the camera drift by less than anyone sees.
      const cameraPose = [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements].map((value) => Number(value.toFixed(6)));
      const nextView = JSON.stringify([cameraPose, obstacles]);
      const nextShown = JSON.stringify(all.map(({ id, behind }) => [id, behind]));
      const arrows = arrowsOnScreen(scene, camera, viewport);
      const outline = convexOutline([...drawnOutline(scene, camera, viewport), ...arrows]);
      const nextInputs = JSON.stringify([nextView, outline.map(({ x, y }) => [Math.round(x), Math.round(y)]), all, boxId, boxSize]);
      if (nextInputs === inputs && motion === "turning") return;
      const { labels: labelsBefore, box: boxBefore } = store.getState();
      const before = labelsBefore.filter(({ id }) => id !== boxId);
      const still = playing && nextView === view;
      swept = still ? convexOutline([...swept, ...outline]) : outline;
      const origin = shell?.getBoundingClientRect() ?? bounds;
      const frame = { x: bounds.left - origin.left, y: bounds.top - origin.top, ...viewport };
      const spot = boxSpot();
      const boxLabel = boxed && spot ? { ...boxed, ...spot, side: "over" as const, shift: 0 } : undefined;
      const room = { ...viewport, outline: swept, obstacles: spot ? [...obstacles, spot] : obstacles, box: boxLabel };
      const placed = still && nextShown === shown && !before.some((label) => isRunOver(label, swept))
        ? before.map((label) => ({ ...label, ...labels.find(({ id }) => id === label.id)! }))
        : layoutLabels(labels, room, before, motion);
      store.update((current) => ({
        ...current,
        frame,
        labels: boxLabel ? [...placed, boxLabel] : placed,
        box: boxId && spot ? { id: boxId, x: spot.x + frame.x, y: spot.y + frame.y } : undefined
      }));

      /** The box is placed first, and the labels go round it. */
      function boxSpot(): ReturnType<typeof placeBox> | null {
        const end = boxId && found.get(boxId)?.ends[sight.get(boxId)?.end ?? 0];
        if (!end) return null;
        return placeBox(
          { place: boxed?.place ?? placeOnScreen(end, camera, viewport) ?? { x: viewport.width / 2, y: 0 }, ...boxSize },
          { ...viewport, outline: swept, obstacles, marks: [...arrows, ...all.map(({ place }) => place)], places: labels.map(({ place }) => place) },
          boxBefore?.id === boxId ? { x: boxBefore.x - frame.x, y: boxBefore.y - frame.y } : undefined,
          motion
        );
      }
      [inputs, view, shown, state] = [nextInputs, nextView, nextShown, motion === "turning" ? "moved" : "settled"];
    };

    const look = () => within(() => {
      timer = undefined;
      const seen = sightOf(labelsOf(scene), scene, camera, sight);
      const changed = [...seen].some(([id, { end, behind }]) => sight.get(id)?.end !== end || sight.get(id)?.behind !== behind);
      sight = seen;
      if (state === "still") update("resting");
      else if (changed) update("turning");
      if (state === "settled") return;
      state = "still";
      timer = window.setTimeout(look, LOOK_MS);
    });

    const afterFrame = () => {
      within(() => update("turning"));
      timer ??= window.setTimeout(look, LOOK_MS);
    };

    const turnTo = (id: string) => {
      const controls = controlsRef.current;
      const end = labelsOf(scene).get(id)?.ends[0];
      if (!controls || !end) return;
      const place = end.getWorldPosition(new THREE.Vector3());
      turn.current = { ...within(() => orbitTurn(camera, controls.target, (eye) => !isHidden(place, eye, scene))), start: null };
      invalidate();
    };
    store.update((state) => ({ ...state, turnTo }));
    const unsubscribe = addAfterEffect(afterFrame);
    invalidate();
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [box, camera, compact, controlsRef, gl, invalidate, hasViewCube, pane, playing, scene, store, within]);

  useEffect(() => {
    if (interacting) turn.current = null;
  }, [interacting]);

  useFrame(({ clock }) => {
    const controls = controlsRef.current;
    if (!turn.current || !controls) return;
    turn.current.start ??= clock.elapsedTime;
    const progress = reducedMotion ? 1 : Math.min(1, (clock.elapsedTime - turn.current.start) * 1000 / TURN_MS);
    turn.current.apply(camera, controls, progress);
    if (progress === 1) turn.current = null;
    invalidate();
  });
  return null;
}

/** What else stands over the canvas in the viewer, apart from notes that cover all of it. */
export function obstaclesIn(shell: HTMLElement, canvas: DOMRect, placed?: Element | null): ScreenBox[] {
  // A notice stands over the viewer from outside it.
  const notices = shell.parentElement?.querySelectorAll(":scope > .workspace-notice") ?? [];
  return [...shell.children, ...notices].flatMap((element) => {
    if (element === placed || element.classList.contains("view-labels") || element.querySelector("canvas")) return [];
    const { left, top, width, height } = element.getBoundingClientRect();
    return width * height > 0 && width * height < canvas.width * canvas.height / 2
      ? [{ x: left - canvas.left, y: top - canvas.top, width, height }]
      : [];
  });
}

/** The load or support a label belongs to. */
function entryOf(labelId: string): { kind: EntryKind; id: string } | null {
  const [, kind, id] = /^(load|support):(.+)$/.exec(labelId) ?? [];
  return kind && id ? { kind: kind as EntryKind, id } : null;
}

/** Only what is past the goal or still open has an edge in its colour. The others are plain cards. */
const isRaised = ({ tone }: SceneLabel) => tone === "over" || tone === "warning";

export function ViewLabels({ store, themeMode, onOpenEntry }: { store: Store<LabelView>; themeMode: ThemeMode; onOpenEntry: (kind: EntryKind, id: string) => void }) {
  const { frame, labels, box, turnTo } = useStore(store, (view) => view);
  // A label that was pressed stays a button while it has the focus, also when it is in sight again.
  const [pressed, setPressed] = useState<string | null>(null);
  const colors = SCENE_COLORS[themeMode];
  const { x: left, y: top, width, height } = frame;
  return (
    <div className="view-labels" style={{ left, top, width, height }} role="group" aria-label="Labels on the part">
      <svg width={width} height={height} aria-hidden="true">
        {labels.map((label) => {
          const [start, end] = leaderOf(label);
          const line = { x1: start.x, y1: start.y, x2: end.x, y2: end.y };
          const ring = label.label.peak && { cx: label.place.x, cy: label.place.y, r: 5, strokeDasharray: label.behind ? "3 3" : undefined };
          return [colors.ground, labelColor(label.label, colors)].map((stroke, over) => (
            <g key={`${label.id}${over}`} stroke={stroke} strokeWidth={over ? 1.25 : 3.5} fill="none">
              <line {...line} />
              {ring && <circle {...ring} />}
            </g>
          ));
        })}
      </svg>
      {labels.map(({ id, label, behind, title, x, y, width: labelled, height: tall }) => {
        if (id === box?.id) return null;
        const place = { transform: `translate(${Math.round(x)}px, ${Math.round(y)}px)`, width: labelled, height: tall, ...(isRaised(label) ? { borderColor: labelColor(label, colors) } : {}) };
        // The space is for whoever hears or copies the text; on screen there is a gap.
        const text = labelRuns(label, behind).map((run) => (
          <Fragment key={run.part}>{" "}<span className={`view-label-${run.part}`} style={run.part === "name" ? { color: labelColor(label, colors) } : undefined}>{run.text}</span></Fragment>
        ));
        const entry = entryOf(id);
        if (!entry && !behind && pressed !== id) return <span key={id} className="view-label" style={place} title={title}>{text}</span>;
        const full = title ?? labelTitle(label);
        return (
          <button
            key={id}
            type="button"
            className="view-label"
            style={place}
            title={entry ? `Open ${full}` : behind ? `${full}. It is on the far side: press to turn the part to it` : title}
            onClick={() => {
              if (entry) return onOpenEntry(entry.kind, entry.id);
              setPressed(id);
              turnTo?.(id);
            }}
            onBlur={() => setPressed(null)}
          >
            {text}
          </button>
        );
      })}
    </div>
  );
}
