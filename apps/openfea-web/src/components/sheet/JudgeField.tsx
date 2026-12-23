import { useState } from "react";
import { CURVE_REACH } from "../../peakStressSite";
import { formatLength, type UnitSystem } from "../../unitDisplay";
import { quantityText } from "../panels/QuantityField";
import { StoredQuantityField } from "../panels/StoredField";

/** The distance the stress is judged from, as a number. The line follows what is typed as soon as it can be used. */
export function JudgeField({ mm, storedMm, usualMm, onMove, onStore, unitSystem }: {
  /** Where the line is, also while it is dragged. */
  mm: number;
  storedMm: number;
  usualMm: number;
  /** Null puts the line back where it is stored. */
  onMove: (mm: number | null) => void;
  /** Without a number the usual distance is stored. */
  onStore: (mm: number | undefined) => void;
  unitSystem: UnitSystem;
}) {
  // The text stands over the stored distance, not over the line that it moves.
  const [isTyped, setTyped] = useState(false);
  const farthest = CURVE_REACH * usualMm;
  const problemOf = (typed: number) => typed < 0 ? "Type a distance of 0 or more." : typed > farthest * (1 + 1e-9) ? `The stress is kept up to ${formatLength(farthest, "mm", unitSystem)} from it. Type that or less.` : null;
  return (
    <div className="judge-field">
      <StoredQuantityField
        name="Distance"
        label="Judge the stress from"
        kind="length"
        value={isTyped ? storedMm : mm}
        unitSystem={unitSystem}
        example={formatLength(usualMm, "mm", unitSystem)}
        placeholder={quantityText(usualMm, "length", unitSystem)}
        optional
        check={problemOf}
        onTyped={(typed) => {
          setTyped(typed !== null);
          onMove(typed != null && problemOf(typed) === null && !Number.isNaN(typed) ? typed : null);
        }}
        onStore={onStore}
      />
      {storedMm !== usualMm ? <button className="text-button" type="button" onClick={() => onStore(undefined)}>{`Back to the usual ${formatLength(usualMm, "mm", unitSystem)}`}</button> : null}
    </div>
  );
}
