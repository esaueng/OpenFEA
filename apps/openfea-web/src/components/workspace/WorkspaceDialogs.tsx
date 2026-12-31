import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { hasAnalyticsConsent } from "../../analytics";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { GeometryReplaceDialog } from "../GeometryReplaceDialog";
import { lazyPart } from "../LazyPart";
import { ProjectStorageNotice } from "../ProjectStorageNotice";
import { CommandPalette } from "./CommandPalette";
import { NewStudyDialog } from "./StudyTypePicker";
import { loadModule } from "../../lib/loadModule";

type Dialog = { onClose: () => void };
const notLoaded = (retry: () => void, { onClose }: Dialog) => <NotLoadedDialog onRetry={retry} onClose={onClose} />;
const KeysDialog = lazyPart<Dialog>(() => loadModule(() => import("../KeysDialog")).then((module) => module.KeysDialog), notLoaded);
const ValidationGallery = lazyPart<Dialog>(() => loadModule(() => import("../ValidationGallery")).then((module) => module.ValidationGallery), notLoaded);

/** What opens over the workspace from more than one place. */
export function WorkspaceDialogs() {
  const { openPopover, select } = useWorkspace();
  const study = useWorkspaceState(select.study);
  const close = () => openPopover(null);
  const popover = useWorkspaceState((state) => state.popover);
  return (
    <>
      {popover === "storage" ? <StorageNotice onClose={close} /> : null}
      {popover === "newStudy" ? <NewStudyDialog source={study} onClose={close} onAdded={close} /> : null}
      <ReplacementQuestion />
      {/* Loaded with the workspace: anything typed while it loads would reach the page's shortcuts. */}
      {popover === "commands" ? <CommandPalette onClose={close} /> : null}
      {popover === "gallery" ? <ValidationGallery onClose={close} /> : null}
      {popover === "shortcuts" ? <KeysDialog onClose={close} /> : null}
    </>
  );
}

function NotLoadedDialog({ onRetry, onClose }: Dialog & { onRetry: () => void }) {
  const dialogRef = useFocusTrap<HTMLElement>(true, onClose);
  return (
    <div className="workflow-modal-backdrop" role="presentation">
      <section ref={dialogRef} className="workflow-modal" role="alertdialog" aria-modal="true" aria-labelledby="not-loaded-title">
        <header className="workflow-modal-header">
          <h2 id="not-loaded-title">This could not be loaded</h2>
          <button className="icon-button" type="button" aria-label="Close" onClick={onClose}><X size={18} aria-hidden="true" /></button>
        </header>
        <footer className="workflow-modal-footer">
          <button className="primary" type="button" onClick={onRetry}>Try again</button>
        </footer>
      </section>
    </div>
  );
}

/** Also part of the start screen, where another project can be opened too. */
export function ReplacementQuestion() {
  const { projects } = useWorkspace();
  const pending = useWorkspaceState((state) => state.imports.pendingReplacement);
  return pending && <GeometryReplaceDialog pending={pending} onCancel={projects.cancelPending} onSaveFirst={() => void projects.savePendingFirst()} onConfirm={projects.confirmPending} />;
}

function StorageNotice({ onClose }: { onClose: () => void }) {
  const { projects, recovery } = useWorkspace();
  const storage = useWorkspaceState((state) => state.storage);
  const [analyticsEnabled, setAnalyticsEnabled] = useState(hasAnalyticsConsent);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  return (
    <ProjectStorageNotice
      preference={storage.preference}
      busy={storage.backupBusy}
      recoveryNeeded={storage.recoveryNeeded}
      analyticsEnabled={analyticsEnabled}
      onChooseCloud={() => recovery.choose("cloud")}
      onChooseLocal={() => recovery.choose("local")}
      onAnalyticsEnabledChange={(enabled) => setAnalyticsEnabled(recovery.setAnalytics(enabled))}
      onDownloadProject={() => {
        onClose();
        void projects.saveToFile();
      }}
      onDismiss={onClose}
    />
  );
}
