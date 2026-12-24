import type { DisplayModel, Project } from "@openfea/schema";
import { modelBodiesForRegistry, type ModelBody } from "../modelBodies";
import type { StepFaceRegistry } from "../stepFaces";
import { hasLegacyStepUploadFaces, hasUnresolvedStepFaceSelections, healStepFaceSelections, healStepHoleSupportSelections, legacyStepFaceHealMessage } from "../stepFaceHealing";
import { amendProject } from "./projectDocument";
import type { WorkspaceRuntime } from "./runtime";
import { shallowEqual, watch } from "./store";
import { patchSlice, withMessage, type WorkspaceState } from "./workspaceState";
import { loadModule } from "../lib/loadModule";

type StepRegistryReader = (contentBase64: string) => Promise<StepFaceRegistry>;

export const readStepRegistry: StepRegistryReader = async (contentBase64) => {
  const stepFaces = await loadModule(() => import("../stepFaces"));
  return stepFaces.peekStepFaceRegistryForBase64(contentBase64) ?? stepFaces.stepFaceRegistryFromBase64(contentBase64);
};

/**
 * Keeps an open STEP project in line with the exact faces of its source file:
 * the bodies the model has, and face references saved before the faces were
 * known or by earlier versions.
 */
export function watchStepModel({ store }: WorkspaceRuntime, readRegistry: StepRegistryReader = readStepRegistry): () => void {
  // One report per opened project, however many edits it takes to resolve it.
  let reportedProjectId: string | null = null;
  let auditedSupports: string | null = null;

  const openModel = (state: WorkspaceState) => ({ project: state.document.project, displayModel: state.document.displayModel });
  const isOpen = (project: Project, displayModel: DisplayModel) => store.getState().document.project === project && store.getState().document.displayModel === displayModel;

  const stops = [
    watch(store, (state) => stepContent(state.document.displayModel), (contentBase64) => {
      setModelBodies([]);
      if (!contentBase64) return undefined;
      let cancelled = false;
      // Without a registry the bodies are unknown, and the model stays single-material.
      readRegistry(contentBase64).then((registry) => {
        if (!cancelled) setModelBodies(modelBodiesForRegistry(registry));
      }, () => undefined);
      return () => {
        cancelled = true;
      };
    }),

    // Placeholder "face-upload-*" faces can never map onto the meshed geometry:
    // they come from uploads and picks made while the face registry was not
    // available. Their selections are remapped, or flagged, once it is.
    watch(store, openModel, ({ project, displayModel }) => {
      const contentBase64 = stepContent(displayModel);
      if (!project || !displayModel || !contentBase64) return;
      const legacyUpload = hasLegacyStepUploadFaces(displayModel);
      if (!legacyUpload && !hasUnresolvedStepFaceSelections(project, displayModel)) return;
      readRegistry(contentBase64).then((registry) => {
        if (!registry.displayFaces.length || !isOpen(project, displayModel)) return;
        const heal = healStepFaceSelections(project, displayModel, registry);
        const changed = heal.remapped.length > 0 || heal.removed.length > 0 || legacyUpload;
        const message = reportedProjectId === project.id ? null : legacyStepFaceHealMessage(heal);
        if (message) reportedProjectId = project.id;
        store.update((state) => {
          const next = changed ? withHealedModel(state, heal, "Face references were updated.") : state;
          return message ? withMessage(next, message) : next;
        });
      }, () => {
        // The placeholders stay, and meshing reports the problem itself.
      });
    }, shallowEqual),

    // A fixed support saved on the bottom of a blind hole belongs on its wall.
    // Each distinct set of supports is checked once. Earlier versions also saved
    // faces without their surface type, or without the axis of a part of a hole.
    watch(store, openModel, ({ project, displayModel }) => {
      const contentBase64 = stepContent(displayModel);
      if (!project || !displayModel || !contentBase64) return;
      if ((displayModel.faces.length > 0 && displayModel.faces.every((face) => face.id.startsWith("face-upload-"))) || hasUnresolvedStepFaceSelections(project, displayModel)) return;
      const supportFaceIds = supportedFaceIds(project);
      const metadataMissing = displayModel.faces.some((face) => face.id.startsWith("step-face-") && !face.surfaceType);
      // Cones and fillets never get an axis, so this can stay true.
      const axisMissing = displayModel.faces.some((face) => face.id.startsWith("step-face-") && face.surfaceType === "curved" && !face.surfaceAxis);
      if (!supportFaceIds.length && !metadataMissing && !axisMissing) return;
      const audit = [displayModel.id, displayModel.nativeCad?.filename, contentBase64.length, metadataMissing, axisMissing, ...supportFaceIds].join(":");
      if (auditedSupports === audit) return;
      readRegistry(contentBase64).then((registry) => {
        if (!registry.displayFaces.length || !isOpen(project, displayModel)) return;
        auditedSupports = audit;
        const heal = healStepHoleSupportSelections(project, displayModel, registry);
        const axisFound = registry.displayFaces.some((face) => face.surfaceAxis && displayModel.faces.some(({ id, surfaceAxis }) => id === face.id && !surfaceAxis));
        if (!heal.remapped.length && !metadataMissing && !axisFound) return;
        const message = `Updated ${heal.remapped.map((item) => `${item.selectionName} to ${item.toLabel}`).join(", ")}.`;
        store.update((state) => {
          const next = withHealedModel(state, heal, message);
          return heal.remapped.length ? withMessage(next, message) : next;
        });
      }, () => undefined);
    }, shallowEqual)
  ];

  function setModelBodies(modelBodies: ModelBody[]): void {
    store.update((state) => (!modelBodies.length && !state.viewer.modelBodies.length ? state : patchSlice(state, "viewer", { modelBodies })));
  }

  return () => stops.forEach((stop) => stop());
}

function withHealedModel(state: WorkspaceState, heal: { project: Project; displayModel: DisplayModel }, change: string): WorkspaceState {
  return { ...state, document: { ...amendProject(state.document, change, () => heal.project), displayModel: heal.displayModel } };
}

export function stepContent(displayModel: DisplayModel | null): string | null {
  return displayModel?.nativeCad?.format === "step" ? displayModel.nativeCad.contentBase64 ?? null : null;
}

function supportedFaceIds(project: Project): string[] {
  return project.studies.flatMap((study) => {
    const selectionById = new Map(study.namedSelections.map((selection) => [selection.id, selection]));
    return study.constraints.flatMap((constraint) => selectionById.get(constraint.selectionRef)?.geometryRefs.filter((ref) => ref.entityType === "face").map((ref) => ref.entityId) ?? []);
  }).sort();
}
