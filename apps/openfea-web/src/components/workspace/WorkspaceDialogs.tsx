import { lazy, Suspense, useEffect, useState } from "react";
import { hasAnalyticsConsent } from "../../analytics";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { GeometryReplaceDialog } from "../GeometryReplaceDialog";
import { ProjectStorageNotice } from "../ProjectStorageNotice";
import { CommandPalette } from "./CommandPalette";
import { OutlineDrawer } from "./OutlinePane";
import { NewStudyDialog } from "./StudyTypePicker";

const KeysDialog = lazy(() => import("../KeysDialog").then((module) => ({ default: module.KeysDialog })));
const ValidationGallery = lazy(() => import("../ValidationGallery").then((module) => ({ default: module.ValidationGallery })));

/** What opens over the workspace from more than one place. */
export function WorkspaceDialogs() {
  const { openPopover, select } = useWorkspace();
  const study = useWorkspaceState(select.study);
  const close = () => openPopover(null);
  const popover = useWorkspaceState((state) => state.popover);
  return (
    <>
      {popover === "storage" ? <StorageNotice onClose={close} /> : null}
      {popover === "outline" ? <OutlineDrawer /> : null}
      {popover === "newStudy" ? <NewStudyDialog source={study} onClose={close} /> : null}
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
