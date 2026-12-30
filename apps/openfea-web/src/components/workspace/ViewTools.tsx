import { Grid3x3, Maximize2, Scissors, Spline, Tags, type LucideIcon } from "lucide-react";
import { PREVIEW_GEOMETRY_WARNING } from "../../resultProvenance";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import "../../styles/bench.css";

/** Beside the part of a wide window, under the view cube: how it is looked at. The menu of what the part shows has the same and more. */
export function ViewTools() {
  const { select, viewer, toggleSection } = useWorkspace();
  const isColored = useWorkspaceState((state) => select.viewMode(state) === "results" && select.resultFields(state).length > 0);
  const bentShape = useWorkspaceState(select.bentShape);
  const isShape = useWorkspaceState((state) => select.shapes(state).length > 0);
  const isBent = useWorkspaceState(select.drawnBent);
  const { showElementEdges, showLabels, sectionPlane } = useWorkspaceState((state) => state.viewer);
  const singleKeys = useWorkspaceState((state) => state.preferences.singleKeyShortcuts);
  const busy = useWorkspaceState((state) => state.exports.capturing);
  const titled = (title: string, key: string) => (singleKeys ? `${title} (${key})` : title);
  return (
    <div className="view-tools" role="group" aria-label="How the part is looked at" data-over-part>
      <Tool icon={Maximize2} name="Fit the part" title={titled("Fit the part", "H")} disabled={busy} onPress={viewer.fitDefaultView} />
      <Tool icon={Scissors} name="Cut the part open" isOn={sectionPlane.enabled} disabled={busy} onPress={toggleSection} />
      <Tool icon={Tags} name="Show all labels" isOn={showLabels} disabled={busy} onPress={() => viewer.setViewer({ showLabels: !showLabels })} />
      {isColored && bentShape && !isShape ? <Tool icon={Spline} name="Bend the part" isOn={isBent} disabled={busy || bentShape === "blocked"} title={bentShape === "blocked" ? PREVIEW_GEOMETRY_WARNING : titled("Draw the part as it bends", "B")} onPress={viewer.toggleDeformed} /> : null}
      {isColored ? <Tool icon={Grid3x3} name="Show the elements" isOn={showElementEdges} disabled={busy} title={titled("Draw the elements over the colors", "E")} onPress={viewer.toggleElementEdges} /> : null}
    </div>
  );
}

/** A switch where `isOn` is given. */
function Tool({ icon: Icon, name, title = name, isOn, disabled, onPress }: { icon: LucideIcon; name: string; title?: string; isOn?: boolean; disabled: boolean; onPress: () => void }) {
  return <button type="button" aria-label={name} title={title} aria-pressed={isOn} disabled={disabled} onClick={onPress}><Icon size={17} aria-hidden="true" /></button>;
}
