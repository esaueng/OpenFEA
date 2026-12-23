import type { DisplayFace, Study, SupportedConstraintType, SupportedLoadType } from "@openfea/schema";
import { CONSTRAINT_DEFINITIONS, LOAD_DEFINITIONS, selectionRefsFor, STUDY_TYPES } from "@openfea/study-core";
import { bearingAxis } from "../bearingFaces";
import { isLocalSizableFace } from "../meshLocalSizing";
import { managedNamedSelections, selectionFaceIds } from "../namedSelections";
import { navigateToStep } from "./navigation";
import type { EntryKind } from "./outline";
import { say } from "./runtime";
import { facesThatStay } from "./studyEdit";
import type { Workspace } from "./workspace";
import { NEW_LOAD, patchSlice, studyOf, type WorkspaceState } from "./workspaceState";

/** One thing that can be done with the picked faces. */
export interface FaceAction {
  id: string;
  label: string;
  /** What the label alone does not say. */
  detail?: string;
  key?: string;
  /** Why it cannot be done here. */
  unavailable?: string;
  run: () => void;
}

export interface FaceCardContent {
  faces: DisplayFace[];
  /** The name the user gave exactly these faces. */
  named: { id: string; name: string } | null;
  /** On the card itself; the others are in its menu. */
  actions: FaceAction[];
  others: FaceAction[];
  /** What Enter does. */
  main: FaceAction | undefined;
  /** The supports and loads that act on these faces. */
  entries: Array<{ kind: EntryKind; id: string; label: string; detail: string | undefined }>;
}

type EntryType = SupportedConstraintType | SupportedLoadType;
type FaceWorkspace = Pick<Workspace, "store" | "select" | "edits" | "documents" | "selection" | "viewer">;

/** These stand on the card itself. The keys say what they do in a structural and in a thermal study. */
const ON_CARD: Partial<Record<EntryType, string | undefined>> = { fixed: "S", force: "F", pressure: "P", prescribed_temperature: "S", convection: undefined, heat_flux: "F" };

/** What the card of the picked faces shows. Null while none is picked. */
export function faceCardContent(workspace: FaceWorkspace, state: WorkspaceState): FaceCardContent | null {
  const { select, documents, selection, viewer } = workspace;
  const study = studyOf(state);
  const { displayModel } = state.document;
  const faceIds = select.workingFaceIds(state);
  if (!study || !displayModel || !faceIds.length) return null;
  const faces = faceIds.flatMap((id) => displayModel.faces.find((face) => face.id === id) ?? []);
  const { activeStep } = state.navigation;
  const entries = entriesOnFaces(workspace, state, study, faceIds);
  const holder = entries.find(({ kind }) => kind === "support");
  const { constraintTypes, loadTypes } = STUDY_TYPES[study.type];
  const action = (kind: EntryKind, type: EntryType, label: string): FaceAction => ({ id: type, label, key: ON_CARD[type], run: () => openForm(workspace, kind, type) });
  const offered = [
    ...constraintTypes.map((type) => type === "fixed"
      ? { ...action("support", type, "Hold"), unavailable: holder && `${holder.label} already acts here. Click it to change it.`, run: () => documents.holdFaces(faces) }
      : action("support", type, CONSTRAINT_DEFINITIONS[type].label)),
    ...loadTypes
      .filter((type) => LOAD_DEFINITIONS[type].selection === "face" && (!LOAD_DEFINITIONS[type].acrossCylinder || bearingAxis(faces) !== null))
      .map((type) => action("load", type, LOAD_DEFINITIONS[type].label)),
    ...(faces.length === 1 && isLocalSizableFace(faces[0]) ? [{ id: "local_size", label: "Finer mesh here", run: () => openForm(workspace, "mesh", "local_size") }] : [])
  ];
  const probe = activeStep === "results" ? state.selection.card?.probe : undefined;
  const first = moveAction(workspace, state, study, faceIds) ?? (probe && {
    id: "read",
    label: "Read the value here",
    run: () => {
      viewer.addProbe(probe);
      selection.releasePicks();
    }
  });
  const usual = { supports: constraintTypes[0], loads: state.drafts.loadType, mesh: "local_size" }[activeStep as string];
  // Elsewhere, Enter answers what the strip asks.
  const asked = { support: constraintTypes[0], load: state.drafts.loadType }[select.gaps(state)[0]?.missing as string];
  const main = first ?? offered.find(({ id }) => id === (usual ?? asked));
  const isOnCard = ({ id }: FaceAction) => id in ON_CARD || id === main?.id;
  return {
    faces,
    named: managedNamedSelections(study).find(({ id }) => {
      const members = new Set(selectionFaceIds(study, id));
      return members.size === faceIds.length && faceIds.every((faceId) => members.has(faceId));
    }) ?? null,
    actions: [...(first ? [first] : []), ...offered.filter(isOnCard)],
    others: offered.filter((item) => !isOnCard(item)),
    main,
    entries
  };
}

/** Does it, or says why not. */
export function runFaceAction(workspace: Pick<Workspace, "store">, { unavailable, run }: FaceAction): void {
  if (unavailable) say(workspace, unavailable);
  else run();
}

/** False when the key does nothing to the picked faces. Without a card, those of the entry that is open or of a connection were not picked for something new. */
export function runFaceKey(workspace: FaceWorkspace, key: string): boolean {
  const state = workspace.store.getState();
  const { activeStep, openEntry } = state.navigation;
  if ((openEntry || activeStep === "connections") && !state.selection.card) return false;
  const action = faceCardContent(workspace, state)?.actions.find((item) => item.key?.toLowerCase() === key);
  if (action) runFaceAction(workspace, action);
  return Boolean(action);
}

function entriesOnFaces({ select }: FaceWorkspace, state: WorkspaceState, study: Study, faceIds: readonly string[]): FaceCardContent["entries"] {
  return select.outline(state).flatMap(({ target, label, detail }) => {
    if (target.kind !== "support" && target.kind !== "load") return [];
    const { kind, entryId: id } = target;
    return facesOfEntry(study, kind, id).some((faceId) => faceIds.includes(faceId)) ? [{ kind, id, label, detail }] : [];
  });
}

/** The faces an entry acts on, with the opposing face of a bolt preload. */
function facesOfEntry(study: Study, kind: EntryKind, id: string): string[] {
  const entry = (kind === "support" ? study.constraints : study.loads).find((item) => item.id === id);
  const refs = entry ? [...selectionRefsFor(entry), entry.parameters.secondarySelectionRef] : [];
  return refs.flatMap((ref) => (typeof ref === "string" ? selectionFaceIds(study, ref) : []));
}

/** Puts the entry that is open for editing on the picked face, unless it acts there or has no place on a face. */
function moveAction({ edits, select, selection }: FaceWorkspace, state: WorkspaceState, study: Study, faceIds: readonly string[]): FaceAction | undefined {
  const { openEntry } = state.navigation;
  const row = select.openRow(state);
  if (!openEntry || !row) return undefined;
  const ownFaces = facesOfEntry(study, openEntry.kind, openEntry.id);
  const entry = (openEntry.kind === "support" ? study.constraints : study.loads).find(({ id }) => id === openEntry.id);
  if (!entry || !ownFaces.length || entry.type === "gravity" || ownFaces.includes(faceIds[0]!)) return undefined;
  return {
    id: "move",
    label: `Move ${row.label} here`,
    detail: facesThatStay(entry) ?? undefined,
    run: () => {
      edits.moveEntry();
      selection.closeCard();
    }
  };
}

const SECTION = { support: "supports", load: "loads", mesh: "mesh" } as const;

/** Opens the form for something new on the picked faces, with the cursor in its size. */
function openForm({ store, edits }: FaceWorkspace, kind: keyof typeof SECTION, type: EntryType | "local_size"): void {
  const { navigation: { activeStep, openEntry }, selection } = store.getState();
  const step = SECTION[kind];
  const payloadObject = type === "gravity" ? selection.card?.payloadObject : undefined;
  const open = () => store.update((state) => {
    const loadType = kind === "load" && type !== state.drafts.loadType ? type as SupportedLoadType : null;
    const picks = { ...selection, card: null, ...(payloadObject ? { payloadObject, loadPoint: payloadObject.center } : {}) };
    return patchSlice({ ...navigateToStep(state, step), selection: picks }, "drafts", {
      askedForm: type,
      ...(loadType ? { ...NEW_LOAD, loadType, loadValue: LOAD_DEFINITIONS[loadType].quantities[0]!.defaultValue } : {})
    });
  });
  if (step === activeStep && !openEntry) open();
  else edits.finishStep(open, { usesPick: true });
}
