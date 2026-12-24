import { useEffect, useId, useRef, useState } from "react";
import type { NumberLimits } from "@openfea/study-core";
import type { SettingHelpId } from "../../../settingHelp";
import { NumberInput } from "../NumberInput";
import { HelpLabel } from "../PanelChrome";
import { useOpenEdit } from "../useOpenEdit";
import { useStoreAfterPress } from "../useStoreAfterPress";
import { acceptedNumber, numberText, refusedNumberMessage } from "./numberSetting";

/**
 * One number that is no length, load or other quantity of the model. Typing
 * changes a draft; Enter or leaving the field stores it, so an edit is one undo
 * step and results do not go out of date at every digit. A draft that cannot be
 * stored stays on screen with the reason, and no run starts until it is
 * corrected or given up.
 */
export function SettingNumberField({ name, label, helpId, className = "field", unit, value, automatic, limits, integer, step, viewOnly = false, onCommit }: {
  /** Finds the field from elsewhere. */
  name?: string;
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
  /** Only changes what is shown: the view follows as the number is typed, and text that is no number holds nothing back. */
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
  const invalid = (refused || viewOnly) && problem !== null;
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
    const number = viewOnly ? acceptedNumber(typed, limits, integer, unit) : null;
    if (number === null || number === value) return;
    setStored(number);
    onCommit(number);
  }

  const field = useRef<HTMLLabelElement>(null);
  // Another setting can make a refused number fit, such as the time step an end time.
  useEffect(() => {
    if (refused && !problem && !field.current!.contains(document.activeElement)) commit();
  });
  useOpenEdit(draft !== null && !viewOnly && (problem !== null || next !== value) ? {
    commit,
    problem: problem && `${label}: ${problem}`,
    showProblem() {
      setRefused(true);
      field.current?.querySelector("input")?.focus();
    }
  } : null);

  return (
    <label className={className} ref={field}>
      {helpId ? <HelpLabel helpId={helpId}>{label}</HelpLabel> : <span>{label}</span>}
      <NumberInput
        name={name}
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
        onBlur={useStoreAfterPress(commit)}
        onKeyDown={(event) => {
          const saving = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s";
          if (event.key === "Enter" || saving) commit();
          if (event.key === "Escape" && draft !== null) {
            event.stopPropagation();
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
