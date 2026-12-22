/* Where a remote force acts, in the project's length unit. */
import { useMemo, useState } from "react";
import type { DisplayModel } from "@openfea/schema";
import type { LoadApplicationPoint } from "../../loadPreview";
import { remotePointFrame, type RemotePointFrame } from "../../remotePointFrame";
import type { UnitSystem } from "../../unitDisplay";
import { QuantityField } from "./QuantityField";
import { useStepFaceRegistry } from "./useStepFaceRegistry";

export function RemotePointField({ point, displayModel, unitSystem, onChange }: {
  point: LoadApplicationPoint;
  displayModel: DisplayModel;
  unitSystem: UnitSystem;
  /** A coordinate that cannot be read is NaN. */
  onChange: (point: LoadApplicationPoint) => void;
}) {
  const registry = useStepFaceRegistry(displayModel);
  const frame = useMemo(() => remotePointFrame(displayModel, registry?.normalization), [displayModel, registry]);
  return (
    <div className="field" role="group" aria-label="Point where the force acts">
      <span>Point where the force acts</span>
      {frame
        ? <PointFields point={point} frame={frame} unitSystem={unitSystem} onChange={onChange} />
        : <small>{displayModel.nativeCad?.format === "step" ? "Reading the size of the part…" : "The scale of this part is not known, so its point cannot be given in a length. A remote force needs a STEP part."}</small>}
      {frame && <small>Along the global axes, from {registry ? "the origin of the CAD file" : "the lowest corner of the part"}.</small>}
    </div>
  );
}

/** A point picked in the viewer is no more exact than 0.01 mm. */
const roundToPick = (mm: number) => Math.round(mm * 100) / 100;

function PointFields({ point, frame, unitSystem, onChange }: { point: LoadApplicationPoint; frame: RemotePointFrame; unitSystem: UnitSystem; onChange: (point: LoadApplicationPoint) => void }) {
  // Converting back would change the last digit of a number while it is typed.
  const [typed, setTyped] = useState<{ point: LoadApplicationPoint; mm: LoadApplicationPoint } | null>(null);
  const mm = typed?.point === point ? typed.mm : frame.toMm(point).map(roundToPick) as LoadApplicationPoint;
  function change(axis: number, value: number) {
    const nextMm = mm.map((current, position) => position === axis ? value : current) as LoadApplicationPoint;
    const next = frame.fromMm(nextMm);
    setTyped({ point: next, mm: nextMm });
    onChange(next);
  }
  return (
    <div className="probe-fields">
      {(["X", "Y", "Z"] as const).map((axis, index) => (
        <QuantityField key={axis} label={axis} kind="length" value={mm[index]!} unitSystem={unitSystem} invalid={!Number.isFinite(mm[index])} onChange={(value) => change(index, value)} />
      ))}
    </div>
  );
}

/** Why a load cannot use the point, or null. */
export function remotePointProblem(point: LoadApplicationPoint): string | null {
  return point.every(Number.isFinite) ? null : "Enter X, Y and Z for the point where the force acts.";
}
