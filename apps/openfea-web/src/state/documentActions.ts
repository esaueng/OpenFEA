import { AcceptedPointSchema, JudgedFromMmSchema, StudyGoalSchema } from "@openfea/schema";
import type { AcceptedPoint, CustomMaterial, MeshConnection, MeshLocalSize, Project, SafetyFactorBasis, Study, StudyGoal, SupportedStudyType } from "@openfea/schema";
import { STUDY_TYPES, type ConnectionType } from "@openfea/study-core";
import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import { resetDisplayModelOrientation } from "../modelOrientation";
import { studyHasGeneratedMesh } from "../runReadiness";
import { isStructuralStudy } from "../safetyFactorBasis";
import { boundariesFor } from "../studyTypeSwitch";
import type { UnitSystem } from "../unitDisplay";
import { connectTouchingFacesInStudy } from "./connectionCommands";
import { deleteCustomMaterialFromProject, saveCustomMaterialInProject } from "./customMaterials";
import { addLoadColumn, duplicateLoadColumn, removeLoadColumn, renameLoadColumn, setLoadFactor, switchLoadColumn } from "./loadTable";
import { assignMaterialInStudy, giveMaterialInStudy, takeMaterialsFrom } from "./materialCommands";
import { setMeshSizingInStudy, type MeshSizing } from "./meshCommands";
import { withDefaultView, withoutPicks } from "./navigation";
import { ALL_FIELDS } from "./openEdits";
import { activeStudy, commitProject, redoDocument, replaceStudy, studyById, undoDocument } from "./projectDocument";
import { isMeshOfOtherSolver, meshInputsSignature, setupFingerprint } from "./runInputs";
import { say, stateOf, type WorkspaceRuntime } from "./runtime";
import { updateSolverSettingsInStudy, type SolverSettingsPatch } from "./solverSettings";
import { stepRegistryOf } from "./stepRegistry";
import { addStudyToDocument, deleteStudyFromDocument, deriveStudyForType, duplicateOfStudy, newStudy, newStudyId, renameStudyInDocument, studyNameError, uniqueStudyName, withBoundariesOf } from "./studyCommands";
import { patchedStudy, type StudyEdit } from "./studyEdit";
import { isSolving, patchSlice, studyOf, withMessage, withNews, type WorkspaceState } from "./workspaceState";

export type DocumentActions = ReturnType<typeof createDocumentActions>;

/** What a goal has to be where it is not a number above zero. */
const GOAL_LIMITS: Partial<Record<keyof StudyGoal, string>> = {
  clearBandHz: "The range needs two frequencies, the lower one first.",
  maxTemperatureC: "A temperature goal has to be above absolute zero.",
  minTemperatureC: "A temperature goal has to be above absolute zero."
};

/** Every edit of the open project. Each is one labelled undo step. */
export function createDocumentActions(runtime: WorkspaceRuntime) {
  const { store, edits } = runtime;

  /** Returns why the edit was refused, or null. */
  function editStudy(label: string, edit: (study: Study, state: WorkspaceState) => StudyEdit | { rejected: string } | null, after?: (state: WorkspaceState) => WorkspaceState): string | null {
    let refused: string | null = null;
    store.update((state) => {
      const study = studyOf(state);
      const { project } = state.document;
      const edited = study && project ? edit(study, state) : null;
      if (!study || !edited || !project) return state;
      if ("rejected" in edited) {
        refused = edited.rejected;
        return withNews(state, refused);
      }
      const result = withMeshForSolver(study, edited);
      const next = (result.tells ? withNews : withMessage)({ ...state, document: commitProject(state.document, { label, change: result.message }, replaceStudy(project, result.study)) }, result.message);
      return after ? after(next) : next;
    });
    return refused;
  }

  /** An edit can call for a solver that has room for less or for more, and a mesh that was made for the other one goes. */
  function withMeshForSolver(study: Study, result: StudyEdit): StudyEdit {
    if (result.study.meshSettings !== study.meshSettings || !studyHasGeneratedMesh(study) || !isMeshOfOtherSolver(study.meshSettings, study, result.study)) return result;
    return { ...result, study: patchedStudy(result.study, { meshSettings: meshSettingsWithoutMesh(study.meshSettings) }), message: `${result.message} The next run builds a new mesh.` };
  }

  /** An edit of a support or load. Those can decide which bodies are meshed, and a mesh of other bodies does not fit any more. */
  function editBoundary(...[label, edit, after]: Parameters<typeof editStudy>): string | null {
    return editStudy(label, (study, state) => {
      const { project } = state.document;
      const result = edit(study, state);
      if (!project || !result || "rejected" in result || !studyHasGeneratedMesh(study)) return result;
      if (meshInputsSignature(project, result.study) === meshInputsSignature(project, study)) return result;
      return { ...result, study: patchedStudy(result.study, { meshSettings: meshSettingsWithoutMesh(study.meshSettings) }), message: `${result.message} The next run builds a new mesh.` };
    }, after);
  }

  function editProject(label: string, edit: (project: Project) => { project: Project; message: string } | { rejected: string } | null): void {
    store.update((state) => {
      const result = state.document.project ? edit(state.document.project) : null;
      if (!result) return state;
      if ("rejected" in result) return withNews(state, result.rejected);
      return withMessage({ ...state, document: commitProject(state.document, { label, change: result.message }, result.project) }, result.message);
    });
  }

  function createStudy(type: SupportedStudyType): void {
    edits.leave(() => store.update((state) => {
      const { project, displayModel } = state.document;
      if (!project || !displayModel) return state;
      const study = newStudy(type, project, displayModel);
      const next = { ...state, document: addStudyToDocument(state.document, study, "Add study") };
      return withMessage(patchSlice(next, "navigation", { activeStep: displayModel.bodyCount > 0 ? "material" : "model" }), `${study.name} study added.`);
    }), ALL_FIELDS);
  }

  function activateStudy(studyId: string): void {
    if (studyId === store.getState().document.activeStudyId) return;
    edits.leave(() => store.update((state) => {
      const study = studyById(state.document.project, studyId);
      if (!study) return state;
      return withMessage(patchSlice(state, "document", { activeStudyId: study.id }), `${study.name} opened.`);
    }), ALL_FIELDS);
  }

  return {
    editStudy,
    editBoundary,

    renameProject(name: string): void {
      editProject("Rename project", (project) => {
        const nextName = name.trim().replace(/\s+/g, " ");
        if (!nextName || nextName === project.name) return null;
        return { project: { ...project, name: nextName, updatedAt: new Date().toISOString() }, message: "Project renamed." };
      });
    },

    setUnitSystem(unitSystem: UnitSystem): void {
      editProject("Change units", (project) => (project.unitSystem === unitSystem
        ? null
        : { project: { ...project, unitSystem }, message: `Project units switched to ${unitSystem === "SI" ? "metric" : "imperial"}.` }));
    },

    setSafetyFactorBasis(basis: SafetyFactorBasis): void {
      editStudy("Change safety factor basis", (study) => {
        if (!isStructuralStudy(study)) return null;
        const label = basis.strength === "yield" ? "yield strength" : basis.strength === "ultimate" ? "ultimate strength" : "allowable stress";
        return { study: patchedStudy(study, { safetyFactorBasis: basis } as Partial<Study>), message: `The safety factor is measured against ${label} now. No new run is needed.` };
      });
    },

    /** An empty goal asks for nothing. */
    setGoal(goal: StudyGoal): void {
      editStudy("Change goal", (study) => {
        if (study.type === "unsupported") return null;
        const unusable = StudyGoalSchema.safeParse(goal).error?.issues[0]?.path[0];
        if (unusable) return { rejected: GOAL_LIMITS[unusable as keyof StudyGoal] ?? "A goal needs a number above zero." };
        const asked = Object.keys(goal) as (keyof StudyGoal)[];
        if (asked.some((key) => !STUDY_TYPES[study.type].goals.includes(key))) return { rejected: `This goal does not apply to ${STUDY_TYPES[study.type].studyPhrase}.` };
        // One that was stored before does not stand in the way of the others.
        if (goal.maxPlasticStrain !== undefined && goal.maxPlasticStrain !== study.goal?.maxPlasticStrain && study.type === "static_stress" && !study.solverSettings.yielding) return { rejected: 'Permanent strain is only known when the material can yield. Turn on "Material can yield" first.' };
        return { study: { ...study, goal }, message: "Goal changed. The results stay as they are." };
      });
    },

    /** Goes on without the stress at one open point, for as long as the setup stays what it is now and no more is left out than the answer says. Returns whether it does. */
    acceptPoint(point: AcceptedPoint["point"], reason: string, judgedFromMm?: number): boolean {
      return edits.commit() && editStudy("Accept open point", (study, { document: { project, displayModel } }) => {
        if (study.type !== "static_stress" || !project) return null;
        const accepted = AcceptedPointSchema.safeParse({ point, reason, setupFingerprint: setupFingerprint(project, study, displayModel), judgedFromMm });
        if (!accepted.success) return { rejected: "Write down why this point does not matter, in 500 characters or fewer." };
        return { study: { ...study, acceptedPoint: accepted.data }, message: "Open point accepted." };
      }) === null;
    },

    withdrawAcceptance(): void {
      editStudy("Withdraw acceptance", (study) => {
        if (study.type !== "static_stress" || !study.acceptedPoint) return null;
        const { acceptedPoint: _withdrawn, ...rest } = study;
        return { study: rest, message: "Point no longer accepted." };
      });
    },

    /** Holds the stress against the goal from this distance of a place on. Without one it is the usual distance again. */
    judgeStressFrom(point: AcceptedPoint["point"], distanceMm: number | undefined): void {
      editStudy("Move where the stress is judged from", (study) => {
        if (study.type !== "static_stress" || study.judgedFromMm?.[point] === distanceMm) return null;
        const { judgedFromMm: { [point]: _before, ...others } = {}, ...rest } = study;
        const judgedFromMm = JudgedFromMmSchema.safeParse({ ...others, ...(distanceMm === undefined ? {} : { [point]: distanceMm }) });
        if (!judgedFromMm.success) return { rejected: "The distance needs a number of zero or more." };
        return { study: { ...rest, ...(Object.keys(judgedFromMm.data).length ? { judgedFromMm: judgedFromMm.data } : {}) }, message: "The stress is judged from another distance. The results stay as they are." };
      });
    },

    saveCustomMaterial(material: CustomMaterial): void {
      editProject("Edit custom material", (project) => saveCustomMaterialInProject(project, material));
    },

    deleteCustomMaterial(materialId: string): void {
      editProject("Delete custom material", (project) => deleteCustomMaterialFromProject(project, materialId));
    },

    assignMaterial(materialId: string, parameters?: Record<string, unknown>, options?: { bodyId?: string }): void {
      editStudy("Assign material", (study, state) => assignMaterialInStudy(study, { materialId, parameters, bodyId: options?.bodyId, customMaterials: state.document.project?.customMaterials }));
    },

    /** To every body that has none. */
    giveMaterial(materialId: string): void {
      if (!edits.commit()) return;
      editStudy("Assign material", (study, state) => giveMaterialInStudy(study, materialId, runtime.select.modelBodyIds(state)));
    },

    /** Uses the materials of another study of this part. */
    takeMaterial(studyId: string): void {
      if (!edits.commit()) return;
      editStudy("Assign material", (study, { document: { project } }) => {
        const source = studyById(project, studyId);
        return source ? takeMaterialsFrom(study, source) : null;
      });
    },

    /** Uses the supports, loads, load cases and connections of another study of this part. */
    takeOver(studyId: string): void {
      if (!edits.commit()) return;
      editBoundary("Take over setup", (study, state) => {
        const source = studyById(state.document.project, studyId);
        return source && study.type !== "unsupported" ? withBoundariesOf(study, source, study.type) : null;
      });
    },

    /** Holds what is still free to move, with the smallest addition to a support that is there. */
    holdThePart(): void {
      if (!edits.commit()) return;
      editBoundary("Hold the part", (study, { setup }) => {
        const hold = setup.findings?.movement?.hold;
        return hold ? { study: patchedStudy(study, { constraints: hold.constraints }), message: `${hold.does}.` } : null;
      });
    },

    /** The table of loads by load cases. Each returns why it was refused, or null. */
    loadTable: {
      setFactor: (columnId: string, loadId: string, factor: number) => editStudy("Change load factor", (study) => setLoadFactor(study, columnId, loadId, factor)),
      add: () => editStudy("Add load case", addLoadColumn),
      duplicate: (columnId: string) => editStudy("Duplicate load case", (study) => duplicateLoadColumn(study, columnId)),
      remove: (columnId: string) => editStudy("Delete load case", (study) => removeLoadColumn(study, columnId)),
      rename: (columnId: string, name: string) => editStudy("Rename load case", (study, { document: { project, displayModel } }) => {
        const edit = renameLoadColumn(study, columnId, name);
        if (!edit || "rejected" in edit || edit.study.type !== "static_stress" || !project) return edit;
        const { acceptedPoint } = edit.study;
        // The fingerprint reads the names of load cases, but what was accepted does not depend on them.
        if (acceptedPoint?.setupFingerprint !== setupFingerprint(project, study, displayModel)) return edit;
        return { ...edit, study: { ...edit.study, acceptedPoint: { ...acceptedPoint, setupFingerprint: setupFingerprint(project, edit.study, displayModel) } } };
      }),
      setEnabled: (columnId: string, enabled: boolean) => editStudy("Switch load case", (study) => switchLoadColumn(study, columnId, enabled))
    },

    setConnections(contacts: MeshConnection[]): void {
      editStudy("Edit connections", (study, { document: { project } }) => {
        const next = patchedStudy(study, { contacts });
        return project && meshInputsSignature(project, next) === meshInputsSignature(project, study)
          ? { study: next, message: "Contact updated." }
          : { study: patchedStudy(next, { meshSettings: meshSettingsWithoutMesh(study.meshSettings) }), message: "Connections updated. The next run builds a new mesh." };
      });
    },

    connectTouchingFaces(type: ConnectionType): void {
      editStudy("Connect touching faces", (study, state) => {
        const registry = stepRegistryOf(state);
        if (!registry) return { rejected: "The faces of this part are not ready yet. Try again in a moment." };
        return connectTouchingFacesInStudy(study, registry, state.document.displayModel?.faces ?? [], type);
      });
    },

    setMeshSizing(sizing: MeshSizing): void {
      editStudy("Edit mesh size", (study, state) => setMeshSizingInStudy(study, sizing, state.document.project?.unitSystem ?? "SI"));
    },

    setMeshLocalSizing(localSizing: MeshLocalSize[]): void {
      editStudy("Edit local mesh sizes", (study) => ({
        study: patchedStudy(study, { meshSettings: meshSettingsWithoutMesh({ ...study.meshSettings, localSizing }) }),
        message: "Local mesh sizes updated. The next run builds a new mesh."
      }));
    },

    updateSolverSettings(settings: SolverSettingsPatch): void {
      editStudy("Edit solver settings", (study) => updateSolverSettingsInStudy(study, settings));
    },

    createStudy,

    /** Adds a study set up from the active one, which keeps its setup and results. */
    createStudyFromActive(type: SupportedStudyType): void {
      edits.leave(() => store.update((state) => {
        const { project } = state.document;
        const from = activeStudy(state.document);
        if (!project || !from) return state;
        const study = deriveStudyForType(from, type, { id: newStudyId(), name: uniqueStudyName(project, STUDY_TYPES[type].label) });
        const remesh = studyHasGeneratedMesh(from) && !studyHasGeneratedMesh(study);
        const { notes } = boundariesFor(from, type);
        return (notes.length ? withNews : withMessage)(
          { ...state, document: addStudyToDocument(state.document, study, "Add study") },
          [`${study.name} study added from ${from.name}.`, ...notes, ...(remesh ? ["The next run builds a new mesh."] : [])].join(" ")
        );
      }), ALL_FIELDS);
    },

    activateStudy,

    duplicateStudy(studyId: string): void {
      edits.leave(() => store.update((state) => {
        const { project } = state.document;
        const source = studyById(project, studyId);
        if (!project || !source) return state;
        const copy = duplicateOfStudy(project, source, newStudyId());
        return withMessage({ ...state, document: addStudyToDocument(state.document, copy, "Duplicate study") }, `${source.name} duplicated as ${copy.name}.`);
      }), ALL_FIELDS);
    },

    /** Returns why the name was refused, or null once the study is renamed. */
    renameStudy(studyId: string, name: string): string | null {
      const { project } = stateOf(runtime).document;
      if (!project) return null;
      const error = studyNameError(project, name, studyId);
      if (error) return error;
      store.update((state) => {
        const document = renameStudyInDocument(state.document, studyId, name);
        return document === state.document ? state : withMessage({ ...state, document }, `Study renamed to ${studyById(document.project, studyId)?.name}.`);
      });
      return null;
    },

    deleteStudy(studyId: string): void {
      const { document, run, mesh } = store.getState();
      const study = studyById(document.project, studyId);
      if (!study) return;
      if (run.active?.studyId === studyId || mesh.active?.studyId === studyId || mesh.convergence?.studyId === studyId) {
        return say(runtime, `Stop the running work on ${study.name} before deleting it.`);
      }
      // Undo then brings back what was typed too.
      if (studyId === document.activeStudyId) edits.storeUsable();
      store.update((state) => withMessage({ ...state, document: deleteStudyFromDocument(state.document, studyId) }, `${study.name} deleted. Undo brings it back with its results.`));
    },

    undo(): void {
      stepHistory("undo");
    },

    redo(): void {
      stepHistory("redo");
    },

    resetModelOrientation(): void {
      store.update((state) => {
        const { displayModel } = state.document;
        const next = displayModel ? patchSlice(state, "document", { displayModel: resetDisplayModelOrientation(displayModel) }) : state;
        return withMessage(withDefaultView(next), "The part is turned back.");
      });
    }
  };

  /** What is typed is the latest change, so it is stored first and undo takes it back. */
  function stepHistory(direction: "undo" | "redo"): void {
    const state = store.getState();
    if (isSolving(state)) return;
    edits.storeUsable();
    store.update((current) => {
      if (!current.document[direction].length) return current;
      const document = direction === "undo" ? undoDocument(current.document) : redoDocument(current.document);
      const next = { ...current, document };
      // The open entry may be on other faces again.
      return withMessage(current.navigation.openEntry && !current.selection.card ? withoutPicks(next) : next, document.lastChange);
    });
  }
}
