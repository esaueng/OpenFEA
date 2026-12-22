import type { Constraint, CustomMaterial, DisplayFace, Load, LoadCase, LoadCombination, MeshConnection, MeshLocalSize, Project, SafetyFactorBasis, Study } from "@openfea/schema";
import type { LoadDirectionLabel, LoadType, PayloadLoadMetadata } from "../loadPreview";
import { createLocalDynamicStructuralStudy, createLocalModalStudy, createLocalStaticStressStudy, createLocalThermalStudy } from "../localProjectFactory";
import { meshSettingsWithoutMesh } from "../meshLocalSizing";
import { resetDisplayModelOrientation } from "../modelOrientation";
import { isStructuralStudy } from "../safetyFactorBasis";
import type { UnitSystem } from "../unitDisplay";
import { deleteCustomMaterialFromProject, saveCustomMaterialInProject } from "./customMaterials";
import { addLoadToStudy, removeLoadFromStudy, updateLoadInStudy } from "./loadCommands";
import { assignMaterialInStudy } from "./materialCommands";
import { openStep, withDefaultView } from "./navigation";
import { activeStudy, commitProject, redoDocument, replaceStudy, studyById, undoDocument } from "./projectDocument";
import { stateOf, type WorkspaceRuntime } from "./runtime";
import { updateSolverSettingsInStudy, type SolverSettingsPatch } from "./solverSettings";
import { addStudyToDocument, defaultStudyName, deleteStudyFromDocument, deriveStudyForType, duplicateOfStudy, newStudyId, renameStudyInDocument, studyNameError, uniqueStudyName, type StudyType } from "./studyCommands";
import { patchedStudy, type StudyEdit } from "./studyEdit";
import { addSupportToStudy, removeSupportFromStudy, updateSupportInStudy, type SupportOptions } from "./supportCommands";
import { isSolverRunning, patchSlice, studyOf, withMessage, type WorkspaceState } from "./workspaceState";

export type DocumentActions = ReturnType<typeof createDocumentActions>;

/** Every edit of the open project. Each is one labelled undo step. */
export function createDocumentActions(runtime: WorkspaceRuntime) {
  const { store } = runtime;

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

  function editProject(label: string, edit: (project: Project) => { project: Project; message: string } | { rejected: string } | null): void {
    store.update((state) => {
      const result = state.document.project ? edit(state.document.project) : null;
      if (!result) return state;
      if ("rejected" in result) return withMessage(state, result.rejected);
      return withMessage({ ...state, document: commitProject(state.document, { label, change: result.message }, result.project) }, result.message);
    });
  }

  function createStudy(type: StudyType): void {
    store.update((state) => {
      const { project, displayModel } = state.document;
      if (!project || !displayModel) return state;
      const id = newStudyId();
      const study = { ...newStudyFor(type, project, displayModel, id), name: uniqueStudyName(project, defaultStudyName(type)) };
      const next = { ...state, document: addStudyToDocument(state.document, study, "Add study") };
      return withMessage(openStep(next, displayModel.bodyCount > 0 ? "material" : "model"), `${study.name} study added.`);
    });
  }

  function activateStudy(studyId: string): void {
    store.update((state) => {
      const study = studyById(state.document.project, studyId);
      if (!study || study.id === state.document.activeStudyId) return state;
      return withMessage(patchSlice(state, "document", { activeStudyId: study.id }), `${study.name} opened.`);
    });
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

    saveCustomMaterial(material: CustomMaterial): void {
      editProject("Edit custom material", (project) => saveCustomMaterialInProject(project, material));
    },

    deleteCustomMaterial(materialId: string): void {
      editProject("Delete custom material", (project) => deleteCustomMaterialFromProject(project, materialId));
    },

    assignMaterial(materialId: string, parameters?: Record<string, unknown>, options?: { bodyId?: string }): void {
      editStudy("Assign material", (study, state) => assignMaterialInStudy(study, { materialId, parameters, bodyId: options?.bodyId, customMaterials: state.document.project?.customMaterials }));
    },

    addSupport(selectionRef: string | undefined, options?: SupportOptions, extras?: { selectionRefs?: string[] }): void {
      editStudy("Add support", (study, state) => addSupportToStudy(study, {
        selectionRef,
        selectionRefs: extras?.selectionRefs,
        boundNamedSelectionId: state.selection.namedSelectionId,
        options
      }));
    },

    updateSupport(support: Constraint, targetFace?: DisplayFace): void {
      editStudy(targetFace ? "Move support" : "Edit support", (study) => updateSupportInStudy(study, support, targetFace));
    },

    removeSupport(supportId: string): void {
      editStudy("Remove support", (study) => removeSupportFromStudy(study, supportId));
    },

    addLoad(type: LoadType, value: number, selectionRef: string | undefined, direction: LoadDirectionLabel, metadata?: PayloadLoadMetadata): void {
      editStudy(
        "Add load",
        (study, state) => state.document.displayModel && addLoadToStudy(study, {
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
        }),
        (state) => patchSlice(state, "selection", { loadPoint: null, ...(type === "gravity" ? { payloadObject: null } : {}) })
      );
    },

    updateLoad(load: Load, targetFace?: DisplayFace): void {
      editStudy(targetFace ? "Move load" : "Edit load", (study) => updateLoadInStudy(study, load, targetFace));
    },

    removeLoad(loadId: string): void {
      editStudy("Remove load", (study) => removeLoadFromStudy(study, loadId));
    },

    setLoadCases(loadCases: LoadCase[], loadCombinations: LoadCombination[]): void {
      editStudy("Edit load cases", (study) => ({ study: patchedStudy(study, { loadCases, loadCombinations }), message: "Load cases updated." }));
    },

    setConnections(contacts: MeshConnection[]): void {
      editStudy("Edit connections", (study) => ({
        study: patchedStudy(study, { contacts, meshSettings: meshSettingsWithoutMesh(study.meshSettings) }),
        message: "Assembly connections updated. Regenerate the mesh."
      }));
    },

    setMeshLocalSizing(localSizing: MeshLocalSize[]): void {
      editStudy("Edit local mesh sizes", (study) => ({
        study: patchedStudy(study, { meshSettings: meshSettingsWithoutMesh({ ...study.meshSettings, localSizing }) }),
        message: "Local mesh sizing updated. Regenerate the mesh."
      }));
    },

    updateSolverSettings(settings: SolverSettingsPatch): void {
      editStudy("Edit solver settings", (study) => updateSolverSettingsInStudy(study, settings));
    },

    createStudy,

    /**
     * Shows a study of this analysis type: the project's own when it has one,
     * otherwise a new one set up from the active study. The active study keeps
     * its setup and results either way.
     */
    openStudyOfType(type: StudyType): void {
      const { document } = stateOf(runtime);
      const source = activeStudy(document);
      if (!document.project) return;
      if (!source) return createStudy(type);
      if (source.type === type) return;
      const existing = document.project.studies.find((study) => study.type === type);
      if (existing) return activateStudy(existing.id);
      store.update((state) => {
        const { project } = state.document;
        const from = activeStudy(state.document);
        if (!project || !from) return state;
        const study = deriveStudyForType(from, type, { id: newStudyId(), name: uniqueStudyName(project, defaultStudyName(type)) });
        const dropsBoundaryConditions = from.constraints.length + from.loads.length > 0 && study.constraints.length + study.loads.length === 0;
        return withMessage(
          { ...state, document: addStudyToDocument(state.document, study, "Add study") },
          `${study.name} study added from ${from.name}.${dropsBoundaryConditions ? " Supports and loads were not copied because they do not apply to this analysis." : ""}`
        );
      });
    },

    activateStudy,

    duplicateStudy(studyId: string): void {
      store.update((state) => {
        const { project } = state.document;
        const source = studyById(project, studyId);
        if (!project || !source) return state;
        const copy = duplicateOfStudy(project, source, newStudyId());
        return withMessage({ ...state, document: addStudyToDocument(state.document, copy, "Duplicate study") }, `${source.name} duplicated as ${copy.name}.`);
      });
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
      store.update((state) => {
        const study = studyById(state.document.project, studyId);
        if (!study) return state;
        if (state.run.active?.studyId === studyId || state.mesh.active?.studyId === studyId || state.mesh.convergence?.studyId === studyId) {
          return withMessage(state, `Stop the running work on ${study.name} before deleting it.`);
        }
        return withMessage({ ...state, document: deleteStudyFromDocument(state.document, studyId) }, `${study.name} deleted. Undo brings it back with its results.`);
      });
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

  function stepHistory(direction: "undo" | "redo"): void {
    store.update((state) => {
      if (isSolverRunning(state) || state.mesh.convergence) return state;
      if (!state.document[direction].length) return state;
      const document = direction === "undo" ? undoDocument(state.document) : redoDocument(state.document);
      return withMessage({ ...state, document }, document.lastChange);
    });
  }
}

function newStudyFor(type: StudyType, project: Project, displayModel: Parameters<typeof createLocalStaticStressStudy>[1], id: string): Study {
  switch (type) {
    case "static_stress": return createLocalStaticStressStudy(project, displayModel, id);
    case "dynamic_structural": return createLocalDynamicStructuralStudy(project, displayModel, id);
    case "modal_analysis": return createLocalModalStudy(project, displayModel, id);
    case "steady_state_thermal": return createLocalThermalStudy(project, displayModel, id);
  }
}

