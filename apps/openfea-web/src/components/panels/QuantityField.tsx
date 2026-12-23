import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { displayUnit, parseQuantity, toDisplayUnit, type UnitKind } from "@openfea/units";
import type { UnitSystem } from "../../unitDisplay";
import "../../styles/forms.css";

/** A stored value as editable text in the project's unit; empty while there is none. */
export function quantityText(stored: number | undefined, kind: UnitKind, unitSystem: UnitSystem): string {
  const shown = stored === undefined ? Number.NaN : toDisplayUnit(stored, kind, unitSystem);
  if (!Number.isFinite(shown)) return "";
  return String(Math.abs(shown) >= 1e5 ? Math.round(shown) : Number(shown.toPrecision(6)));
}

/** Typed text as a stored value; NaN while the text cannot be read, so no form can save it. */
export function quantityFromText(text: string, kind: UnitKind, unitSystem: UnitSystem): number {
  const parsed = parseQuantity(text, kind, unitSystem);
  return parsed.ok ? parsed.stored : Number.NaN;
}

/**
 * The box of one number. The project's unit stands beside it, or, for a number
 * that is typed with a unit of its own, such as "5 kN" or "2 in", what that is in
 * the project's.
 */
export function QuantityBox({ label, className = "field", text, kind, unitSystem, error, onText, ...input }: Pick<InputHTMLAttributes<HTMLInputElement>, "aria-label" | "placeholder" | "disabled" | "onBlur" | "onKeyDown"> & {
  label?: ReactNode;
  className?: string;
  text: string;
  kind: UnitKind;
  unitSystem: UnitSystem;
  /** The reason, or true when it is given elsewhere. */
  error?: string | boolean | null;
  onText: (text: string) => void;
}) {
  const unitId = useId();
  const errorId = useId();
  const unit = displayUnit(kind, unitSystem).symbol;
  const parsed = parseQuantity(text, kind, unitSystem);
  const converted = parsed.ok && parsed.unit !== null;
  const message = typeof error === "string" ? error : null;
  return (
    <>
      <label className={className}>
        {label}
        <span className="input-with-unit">
          <input
            {...input}
            type="text"
            value={text}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={[unit ? unitId : "", message ? errorId : ""].filter(Boolean).join(" ") || undefined}
            onChange={(event) => onText(event.currentTarget.value)}
          />
          {/* The description, not part of the name, so the name stays the label alone. */}
          {unit && (
            <span id={unitId} aria-hidden="true" className={converted ? "quantity-converted" : undefined}>
              {converted ? `= ${quantityText(parsed.stored, kind, unitSystem)} ${unit}` : unit}
            </span>
          )}
        </span>
      </label>
      {message && <p className="field-error" id={errorId} role="alert">{message}</p>}
    </>
  );
}

/** A number of something that is not in the study yet, such as a part to be built. It follows the text as it is typed. */
export function QuantityField({ label, kind, value, unitSystem, onChange, placeholder }: {
  label: ReactNode;
  kind: UnitKind;
  value: number;
  unitSystem: UnitSystem;
  /** NaN while the field is empty or its text cannot be read. */
  onChange: (stored: number, isEmpty: boolean) => void;
  placeholder?: string;
}) {
  // Rewriting "0.0" as "0" would drop the digits being typed, so the text stays
  // as typed until the value changes elsewhere. Text that gives no value also stays
  // when the project's units change: there is no value to show instead.
  const [typed, setTyped] = useState<{ text: string; value: number; unitSystem: UnitSystem } | null>(null);
  const typedText = typed && (typed.unitSystem === unitSystem || Number.isNaN(value)) && Object.is(typed.value, value) ? typed.text : null;
  const text = typedText ?? quantityText(value, kind, unitSystem);
  const parsed = parseQuantity(text, kind, unitSystem);
  return (
    <QuantityBox
      label={label}
      text={text}
      kind={kind}
      unitSystem={unitSystem}
      placeholder={placeholder}
      error={parsed.ok || parsed.empty ? null : parsed.error}
      onText={(next) => {
        const stored = quantityFromText(next, kind, unitSystem);
        setTyped({ text: next, value: stored, unitSystem });
        onChange(stored, next.trim() === "");
      }}
      onBlur={() => { if (parsed.ok && parsed.unit !== null) setTyped(null); }}
    />
  );
}
