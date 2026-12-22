import { lazy, Suspense, useEffect, useState } from "react";
import { hasAnalyticsConsent } from "../../analytics";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { GeometryReplaceDialog } from "../GeometryReplaceDialog";
import { ProjectStorageNotice } from "../ProjectStorageNotice";

const ValidationGallery = lazy(() => import("../ValidationGallery").then((module) => ({ default: module.ValidationGallery })));

/** What opens over the workspace from more than one place. */
export function WorkspaceDialogs() {
  const { openPopover, projects } = useWorkspace();
  const popover = useWorkspaceState((state) => state.popover);
  const pending = useWorkspaceState((state) => state.imports.pendingReplacement);
  return (
    <>
      {popover === "storage" ? <StorageNotice onClose={() => openPopover(null)} /> : null}
      <GeometryReplaceDialog
        open={pending !== null}
        actionLabel={pending?.actionLabel ?? ""}
        losses={pending?.losses ?? []}
        onCancel={projects.cancelPending}
        onConfirm={projects.confirmPending}
      />
      {popover === "gallery" ? (
        <Suspense fallback={null}>
          <ValidationGallery onClose={() => openPopover(null)} />
        </Suspense>
      ) : null}
    </>
  );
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
