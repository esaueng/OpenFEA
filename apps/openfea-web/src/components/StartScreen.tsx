import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent } from "react";
import type { SupportedStudyType } from "@openfea/schema";
import { Moon, Sun, X } from "lucide-react";
import { useKeepFocus } from "../hooks/useKeepFocus";
import { useProjectLibrary } from "../hooks/useProjectLibrary";
import type { SampleAnalysisType, SampleModelId } from "../lib/api";
import { getOfflineReadiness, offlineReadinessLabel, subscribeOfflineReadiness } from "../lib/offlineStatus";
import { createProjectShelf, type ProjectShelf } from "../lib/projectShelf";
import { holdUpdates } from "../lib/updateHold";
import { BUILDER_URL, COUNTING_URL, GITHUB_URL } from "../links";
import { OPENABLE_FILE_ACCEPT, PROJECT_FILE_ACCEPT, openableFile } from "../openableFiles";
import { recentProjectFiles, requestRecentProjectFile, type RecentProjectEntry, type RecentProjectFiles } from "../recentProjects";
import type { ThemeMode } from "../workspaceViewTypes";
import { KofiLink } from "./KofiLink";
import { OpenFeaLogoMark } from "./OpenFeaLogoMark";
import type { PartDraft } from "./ParametricPartBuilder";
import { ProjectTable } from "./ProjectTable";
import { sampleAnalysisOptionFor } from "./sampleAnalysisOptions";
import { DEMOS } from "./start/demos";
import { DemoStage } from "./start/DemoStage";
import { SampleCards } from "./start/SampleCards";
import { StartQuestions, type PickedQuestions } from "./StartQuestions";
import "../styles/start.css";
import { loadModule } from "../lib/loadModule";

const ParametricPartBuilder = lazy(() => loadModule(() => import("./ParametricPartBuilder")).then((module) => ({ default: module.ParametricPartBuilder })));

/** What was picked and typed. It is kept above the page, which is mounted anew while the workspace loads. */
export interface StartInput extends PickedQuestions {
  /** Where the slider of a question was left. */
  tried: Partial<Record<SampleAnalysisType, number>>;
  /** The part builder is open. */
  building: boolean;
  part?: PartDraft;
}

export const NEW_START: StartInput = { questions: ["static_stress"], shown: "static_stress", tried: {}, building: false };

interface StartScreenProps {
  themeMode: ThemeMode;
  onThemeModeChange: (themeMode: ThemeMode) => void;
  input: StartInput;
  onInputChange: (input: StartInput) => void;
  /** Starts a project of the part in this file, with a study for each analysis. */
  onCreateProject: (file: File, analysisTypes: readonly SupportedStudyType[]) => void;
  /** Opens a sample, with this size of its load if there is one. */
  onLoadSample: (sample: SampleModelId, analysisType: SampleAnalysisType, load?: number) => void;
  onOpenProject: (file: File) => void;
  /** Opens a project stored in this browser. */
  onOpenStored: (id: string) => void;
  /** The stored projects. The workspace passes its own, which also knows the open project. */
  library?: ProjectShelf;
  /** The list is read again when this changes. */
  libraryVersion?: unknown;
  /** Older recents, kept as file handles. */
  files?: RecentProjectFiles;
  /** Why the last project did not open. */
  error?: string | null;
  /** The file that is being read. */
  reading?: { kind: "part" | "project"; name: string } | null;
  /** The workspace is still loading after a click, which reads as dead without a word (2026-09 review D23). */
  opening?: boolean;
  /** The project still held in memory after "Back to start", so it can be resumed rather than silently replaced. */
  continueProject?: { name: string; note: string; isUnsaved: boolean; onContinue: () => void };
}

const hasFiles = (transfer: DataTransfer | null): transfer is DataTransfer => Boolean(transfer?.types.includes("Files"));

export function StartScreen({ themeMode, onThemeModeChange, input, onInputChange, onCreateProject, onLoadSample, onOpenProject, onOpenStored, library, libraryVersion, files, error = null, reading = null, opening = false, continueProject }: StartScreenProps) {
  const pageRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const partInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const { questions, shown, tried, building } = input;
  const [dragging, setDragging] = useState(false);
  const [used, setUsed] = useState(false);
  /** The last thing that went wrong. */
  const [problem, setProblem] = useState<string | null>(null);
  const stored = useProjectLibrary(useMemo(() => library ?? createProjectShelf(), [library]), setProblem, libraryVersion);
  const recentFiles = useRecentFiles(files, onOpenProject, setProblem);
  const readsPart = reading?.kind === "part";
  const isWaiting = opening || reading !== null;
  const holdsWork = used || reading !== null || input !== NEW_START;
  // The keys on the buttons work at once, not only after a click on the page.
  useKeepFocus(pageRef, mainRef);

  useEffect(() => { if (error) setProblem(error); }, [error]);
  // A new version reloads the page. It would take the ticks, an open file dialog and the file that is read with it.
  useEffect(() => (holdsWork ? holdUpdates() : undefined), [holdsWork]);

  useEffect(() => {
    // Beside the page, on a question that is open, the browser would leave the app to show the file.
    const refuseFiles = (event: globalThis.DragEvent) => {
      if (event.defaultPrevented || !hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", refuseFiles);
    window.addEventListener("drop", refuseFiles);
    return () => {
      window.removeEventListener("dragover", refuseFiles);
      window.removeEventListener("drop", refuseFiles);
    };
  }, []);

  /** An action takes away what the last one said. */
  function anew<Args extends unknown[]>(action: (...args: Args) => void) {
    return (...args: Args) => {
      setProblem(null);
      action(...args);
    };
  }

  function openFiles(chosen: Iterable<File> | null) {
    const list = [...(chosen ?? [])];
    if (!list.length) return;
    const result = openableFile(list);
    setProblem(result.kind === "problem" ? result.message : null);
    if (result.kind === "part") onCreateProject(result.file, questions);
    if (result.kind === "project") onOpenProject(result.file);
  }

  function dropHandler(handle: (event: DragEvent) => void) {
    return (event: DragEvent) => {
      if (!hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      handle(event);
    };
  }

  const buildsOrContinues = building || continueProject;
  /** Until both lists are read it is not known which section comes first. */
  const listsAreRead = stored.entries !== null && recentFiles.entries !== null;
  /** Nothing is stored in this browser yet, so there is more to do with a sample than with an empty list. */
  const isNewHere = stored.entries?.length === 0 && recentFiles.entries?.length === 0 && !continueProject;
  const projects = (
    <section key="projects" aria-busy={!listsAreRead} aria-labelledby="start-projects-title">
      <div className="start-heading">
        <h2 id="start-projects-title">Your projects</h2>
        <button className="text-button" type="button" title="Key O" aria-keyshortcuts="O" onClick={() => projectInputRef.current?.click()}>Open a project file</button>
        {stored.entries?.length ? <p>Kept in this browser</p> : null}
      </div>
      {stored.entries ? (
        <ProjectTable
          projects={stored.entries}
          files={recentFiles.entries ?? []}
          keepsProjects={stored.keepsProjects && !continueProject?.isUnsaved}
          onOpen={anew(onOpenStored)}
          onRename={anew((id, name) => void stored.rename(id, name))}
          onDelete={anew((id) => void stored.remove(id))}
          onOpenFile={anew((entry) => void recentFiles.open(entry))}
          onForgetFile={(id) => void recentFiles.forget(id)}
        />
      ) : null}
      <input ref={projectInputRef} className="visually-hidden" type="file" aria-label="Project file" tabIndex={-1} accept={PROJECT_FILE_ACCEPT} onChange={({ currentTarget }) => {
        openFiles(currentTarget.files);
        currentTarget.value = "";
      }} />
    </section>
  );
  const samples = (
    <section key="samples" aria-busy={!listsAreRead} aria-labelledby="start-samples-title">
      <div className="start-heading">
        <h2 id="start-samples-title">Samples</h2>
        <p>Everything is set. Open one and press Run.</p>
      </div>
      <SampleCards isWaiting={isWaiting} onOpen={anew(onLoadSample)} />
    </section>
  );
  return (
    <div
      className="start-page"
      ref={pageRef}
      onPointerDownCapture={() => setUsed(true)}
      onKeyDownCapture={() => setUsed(true)}
      onDragOver={dropHandler(() => setDragging(true))}
      onDragLeave={({ currentTarget, relatedTarget }) => { if (!currentTarget.contains(relatedTarget as Node | null)) setDragging(false); }}
      onDrop={dropHandler((event) => {
        setDragging(false);
        openFiles(event.dataTransfer.files);
      })}
    >
      <header className="start-bar">
        <OpenFeaLogoMark />
        <strong>OpenFEA</strong>
        <span role="status">{reading?.kind === "project" ? `Reading ${reading.name}…` : opening && !reading ? "Opening the workspace…" : null}</span>
        <button className="icon-button" type="button" aria-label="Light theme" title={themeMode === "light" ? "Use the dark theme" : "Use the light theme"} aria-pressed={themeMode === "light"} onClick={() => onThemeModeChange(themeMode === "light" ? "dark" : "light")}>
          {themeMode === "light" ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
        </button>
      </header>
      {problem ? (
        <div className="start-problem">
          <p role="alert">{problem}</p>
          <button className="icon-button" type="button" aria-label="Close this message" title="Close" onClick={() => setProblem(null)}><X aria-hidden="true" /></button>
        </div>
      ) : null}
      <div className="start-scroll">
        <main
          ref={mainRef}
          tabIndex={-1}
          onKeyDown={(event) => {
            // Only while <main> itself has the focus, so that no key of a control is taken (WCAG 2.1.4).
            if (event.target !== event.currentTarget || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
            const run = { enter: continueProject?.onContinue, n: () => partInputRef.current?.click(), o: () => projectInputRef.current?.click() }[event.key.toLowerCase()];
            if (!run) return;
            event.preventDefault();
            run();
          }}
        >
          <div className="start-hero">
            <div className="start-title">
              <h1>What do you want to know about your part?</h1>
              {continueProject ? (
                <p className="start-continue">
                  <button className={building ? "secondary" : "primary"} type="button" onClick={continueProject.onContinue}>Continue {continueProject.name}</button>
                  <span role="status">{continueProject.note}{continueProject.isUnsaved ? " This browser could not save it. Save it to a file before you close the page." : null}</span>
                </p>
              ) : null}
            </div>
            <DemoStage
              type={shown}
              isWaiting={isWaiting}
              value={tried[shown] ?? DEMOS[shown].slider.start}
              onChange={(value) => onInputChange({ ...input, tried: { ...tried, [shown]: value } })}
              onOpen={anew(onLoadSample)}
            />
            <div className="start-card">
              <StartQuestions value={input} disabled={readsPart} onChange={(picked) => onInputChange({ ...input, ...picked })} />
              <section className="start-part" aria-labelledby="start-part-title">
                <div className="start-heading">
                  <h2 id="start-part-title">2. Ask your part</h2>
                  <p>Opens with: {questions.map((type) => sampleAnalysisOptionFor(type).name).join(", ")}</p>
                </div>
                <div className="start-file">
                  <button className={buildsOrContinues ? "secondary" : "primary"} type="button" title="Key N" aria-keyshortcuts="N" onClick={() => partInputRef.current?.click()}>Choose a STEP file</button>
                  <p role="status">{readsPart ? `Reading ${reading.name}…` : "or drop it anywhere on this page"}</p>
                </div>
                <button className="text-button" type="button" aria-expanded={building} onClick={() => onInputChange({ ...input, building: !building })}>Build a simple part from sizes</button>
                {building ? (
                  <Suspense fallback={<p className="start-note">Loading…</p>}>
                    <ParametricPartBuilder unitSystem="SI" draftAtFirst={input.part} onDraftChange={(part) => onInputChange({ ...input, part })} onCreatePart={(file) => openFiles([file])} />
                  </Suspense>
                ) : null}
                <p className="start-note">It is read and solved on this computer. Nothing is uploaded.</p>
                <input ref={partInputRef} className="visually-hidden" type="file" aria-label="Part file" tabIndex={-1} accept={OPENABLE_FILE_ACCEPT} onChange={({ currentTarget }) => {
                  openFiles(currentTarget.files);
                  currentTarget.value = "";
                }} />
              </section>
            </div>
          </div>

          {isNewHere ? [samples, projects] : [projects, samples]}
        </main>
        <StartFooter />
      </div>
      {dragging ? <div className="start-drop" aria-hidden="true">Drop a STEP file or a project file</div> : null}
    </div>
  );
}

function StartFooter() {
  // Truthful cache state (see lib/offlineStatus.ts): "Works offline" only
  // once the service worker reports every precached asset (wasm included) in
  // cache; nothing at all when there is no service worker.
  const offlineReadiness = useSyncExternalStore(subscribeOfflineReadiness, getOfflineReadiness, getOfflineReadiness);
  const offlineLabel = offlineReadinessLabel(offlineReadiness);
  return (
    <footer className="start-footer">
      <span className="local-runtime">
        Runs locally in your browser
        {offlineLabel ? <span role="status">{` · ${offlineLabel}`}</span> : null}
      </span>
      <span className="start-counting">App opens are counted, not people. <a href={COUNTING_URL} target="_blank" rel="noreferrer">What is counted</a></span>
      <span>
        <a href={BUILDER_URL} target="_blank" rel="noreferrer">Built by Esau Engineering</a>
        <span aria-hidden="true"> · </span>
        <KofiLink />
        <span aria-hidden="true"> · </span>
        <a href={GITHUB_URL} target="_blank" rel="noreferrer">GitHub</a>
      </span>
    </footer>
  );
}

/** Files opened before this browser stored projects itself. Each leaves this list once it is opened. */
function useRecentFiles(source: RecentProjectFiles | undefined, onOpenProject: (file: File) => void, onProblem: (problem: string) => void) {
  const files = useMemo(() => source ?? recentProjectFiles(), [source]);
  const [entries, setEntries] = useState<RecentProjectEntry[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    // An unreadable list of old shortcuts is not worth an error on the start screen.
    files.list().then((found) => { if (!cancelled) setEntries(found); }).catch(() => { if (!cancelled) setEntries([]); });
    return () => { cancelled = true; };
  }, [files]);

  async function forget(id: string) {
    setEntries((current) => current?.filter((entry) => entry.id !== id) ?? null);
    await files.remove(id).catch(() => undefined);
  }

  async function open(entry: RecentProjectEntry) {
    try {
      const file = await requestRecentProjectFile(entry);
      await forget(entry.id);
      onOpenProject(file);
    } catch (reason) {
      onProblem(reason instanceof Error && reason.message ? reason.message : `Could not open ${entry.filename}.`);
    }
  }

  return { entries, open, forget };
}
