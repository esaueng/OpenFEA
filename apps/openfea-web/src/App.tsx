import { countWorkspaceSession, trackUsage } from "./analytics";
import { lazy, Suspense, useEffect, useState } from "react";
import { usePageTheme } from "./hooks/usePageTheme";
import { hasAutosavedWorkspace, readAutosavedThemeMode, rememberThemeMode } from "./autosaveStorage";
import { NEW_START, StartScreen } from "./components/StartScreen";
import type { SupportedStudyType } from "@openfea/schema";
import type { SampleAnalysisType, SampleModelId } from "./lib/api";
import { WorkspaceRestoringShell } from "./components/WorkspaceRestoringShell";
import type { ThemeMode } from "./workspaceViewTypes";
import { loadModule } from "./lib/loadModule";

export type WorkspaceInitialAction =
  | { type: "loadSample"; sample: SampleModelId; analysisType: SampleAnalysisType; load?: number }
  | { type: "createProject"; file: File; analysisTypes: readonly SupportedStudyType[] }
  | { type: "openProject"; file: File }
  | { type: "openStored"; id: string };

const lazyWorkspaceImport = () => loadModule(() => import("./WorkspaceApp")).then((module) => ({ default: module.WorkspaceApp }));
const WorkspaceApp = lazy(lazyWorkspaceImport);

export function isSupportedAppPath(pathname: string): boolean {
  return pathname === "/" || pathname === "/index.html";
}

function NotFoundScreen() {
  return (
    <main className={`app-not-found theme-${readAutosavedThemeMode()}`}>
      <p>404</p>
      <h1>Page not found</h1>
      <p>OpenFEA has only one page.</p>
      <a className="primary" href="/">Return to OpenFEA</a>
    </main>
  );
}

export function App() {
  const pathname = typeof window === "undefined" ? "/" : window.location?.pathname ?? "/";
  if (!isSupportedAppPath(pathname)) return <NotFoundScreen />;

  return <WorkspaceRoute />;
}

function WorkspaceRoute() {
  useEffect(() => { countWorkspaceSession(); trackUsage("workspace_opened"); }, []);
  const [restoresWorkspace] = useState(hasAutosavedWorkspace);
  const [themeMode, setThemeMode] = useState<ThemeMode>(readAutosavedThemeMode);
  usePageTheme(themeMode);
  // While the workspace chunk loads, the last thing asked for is what it opens with.
  const [initialAction, setInitialAction] = useState<WorkspaceInitialAction | null>(null);
  const [startInput, setStartInput] = useState(NEW_START);

  const startScreen = (
    <div className={`theme-scope theme-${themeMode}`}>
      <StartScreen
        themeMode={themeMode}
        onThemeModeChange={(next) => {
          rememberThemeMode(next);
          setThemeMode(next);
        }}
        input={startInput}
        onInputChange={setStartInput}
        reading={initialAction && "file" in initialAction ? { kind: initialAction.type === "createProject" ? "part" : "project", name: initialAction.file.name } : null}
        opening={initialAction !== null}
        onCreateProject={(file, analysisTypes) => setInitialAction({ type: "createProject", file, analysisTypes })}
        onLoadSample={(sample, analysisType, load) => setInitialAction({ type: "loadSample", sample, analysisType, load })}
        onOpenProject={(file) => setInitialAction({ type: "openProject", file })}
        onOpenStored={(id) => setInitialAction({ type: "openStored", id })}
      />
    </div>
  );

  if (!restoresWorkspace && !initialAction) return startScreen;

  return (
    <Suspense fallback={initialAction ? startScreen : <WorkspaceRestoringShell themeMode={themeMode} />}>
      <WorkspaceApp initialAction={initialAction} startInput={startInput} />
    </Suspense>
  );
}
