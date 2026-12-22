import { useId, useState } from "react";
import type { NumberLimits } from "@openfea/study-core";
import type { SettingHelpId } from "../../../settingHelp";
import { HelpLabel } from "../PanelChrome";
import { acceptedNumber, numberText, refusedNumberMessage } from "./numberSetting";

/**
 * One solver number. Typing changes a draft; Enter or leaving the field stores
 * it, so an edit is one undo step and results do not go out of date at every
 * digit. A draft that cannot be stored stays on screen with the reason and the
 * value a run still uses.
 */
export function SettingNumberField({ label, helpId, unit, value, automatic, limits, integer, step, onCommit }: {
  label: string;
  helpId: SettingHelpId;
  unit?: string;
  value: number | undefined;
  /** The value the solver takes when the field is empty; absent, the field needs a number. */
  automatic?: number;
  limits: NumberLimits;
  integer?: boolean;
  step: number;
  onCommit: (value: number | undefined) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const [stored, setStored] = useState(value);
  const noteId = useId();
  // Undo, or a suggestion taken elsewhere, replaces what was being typed.
  if (stored !== value) {
    setStored(value);
    setDraft(null);
    setRefused(false);
  }

  const text = draft ?? (value === undefined ? "" : numberText(value));
  const cleared = automatic !== undefined && text.trim() === "";
  const accepted = acceptedNumber(text, limits, integer);
  const invalid = refused && !cleared && accepted === null;
  const shown = (number: number) => `${numberText(number)}${unit ? ` ${unit}` : ""}`;

  function commit() {
    if (draft === null) return;
    if (!cleared && accepted === null) {
      setRefused(true);
      return;
    }
    setDraft(null);
    setRefused(false);
    const next = accepted ?? undefined;
    if (next !== value) onCommit(next);
  }

  return (
    <label className="field">
      <HelpLabel helpId={helpId}>{label}</HelpLabel>
      <span className="input-with-unit">
        <input
          type="number"
          // The label around the field also holds the help button and the error.
          aria-label={unit ? `${label} (${unit})` : label}
          inputMode={integer ? "numeric" : "decimal"}
          min={limits.lower?.value}
          max={limits.upper?.value}
          step={step}
          value={text}
          placeholder={automatic === undefined ? undefined : `Automatic (${numberText(automatic)})`}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? noteId : undefined}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            const saving = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s";
            if (event.key === "Enter" || saving) commit();
            if (event.key === "Escape") {
              setDraft(null);
              setRefused(false);
            }
          }}
        />
        {unit && <span>{unit}</span>}
      </span>
      {invalid && (
        <span className="field-error" id={noteId} role="alert">
          {refusedNumberMessage(text, limits, unit, integer)} A run still uses {value === undefined ? shown(automatic!) : shown(value)}.
        </span>
      )}
    </label>
  );
}
