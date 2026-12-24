import type { InputHTMLAttributes } from "react";
import type { NumberLimits } from "@openfea/study-core";
import { typedNumber } from "../../state/typedNumber";
import type { UnitSystem } from "../../unitDisplay";
import { numberText, steppedNumber } from "./solver/numberSetting";
import "../../styles/forms.css";

/**
 * The box of a number with the unit beside it. It is a text box, because a
 * number box of the browser drops what is no digit without a word: "5 ms"
 * became 5 s. The arrow keys step the number as they do in a number box.
 */
export function NumberInput({ text, onText, unit, unitSystem, integer, limits = {}, step, start, onKeyDown, ...input }: Pick<InputHTMLAttributes<HTMLInputElement>, "aria-label" | "aria-invalid" | "aria-describedby" | "placeholder" | "name" | "onBlur" | "onKeyDown"> & {
  text: string;
  onText: (text: string) => void;
  unit?: string;
  unitSystem?: UnitSystem;
  integer?: boolean;
  limits?: NumberLimits;
  step: number;
  /** Where the arrow keys start from while the box is empty. */
  start?: number;
}) {
  const typed = typedNumber(text, unit, unitSystem);
  const number = typed.ok ? typed.value : undefined;
  return (
    <span className="input-with-unit">
      <input
        {...input}
        type="text"
        role="spinbutton"
        // The digits of a phone have no letters for a unit.
        inputMode={integer ? "numeric" : unit ? undefined : "decimal"}
        autoComplete="off"
        spellCheck={false}
        aria-valuemin={limits.lower?.value}
        aria-valuemax={limits.upper?.value}
        aria-valuenow={number}
        aria-valuetext={text || input.placeholder}
        value={text}
        onChange={(event) => onText(event.currentTarget.value)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          const direction = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;
          const from = number ?? (text.trim() ? undefined : start);
          if (!direction || from === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
          event.preventDefault();
          onText(numberText(steppedNumber(from, direction * step, limits)));
        }}
      />
      {unit && <span className={typed.ok && typed.converted ? "quantity-converted" : undefined}>{typed.ok && typed.converted ? `= ${numberText(typed.value)} ${unit}` : unit}</span>}
    </span>
  );
}
