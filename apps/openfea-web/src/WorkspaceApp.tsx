import { useEffect, useRef, useState, type MouseEvent } from "react";
import type { DisplayModel, Project, Study } from "@openfea/schema";
import type { WorkspaceInitialAction } from "./App";
import { shouldShowStartScreen } from "./appShellState";
import { readAutosavedThemeMode } from "./autosaveStorage";
import { BottomPanel, studySummaryLine } from "./components/BottomPanel";
import { NEW_START, StartScreen, type StartInput } from "./components/StartScreen";
import { AnswerStrip } from "./components/workspace/AnswerStrip";
import { InspectorPane } from "./components/workspace/InspectorPane";
import { OutlinePane } from "./components/workspace/OutlinePane";
import { FirstStudyScreen } from "./components/workspace/StudyTypePicker";
import { OUTLINE_DRAWER_QUERY, TopBar } from "./components/workspace/TopBar";
import { ViewerPane } from "./components/workspace/ViewerPane";
import { ReplacementQuestion, WorkspaceDialogs } from "./components/workspace/WorkspaceDialogs";
import { WorkspaceRestoringShell } from "./components/WorkspaceRestoringShell";
import { useKeepFocus } from "./hooks/useKeepFocus";
import { useMediaQuery } from "./hooks/useMediaQuery";
import { createProjectStorage, type OpenedProject } from "./state/projectStorage";
import { createWorkspace, useWorkspace, useWorkspaceState, WorkspaceContext, type Workspace } from "./state/workspace";
import { isSolverRunning, patchSlice, studyOf, withMessage, type WorkspaceState } from "./state/workspaceState";

interface WorkspaceAppProps {
  /** What the start screen was asked for. Without it the last open project is restored. */
  initialAction?: WorkspaceInitialAction | null;
  /** What was ticked and typed there, for the case that it does not open. */
  startInput?: StartInput;
}

export function WorkspaceApp({ initialAction = null, startInput = NEW_START }: WorkspaceAppProps) {
  const workspace = useOpenedWorkspace(initialAction);
  if (!workspace) return <WorkspaceRestoringShell themeMode={readAutosavedThemeMode()} />;
  return (
    <WorkspaceContext value={workspace}>
      <WorkspaceScreen startInput={startInput} />
    </WorkspaceContext>
  );
}

/** Creates the workspace once its project is read, and keeps it running while it is mounted. */
function useOpenedWorkspace(initialAction: WorkspaceInitialAction | null): Workspace | null {
  const [storage] = useState(createProjectStorage);
  const [workspace, setWorkspace] = useState<Workspace | null>(() => (initialAction ? createWorkspace({ storage }) : null));
  const openedActionRef = useRef(false);

  useEffect(() => {
    if (workspace) return undefined;
    let cancelled = false;
    const open = (opened: OpenedProject | null, problem?: string) => {
      if (cancelled) return;
      const created = createWorkspace({ storage, opened });
      if (problem) created.store.update((state) => withMessage(patchSlice(state, "notices", { startError: problem }), problem));
      setWorkspace(created);
    };
    storage.openLast().then(
      (opened) => open(opened),
      () => open(null, "The last project could not be read from this browser.")
    );
    return () => { cancelled = true; };
  }, [storage, workspace]);

  useEffect(() => workspace?.start(), [workspace]);

  useEffect(() => {
    // Effects run twice in development; the action must not.
    if (!workspace || !initialAction || openedActionRef.current) return;
    openedActionRef.current = true;
    runInitialAction(workspace, initialAction);
  }, [initialAction, workspace]);

  return workspace;
}

function runInitialAction({ projects }: Workspace, action: WorkspaceInitialAction): void {
  switch (action.type) {
    case "loadSample": return void projects.loadSample(action.sample, action.analysisType);
    case "createProject": return void projects.create(action.file, action.analysisTypes);
    case "openProject": return void projects.openFile(action.file);
    case "openStored": return void projects.openStored(action.id);
  }
}

function WorkspaceScreen({ startInput }: { startInput: StartInput }) {
  const { select } = useWorkspace();
  const project = useWorkspaceState((state) => state.document.project);
  const displayModel = useWorkspaceState((state) => state.document.displayModel);
  const viewerModel = useWorkspaceState(select.displayModelForUi);
  const study = useWorkspaceState(studyOf);
  const showStart = useWorkspaceState((state) => shouldShowStartScreen({
    homeRequested: state.navigation.homeRequested,
    hasProject: Boolean(state.document.project),
    hasDisplayModel: Boolean(state.document.displayModel)
  }));
  if (showStart || !project || !displayModel || !viewerModel) return <WorkspaceStart inputAtFirst={startInput} />;
  return study ? <StudyWorkspace project={project} displayModel={displayModel} viewerModel={viewerModel} study={study} /> : <NoStudyWorkspace project={project} />;
}

function WorkspaceStart({ inputAtFirst }: { inputAtFirst: StartInput }) {
  const { projects, library, setTheme } = useWorkspace();
  const themeMode = useWorkspaceState((state) => state.preferences.themeMode);
  const error = useWorkspaceState((state) => state.notices.startError);
  const reading = useWorkspaceState((state) => state.imports.startingFrom);
  // "Back to start" keeps the project open, and this is the way back to it.
  const openProjectName = useWorkspaceState((state) => (state.document.displayModel ? state.document.project?.name : undefined));
  const isUnsaved = useWorkspaceState((state) => state.storage.saveFailed);
  const results = useWorkspaceState((state) => state.results);
  const note = useOpenProjectNote();
  const [input, setInput] = useState(openProjectName === undefined ? inputAtFirst : NEW_START);
  return (
    // display: contents scope, so the start screen takes the chosen theme's tokens too.
    <div className={`theme-scope theme-${themeMode}`}>
      <StartScreen
        themeMode={themeMode}
        onThemeModeChange={setTheme}
        input={input}
        onInputChange={setInput}
        reading={reading}
        onCreateProject={(file, analysisTypes) => void projects.create(file, analysisTypes)}
        onLoadSample={(sample, analysisType) => void projects.loadSample(sample, analysisType)}
        onOpenProject={(file) => void projects.openFile(file)}
        onOpenStored={(id) => void projects.openStored(id)}
        library={library}
        libraryVersion={results}
        error={error}
        continueProject={openProjectName === undefined ? undefined : { name: openProjectName, note, isUnsaved, onContinue: projects.returnToWorkspace }}
      />
      <ReplacementQuestion />
    </div>
  );
}

/** What the open project does meanwhile. */
function useOpenProjectNote(): string {
  const running = useWorkspaceState(isSolverRunning);
  const failed = useWorkspaceState((state) => state.run.failure !== null);
  const results = useWorkspaceState((state) => state.results);
  const [atFirst] = useState({ running, results });
  if (running) return "Its simulation is running.";
  if (atFirst.running && failed) return "Its simulation failed.";
  return atFirst.running && results !== atFirst.results ? "Its simulation is done." : "This project is still open.";
}

/** A project whose studies were all deleted, or that was saved without one. */
function NoStudyWorkspace({ project }: { project: Project }) {
  const themeMode = useWorkspaceState((state) => state.preferences.themeMode);
  return (
    <div className={`app-shell theme-${themeMode}`}>
      <TopBar project={project} hasStudy={false} />
      <FirstStudyScreen />
      <StatusBar study={null} />
      <WorkspaceDialogs />
    </div>
  );
}

/** The viewer shows the part's size in the project's unit; the panels calculate with the size as it is stored. */
function StudyWorkspace({ project, displayModel, viewerModel, study }: { project: Project; displayModel: DisplayModel; viewerModel: DisplayModel; study: Study }) {
  const themeMode = useWorkspaceState((state) => state.preferences.themeMode);
  const narrow = useMediaQuery(OUTLINE_DRAWER_QUERY);
  const outlineDocked = useWorkspaceState((state) => state.preferences.outlineDocked) && !narrow;
  const mainRef = useRef<HTMLElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  useKeepFocus(shellRef, mainRef);

  function skipToMain(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    window.history.replaceState(window.history.state, "", "#workspace-main");
    mainRef.current?.focus();
  }

  return (
    <div ref={shellRef} className={`app-shell theme-${themeMode}`}>
      <a className="skip-link" href="#workspace-main" onClick={skipToMain}>Skip to main content</a>
      <TopBar project={project} hasStudy />
      <main ref={mainRef} className={outlineDocked ? "workspace with-outline" : "workspace"} id="workspace-main" tabIndex={-1}>
        <h1 className="visually-hidden">{project.name ? `OpenFEA: ${project.name}` : "OpenFEA workspace"}</h1>
        {outlineDocked ? <aside className="outline-dock" id="workspace-outline" aria-label="Project outline"><OutlinePane /></aside> : null}
        <AnswerStrip />
        <ViewerPane displayModel={viewerModel} study={study} />
        <InspectorPane project={project} displayModel={displayModel} study={study} />
      </main>
      <StatusBar study={study} />
      <WorkspaceDialogs />
    </div>
  );
}

function StatusBar({ study }: { study: Study | null }) {
  const { select, clearLog } = useWorkspace();
  const messages = useWorkspaceState((state) => state.messages);
  const solverStatus = useWorkspaceState((state) => solverStatusOf(state, select));
  return (
    <BottomPanel
      status={messages.status}
      logs={messages.logs}
      solverStatus={solverStatus}
      studySummary={study ? studySummaryLine(study) : undefined}
      onClearLogs={clearLog}
    />
  );
}

function solverStatusOf(state: WorkspaceState, select: Workspace["select"]): string {
  if (isSolverRunning(state)) return "Running";
  if (state.mesh.active) return "Meshing";
  if (select.runError(state)) return "Error";
  if (select.resultsOutdatedBy(state)) return "Outdated";
  return select.resultDisplayEligible(state) ? "Complete" : "Idle";
}
