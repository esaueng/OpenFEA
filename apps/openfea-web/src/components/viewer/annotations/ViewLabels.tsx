import { addAfterEffect, useFrame, useThree } from "@react-three/fiber";
import { Fragment, type RefObject, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { convexOutline, isRunOver, layoutLabels, placeBox, type ScreenBox, type ScreenPoint } from "../../../calloutLabelLayout";
import { COARSE_POINTER_QUERY, matchesMedia } from "../../../hooks/useMediaQuery";
import type { EntryKind } from "../../../state/outline";
import { type Store, useStore } from "../../../state/store";
import type { ThemeMode } from "../../../workspaceViewTypes";
import { orbitTurn, type OrbitTurn, type ViewerOrbitControls } from "../camera/cameraPoses";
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
/** Up to this a label is as wide as a narrow view: half of a phone that lies down. */
const WHOLE_LABEL = 180;
const BESIDE_LABEL = 8;
const widestIn = (width: number) => Math.min(WIDEST_LABEL, Math.max(width * 0.6, Math.min(WHOLE_LABEL, width - BESIDE_LABEL)));
/** How often the labels are asked whether the part hides their place while something moves. After one such time without a move the view rests. */
const LOOK_MS = 200;
const TURN_MS = 420;

const asItIs = <Result,>(work: () => Result) => work();

/** Lays the labels out after each frame in which the camera or the scene has changed. */
export function ViewLabelTracker({ store, playing, interacting, reducedMotion, controlsRef, box, pane, within = asItIs }: {
  store: Store<LabelView>;
  /** While the part moves by itself the labels stand still where it does not reach them, and only their lines follow. */
  playing: boolean;
  /** Someone is turning the view, which ends a turn it makes by itself. */
  interacting: boolean;
  reducedMotion: boolean;
  controlsRef: RefObject<ViewerOrbitControls | null>;
  /** The box of the open entry. It takes the room of the label that it names. */
  box: RefObject<HTMLElement | null>;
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
      const all = labelsOnScreen(found, sight, camera, viewport, widestIn(viewport.width))
        .map((label) => (isTouched ? { ...label, height: TOUCHED_LABEL_HEIGHT, isButton: isButton(label) } : label));
      const boxed = all.find(({ id }) => id === boxId);
      const labels = all.filter((label) => label !== boxed);
      const obstacles = shell ? obstaclesIn(shell, bounds, floating) : [];
      const targets = shell && isTouched ? targetsReachingIn(shell, bounds) : [];
      // Rounded, because the controls let the camera drift by less than anyone sees.
      const cameraPose = [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements].map((value) => Number(value.toFixed(6)));
      const nextView = JSON.stringify([cameraPose, obstacles, targets]);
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
      const room = { ...viewport, outline: swept, obstacles: spot ? [...obstacles, spot] : obstacles, targets, box: boxLabel };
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
          { ...viewport, outline: swept, obstacles: [...obstacles, ...targets], marks: [...arrows, ...all.map(({ place }) => place)], places: labels.map(({ place }) => place) },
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
    const unwatch = shell && watchCards(shell, () => invalidate());
    invalidate();
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
      unwatch?.();
    };
  }, [box, camera, controlsRef, gl, invalidate, pane, playing, scene, store, within]);

  useEffect(() => {
    if (interacting) turn.current = null;
  }, [interacting]);

  useFrame(({ clock }) => {
    const controls = controlsRef.current;
    if (!turn.current || !controls) return;
    turn.current.start ??= clock.elapsedTime;
    const progress = reducedMotion ? 1 : Math.min(1, (clock.elapsedTime - turn.current.start) * 1000 / TURN_MS);
    if (!turn.current.apply(camera, controls, progress)) turn.current = null;
    invalidate();
  });
  return null;
}

/** What else stands over the canvas in the viewer, apart from notes that cover all of it. */
export function obstaclesIn(shell: HTMLElement, canvas: DOMRect, placed?: Element | null): ScreenBox[] {
  return [...shell.children, ...cardsOver(shell)].flatMap((element) => {
    if (element === placed || element.classList.contains("view-labels") || element.querySelector("canvas")) return [];
    const { left, top, width, height } = element.getBoundingClientRect();
    const isOver = left < canvas.right && top < canvas.bottom && left + width > canvas.left && top + height > canvas.top;
    return isOver && width * height > 0 && width * height < canvas.width * canvas.height / 2
      ? [{ x: left - canvas.left, y: top - canvas.top, width, height }]
      : [];
  });
}

/**
 * In a small view the scale is a band above the canvas. For a finger its
 * buttons are larger than they look, and reach over the edge of the canvas,
 * where they would take the press on a label.
 */
export function targetsReachingIn(shell: HTMLElement, canvas: DOMRect): ScreenBox[] {
  return [...shell.querySelectorAll(".legend-band button")].flatMap((button) => {
    const { left, top, right, bottom } = button.getBoundingClientRect();
    const target = getComputedStyle(button, "::after");
    const [across, down] = [target.left, target.bottom].map((inset) => Math.max(0, -parseFloat(inset) || 0)) as [number, number];
    return bottom + down > canvas.top && top < canvas.top
      ? [{ x: left - across - canvas.left, y: top - canvas.top, width: right - left + 2 * across, height: bottom + down - top }]
      : [];
  });
}

/** The notice and the cards stand over the viewer from outside it. */
const cardsOver = (shell: HTMLElement) => [
  ...(shell.parentElement?.querySelectorAll(":scope > .workspace-notice") ?? []),
  ...(shell.closest(".app-shell")?.querySelectorAll("[data-over-part]") ?? [])
];

/** Tells when a card over the viewer comes, goes or changes its size. Nothing in the scene does then. */
function watchCards(shell: HTMLElement, onChange: () => void): () => void {
  const sizes = new ResizeObserver(onChange);
  const observe = () => {
    sizes.disconnect();
    for (const card of cardsOver(shell)) sizes.observe(card);
    onChange();
  };
  const found = new MutationObserver(observe);
  for (const place of shell.closest(".workspace")?.querySelectorAll(".cards, .cards-foot, .viewer-pane") ?? []) found.observe(place, { childList: true });
  observe();
  return () => {
    found.disconnect();
    sizes.disconnect();
  };
}

/** How near the pointer comes to the place of a label for it to show. */
const POINTED_AT = 48;

/** The labels whose place, line or text the pointer is at. */
function usePointedLabels(root: RefObject<HTMLElement | null>, { frame, labels }: LabelView, isOn: boolean): ReadonlySet<string> {
  const [ids, setIds] = useState<readonly string[]>([]);
  const current = useRef({ frame, labels });
  current.current = { frame, labels };
  useEffect(() => {
    const shell = root.current?.parentElement;
    if (!isOn || !shell) return undefined;
    const point = ({ clientX, clientY, buttons }: PointerEvent) => {
      // They would flicker while the part is turned.
      if (buttons) return;
      const bounds = shell.getBoundingClientRect();
      const at = { x: clientX - bounds.left - current.current.frame.x, y: clientY - bounds.top - current.current.frame.y };
      const near = current.current.labels.filter((label) => isAt(label, at)).map(({ id }) => id);
      setIds((before) => (before.join() === near.join() ? before : near));
    };
    const leave = () => setIds([]);
    shell.addEventListener("pointermove", point);
    shell.addEventListener("pointerup", point);
    shell.addEventListener("pointerleave", leave);
    return () => {
      shell.removeEventListener("pointermove", point);
      shell.removeEventListener("pointerup", point);
      shell.removeEventListener("pointerleave", leave);
    };
  }, [isOn, root]);
  return new Set(ids);
}

function isAt({ place, x, y, width, height }: PlacedSceneLabel, at: ScreenPoint): boolean {
  return Math.hypot(at.x - place.x, at.y - place.y) <= POINTED_AT || (at.x >= x && at.x <= x + width && at.y >= y && at.y <= y + height);
}

/** The load or support a label belongs to. */
function entryOf(labelId: string): { kind: EntryKind; id: string } | null {
  const [, kind, id] = /^(load|support):(.+)$/.exec(labelId) ?? [];
  return kind && id ? { kind: kind as EntryKind, id } : null;
}

/** One that opens its load or support, or turns the part to a place on its far side. The others are text. */
const isButton = ({ id, behind }: Pick<PlacedSceneLabel, "id" | "behind">) => entryOf(id) !== null || behind;

/** Only what is past the goal or still open has an edge in its colour. The others are plain cards. */
const isRaised = ({ tone }: SceneLabel) => tone === "over" || tone === "warning";

/** What says no more than the part, its arrows and the scale already do, and no user asked for. */
const canWait = ({ id, label }: PlacedSceneLabel) => !isRaised(label) && !label.asked && !label.caption && (label.peak === true || /^(?:load|support|not-judged):/.test(id));

export function ViewLabels({ store, themeMode, onOpenEntry, onPointing = false }: { store: Store<LabelView>; themeMode: ThemeMode; onOpenEntry: (kind: EntryKind, id: string) => void; /** Those of loads, supports and the highest value show when the pointer comes to their place, or the keyboard to them. */ onPointing?: boolean }) {
  const view = useStore(store, (current) => current);
  const { frame, labels, box, turnTo } = view;
  const root = useRef<HTMLDivElement>(null);
  const pointed = usePointedLabels(root, view, onPointing);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const waits = (label: PlacedSceneLabel) => onPointing && label.id !== box?.id && label.id !== focusedId && !pointed.has(label.id) && canWait(label);
  // A label that was pressed stays a button while it has the focus, also when it is in sight again.
  const [pressed, setPressed] = useState<string | null>(null);
  const colors = SCENE_COLORS[themeMode];
  const { x: left, y: top, width, height } = frame;
  return (
    <div ref={root} className="view-labels" style={{ left, top, width, height }} role="group" aria-label="Labels on the part">
      <svg width={width} height={height} aria-hidden="true">
        {labels.filter((label) => !waits(label)).map((label) => {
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
      {labels.map((placed) => {
        const { id, label, behind, isShort, title, x, y, width: labelled, height: tall } = placed;
        if (id === box?.id) return null;
        const className = waits(placed) ? "view-label waiting" : "view-label";
        const place = { transform: `translate(${Math.round(x)}px, ${Math.round(y)}px)`, width: labelled, height: tall, ...(isRaised(label) ? { borderColor: labelColor(label, colors) } : {}) };
        // The space is for whoever hears or copies the text; on screen there is a gap.
        const text = labelRuns(label, behind && !isShort).map((run) => (
          <Fragment key={run.part}>{" "}<span className={`view-label-${run.part}`} style={run.part === "name" ? { color: labelColor(label, colors) } : undefined}>{run.text}</span></Fragment>
        ));
        const entry = entryOf(id);
        if (!isButton(placed) && pressed !== id) return <span key={id} className={className} style={place} title={title}>{text}</span>;
        const full = title ?? labelTitle(label);
        return (
          <button
            key={id}
            type="button"
            className={className}
            style={place}
            title={entry ? `Open ${full}` : behind ? `${full}. It is on the far side: press to turn the part to it` : title}
            onClick={() => {
              if (entry) return onOpenEntry(entry.kind, entry.id);
              setPressed(id);
              turnTo?.(id);
            }}
            onFocus={() => setFocusedId(id)}
            onBlur={() => {
              setPressed(null);
              setFocusedId(null);
            }}
          >
            {text}
          </button>
        );
      })}
    </div>
  );
}
