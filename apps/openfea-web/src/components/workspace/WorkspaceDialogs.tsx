import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { hasAnalyticsConsent } from "../../analytics";
import { matchesMedia, ONE_COLUMN_QUERY } from "../../hooks/useMediaQuery";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { GeometryReplaceDialog } from "../GeometryReplaceDialog";
import { ProjectStorageNotice } from "../ProjectStorageNotice";
import { CommandPalette } from "./CommandPalette";
import { NewStudyDialog } from "./StudyTypePicker";

const KeysDialog = lazy(() => import("../KeysDialog").then((module) => ({ default: module.KeysDialog })));
const ValidationGallery = lazy(() => import("../ValidationGallery").then((module) => ({ default: module.ValidationGallery })));

/** What opens over the workspace from more than one place. */
export function WorkspaceDialogs() {
  const { openPopover, select } = useWorkspace();
  const study = useWorkspaceState(select.study);
  const close = () => openPopover(null);
  const popover = useWorkspaceState((state) => state.popover);
  const popoverBefore = useRef(popover);
  useEffect(() => { if (popover !== "newStudy") popoverBefore.current = popover; }, [popover]);

  /** Without a new study a phone goes back to the outline that asked for one. */
  function cancelNewStudy(): void {
    if (popoverBefore.current !== "outline" || !matchesMedia(ONE_COLUMN_QUERY)) return close();
    openPopover("outline");
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".outline-header button")?.focus());
  }

  return (
    <>
      {popover === "storage" ? <StorageNotice onClose={close} /> : null}
      {popover === "newStudy" ? <NewStudyDialog source={study} onClose={cancelNewStudy} onAdded={close} /> : null}
      <ReplacementQuestion />
      {/* Loaded with the workspace: anything typed while it loads would reach the page's shortcuts. */}
      {popover === "commands" ? <CommandPalette onClose={close} /> : null}
      <Suspense fallback={null}>
        {popover === "gallery" ? <ValidationGallery onClose={close} /> : null}
        {popover === "shortcuts" ? <KeysDialog onClose={close} /> : null}
      </Suspense>
    </>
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
