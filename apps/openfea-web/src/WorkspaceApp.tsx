import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import type { DisplayModel, Project, Study } from "@openfea/schema";
import type { WorkspaceInitialAction } from "./App";
import { shouldShowStartScreen } from "./appShellState";
import { readAutosavedThemeMode } from "./autosaveStorage";
import { usePageTheme } from "./hooks/usePageTheme";
import { NEW_START, StartScreen, type StartInput } from "./components/StartScreen";
import { AnswerCard } from "./components/workspace/AnswerCard";
import { AnswerStrip } from "./components/workspace/AnswerStrip";
import { InspectorPane } from "./components/workspace/InspectorPane";
import { OutlinePane } from "./components/workspace/OutlinePane";
import { PhoneBar, PhoneNews, PhoneOverlay } from "./components/workspace/PhoneBar";
import { PhoneSheetEdge, usePhoneSheetHeights } from "./components/workspace/SheetEdge";
import { SettingsCard } from "./components/workspace/SettingsCard";
import { FirstStudyScreen } from "./components/workspace/StudyTypePicker";
import { SheetRow, TableSheet, WorkspaceStatus } from "./components/workspace/TableSheet";
import { TopBar } from "./components/workspace/TopBar";
import { ViewerPane, WorkspaceNoticeOverlay } from "./components/workspace/ViewerPane";
import { ViewTools } from "./components/workspace/ViewTools";
import { WorkBar } from "./components/workspace/WorkBar";
import { ReplacementQuestion, WorkspaceDialogs } from "./components/workspace/WorkspaceDialogs";
import { WorkspaceRestoringShell } from "./components/WorkspaceRestoringShell";
import { useKeepFocus } from "./hooks/useKeepFocus";
import { ONE_COLUMN_QUERY, useMediaQuery } from "./hooks/useMediaQuery";
import { createProjectStorage, type OpenedProject } from "./state/projectStorage";
import { createWorkspace, useWorkspace, useWorkspaceState, WorkspaceContext, type Workspace } from "./state/workspace";
import { isSolverRunning, patchSlice, studyOf, withMessage } from "./state/workspaceState";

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
    case "loadSample": return void projects.loadSample(action.sample, action.analysisType, action.load);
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
  usePageTheme(useWorkspaceState((state) => state.preferences.themeMode));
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
        onLoadSample={(sample, analysisType, load) => void projects.loadSample(sample, analysisType, load)}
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
      <div className="workspace without-study">
        <FirstStudyScreen />
        <TableSheet study={null} />
      </div>
      <SheetRow study={null} />
      <WorkspaceDialogs />
    </div>
  );
}

/** Where the panel stands in this frame. */
function HostedInspector({ host }: { host: HTMLElement }) {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { place.current!.appendChild(host); }, [host]);
  return <div ref={place} className="inspector-place" />;
}

/** The part fills a wide window, with the setup at its left, the tools of the view at its right and the answer under it; a phone has it above a sheet. The viewer shows the part's size in the project's unit; the panels calculate with the size as it is stored. */
function StudyWorkspace({ project, displayModel, viewerModel, study }: { project: Project; displayModel: DisplayModel; viewerModel: DisplayModel; study: Study }) {
  const themeMode = useWorkspaceState((state) => state.preferences.themeMode);
  const { showDetails } = useWorkspace();
  const inPhoneFrame = useMediaQuery(ONE_COLUMN_QUERY);
  const outlineShown = useWorkspaceState((state) => inPhoneFrame && state.popover === "outline");
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  const mainRef = useRef<HTMLElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  useKeepFocus(shellRef, mainRef);
  const [inspectorHost] = useState(() => {
    const host = document.createElement("div");
    host.className = "inspector-host";
    return host;
  });
  const hasInspector = useWorkspaceState((state) => inPhoneFrame || state.settings.showsForm);
  const inspector = <HostedInspector host={inspectorHost} />;

  function skipToMain(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    window.history.replaceState(window.history.state, "", "#workspace-main");
    mainRef.current?.focus();
  }

  /** The row that was opened goes with the outline, and the keyboard goes on in the panel. */
  function leaveOutline(): void {
    showDetails();
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".side-panel h2")?.focus());
  }

  function leaveOutlineByKey(event: KeyboardEvent): void {
    if (event.key !== "Escape" || (event.target as Element).matches("input")) return;
    event.stopPropagation();
    leaveOutline();
  }

  return (
    <div ref={shellRef} className={`app-shell theme-${themeMode}${inPhoneFrame ? "" : " lean"}`}>
      <a className="skip-link" href="#workspace-main" onClick={skipToMain}>Skip to main content</a>
      {/* Beside each other, two results need its room. */}
      {inPhoneFrame ? <TopBar project={project} hasStudy /> : isComparing ? null : <WorkBar project={project} />}
      <WorkspaceMain ref={mainRef} className={`workspace${isComparing ? " comparing" : ""}`}>
        <h1 className="visually-hidden">{project.name ? `OpenFEA: ${project.name}` : "OpenFEA workspace"}</h1>
        {outlineShown ? <aside className="outline-dock" id="workspace-outline" aria-label="Project outline" onKeyDown={leaveOutlineByKey}><OutlinePane onNavigate={leaveOutline} /></aside> : null}
        {inPhoneFrame ? null : (
          <div className="cards">
            <SettingsCard>{inspector}</SettingsCard>
            {isComparing ? null : <ViewTools />}
            <div className="cards-foot">
              {isComparing ? null : <WorkspaceNoticeOverlay />}
              <PhoneNews />
              {isComparing ? null : <AnswerCard />}
            </div>
          </div>
        )}
        {inPhoneFrame || isComparing ? <AnswerStrip /> : null}
        <ViewerPane displayModel={viewerModel} study={study} />
        {inPhoneFrame ? <PhoneSheetEdge /> : null}
        {inPhoneFrame ? inspector : null}
        <TableSheet study={study} onPhone={inPhoneFrame} hasTabs />
        {/* Always there: a card that is open while the window gets narrow moves into it. */}
        <PhoneOverlay hasNews={inPhoneFrame} />
        {inPhoneFrame ? <PhoneBar study={study} /> : <div className="visually-hidden"><WorkspaceStatus /></div>}
      </WorkspaceMain>
      {/* One panel for both frames and behind a comparison, so that what is typed in it is not lost with its place. After its place, for what takes the keyboard. */}
      {hasInspector ? createPortal(<InspectorPane project={project} displayModel={displayModel} study={study} />, inspectorHost) : null}
      <WorkspaceDialogs />
    </div>
  );
}

/** It has the height of the sheet of a phone, so that nothing in it is drawn again while that is dragged. */
function WorkspaceMain({ ref, className, children }: { ref: Ref<HTMLElement>; className: string; children: ReactNode }) {
  const { height } = usePhoneSheetHeights();
  return <main ref={ref} className={className} style={{ "--phone-sheet-h": `${height}px` } as CSSProperties} id="workspace-main" tabIndex={-1}>{children}</main>;
}
