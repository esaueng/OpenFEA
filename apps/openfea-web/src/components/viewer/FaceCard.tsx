import { addAfterEffect, invalidate, useThree } from "@react-three/fiber";
import { type FormEvent, type MouseEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DisplayFace } from "@openfea/schema";
import { createPortal } from "react-dom";
import { MoreHorizontal, X } from "lucide-react";
import * as THREE from "three";
import { faceCardContent, type FaceAction, runFaceAction } from "../../state/faceActions";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import type { FaceCardPlace } from "../../workspaceViewTypes";
import { MenuButton } from "../ui/PopupMenu";
import { obstaclesIn } from "./annotations/ViewLabels";
import { placeCard } from "./cardPlace";
import { type FaceName, faceNameText } from "./faceNames";
import { viewCubeBox } from "./gizmo/viewCubeLayout";
import "../../styles/face-card.css";

/** A card with more buttons than these in a row would hide the part. */
const MAX_IN_ROW = { phone: 1, wide: 3 };
const MAX_BEHIND = 3;

interface FaceCardProps {
  place: FaceCardPlace;
  /** Its own element, which the anchor in the scene moves. */
  element: RefObject<HTMLDivElement | null>;
  nameOf: (face: DisplayFace) => FaceName;
  /** Opened with the keyboard, which goes on in it. */
  takesFocus: boolean;
  /** On a phone it lies over the sheet, where it covers neither the part nor the face. */
  isPhone: boolean;
  /** Gives the keyboard back to the view. */
  onLeave: () => void;
  /** Shows a face through the part; null ends it. */
  onPoint: (faceId: string | null) => void;
  /** Picks one of the faces behind. */
  onPickBehind: (face: DisplayFace, place: FaceCardPlace, withKeyboard: boolean) => void;
}

/** What can be done with the picked faces, beside the click. */
export function FaceCard({ place, element, nameOf, takesFocus, isPhone, onLeave, onPoint, onPickBehind }: FaceCardProps) {
  const workspace = useWorkspace();
  const { selection } = workspace;
  const state = useWorkspaceState((current) => current);
  const [naming, setNaming] = useState(false);
  const leave = useRef(onLeave);
  leave.current = onLeave;

  useLayoutEffect(() => {
    const card = element.current!;
    if (takesFocus) (card.querySelector<HTMLElement>(".primary") ?? card.querySelector("button"))?.focus();
    const resized = new ResizeObserver(() => invalidate());
    resized.observe(card);
    return () => {
      resized.disconnect();
      if (card.contains(document.activeElement)) leave.current();
    };
  }, [element, takesFocus]);
  useEffect(() => () => onPoint(null), [onPoint]);

  const content = faceCardContent(workspace, state);
  if (!content) return null;
  const { faces, named, actions, extras, others, main, entries } = content;
  const inRow = isPhone ? MAX_IN_ROW.phone : MAX_IN_ROW.wide;
  const own: Omit<FaceName, "label"> = faces.length === 1 ? nameOf(faces[0]!) : { name: `${faces.length} faces` };
  const title = named ? { name: named.name, size: own.size ?? own.name } : own;
  const behind = place.behind.flatMap((id, index) => {
    const face = state.document.displayModel?.faces.find((item) => item.id === id);
    return face ? [{ face, deeper: place.behind.slice(index + 1) }] : [];
  }).slice(0, MAX_BEHIND);
  const moreEntries = entries.slice(inRow);
  const moreBehind = behind.slice(inRow);
  const keys = state.preferences.singleKeyShortcuts;
  const menu = [
    {
      id: "faces",
      label: "Add faces",
      run: () => {
        selection.collectFaces(true);
        onLeave();
      }
    },
    ...others,
    { id: "name", label: named ? "Rename…" : faces.length > 1 ? "Name these faces…" : "Name this face…", run: () => setNaming(true) }
  ];
  const buttonFor = (action: FaceAction) => <ActionButton key={action.id} action={action} main={action.id === main?.id} hint={keys} onRun={() => runFaceAction(workspace, action)} />;

  const card = (
    <div ref={element} className="face-card" role="group" aria-label={`Actions for ${faceNameText(title)}`} onMouseDown={keepFocus}>
      <div className="face-card-actions">
        <p title={faces.map((face) => nameOf(face).label).join(", ")}>
          <strong className={named || faces.length === 1 ? undefined : "face-count"}>{title.name}</strong>
          {title.size ? <span>{title.size}</span> : null}
        </p>
        {isPhone ? <button type="button" className="face-card-close" aria-label="Close the actions" onClick={selection.closeCard}><X size={16} aria-hidden="true" /></button> : null}
        <div className="face-card-buttons">
          {actions.map(buttonFor)}
          <MenuButton label="More for this face" title="More" items={() => menu}><MoreHorizontal size={16} aria-hidden="true" /></MenuButton>
        </div>
        {extras.length ? <div className="face-card-buttons">{extras.map(buttonFor)}</div> : null}
      </div>
      {naming ? <NameForm name={named?.name ?? ""} onSave={(name) => (named ? selection.renameNamedSelection(named.id, name) : selection.createNamedSelection(name))} onClose={() => {
        element.current?.querySelector("button")?.focus();
        setNaming(false);
      }} /> : null}
      {entries.length ? (
        <div className="face-card-row" role="group" aria-label="Already here">
          <span aria-hidden="true">Here:</span>
          {entries.slice(0, inRow).map(({ kind, id, label, detail }) => (
            <button key={id} type="button" title={`Open ${label}`} aria-label={isPhone && detail ? `${label}, ${detail}` : undefined} onClick={() => workspace.openEntryOnPart(kind, id)}><strong>{label}</strong> {isPhone ? null : detail}</button>
          ))}
          {moreEntries.length ? <MenuButton label={`${moreEntries.length} more here`} items={() => moreEntries.map(({ kind, id, label, detail }) => ({ id, label: detail ? `${label}, ${detail}` : label, run: () => workspace.openEntryOnPart(kind, id) }))}>{moreEntries.length} more</MenuButton> : null}
        </div>
      ) : null}
      {behind.length ? (
        <div className="face-card-row" role="group" aria-label="Behind it">
          <span aria-hidden="true">Behind it:</span>
          {behind.slice(0, inRow).map(({ face, deeper }) => (
            <FaceButton key={face.id} face={face} sized={!isPhone || nameOf(face).name === own.name} nameOf={nameOf} onPoint={onPoint} onPick={(event) => onPickBehind(face, { at: place.at, behind: deeper }, event.detail === 0)} />
          ))}
          {moreBehind.length ? <MenuButton label={`${moreBehind.length} more behind it`} items={() => moreBehind.map(({ face, deeper }) => ({ id: face.id, label: faceNameText(nameOf(face)), run: (withKeyboard) => onPickBehind(face, { at: place.at, behind: deeper }, withKeyboard) }))}>+{moreBehind.length}</MenuButton> : null}
        </div>
      ) : null}
    </div>
  );
  return isPhone ? createPortal(card, document.querySelector(".phone-over")!) : card;
}

/** A press beside the controls of the card leaves the keyboard where it is. */
function keepFocus(event: MouseEvent) {
  if (!(event.target as Element).closest("button, input")) event.preventDefault();
}

function ActionButton({ action: { label, detail, key, unavailable }, main, hint, onRun }: { action: FaceAction; main: boolean; hint: boolean; onRun: () => void }) {
  return (
    <button type="button" className={main ? "primary" : undefined} aria-disabled={unavailable ? true : undefined} title={unavailable} aria-keyshortcuts={key && hint ? key : undefined} onClick={onRun}>
      <span>{label}{detail ? <small>{detail}</small> : null}</span>
      {key && hint ? <kbd aria-hidden="true">{key}</kbd> : null}
    </button>
  );
}

function NameForm({ name, onSave, onClose }: { name: string; onSave: (name: string) => string | null; onClose: () => void }) {
  const [text, setText] = useState(name);
  const [problem, setProblem] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.select(), []);
  const save = (event: FormEvent) => {
    event.preventDefault();
    const refused = onSave(text);
    setProblem(refused);
    if (!refused) onClose();
  };
  return (
    <form className="face-card-row" onSubmit={save}>
      <label>Name <input ref={field} value={text} maxLength={80} aria-invalid={problem ? true : undefined} aria-describedby={problem ? "face-name-problem" : undefined} onChange={(event) => setText(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Escape") onClose(); }} /></label>
      <button type="submit">Save</button>
      {problem ? <p id="face-name-problem" role="alert">{problem}</p> : null}
    </form>
  );
}

/** Picks a face that is out of sight. It shows through the part while it is pointed at. */
export function FaceButton({ face, picked, sized = true, nameOf, onPoint, onPick }: { face: DisplayFace; picked?: boolean; sized?: boolean; nameOf: (face: DisplayFace) => FaceName; onPoint: (faceId: string | null) => void; onPick: (event: MouseEvent) => void }) {
  const show = () => onPoint(face.id);
  const hide = () => onPoint(null);
  const name = nameOf(face);
  return <button type="button" aria-pressed={picked} title={name.label} onPointerEnter={show} onPointerLeave={hide} onFocus={show} onBlur={hide} onClick={onPick}>{sized ? faceNameText(name) : name.name}</button>;
}

/** Keeps the card beside its place on the part, after each frame. */
export function FaceCardAnchor({ at, element, compact, isCubeAtTop = false }: { at: readonly [number, number, number]; element: RefObject<HTMLDivElement | null>; compact: boolean; isCubeAtTop?: boolean }) {
  const anchor = useRef<THREE.Group>(null);
  const { camera, gl } = useThree();
  // Ends together with the anchor: a frame can be drawn before other effects do.
  useLayoutEffect(() => {
    const shell = gl.domElement.closest<HTMLElement>(".viewer-shell")!;
    const point = new THREE.Vector3();
    let spot: number | undefined;
    const place = () => {
      const card = element.current;
      if (!card) return;
      const canvas = gl.domElement.getBoundingClientRect();
      const { x, y } = anchor.current!.getWorldPosition(point).project(camera);
      const obstacles = [...obstaclesIn(shell, canvas, card), viewCubeBox(canvas, compact, isCubeAtTop)];
      const next = placeCard({ x: (x + 1) / 2 * canvas.width, y: (1 - y) / 2 * canvas.height }, { width: card.offsetWidth, height: card.offsetHeight }, { width: canvas.width, height: canvas.height, obstacles }, spot);
      spot = next.spot;
      const origin = shell.getBoundingClientRect();
      card.style.transform = `translate(${Math.round(next.x + canvas.left - origin.left)}px, ${Math.round(next.y + canvas.top - origin.top)}px)`;
      card.classList.add("placed");
    };
    return addAfterEffect(place);
  }, [camera, compact, element, gl, isCubeAtTop]);
  return <group ref={anchor} position={at} />;
}
