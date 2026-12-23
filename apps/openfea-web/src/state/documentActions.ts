import { AcceptedPointSchema, StudyGoalSchema } from "@openfea/schema";
import type { AcceptedPoint, Constraint, CustomMaterial, DisplayFace, Load, LoadCase, LoadCombination, MeshConnection, MeshLocalSize, Project, SafetyFactorBasis, Study, StudyGoal, SupportedLoadType, SupportedStudyType } from "@openfea/schema";
import { STUDY_TYPES, type ConnectionType } from "@openfea/study-core";
import type { LoadDirectionChoice, PayloadLoadMetadata } from "../loadPreview";
import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import { resetDisplayModelOrientation } from "../modelOrientation";
import { faceSelectionForFace } from "../namedSelections";
import { studyHasGeneratedMesh } from "../runReadiness";
import { isStructuralStudy } from "../safetyFactorBasis";
import { notCopied } from "../studyTypeSwitch";
import type { SupportOptions } from "../supportEntries";
import { capitalize } from "../textCase";
import type { UnitSystem } from "../unitDisplay";
import { connectTouchingFacesInStudy } from "./connectionCommands";
import { deleteCustomMaterialFromProject, saveCustomMaterialInProject } from "./customMaterials";
import { addLoadToStudy, removeLoadFromStudy, updateLoadInStudy } from "./loadCommands";
import { assignMaterialInStudy, giveMaterialInStudy } from "./materialCommands";
import { setMeshSizingInStudy, type MeshSizing } from "./meshCommands";
import { withDefaultView, withoutPicks } from "./navigation";
import { activeStudy, commitProject, redoDocument, replaceStudy, studyById, undoDocument } from "./projectDocument";
import { meshInputsSignature, setupFingerprint } from "./runInputs";
import { say, stateOf, type WorkspaceRuntime } from "./runtime";
import { updateSolverSettingsInStudy, type SolverSettingsPatch } from "./solverSettings";
import { stepRegistryOf } from "./stepRegistry";
import { addStudyToDocument, deleteStudyFromDocument, deriveStudyForType, duplicateOfStudy, newStudy, newStudyId, renameStudyInDocument, studyNameError, uniqueStudyName, withBoundariesOf } from "./studyCommands";
import { patchedStudy, selectionPatchForFace, type StudyEdit } from "./studyEdit";
import { addSupportToStudy, removeSupportFromStudy, updateSupportInStudy } from "./supportCommands";
import { isSolverRunning, patchSlice, studyOf, withMessage, type WorkspaceState } from "./workspaceState";

export type DocumentActions = ReturnType<typeof createDocumentActions>;

/** Every edit of the open project. Each is one labelled undo step. */
export function createDocumentActions(runtime: WorkspaceRuntime) {
  const { store, edits } = runtime;

  function editStudy(label: string, edit: (study: Study, state: WorkspaceState) => StudyEdit | { rejected: string } | null, after?: (state: WorkspaceState) => WorkspaceState): void {
    store.update((state) => {
      const study = studyOf(state);
      const { project } = state.document;
      const result = study && project ? edit(study, state) : null;
      if (!result || !project) return state;
      if ("rejected" in result) return withMessage(state, result.rejected);
      const next = withMessage({ ...state, document: commitProject(state.document, { label, change: result.message }, replaceStudy(project, result.study)) }, result.message);
      return after ? after(next) : next;
    });
  }

  /** An edit of a support or load. Those can decide which bodies are meshed, and a mesh of other bodies does not fit any more. */
  function editBoundary(...[label, edit, after]: Parameters<typeof editStudy>): void {
    editStudy(label, (study, state) => {
      const { project } = state.document;
      const result = edit(study, state);
      if (!project || !result || "rejected" in result || !studyHasGeneratedMesh(study)) return result;
      if (meshInputsSignature(project, result.study) === meshInputsSignature(project, study)) return result;
      return { study: patchedStudy(result.study, { meshSettings: meshSettingsWithoutMesh(study.meshSettings) }), message: `${result.message} The next run builds a new mesh.` };
    }, after);
  }

  function editProject(label: string, edit: (project: Project) => { project: Project; message: string } | { rejected: string } | null): void {
    store.update((state) => {
      const result = state.document.project ? edit(state.document.project) : null;
      if (!result) return state;
      if ("rejected" in result) return withMessage(state, result.rejected);
      return withMessage({ ...state, document: commitProject(state.document, { label, change: result.message }, result.project) }, result.message);
    });
  }

  function createStudy(type: SupportedStudyType): void {
    edits.finishStep(() => store.update((state) => {
      const { project, displayModel } = state.document;
      if (!project || !displayModel) return state;
      const study = newStudy(type, project, displayModel);
      const next = { ...state, document: addStudyToDocument(state.document, study, "Add study") };
      return withMessage(patchSlice(next, "navigation", { activeStep: displayModel.bodyCount > 0 ? "material" : "model" }), `${study.name} study added.`);
    }));
  }

  function activateStudy(studyId: string): void {
    if (studyId === store.getState().document.activeStudyId) return;
    edits.finishStep(() => store.update((state) => {
      const study = studyById(state.document.project, studyId);
      if (!study) return state;
      return withMessage(patchSlice(state, "document", { activeStudyId: study.id }), `${study.name} opened.`);
    }));
  }

  return {
    editStudy,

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
        return { study: patchedStudy(study, { safetyFactorBasis: basis } as Partial<Study>), message: `Safety factor basis set to ${label}. Results re-based from the solved stress; no re-run needed.` };
      });
    },

    /** An empty goal asks for nothing. */
    setGoal(goal: StudyGoal): void {
      editStudy("Change goal", (study) => {
        if (study.type !== "static_stress") return null;
        if (!StudyGoalSchema.safeParse(goal).success) return { rejected: "A goal needs a number above zero." };
        return { study: { ...study, goal }, message: "Goal changed. The results stay as they are." };
      });
    },

    /** Goes on without the stress at one open point, for as long as the setup stays what it is now. */
    acceptPoint(point: AcceptedPoint["point"], reason: string): void {
      editStudy("Accept open point", (study, { document: { project, displayModel } }) => {
        if (study.type !== "static_stress" || !project) return null;
        const accepted = AcceptedPointSchema.safeParse({ point, reason, setupFingerprint: setupFingerprint(project, study, displayModel) });
        if (!accepted.success) return { rejected: "Write down why this point does not matter, in 500 characters or fewer." };
        return { study: { ...study, acceptedPoint: accepted.data }, message: "Open point accepted." };
      });
    },

    withdrawAcceptance(): void {
      editStudy("Withdraw acceptance", (study) => {
        if (study.type !== "static_stress" || !study.acceptedPoint) return null;
        const { acceptedPoint: _withdrawn, ...rest } = study;
        return { study: rest, message: "Point no longer accepted." };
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
      editStudy("Assign material", (study, state) => giveMaterialInStudy(study, materialId, runtime.select.modelBodyIds(state)));
    },

    /** Uses the supports, loads and load cases of another study of this part. */
    takeOver(studyId: string): void {
      edits.finishStep(() => editBoundary("Take over supports and loads", (study, state) => {
        const source = studyById(state.document.project, studyId);
        return source && study.type !== "unsupported" ? { study: withBoundariesOf(study, source, study.type), message: `Supports and loads taken over from ${source.name}.${notCopiedText(source, study.type)}` } : null;
      }));
    },

    /** Holds what is still free to move, with the smallest addition to a support that is there. */
    holdThePart(): void {
      edits.finishStep(() => editBoundary("Hold the part", (study, { setup }) => {
        const constraints = setup.findings?.movement?.supportsThatHold;
        return constraints ? { study: patchedStudy(study, { constraints }), message: "The support holds the part there too." } : null;
      }));
    },

    addSupport(selectionRef: string | undefined, options?: SupportOptions, extras?: { selectionRefs?: string[] }): void {
      editBoundary("Add support", (study, state) => addSupportToStudy(study, {
        selectionRef,
        selectionRefs: extras?.selectionRefs,
        boundNamedSelectionId: state.selection.namedSelectionId,
        options
      }));
    },

    /** Fixes the picked faces at once. */
    holdFaces(faces: readonly DisplayFace[]): void {
      editBoundary("Add support", (study, state) => {
        const { namedSelections } = faces.reduce((next, face) => patchedStudy(next, { namedSelections: selectionPatchForFace(next, face).namedSelections }), study);
        const [selectionRef, ...selectionRefs] = faces.map((face) => faceSelectionForFace({ namedSelections }, face.id)!.id);
        return addSupportToStudy(patchedStudy(study, { namedSelections }), { selectionRef, selectionRefs, boundNamedSelectionId: state.selection.namedSelectionId });
      }, withoutPicks);
    },

    updateSupport(support: Constraint, targetFace?: DisplayFace): void {
      editBoundary(targetFace ? "Move support" : "Edit support", (study) => updateSupportInStudy(study, support, targetFace));
    },

    removeSupport(supportId: string): void {
      editBoundary("Remove support", (study) => removeSupportFromStudy(study, supportId));
    },

    /** Returns the id of the new load, if one was added. */
    addLoad(type: SupportedLoadType, value: number, selectionRef: string | undefined, direction: LoadDirectionChoice, metadata?: PayloadLoadMetadata): string | undefined {
      let addedId: string | undefined;
      editBoundary(
        "Add load",
        (study, state) => {
          const added = state.document.displayModel && addLoadToStudy(study, {
            type,
            value,
            selectionRef,
            direction,
            metadata,
            boundNamedSelectionId: state.selection.namedSelectionId,
            selectedFace: runtime.select.selectedFace(state),
            selectedLoadPoint: state.selection.loadPoint,
            selectedPayloadObject: state.selection.payloadObject,
            displayModel: state.document.displayModel
          });
          addedId = added?.study.loads.at(-1)?.id;
          return added;
        },
        (state) => patchSlice(patchSlice(state, "selection", { loadPoint: null, ...(type === "gravity" ? { payloadObject: null } : {}) }), "drafts", { loadAdded: true })
      );
      return addedId;
    },

    updateLoad(load: Load, targetFace?: DisplayFace): void {
      editBoundary(targetFace ? "Move load" : "Edit load", (study) => updateLoadInStudy(study, load, targetFace));
    },

    removeLoad(loadId: string): void {
      editBoundary("Remove load", (study) => removeLoadFromStudy(study, loadId));
    },

    setLoadCases(loadCases: LoadCase[], loadCombinations: LoadCombination[]): void {
      editStudy("Edit load cases", (study) => ({ study: patchedStudy(study, { loadCases, loadCombinations }), message: "Load cases updated." }));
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
      edits.finishStep(() => store.update((state) => {
        const { project } = state.document;
        const from = activeStudy(state.document);
        if (!project || !from) return state;
        const study = deriveStudyForType(from, type, { id: newStudyId(), name: uniqueStudyName(project, STUDY_TYPES[type].fullLabel) });
        const remesh = studyHasGeneratedMesh(from) && !studyHasGeneratedMesh(study);
        return withMessage(
          { ...state, document: addStudyToDocument(state.document, study, "Add study") },
          `${study.name} study added from ${from.name}.${notCopiedText(from, type)}${remesh ? " The next run builds a new mesh." : ""}`
        );
      }));
    },

    activateStudy,

    duplicateStudy(studyId: string): void {
      edits.finishStep(() => store.update((state) => {
        const { project } = state.document;
        const source = studyById(project, studyId);
        if (!project || !source) return state;
        const copy = duplicateOfStudy(project, source, newStudyId());
        return withMessage({ ...state, document: addStudyToDocument(state.document, copy, "Duplicate study") }, `${source.name} duplicated as ${copy.name}.`);
      }));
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
      // Undo then brings back what the open form held too.
      if (studyId === document.activeStudyId) edits.commitUsable();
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
        return withMessage(withDefaultView(next), "Model orientation reset.");
      });
    }
  };

  /** An edit that is still open is the latest change. Undo takes it back first, and storing it would leave nothing to redo. */
  function stepHistory(direction: "undo" | "redo"): void {
    const state = store.getState();
    if (isSolverRunning(state) || state.mesh.convergence) return;
    if (direction === "redo" && state.document.redo.length && edits.changing()) {
      return say(runtime, "Cancel the open edit first. Saving it would leave nothing to redo.");
    }
    if (direction === "undo" && !edits.commit()) return;
    store.update((current) => {
      if (!current.document[direction].length) return current;
      const document = direction === "undo" ? undoDocument(current.document) : redoDocument(current.document);
      return withMessage({ ...current, document }, document.lastChange);
    });
  }
}

function notCopiedText(source: Study, type: SupportedStudyType): string {
  const dropped = notCopied(source, type);
  return dropped ? ` ${capitalize(dropped)} were not copied because they do not apply to this analysis.` : "";
}
