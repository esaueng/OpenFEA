import { ArrowDownToLine, ArrowUpFromLine } from "lucide-react";
import { directionOptionLabel } from "../../../loadDirection";
import type { AXIS_DIRECTION_VECTORS, LoadDirectionLabel } from "../../../loadPreview";

type AxisLabel = keyof typeof AXIS_DIRECTION_VECTORS;

const AXES: readonly AxisLabel[] = ["+X", "+Y", "+Z", "-X", "-Y", "-Z"];
const SIDE_ICONS = { "Opposite normal": ArrowDownToLine, Normal: ArrowUpFromLine } as const;

/** A side of the face that a load acts on. */
export type FaceSide = keyof typeof SIDE_ICONS;

/** Every direction of a load, each with one press: the sides of its face over the global axes. */
export function DirectionButtons({ chosen, sides, axes, isTyped, onChoose, onType }: {
  /** Null while it is none of these. */
  chosen: LoadDirectionLabel | null;
  sides: ReadonlyArray<readonly [FaceSide, string]>;
  /** Whether the load can act along an axis. Null where it only acts square to its face. */
  axes: ((axis: AxisLabel) => boolean) | null;
  isTyped: boolean;
  onChoose: (direction: LoadDirectionLabel) => void;
  onType: () => void;
}) {
  const choice = (direction: LoadDirectionLabel) => ({ type: "button" as const, className: chosen === direction ? "active" : undefined, "aria-pressed": chosen === direction, onClick: () => onChoose(direction) });
  return (
    <div className="field direction-field" role="group" aria-label="Direction">
      <span>Direction</span>
      {sides.length ? (
        <div className="segmented">
          {sides.map(([side, label]) => {
            const Icon = SIDE_ICONS[side];
            return <button key={side} {...choice(side)}><Icon size={15} aria-hidden="true" />{label}</button>;
          })}
        </div>
      ) : null}
      {axes ? (
        <div className="segmented">
          {AXES.map((axis) => (
            <button key={axis} {...choice(axis)} aria-label={directionOptionLabel(axis)} title={axes(axis) ? directionOptionLabel(axis) : "Along the hole or pin"} disabled={!axes(axis)}><span>{axis.startsWith("-") ? "\u2212" : "+"}<b data-axis={axis[1]}>{axis[1]}</b></span></button>
          ))}
        </div>
      ) : null}
      {axes ? <button type="button" className="text-button" aria-pressed={isTyped} onClick={onType}>Other: X, Y and Z</button> : null}
    </div>
  );
}
