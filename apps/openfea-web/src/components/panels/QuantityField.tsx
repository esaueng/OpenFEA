import { useState, type ReactNode } from "react";
import { displayUnit, fromDisplayUnit, toDisplayUnit, type UnitKind } from "@openfea/units";
import type { UnitSystem } from "../../unitDisplay";

/** A stored value as editable text in the project's unit. */
export function quantityText(stored: number, kind: UnitKind, unitSystem: UnitSystem): string {
  const shown = toDisplayUnit(stored, kind, unitSystem);
  if (!Number.isFinite(shown)) return "";
  return String(Math.abs(shown) >= 1e5 ? Math.round(shown) : Number(shown.toPrecision(6)));
}

/** Typed text as a stored value; NaN while the text is not a number, so no form can save it. */
export function quantityFromText(text: string, kind: UnitKind, unitSystem: UnitSystem): number {
  return text.trim() === "" ? Number.NaN : fromDisplayUnit(Number(text), kind, unitSystem);
}

/** One number with its unit: stored in the kind's stored unit, typed in the project's. */
export function QuantityField({ label, kind, value, unitSystem, onChange, errorId }: {
  label: ReactNode;
  kind: UnitKind;
  value: number;
  unitSystem: UnitSystem;
  onChange: (stored: number) => void;
  /** The element that explains why the value is refused. */
  errorId?: string;
}) {
  // A number input reports "" for "-" and rewriting "0.0" as "0" drops the
  // digits being typed, so the text stays as typed until the value changes elsewhere.
  const [typed, setTyped] = useState<{ text: string; value: number; unit: string } | null>(null);
  const unit = displayUnit(kind, unitSystem).symbol;
  const text = typed && typed.unit === unit && Object.is(typed.value, value) ? typed.text : quantityText(value, kind, unitSystem);
  return (
    <label className="field">
      {label}
      <span className="input-with-unit">
        <input
          type="number"
          value={text}
          aria-invalid={errorId ? true : undefined}
          aria-describedby={errorId}
          onChange={(event) => {
            const next = quantityFromText(event.currentTarget.value, kind, unitSystem);
            setTyped({ text: event.currentTarget.value, value: next, unit });
            onChange(next);
          }}
        />
        {unit && <span>{unit}</span>}
      </span>
    </label>
  );
}
