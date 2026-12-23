import type { CSSProperties } from "react";
import type { NumberLimits } from "@openfea/study-core";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { isDeformationFactor, type DeformationScaleMode } from "../../resultDeformation";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { rangeProgressPercent } from "../panels/results/ResultPanelParts";
import { SettingNumberField } from "../panels/solver/SettingNumberField";

const FACTOR_LIMITS: NumberLimits = { lower: { value: 0, exclusive: true, because: "The view keeps the last valid factor." } };

/** Used until the run's own automatic factor is known. */
const STARTING_FACTOR = 10;

/** How far the part is drawn from where it stands. */
export function BentScale({ onClose }: { onClose: () => void }) {
  const { select } = useWorkspace();
  const modeShape = useWorkspaceState(select.showsModes);
  const ref = useFocusTrap<HTMLDivElement>(true, onClose);
  return (
    <>
      <div className="popup-menu-backdrop" aria-hidden="true" onMouseDown={onClose} />
      <div ref={ref} className="bent-scale" role="dialog" aria-label={modeShape ? "How far the shape is drawn" : "Scale of the bent shape"}>
        {modeShape ? <ModeShapeAmplitude /> : <DeformationScale />}
      </div>
    </>
  );
}

function ModeShapeAmplitude() {
  const { viewer } = useWorkspace();
  const amplitude = useWorkspaceState((state) => state.viewer.stressExaggeration);
  return (
    <>
      <label className="field range-field">
        <span className="range-label"><span>Drawn</span><strong>× {amplitude.toFixed(1)}</strong></span>
        <input type="range" min="0.5" max="4" step="0.1" value={amplitude} style={{ "--range-progress": `${rangeProgressPercent(amplitude, 0.5, 4)}%` } as CSSProperties} onChange={(event) => viewer.setViewer({ stressExaggeration: Number(event.currentTarget.value) })} />
      </label>
      <p className="panel-copy">Changes the picture only. Only the shape is known, not how far it moves.</p>
    </>
  );
}

function DeformationScale() {
  const { select, viewer } = useWorkspace();
  const mode = useWorkspaceState((state) => state.viewer.deformationScaleMode);
  const automaticFactor = useWorkspaceState(select.automaticDeformationFactor);
  const choice = typeof mode === "object" ? "factor" : mode;
  const choose = (deformationScaleMode: DeformationScaleMode) => viewer.setViewer({ deformationScaleMode });
  const button = (label: string, active: boolean, next: () => DeformationScaleMode) => (
    <button type="button" className={active ? "active" : ""} aria-pressed={active} onClick={() => { if (!active) choose(next()); }}>{label}</button>
  );
  return (
    <>
      <div className="segmented">
        {button("Automatic", choice === "fit", () => "fit")}
        {button("True scale", choice === "true_scale", () => "true_scale")}
        {button("Factor", choice === "factor", () => ({ factor: isDeformationFactor(automaticFactor) ? Number(automaticFactor.toPrecision(2)) : STARTING_FACTOR }))}
      </div>
      {typeof mode === "object" && (
        <SettingNumberField label="Times the real movement" unit="×" viewOnly value={mode.factor} limits={FACTOR_LIMITS} step={1} onCommit={(factor = STARTING_FACTOR) => choose({ factor })} />
      )}
      {choice === "fit" && <p className="panel-copy">Enlarged until the shape is easy to see. The view shows by how much.</p>}
      {choice === "true_scale" && <p className="panel-copy">Drawn as far as it really moves, which is often too little to see.</p>}
    </>
  );
}
