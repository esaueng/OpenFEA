import type { WorkspaceSelectors } from "./derived";
import type { OpenEdits } from "./openEdits";
import type { WorkspaceState, WorkspaceStore } from "./workspaceState";
import { withMessage } from "./workspaceState";

/** What every action module works on. */
export interface WorkspaceRuntime {
  store: WorkspaceStore;
  select: WorkspaceSelectors;
  edits: OpenEdits;
}

export function say(runtime: Pick<WorkspaceRuntime, "store">, message: string): void {
  runtime.store.update((state) => withMessage(state, message));
}

export function stateOf(runtime: Pick<WorkspaceRuntime, "store">): WorkspaceState {
  return runtime.store.getState();
}

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : typeof error === "string" ? error : fallback;
}

export function isAbortError(error: unknown): error is Error {
  return error instanceof Error && error.name === "AbortError";
}
