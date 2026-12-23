import { useState } from "react";
import { CURVE_REACH } from "../../peakStressSite";
import { formatLength, type UnitSystem } from "../../unitDisplay";
import { QuantityField, quantityText } from "../panels/QuantityField";

/** The distance the stress is judged from, as a number. Only one that the line can take moves it. */
export function JudgeField({ mm, storedMm, usualMm, isLive, onMove, onStore, unitSystem }: {
  mm: number;
  storedMm: number;
  usualMm: number;
  /** The line is being moved and nothing is stored yet. */
  isLive: boolean;
  /** Null puts the line back where it is stored. */
  onMove: (mm: number | null) => void;
  /** Without a number the usual distance is stored. */
  onStore: (mm: number | undefined) => void;
  unitSystem: UnitSystem;
}) {
  // What was typed but cannot be taken, for as long as the line stays where it is stored.
  const [refused, setRefused] = useState<{ mm: number; storedMm: number }>();
  const shownRefused = refused && !isLive && refused.storedMm === storedMm ? refused.mm : undefined;
  const farthest = CURVE_REACH * usualMm;
  const isTaken = (typed: number) => typed >= 0 && typed <= farthest * (1 + 1e-9);
  return (
    <div
      className="judge-field"
      onBlur={() => setRefused(undefined)}
      onKeyDown={(event) => {
        // It takes back what was typed, and only the next one closes the table.
        if (event.key !== "Escape" || (!isLive && shownRefused === undefined)) return;
        event.stopPropagation();
        setRefused(undefined);
        onMove(null);
      }}
    >
      <QuantityField
        label="Judge the stress from"
        kind="length"
        value={shownRefused ?? mm}
        unitSystem={unitSystem}
        placeholder={quantityText(usualMm, "length", unitSystem)}
        error={shownRefused === undefined || Number.isNaN(shownRefused) ? null : shownRefused < 0 ? "Enter a distance of 0 or more." : `The stress is kept up to ${formatLength(farthest, "mm", unitSystem)} from it. Enter that or less.`}
        onChange={(typed) => {
          setRefused(isTaken(typed) ? undefined : { mm: typed, storedMm });
          onMove(isTaken(typed) ? typed : null);
        }}
        onCommit={(typed) => {
          if (typed === null) onStore(undefined);
          else if (isLive) onStore(typed);
        }}
      />
      {storedMm !== usualMm ? <button className="text-button" type="button" onClick={() => onStore(undefined)}>{`Back to the usual ${formatLength(usualMm, "mm", unitSystem)}`}</button> : null}
    </div>
  );
}
