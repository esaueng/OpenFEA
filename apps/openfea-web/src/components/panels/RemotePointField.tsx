/* Where a remote force acts, in the project's length unit. */
import { useMemo } from "react";
import type { DisplayModel } from "@openfea/schema";
import type { LoadApplicationPoint } from "../../loadPreview";
import { remotePointFrame } from "../../remotePointFrame";
import type { UnitSystem } from "../../unitDisplay";
import { StoredVectorField } from "./StoredField";
import { useStepFaceRegistry } from "./useStepFaceRegistry";

/** A point picked in the viewer is no more exact than 0.01 mm. */
const roundToPick = (mm: number) => Math.round(mm * 100) / 100;

export function RemotePointField({ point, displayModel, unitSystem, onChange }: {
  point: LoadApplicationPoint;
  displayModel: DisplayModel;
  unitSystem: UnitSystem;
  onChange: (point: LoadApplicationPoint) => void;
}) {
  const registry = useStepFaceRegistry(displayModel);
  const frame = useMemo(() => remotePointFrame(displayModel, registry?.normalization), [displayModel, registry]);
  return (
    <div className="field">
      <span>Point where the force acts</span>
      {frame
        ? <StoredVectorField name="Point where the force acts" kind="length" value={frame.toMm(point)} round={roundToPick} unitSystem={unitSystem} onStore={(mm) => onChange(frame.fromMm(mm))} />
        : <small>{displayModel.nativeCad?.format === "step" ? "Reading the size of the part…" : "The scale of this part is not known, so its point cannot be given in a length. A remote force needs a STEP part."}</small>}
      {frame && <small>Along the global axes, from {registry ? "the origin of the CAD file" : "the lowest corner of the part"}.</small>}
    </div>
  );
}
