import { useId, useState, type ReactNode } from "react";
import { displayUnit, parseQuantity, toDisplayUnit, type UnitKind } from "@openfea/units";
import type { UnitSystem } from "../../unitDisplay";
import "../../styles/forms.css";

/** A stored value as editable text in the project's unit. */
export function quantityText(stored: number, kind: UnitKind, unitSystem: UnitSystem): string {
  const shown = toDisplayUnit(stored, kind, unitSystem);
  if (!Number.isFinite(shown)) return "";
  return String(Math.abs(shown) >= 1e5 ? Math.round(shown) : Number(shown.toPrecision(6)));
}

/** Typed text as a stored value; NaN while the text cannot be read, so no form can save it. */
export function quantityFromText(text: string, kind: UnitKind, unitSystem: UnitSystem): number {
  const parsed = parseQuantity(text, kind, unitSystem);
  return parsed.ok ? parsed.stored : Number.NaN;
}

/**
 * One number with its unit: stored in the kind's stored unit, shown in the
 * project's. It also takes another unit, such as "5 kN" or "2 in": the unit box
 * then shows the converted value, and leaving the field writes it in.
 */
export function QuantityField({ label, kind, value, unitSystem, onChange, onCommit, error, invalid = false, placeholder, disabled }: {
  label: ReactNode;
  kind: UnitKind;
  value: number;
  unitSystem: UnitSystem;
  /** NaN while the field is empty or its text cannot be read. */
  onChange: (stored: number, empty: boolean) => void;
  /** The field was left or Enter was pressed; null when it is empty. Not called for text that cannot be read. */
  onCommit?: (stored: number | null) => void;
  /** Why the form refuses the value. Text that cannot be read gives its own reason. */
  error?: string | null;
  /** The form refuses the value and gives the reason itself. */
  invalid?: boolean;
  placeholder?: string;
  disabled?: boolean;
}) {
  // Rewriting "0.0" as "0" would drop the digits being typed, so the text stays
  // as typed until the value changes elsewhere. Text that gives no value also stays
  // when the project's units change: there is no value to show instead.
  const [typed, setTyped] = useState<{ text: string; value: number; unit: string } | null>(null);
  const unitId = useId();
  const errorId = useId();
  const unit = displayUnit(kind, unitSystem).symbol;
  const typedText = typed && (typed.unit === unit || Number.isNaN(value)) && Object.is(typed.value, value) ? typed.text : null;
  const parsed = typedText === null ? null : parseQuantity(typedText, kind, unitSystem);
  const converted = parsed?.ok && parsed.unit !== null;
  const message = parsed && !parsed.ok && !parsed.empty ? parsed.error : error;
  const commit = () => {
    if (parsed && (parsed.ok || parsed.empty)) onCommit?.(parsed.ok ? parsed.stored : null);
  };
  return (
    <>
      <label className="field">
        {label}
        <span className="input-with-unit">
          <input
            type="text"
            value={typedText ?? quantityText(value, kind, unitSystem)}
            placeholder={placeholder}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={message || invalid ? true : undefined}
            aria-describedby={[unit ? unitId : "", message ? errorId : ""].filter(Boolean).join(" ") || undefined}
            onChange={(event) => {
              const text = event.currentTarget.value;
              const next = quantityFromText(text, kind, unitSystem);
              setTyped({ text, value: next, unit });
              onChange(next, text.trim() === "");
            }}
            onBlur={() => {
              commit();
              if (converted) setTyped(null);
            }}
            onKeyDown={onCommit && ((event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              commit();
            })}
          />
          {/* The description, not part of the name, so the name stays the label alone. */}
          {unit && (
            <span id={unitId} aria-hidden="true" className={converted ? "quantity-converted" : undefined}>
              {converted ? `= ${quantityText(value, kind, unitSystem)} ${unit}` : unit}
            </span>
          )}
        </span>
      </label>
      {message && <p className="field-error" id={errorId} role="alert">{message}</p>}
    </>
  );
}
