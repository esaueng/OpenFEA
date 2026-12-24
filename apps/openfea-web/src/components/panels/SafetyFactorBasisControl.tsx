import { useState } from "react";
import type { SafetyFactorBasis, SafetyFactorStrength } from "@openfea/schema";
import type { ResolvedSafetyFactorBasis } from "../../safetyFactorBasis";
import type { UnitSystem } from "../../unitDisplay";
import { PanelWarning } from "./PanelChrome";
import { StoredQuantityField } from "./StoredField";

/**
 * Safety-factor basis (plan 036 R3.4): yield (default), ultimate, or a user
 * allowable stress. The choice is stored on the study and re-bases the stored
 * result; it never re-runs the solve.
 */
export function SafetyFactorBasisControl({ basis, unitSystem, onChange }: {
  basis: ResolvedSafetyFactorBasis;
  unitSystem: UnitSystem;
  onChange?: (basis: SafetyFactorBasis) => void;
}) {
  const { strength: storedStrength, allowableStress } = basis.stored;
  // An allowable stress is chosen first and typed then; until it is typed the study keeps what it has.
  const [asksAllowable, setAsksAllowable] = useState(false);
  const strength = asksAllowable ? "allowable" : storedStrength;
  const unavailable = basis.options.filter((option) => !option.available && option.reason);

  function selectStrength(chosen: SafetyFactorStrength) {
    const waits = chosen === "allowable" && !allowableStress;
    setAsksAllowable(waits);
    if (!waits) onChange?.({ strength: chosen, ...(allowableStress ? { allowableStress } : {}) });
  }

  return (
    <>
      <label className="field">
        <span>Measured against</span>
        <select
          aria-label="Safety factor basis"
          value={strength}
          disabled={!onChange}
          onChange={(event) => selectStrength(event.currentTarget.value as SafetyFactorStrength)}
        >
          {basis.options.map((option) => (
            <option key={option.strength} value={option.strength} disabled={!option.available}>
              {option.available ? option.label : `${option.label} (unavailable)`}
            </option>
          ))}
        </select>
      </label>
      {strength === "allowable" && (
        <StoredQuantityField
          name="Allowable stress"
          kind="strength"
          value={allowableStress}
          unitSystem={unitSystem}
          example={unitSystem === "US" ? "20 ksi" : "140 MPa"}
          check={(stress) => (stress > 0 ? null : "Enter a stress above zero.")}
          disabled={!onChange}
          onStore={(stress) => {
            setAsksAllowable(false);
            if (stress !== undefined) onChange?.({ strength: "allowable", allowableStress: stress });
          }}
        />
      )}
      {basis.fallbackReason && <PanelWarning role="status">{basis.fallbackReason}</PanelWarning>}
      {unavailable.map((option) => (
        <p key={option.strength} className="muted">{`${option.label}: ${option.reason}`}</p>
      ))}
      <p className="muted">Re-scales the stored safety factor from the solved von Mises stress. The solve and the stress results do not change.</p>
    </>
  );
}
