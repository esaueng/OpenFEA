import type { DisplayFace, DisplayModel, Study } from "@openfea/schema";
import { boundaryDefinition, CONSTRAINT_DEFINITIONS, LOAD_DEFINITIONS, selectionRefsFor, STUDY_TYPES } from "@openfea/study-core";
import { bearingAxis } from "../bearingFaces";
import { isLocalSizableFace } from "../meshLocalSizing";
import { managedNamedSelections, selectionFaceIds } from "../namedSelections";
import { addFacesToEntry, entryOf, placeProblem, type EntryType } from "./entryCommands";
import { navigateToStep } from "./navigation";
import type { EntryKind } from "./outline";
import { say } from "./runtime";
import { facesThatStay } from "./studyEdit";
import type { Workspace } from "./workspace";
import { patchSlice, studyOf, type WorkspaceState } from "./workspaceState";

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
  /** What this place alone offers: something with the open entry, or the value of the result here. */
  extras: FaceAction[];
  others: FaceAction[];
  /** What Enter does. */
  main: FaceAction | undefined;
  /** The supports and loads that act on these faces. */
  entries: Array<{ kind: EntryKind; id: string; label: string; detail: string | undefined }>;
}

type FaceWorkspace = Pick<Workspace, "store" | "select" | "edits" | "entries" | "selection" | "viewer" | "showForm">;

/** These stand on the card itself. The keys say what they do in a structural and in a thermal study. */
const ON_CARD: Partial<Record<EntryType, string | undefined>> = { fixed: "S", force: "F", pressure: "P", prescribed_temperature: "S", convection: undefined, heat_flux: "F" };

/** What the card of the picked faces shows. Null while none is picked. */
export function faceCardContent(workspace: FaceWorkspace, state: WorkspaceState): FaceCardContent | null {
  const { select, entries: { add }, selection, viewer } = workspace;
  const study = studyOf(state);
  const { displayModel } = state.document;
  const faceIds = select.workingFaceIds(state);
  const faces = faceIds.flatMap((id) => displayModel?.faces.find((face) => face.id === id) ?? []);
  if (!study || !displayModel || !faces.length) return null;
  const { activeStep } = state.navigation;
  const entries = entriesOnFaces(workspace, state, study, faceIds);
  const { constraintTypes, loadTypes } = STUDY_TYPES[study.type];
  const action = (type: EntryType, label: string): FaceAction => ({ id: type, label, key: ON_CARD[type], unavailable: placeProblem(study, { type, parameters: {} }, faces, displayModel) ?? undefined, run: () => add(type, "box") });
  const offered = [
    ...constraintTypes.map((type) => action(type, type === "fixed" ? "Hold" : CONSTRAINT_DEFINITIONS[type].label)),
    ...loadTypes
      .filter((type) => LOAD_DEFINITIONS[type].selection === "face" && (!LOAD_DEFINITIONS[type].acrossCylinder || bearingAxis(faces) !== null))
      .map((type) => action(type, LOAD_DEFINITIONS[type].label)),
    ...(faces.length === 1 && isLocalSizableFace(faces[0]) ? [{ id: "local_size", label: "Finer mesh here", unavailable: state.mesh.active || state.mesh.convergence ? "The part is being meshed. Wait until that has ended, or stop it." : undefined, run: () => refineHere(workspace, faces[0]!.id) }] : [])
  ];
  const probe = select.pickedFor(state) === "results" ? state.selection.card?.probe : undefined;
  const withEntry = openEntryActions(workspace, state, study, faces, displayModel);
  const extras = withEntry.length || !probe ? withEntry : [{
    id: "read",
    label: "Read the value here",
    run: () => {
      viewer.addProbe(probe);
      selection.releasePicks();
    }
  }];
  const usual = state.drafts.nextType ?? { supports: constraintTypes[0], loads: loadTypes[0], mesh: "local_size" }[activeStep as string];
  // Elsewhere, Enter answers what the strip asks. So it does after an entry was made here, which stays where it was put.
  const asked = { support: constraintTypes[0], load: loadTypes[0] }[select.gaps(state)[0]?.missing as string];
  const isJustMade = state.navigation.openEntry !== null && state.navigation.openEntry.id === state.drafts.madeEntryId;
  const answer = isJustMade ? offered.find(({ id }) => id === asked) : undefined;
  const main = answer ?? extras[0] ?? offered.find(({ id }) => id === (usual ?? asked));
  const isOnCard = ({ id }: FaceAction) => id in ON_CARD || id === main?.id;
  return {
    faces,
    named: managedNamedSelections(study).find(({ id }) => {
      const members = new Set(selectionFaceIds(study, id));
      return members.size === faceIds.length && faceIds.every((faceId) => members.has(faceId));
    }) ?? null,
    actions: [...(answer ? [answer] : []), ...offered.filter((item) => isOnCard(item) && item !== answer)],
    extras,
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
  const entry = entryOf(study, { kind, id });
  const refs = entry ? [...selectionRefsFor(entry), entry.parameters.secondarySelectionRef] : [];
  return refs.flatMap((ref) => (typeof ref === "string" ? selectionFaceIds(study, ref) : []));
}

/** Puts the open entry on the picked face, or adds the picked faces to those it has. */
function openEntryActions({ entries, select }: FaceWorkspace, state: WorkspaceState, study: Study, faces: readonly DisplayFace[], displayModel: DisplayModel): FaceAction[] {
  const { openEntry } = state.navigation;
  const entry = openEntry && entryOf(study, openEntry);
  const ownFaces = openEntry ? facesOfEntry(study, openEntry.kind, openEntry.id) : [];
  const others = faces.filter(({ id }) => !ownFaces.includes(id));
  if (!openEntry || !entry || !ownFaces.length || entry.type === "gravity" || !others.length) return [];
  const name = select.openRow(state)?.label;
  const added = boundaryDefinition(entry.type).multiFace ? addFacesToEntry(study, openEntry, others, displayModel) : null;
  return [
    ...(faces.length === 1 ? [{ id: "move", label: `Move ${name} here`, detail: facesThatStay(entry) ?? undefined, run: () => void entries.move(openEntry, faces[0]!) }] : []),
    ...(added ? [{ id: "add", label: `Add to ${name}`, unavailable: "rejected" in added ? added.rejected : undefined, run: () => void entries.addFaces(openEntry, others) }] : [])
  ];
}

/** Opens the mesh section, where the picked face gets a size with the cursor in it. */
function refineHere({ store, edits, showForm }: FaceWorkspace, finerFaceId: string): void {
  edits.leave(() => store.update((state) => patchSlice({ ...navigateToStep(state, "mesh"), selection: { ...state.selection, card: null } }, "drafts", { finerFaceId })));
  showForm();
}
