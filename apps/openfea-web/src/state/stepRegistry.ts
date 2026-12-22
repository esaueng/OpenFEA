import { peekStepFaceRegistryForBase64, type StepFaceRegistry } from "../stepFaces";
import type { WorkspaceState } from "./workspaceState";

/** The faces of the open STEP part, once the viewer has read them. */
export function stepRegistryOf(state: WorkspaceState): StepFaceRegistry | null {
  const { nativeCad } = state.document.displayModel ?? {};
  return nativeCad?.format === "step" && nativeCad.contentBase64 ? peekStepFaceRegistryForBase64(nativeCad.contentBase64) : null;
}
