export function shouldShowStartScreen({
  homeRequested,
  hasProject,
  hasDisplayModel
}: {
  homeRequested: boolean;
  hasProject: boolean;
  hasDisplayModel: boolean;
}) {
  return homeRequested || !hasProject || !hasDisplayModel;
}

export function isEditableShortcutTarget(target: Pick<HTMLElement, "tagName" | "isContentEditable"> | null) {
  if (!target) return false;
  if (target.isContentEditable) return true;
  return ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

export function printLayerOrientationForViewer<T extends string>(assigned: T | null, preview: T | null | undefined): T | null {
  return preview === undefined ? assigned : preview;
}
