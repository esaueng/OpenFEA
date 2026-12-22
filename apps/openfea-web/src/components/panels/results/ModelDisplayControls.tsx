import { useState } from "react";
import { isDeformationFactor, type DeformationScaleMode } from "../../../resultDeformation";
import { HelpLabel } from "../PanelChrome";
import type { RightPanelProps } from "../RightPanelProps";
import "../../../styles/results.css";

/** Used until the run's own automatic factor is known. */
const STARTING_FACTOR = 10;

type DeformedShapeControlsProps = Pick<RightPanelProps, "showDeformed" | "deformationScaleMode" | "automaticDeformationFactor" | "onToggleDeformed" | "onDeformationScaleModeChange"> & {
  disabled: boolean;
};

export function DeformedShapeControls({ showDeformed, disabled, deformationScaleMode = "fit", automaticDeformationFactor, onToggleDeformed, onDeformationScaleModeChange }: DeformedShapeControlsProps) {
  return (
    <>
      <label className="toggle"><input type="checkbox" aria-label="Deformed shape" checked={showDeformed && !disabled} disabled={disabled} onChange={onToggleDeformed} /> <HelpLabel helpId="deformedShape">Deformed shape</HelpLabel></label>
      {showDeformed && !disabled && (
        <DeformationScale mode={deformationScaleMode} automaticFactor={automaticDeformationFactor ?? null} onChange={onDeformationScaleModeChange} />
      )}
    </>
  );
}

function DeformationScale({ mode, automaticFactor, onChange }: { mode: DeformationScaleMode; automaticFactor: number | null; onChange?: (mode: DeformationScaleMode) => void }) {
  const choice = typeof mode === "object" ? "factor" : mode;
  const [draft, setDraft] = useState(() => (typeof mode === "object" ? String(mode.factor) : ""));
  const draftValid = isDeformationFactor(Number(draft));

  function chooseFactor() {
    const factor = isDeformationFactor(automaticFactor) ? Number(automaticFactor.toPrecision(2)) : STARTING_FACTOR;
    setDraft(String(factor));
    onChange?.({ factor });
  }

  function editFactor(text: string) {
    setDraft(text);
    if (isDeformationFactor(Number(text))) onChange?.({ factor: Number(text) });
  }

  return (
    <div className="deformation-scale" role="group" aria-label="Deformation scale">
      <div className="segmented">
        <ScaleChoice label="Automatic" active={choice === "fit"} onSelect={() => onChange?.("fit")} />
        <ScaleChoice label="True scale" active={choice === "true_scale"} onSelect={() => onChange?.("true_scale")} />
        <ScaleChoice label="Factor" active={choice === "factor"} onSelect={chooseFactor} />
      </div>
      {choice === "factor" && (
        <label className="field">
          <span>Times the real movement</span>
          <span className="input-with-unit">
            <input type="number" min="0" step="any" value={draft} aria-invalid={!draftValid || undefined} onChange={(event) => editFactor(event.currentTarget.value)} />
            <span>×</span>
          </span>
          {!draftValid && <span className="field-error" role="alert">Enter a number above 0. The view keeps the last valid factor.</span>}
        </label>
      )}
      {choice === "fit" && <p className="panel-copy">Enlarged until the shape is easy to see. The view shows by how much.</p>}
      {choice === "true_scale" && <p className="panel-copy">Drawn as far as it really moves, which is often too little to see.</p>}
    </div>
  );
}

function ScaleChoice({ label, active, onSelect }: { label: string; active: boolean; onSelect: () => void }) {
  return <button className={active ? "active" : ""} type="button" aria-pressed={active} onClick={() => { if (!active) onSelect(); }}>{label}</button>;
}

export function ElementEdgesToggle({ showElementEdges = false, onShowElementEdgesChange }: Pick<RightPanelProps, "showElementEdges" | "onShowElementEdgesChange">) {
  return (
    <label className="toggle">
      <input type="checkbox" aria-label="Element edges" checked={showElementEdges} onChange={(event) => onShowElementEdgesChange?.(event.currentTarget.checked)} />
      <HelpLabel helpId="elementEdges">Element edges</HelpLabel>
    </label>
  );
}
