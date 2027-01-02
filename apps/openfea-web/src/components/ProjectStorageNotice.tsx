import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { downloadDiagnosticReport, hasVisitConsent, setVisitConsent, subscribeVisitConsent } from '../analytics';
import { CloudUpload, Download, HardDrive, X } from "lucide-react";
import type { CloudBackupPreference } from "../cloudBackup";
import "../styles/storage.css";

interface ProjectStorageNoticeProps {
  preference: CloudBackupPreference | null;
  busy: boolean;
  recoveryNeeded: boolean;
  analyticsEnabled: boolean;
  onChooseCloud: () => void;
  onChooseLocal: () => void;
  onAnalyticsEnabledChange: (enabled: boolean) => void;
  onDownloadProject?: () => void;
  onDismiss: () => void;
}

export function ProjectStorageNotice({ preference, busy, recoveryNeeded, analyticsEnabled, onChooseCloud, onChooseLocal, onAnalyticsEnabledChange, onDownloadProject, onDismiss }: ProjectStorageNoticeProps) {
  const visits = useSyncExternalStore(subscribeVisitConsent, hasVisitConsent, () => false);
  const [visitError, setVisitError] = useState(false);
  const title = preference === "cloud"
    ? recoveryNeeded ? "Encrypted recovery is on" : "Encrypted recovery is ready"
    : preference === "local"
      ? "This project stays local"
      : recoveryNeeded ? "Choose how to protect this project" : "Choose your recovery preference";
  const description = preference === "cloud"
    ? recoveryNeeded
      ? "The complete project no longer fits in browser autosave, so OpenFEA will keep an encrypted recovery copy for 30 days. Simulation still runs locally."
      : "Browser autosave is active. If the complete project outgrows browser storage, OpenFEA will keep an encrypted recovery copy for 30 days."
    : preference === "local"
      ? "OpenFEA will not upload recovery data. Use Save project whenever you need a complete file outside this browser."
      : recoveryNeeded
        ? "The complete project is larger than browser autosave can hold. Pick a recovery option without leaving or blocking the workspace."
        : "Browser autosave is active for this project. Choose what OpenFEA should do if the complete project grows beyond the browser storage limit.";
  const recoveryFacts = preference === "local"
    ? ["No project upload", "Manual file saves"]
    : ["Encrypted in this browser", "Deleted after 30 days"];

  const cardRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const card = cardRef.current;
    const before = document.activeElement;
    card?.querySelector("button")?.focus();
    return () => {
      const { activeElement } = document;
      if (before instanceof HTMLElement && (!activeElement || activeElement === document.body || card?.contains(activeElement))) before.focus();
    };
  }, []);

  return (
    <aside ref={cardRef} className="storage-recovery-card" id="project-storage-notice" aria-labelledby="project-storage-title">
      <header className="storage-recovery-header">
        <span>
          <small>Project storage</small>
          <strong id="project-storage-title">{title}</strong>
        </span>
        <button className="remove-glyph" type="button" aria-label="Close project storage" onClick={onDismiss}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <p>{description}</p>
      <ul className="storage-recovery-facts" aria-label="Storage choice details">
        {recoveryFacts.map((fact) => <li key={fact}>{fact}</li>)}
      </ul>
      <div className="storage-recovery-actions">
        <button
          className={`storage-choice cloud ${preference === "cloud" ? "selected" : ""}`}
          type="button"
          aria-pressed={preference === "cloud"}
          disabled={busy}
          onClick={onChooseCloud}
        >
          <CloudUpload size={17} aria-hidden="true" />
          <span>
            <strong>{busy ? "Saving recovery…" : "Encrypted recovery"}</strong>
            <small>Private cloud backup</small>
          </span>
        </button>
        <button
          className={`storage-choice local ${preference === "local" ? "selected" : ""}`}
          type="button"
          aria-pressed={preference === "local"}
          disabled={busy}
          onClick={onChooseLocal}
        >
          <HardDrive size={17} aria-hidden="true" />
          <span>
            <strong>Local only</strong>
            <small>Save complete files manually</small>
          </span>
        </button>
      </div>
      {onDownloadProject && (
        <button className="secondary storage-recovery-download" type="button" onClick={onDownloadProject}>
          <Download size={17} aria-hidden="true" />
          <span>
            <strong>Download project file</strong>
            <small>Complete project, saved to your disk</small>
          </span>
        </button>
      )}
      <label className="storage-analytics-toggle">
        <input
          type="checkbox"
          checked={analyticsEnabled}
          onChange={(event) => onAnalyticsEnabledChange(event.currentTarget.checked)}
        />
        <span>
          <strong>Optional usage analytics</strong>
          <small>Allow Glimpse to count feature categories, workflow steps, exports, solver outcomes, diagnostic codes, part-count and project-size ranges, transfer-size ranges, and coarse timings. This expanded scope requires a fresh choice. No model contents, geometry, filenames, project names, or identity. Off by default. Withdraw here to stop collection immediately; existing anonymous totals cannot be attributed or removed.</small>
        </span>
      </label>
      <button className="secondary" type="button" disabled={!analyticsEnabled} onClick={downloadDiagnosticReport}>Download diagnostic report</button>
      <small>Report contains only allowlisted counts from this page since opt-in. Among them is which mesher made each mesh and, where it was Gmsh, a fixed code for the reason. Those mesher counts are only in the report and are never sent. Review the JSON before sharing it yourself. No automatic upload.</small>
      <small>Remembered in this browser. Change it anytime from Storage in the project menu. Without either analytics choice, OpenFEA counts only how often it is opened, as a daily total for everyone, and how its server responds. Nothing is stored in your browser for that and nobody is identified. Do Not Track and Global Privacy Control turn off the count of opens.</small>
      <label className="storage-analytics-toggle">
        <input type="checkbox" checked={visits} onChange={(event) => setVisitError(!setVisitConsent(event.currentTarget.checked))} />
        <span><strong>Count visits</strong><small>Count one pageview each time you open the app. Glimpse uses your IP address and browser information to distinguish visitors for one day and counts country, browser, operating system and device type. Totals are kept for 25 months. No project path, referrer or cookies. Off by default. Do Not Track and Global Privacy Control pause it.</small></span>
      </label>
      {visitError && <small role="status">Could not save this choice. Visit counting is off on this page. Clear site storage to remove any previous choice.</small>}
    </aside>
  );
}
