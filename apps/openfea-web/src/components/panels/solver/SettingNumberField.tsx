import { useId, useState } from "react";
import type { NumberLimits } from "@openfea/study-core";
import type { SettingHelpId } from "../../../settingHelp";
import { NumberInput } from "../NumberInput";
import { HelpLabel } from "../PanelChrome";
import { useOpenEdit } from "../useOpenEdit";
import { acceptedNumber, numberText, refusedNumberMessage } from "./numberSetting";

/**
 * One number that is no length, load or other quantity of the model. Typing
 * changes a draft; Enter or leaving the field stores it, so an edit is one undo
 * step and results do not go out of date at every digit. A draft that cannot be
 * stored stays on screen with the reason, and no run starts until it is
 * corrected or given up.
 */
export function SettingNumberField({ label, helpId, className = "field", unit, value, automatic, limits, integer, step, live = false, viewOnly = false, onCommit }: {
  label: string;
  /** Absent where the section around the field already explains it. */
  helpId?: SettingHelpId;
  className?: string;
  unit?: string;
  value: number | undefined;
  /** The value the solver takes when the field is empty; absent, the field needs a number. */
  automatic?: number;
  limits: NumberLimits;
  integer?: boolean;
  step: number;
  /** Every number typed is passed on at once: for a form that is stored as a whole, or a view. */
  live?: boolean;
  /** Only changes what is shown, so text that is no number holds nothing back. */
  viewOnly?: boolean;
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
  const accepted = acceptedNumber(text, limits, integer, unit);
  const shown = (number: number) => `${numberText(number)}${unit ? ` ${unit}` : ""}`;

  const problem = !cleared && accepted === null ? refusedNumberMessage(text, limits, unit, integer) : null;
  const invalid = (refused || live) && problem !== null;
  const next = accepted ?? undefined;

  function commit() {
    if (draft === null) return;
    if (problem) {
      setRefused(true);
      return;
    }
    setDraft(null);
    setRefused(false);
    if (next !== value) onCommit(next);
  }

  function edit(typed: string) {
    setDraft(typed);
    const number = live ? acceptedNumber(typed, limits, integer, unit) : null;
    if (number === null || number === value) return;
    setStored(number);
    onCommit(number);
  }

  const form = useOpenEdit<HTMLLabelElement>(draft !== null && !viewOnly && (problem !== null || next !== value) ? { commit, problem: problem && `${label}: ${problem}`, showProblem: () => setRefused(true) } : null);

  return (
    <label className={className} ref={form}>
      {helpId ? <HelpLabel helpId={helpId}>{label}</HelpLabel> : <span>{label}</span>}
      <NumberInput
        // The label around the field also holds the help button and the error.
        aria-label={unit ? `${label} (${unit})` : label}
        text={text}
        onText={edit}
        unit={unit}
        integer={integer}
        limits={limits}
        step={step}
        start={automatic}
        placeholder={automatic === undefined ? undefined : `Automatic (${numberText(automatic)})`}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={invalid ? noteId : undefined}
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
      {invalid && (
        <span className="field-error" id={noteId} role="alert">
          {problem} Or press Esc to go back to {value === undefined ? shown(automatic!) : shown(value)}.
        </span>
      )}
    </label>
  );
}
