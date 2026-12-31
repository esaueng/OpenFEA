import { onTestFinished } from "vitest";
import { createRef } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { StudySchema, type Constraint, type DisplayFace, type DisplayModel, type Load, type Project, type Study } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";
import { faceSelectionForFace } from "../../../namedSelections";
import { entryOf, type EntryRef } from "../../../state/entryCommands";
import { openDocument } from "../../../state/projectDocument";
import { createStore } from "../../../state/store";
import { activeStudyOf } from "../../../state/testSupport";
import { createWorkspace, useWorkspaceState, WorkspaceContext } from "../../../state/workspace";
import { initialWorkspaceState } from "../../../state/workspaceState";
import type { UnitSystem } from "../../../unitDisplay";
import { NO_LABELS } from "../../viewer/annotations/ViewLabels";
import { EntryBox } from "../../viewer/EntryBox";
import { InspectorPane } from "../../workspace/InspectorPane";

export const face = (id: string, label: string, normal: DisplayFace["normal"], patch: Partial<DisplayFace> = {}): DisplayFace => ({ id, label, color: "#fff", center: [0, 0, 0], normal, stressValue: 0, area: 1000, surfaceType: "planar", ...patch });
export const top = face("top", "Top face", [0, 0, 1]);
export const side = face("side", "Side face", [1, 0, 0], { center: [7, 8, 9] });
export const bore = face("bore", "Bore", [1e-17, 0, 0], { surfaceType: "cylindrical" });
export const part: DisplayModel = { id: "display-uploaded", name: "part.step", bodyCount: 1, faces: [top, side, bore] };

export const load = (id: string, type: Load["type"], parameters: Record<string, unknown>, selectionRef = "s-top"): Load => ({ id, type, selectionRef, parameters: { label: id, ...parameters }, status: "complete" });
export const support = (id: string, type: Constraint["type"], parameters: Record<string, unknown> = {}, selectionRef = "s-top"): Constraint => ({ id, type, selectionRef, parameters: { label: id, ...parameters }, status: "complete" });

/** A study of the part, which knows each of its faces as `s-<face id>`. */
export function studyWith(patch: Record<string, unknown> = {}, { faces }: DisplayModel = part): Study {
  const type = (patch.type ?? "static_stress") as Study["type"];
  return StudySchema.parse({
    id: "study", projectId: "p", name: "Static", type,
    geometryScope: [{ bodyId: "body", entityType: "body", entityId: "body", label: "Body" }],
    materialAssignments: [], contacts: [], constraints: [], loads: [], solverSettings: STUDY_TYPES[type]?.defaultSettings() ?? {}, validation: [], runs: [],
    meshSettings: { preset: "medium", status: "not_started" },
    namedSelections: [
      { id: "s-body", name: "Body", entityType: "body", geometryRefs: [{ bodyId: "body", entityType: "body", entityId: "body", label: "Body" }], fingerprint: "body" },
      ...faces.map(({ id, label }) => ({ id: `s-${id}`, name: label, entityType: "face", geometryRefs: [{ bodyId: "body", entityType: "face", entityId: id, label }], fingerprint: id }))
    ],
    ...patch
  });
}

/** The side panel, and with `box` the box at the arrow, on a real workspace: what is done on screen is stored in the study it reads. */
export function showPart(study: Study, { displayModel = part, unitSystem = "SI", openEntry = null, step = openEntry?.kind === "support" ? "supports" : "loads", others = [], box = false }: {
  displayModel?: DisplayModel;
  unitSystem?: UnitSystem;
  step?: "supports" | "loads" | "model";
  openEntry?: EntryRef | null;
  others?: Study[];
  box?: boolean;
} = {}) {
  const project: Project = { id: "p", name: "Part", schemaVersion: "0.1.0", unitSystem, geometryFiles: [], studies: [study, ...others], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
  const workspace = createWorkspace();
  const { store, selection, documents } = workspace;
  store.update(() => initialWorkspaceState({ document: openDocument(project, displayModel), navigation: { homeRequested: false, activeStep: step, openEntry: null } }));
  if (openEntry) selection.openEntry(openEntry.kind, openEntry.id);
  const element = createRef<HTMLDivElement>();
  const labels = createStore(NO_LABELS);
  function Screen() {
    const { document, navigation: { openEntry: open } } = useWorkspaceState((state) => state);
    const shown = document.project!.studies.find(({ id }) => id === document.activeStudyId)!;
    return (
      <>
        <InspectorPane project={document.project!} displayModel={document.displayModel!} study={shown} />
        {box && open ? <EntryBox key={open.id} entryRef={open} element={element} labels={labels} /> : null}
      </>
    );
  }
  const view = render(<WorkspaceContext value={workspace}><Screen /></WorkspaceContext>);
  return {
    ...workspace,
    unmount: view.unmount,
    study: () => activeStudyOf(workspace),
    entry: (ref: EntryRef) => entryOf(activeStudyOf(workspace), ref),
    openEntry: () => store.getState().navigation.openEntry,
    status: () => store.getState().messages.status,
    steps: () => store.getState().document.undo.length,
    pick: (picked: DisplayFace) => selection.pickFace(picked),
    /** A click with Ctrl on a face in the view. */
    toggle: (picked: DisplayFace) => selection.pickFace(picked, undefined, undefined, { intent: "toggle" }),
    undo: documents.undo,
    refOf: (faceId: string) => faceSelectionForFace(activeStudyOf(workspace), faceId)?.id
  };
}

export const L1: EntryRef = { kind: "load", id: "L1" };
export const FS1: EntryRef = { kind: "support", id: "FS 1" };

export const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
export const field = (name: string | RegExp) => screen.getByRole<HTMLInputElement>("textbox", { name });
/** The types of the worker narrow HTMLSelectElement so that the queries refuse it. */
export const select = (name: string | RegExp) => screen.getByLabelText(name) as HTMLElement & Pick<HTMLSelectElement, "value" | "options" | "selectedOptions">;
export const type = (name: string | RegExp, text: string) => fireEvent.change(field(name), { target: { value: text } });
/** In the frame of a phone the form itself has the way back. */
export function onPhone(): void {
  const { happyDOM, innerWidth: width, innerHeight: height } = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void }; innerWidth: number; innerHeight: number };
  happyDOM.setViewport({ width: 390, height: 844 });
  onTestFinished(() => happyDOM.setViewport({ width, height }));
}
/** Types into a field and leaves it. */
export function enter(name: string | RegExp, text: string): void {
  type(name, text);
  fireEvent.blur(field(name));
}
export const choose = (name: string | RegExp, value: string) => fireEvent.change(select(name), { target: { value } });
export const choices = (name: string | RegExp) => [...select(name).options].map(({ value }) => value);
const directions = () => within(screen.getByRole("group", { name: "Direction" }));
/** A button of the direction in the form. */
export const direction = (name: string) => directions().getByRole<HTMLButtonElement>("button", { name });
const namesOf = (items: readonly HTMLElement[]) => items.map((item) => item.getAttribute("aria-label") ?? item.textContent);
export const directionNames = ({ disabled }: { disabled?: true } = {}) => namesOf(directions().getAllByRole<HTMLButtonElement>("button").filter((item) => !disabled || item.disabled));
export const chosenDirection = () => namesOf(directions().queryAllByRole("button", { pressed: true }));
/** Takes an item from the menu of a button. */
export function takeFrom(menu: string, item: string | RegExp): void {
  fireEvent.click(button(menu));
  fireEvent.click(screen.getByRole("menuitem", { name: item }));
}
