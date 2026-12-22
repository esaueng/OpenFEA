import type { ThemeMode } from "../workspaceViewTypes";

/**
 * Shown while a stored project is read. The start screen used to fill this gap,
 * so reloading a saved project flashed "Create new project" before it appeared.
 */
export function WorkspaceRestoringShell({ themeMode }: { themeMode: ThemeMode }) {
  return (
    <div className={`workspace-restoring theme-${themeMode}`} role="status" aria-live="polite">
      <span>Restoring your workspace...</span>
    </div>
  );
}
