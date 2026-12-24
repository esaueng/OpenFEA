import type { Workspace } from "../../state/workspace";
import { dimensionsShown } from "../../state/workspaceState";
import type { PopupMenuItem } from "../ui/PopupMenu";

/** The menu "View" at the end of the bar. The view cube takes no keyboard focus and a phone has none, so the camera is here too. */
export function viewItems({ store, select, viewer, toggleSection }: Workspace): PopupMenuItem[] {
  const state = store.getState();
  const { projectionMode, sectionPlane } = state.viewer;
  const isPerspective = projectionMode === "perspective";
  return [
    { id: "fit", label: "Fit the part", detail: "Isometric view", startsGroup: true, shortcut: state.preferences.singleKeyShortcuts ? "H" : undefined, run: viewer.fitDefaultView },
    ...(["x", "y", "z"] as const).map((axis): PopupMenuItem => ({ id: `view:${axis}`, label: `Look along ${axis.toUpperCase()}`, run: () => viewer.viewAlong(axis) })),
    { id: "perspective", label: "Perspective", startsGroup: true, role: "menuitemcheckbox", checked: isPerspective, run: () => viewer.setViewer({ projectionMode: isPerspective ? "orthographic" : "perspective" }) },
    // Both parts of a comparison are whole and in colour.
    ...(state.comparison ? [] : [{ id: "section", label: "Section", role: "menuitemcheckbox", checked: sectionPlane.enabled, run: toggleSection } as const]),
    // Nothing draws them on a result.
    ...(select.viewMode(state) === "results" ? [] : [{ id: "dimensions", label: "Dimensions", role: "menuitemcheckbox", checked: dimensionsShown(state), run: viewer.toggleDimensions } as const])
  ];
}
