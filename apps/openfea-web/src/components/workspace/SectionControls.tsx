import { FlipHorizontal2, X } from "lucide-react";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import "../../styles/results.css";

/** Where the part is cut open: under the bar, or on a phone at the top of the panel, which leaves the cut in sight. */
export function SectionControls() {
  const { select, viewer, toggleSection } = useWorkspace();
  const plane = useWorkspaceState((state) => state.viewer.sectionPlane);
  const isShown = useWorkspaceState((state) => state.viewer.sectionPlane.enabled && !state.comparison);
  const note = useWorkspaceState((state) => (select.viewMode(state) === "results" ? select.sectionContours(state)?.note : undefined));
  if (!isShown) return null;
  const place = `${Math.round(plane.offset * 100)}%`;
  return (
    <div className="section-controls" role="group" aria-label="Section" data-over-part>
      <span>Section</span>
      <div className="section-axes" role="group" aria-label="Axis of the section">
        {(["x", "y", "z"] as const).map((axis) => (
          <button key={axis} type="button" aria-pressed={plane.axis === axis} onClick={() => viewer.setViewer({ sectionPlane: { ...plane, axis } })}>{axis.toUpperCase()}</button>
        ))}
      </div>
      <button type="button" aria-pressed={plane.flipped} title="Show the other side of the cut" onClick={() => viewer.setViewer({ sectionPlane: { ...plane, flipped: !plane.flipped } })}>
        <FlipHorizontal2 size={14} aria-hidden="true" />Flip
      </button>
      <input type="range" min="0" max="1" step="0.01" value={plane.offset} aria-label="Place of the section" aria-valuetext={place} onChange={({ currentTarget }) => viewer.setViewer({ sectionPlane: { ...plane, offset: Number(currentTarget.value) } })} />
      <span className="section-place" aria-hidden="true">{place}</span>
      <button type="button" className="section-close" aria-label="Close the section" title="Close the section" onClick={() => {
        toggleSection();
        // This button goes with the row.
        document.querySelector<HTMLElement>(".result-bar-end > button:last-of-type, .work-bar .shown-button")?.focus();
      }}><X size={14} aria-hidden="true" /></button>
      {note ? <p role="status">{note}</p> : null}
    </div>
  );
}
