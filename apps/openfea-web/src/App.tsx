import { trackUsage } from "./analytics";
import { lazy, Suspense, useEffect, useState } from "react";
import { hasAutosavedWorkspace, readAutosavedThemeMode } from "./autosaveStorage";
import { StartScreen } from "./components/StartScreen";
import type { StudyAnalysisType } from "@openfea/schema";
import type { SampleModelId } from "./lib/api";
import { WorkspaceRestoringShell } from "./components/WorkspaceRestoringShell";
import { loadModule } from "./lib/loadModule";

export type WorkspaceInitialAction =
  | { type: "loadSample"; sample?: SampleModelId; analysisType?: StudyAnalysisType }
  | { type: "createProject" }
  | { type: "openProject"; file: File }
  | { type: "openStored"; id: string };

const lazyWorkspaceImport = () => loadModule(() => import("./WorkspaceApp")).then((module) => ({ default: module.WorkspaceApp }));
const WorkspaceApp = lazy(lazyWorkspaceImport);

export function isSupportedAppPath(pathname: string): boolean {
  return pathname === "/" || pathname === "/index.html";
}

function NotFoundScreen() {
  return (
    <main className="start-screen app-not-found">
      <section className="start-brand" aria-labelledby="not-found-title">
        <p className="app-not-found-code">404</p>
        <h1 id="not-found-title">Page not found</h1>
        <p className="app-not-found-copy">OpenFEA currently has one local workspace route.</p>
        <a className="start-action primary app-not-found-home" href="/">
          <strong>Return to OpenFEA</strong>
          <span aria-hidden="true">→</span>
        </a>
      </section>
    </main>
  );
}

export function App() {
  const pathname = typeof window === "undefined" ? "/" : window.location?.pathname ?? "/";
  if (!isSupportedAppPath(pathname)) return <NotFoundScreen />;

  return <WorkspaceRoute />;
}

function WorkspaceRoute() {
  useEffect(() => { trackUsage("workspace_opened"); }, []);
  const [{ hasRestoredWorkspace, restoredThemeMode }] = useState(() => {
    const hasWorkspace = hasAutosavedWorkspace();
    return {
      hasRestoredWorkspace: hasWorkspace,
      restoredThemeMode: hasWorkspace ? readAutosavedThemeMode() : "dark"
    } as const;
  });
  const [initialAction, setInitialAction] = useState<WorkspaceInitialAction | null>(null);
  const [workspaceRequested, setWorkspaceRequested] = useState(hasRestoredWorkspace);

  function openWorkspace(action: WorkspaceInitialAction) {
    setInitialAction(action);
    setWorkspaceRequested(true);
  }

  // While the workspace chunk loads this same element is the Suspense
  // fallback, so the click must read as busy rather than dead (2026-09 review D23).
  const startScreen = (
    <StartScreen
      busy={initialAction !== null}
      onLoadSample={(sample, analysisType) => openWorkspace({ type: "loadSample", sample, analysisType })}
      onCreateProject={() => openWorkspace({ type: "createProject" })}
      onOpenProject={(file) => openWorkspace({ type: "openProject", file })}
      onOpenStored={(id) => openWorkspace({ type: "openStored", id })}
    />
  );

  if (!workspaceRequested) return startScreen;

  return (
    <Suspense fallback={initialAction ? startScreen : <WorkspaceRestoringShell themeMode={restoredThemeMode} />}>
      <WorkspaceApp initialAction={initialAction} />
    </Suspense>
  );
}
