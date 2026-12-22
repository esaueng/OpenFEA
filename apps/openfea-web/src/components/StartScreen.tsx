import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SampleAnalysisType, SampleModelId } from "../lib/api";
import { getOfflineReadiness, offlineReadinessLabel, subscribeOfflineReadiness } from "../lib/offlineStatus";
import { GITHUB_URL, KofiLink } from "./KofiLink";
import { OpenFeaLogoMark } from "./OpenFeaLogoMark";
import { SampleAnalysisPicker } from "./SampleAnalysisPicker";
import { SampleOptionCard } from "./SampleOptionCard";
import { sampleAnalysisOptionFor } from "./sampleAnalysisOptions";
import { sampleStudiesFor } from "./sampleOptions";
import { useProjectLibrary } from "../hooks/useProjectLibrary";
import { createProjectShelf, type ProjectShelf } from "../lib/projectShelf";
import { recentProjectFiles, requestRecentProjectFile, type RecentProjectEntry, type RecentProjectFiles } from "../recentProjects";
import { PROJECT_FILE_ACCEPT, RecentProjects } from "./RecentProjects";

interface StartScreenProps {
  onLoadSample: (sample?: SampleModelId, analysisType?: SampleAnalysisType) => void;
  onCreateProject: () => void;
  onOpenProject: (file: File) => void;
  /** Opens a project stored in this browser. */
  onOpenStored: (id: string) => void;
  /** The stored projects. The workspace passes its own, which also knows the open project. */
  library?: ProjectShelf;
  /** Older recents, kept as file handles. */
  files?: RecentProjectFiles;
  /** Why the last project did not open. */
  error?: string | null;
  /** True while the workspace chunk loads after a click; the pressed action reads as busy instead of dead (2026-09 review D23). */
  busy?: boolean;
  /** The project still held in memory after "Back to start", so it can be resumed rather than silently replaced. */
  continueProject?: { name: string; onContinue: () => void };
}

export function StartScreen({ onLoadSample, onCreateProject, onOpenProject, onOpenStored, library, files, error = null, busy = false, continueProject }: StartScreenProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Truthful cache state (see lib/offlineStatus.ts): "Offline-ready" only
  // once the service worker reports every precached asset (wasm included) in
  // cache; nothing at all when there is no service worker.
  const offlineReadiness = useSyncExternalStore(subscribeOfflineReadiness, getOfflineReadiness, getOfflineReadiness);
  const offlineLabel = offlineReadinessLabel(offlineReadiness);
  const [selectedAnalysisType, setSelectedAnalysisType] = useState<SampleAnalysisType>("static_stress");
  const stored = useProjectLibrary(useMemo(() => library ?? createProjectShelf(), [library]));
  const recentFiles = useRecentFiles(files, onOpenProject);
  const problem = error ?? recentFiles.error ?? stored.error;

  function loadSample(sample: SampleModelId) {
    onLoadSample(sample, selectedAnalysisType);
  }

  const chooseProjectFile = () => fileInputRef.current?.click();
  const screenRef = useRef<HTMLElement>(null);

  // The keys on the buttons work at once, not only after a click on the page.
  useEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) screenRef.current?.focus({ preventScroll: true });
  }, []);

  const firstSample = sampleStudiesFor(selectedAnalysisType)[0]!;

  return (
    <main
      className="start-screen"
      ref={screenRef}
      tabIndex={-1}
      onKeyDown={(event) => {
        // Only when <main> itself has focus. Unguarded, these fired from any focused
        // descendant — WCAG 2.1.4, which the workspace's own single-key handler already
        // cites and honours.
        if (event.target !== event.currentTarget || event.repeat) return;
        if (event.key === "Enter") {
          event.preventDefault();
          if (busy) return;
          if (continueProject) continueProject.onContinue();
          else loadSample(firstSample.id);
        }
        if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === "n") {
          event.preventDefault();
          onCreateProject();
        }
        if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === "o") {
          event.preventDefault();
          chooseProjectFile();
        }
      }}
    >
      <div className="start-column">
        <header className="start-brand" aria-labelledby="openfea-title">
          <OpenFeaLogoMark className="start-mark" title="OpenFEA mark" />
          <h1 id="openfea-title">OpenFEA</h1>
          <p className="start-lede">
            Check a part before you make it: where it is stressed, how far it bends, when it buckles, how it vibrates and how warm it gets.
            It all runs in your browser, so your files stay on this device.
          </p>
        </header>

        <section className="start-actions" aria-label="Get started" aria-busy={busy}>
          {busy && <p className="start-busy" role="status" aria-live="polite">Opening the workspace…</p>}
          {continueProject && (
            <button className="start-action start-continue primary" type="button" disabled={busy} onClick={() => continueProject.onContinue()}>
              <span>
                <strong>Continue {continueProject.name}</strong>
                <small>This project is still open</small>
              </span>
              <span aria-hidden="true">→</span>
            </button>
          )}
          <div className="start-action-grid">
            <button className={`start-action ${continueProject ? "secondary" : "primary"} sample-action`} type="button" disabled={busy} onClick={() => loadSample(firstSample.id)}>
              <span>
                <strong>Try a sample</strong>
                <small>{firstSample.shortTitle} · {sampleAnalysisOptionFor(selectedAnalysisType).name.toLowerCase()}</small>
              </span>
              <span aria-hidden="true">→</span>
            </button>
            <button className="start-action secondary" type="button" disabled={busy} onClick={() => onCreateProject()}>
              <span>
                <strong>New study</strong>
                <small>Bring your own part as a STEP file</small>
              </span>
              <kbd>N</kbd>
            </button>
            <button className="start-action secondary" type="button" disabled={busy} onClick={chooseProjectFile}>
              <span>
                <strong>Open a project file</strong>
                <small>An .openfea.json saved on this device</small>
              </span>
              <kbd>O</kbd>
            </button>
          </div>
          <input
            ref={fileInputRef}
            className="visually-hidden"
            type="file"
            aria-label="Open project file"
            tabIndex={-1}
            accept={PROJECT_FILE_ACCEPT}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) onOpenProject(file);
            }}
          />
        </section>

        <StartSamplesSection
          analysisType={selectedAnalysisType}
          disabled={busy}
          onSelectAnalysisType={setSelectedAnalysisType}
          onLoadSample={loadSample}
        />

        {stored.entries && (
          <RecentProjects
            projects={stored.entries}
            files={recentFiles.entries}
            busy={busy}
            onOpen={onOpenStored}
            onRename={(id, name) => void stored.rename(id, name)}
            onDelete={(id) => void stored.remove(id)}
            onOpenFile={(entry) => void recentFiles.open(entry)}
            onForgetFile={(id) => void recentFiles.forget(id)}
          />
        )}
        {problem && <p className="start-inline-error" role="alert">{problem}</p>}

        <footer className="start-footer">
          <span className="local-runtime">
            Runs locally in your browser
            {offlineLabel ? (
              <span className="offline-readiness" role="status">
                {` · ${offlineLabel}`}
              </span>
            ) : null}
          </span>
          <span className="start-footer-links">
            <a className="start-credit" href="https://esauengineering.com/" target="_blank" rel="noreferrer">
              Built by Esau Engineering
            </a>
            <span aria-hidden="true"> · </span>
            <KofiLink />
            <span aria-hidden="true"> · </span>
            <a className="start-github" href={GITHUB_URL} target="_blank" rel="noreferrer">GitHub</a>
          </span>
        </footer>
      </div>
    </main>
  );
}

interface StartSamplesSectionProps {
  analysisType: SampleAnalysisType;
  disabled?: boolean;
  onSelectAnalysisType: (analysisType: SampleAnalysisType) => void;
  onLoadSample: (sample: SampleModelId) => void;
}

/** Inline sample gallery: pick what you want to find out, then open a part set up for it with one click. */
export function StartSamplesSection({ analysisType, disabled = false, onSelectAnalysisType, onLoadSample }: StartSamplesSectionProps) {
  const { name, question } = sampleAnalysisOptionFor(analysisType);
  return (
    <section className="start-samples" aria-labelledby="start-samples-title">
      <div className="start-section-header">
        <h2 id="start-samples-title">Samples</h2>
        <p>Open one, then press Run simulation. Everything else is already set.</p>
      </div>
      <div className="start-samples-layout">
        <SampleAnalysisPicker value={analysisType} onSelect={onSelectAnalysisType} />
        <div className="start-sample-list" role="group" aria-label={`${name} samples`}>
          <p className="start-sample-question">{question}</p>
          {sampleStudiesFor(analysisType).map((option) => (
            <SampleOptionCard
              key={option.id}
              option={option}
              selected={false}
              openOnClick
              disabled={disabled}
              onSelect={onLoadSample}
              onOpen={onLoadSample}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

/** Files opened before this browser stored projects itself. Each leaves this list once it is opened. */
function useRecentFiles(source: RecentProjectFiles | undefined, onOpenProject: (file: File) => void) {
  const files = useMemo(() => source ?? recentProjectFiles(), [source]);
  const [entries, setEntries] = useState<RecentProjectEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    // An unreadable list of old shortcuts is not worth an error on the start screen.
    files.list().then((found) => { if (!cancelled) setEntries(found); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [files]);

  async function forget(id: string) {
    setEntries((current) => current.filter((entry) => entry.id !== id));
    await files.remove(id).catch(() => undefined);
  }

  async function open(entry: RecentProjectEntry) {
    setError(null);
    try {
      const file = await requestRecentProjectFile(entry);
      await forget(entry.id);
      onOpenProject(file);
    } catch (reason) {
      setError(reason instanceof Error && reason.message ? reason.message : `Could not open ${entry.filename}.`);
    }
  }

  return { entries, error, open, forget };
}
