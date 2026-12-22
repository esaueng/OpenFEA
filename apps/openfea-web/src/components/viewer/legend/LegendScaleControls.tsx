import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Ellipsis } from "lucide-react";
import { validManualResultRange, type ResultColorScaleSetting } from "../../../resultColorScale";
import type { ResultColorScaleControl } from "../../../state/colorScale";
import { typedNumber } from "../../../state/typedNumber";
import type { UnitSystem } from "../../../unitDisplay";
import { NumberInput } from "../../panels/NumberInput";
import { numberText } from "../../panels/solver/numberSetting";
import { PopupMenu } from "../../ui/PopupMenu";

export type ScaleEnd = "lowest" | "highest";

export interface LegendScaleActions {
  onColorScaleChange: (setting: ResultColorScaleSetting) => void;
  onScaleEnd: (end: "limit" | "result") => void;
}

/** One end of the scale, typed. Enter or leaving the field takes it; Escape leaves the scale as it was. */
export function ScaleEndField({ end, control, unitSystem, onColorScaleChange, onClose }: Pick<LegendScaleActions, "onColorScaleChange"> & {
  end: ScaleEnd;
  control: ResultColorScaleControl;
  unitSystem: UnitSystem;
  onClose: () => void;
}) {
  const shown = numberText(end === "lowest" ? control.displayMin : control.displayMax);
  const [text, setText] = useState(shown);
  const [refused, setRefused] = useState(false);
  const fieldRef = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    const input = fieldRef.current!.querySelector("input")!;
    input.focus();
    input.select();
    return () => {
      if (opener instanceof HTMLElement && document.activeElement === document.body) opener.focus();
    };
  }, [opener]);
  const typed = typedNumber(text, control.units, unitSystem);
  const [manualMin, manualMax] = end === "lowest" ? [typed.ok ? typed.value : undefined, control.displayMax] : [control.displayMin, typed.ok ? typed.value : undefined];
  const problem = !typed.ok ? typed.error : validManualResultRange(manualMin, manualMax) ? null : "The lowest value has to be below the highest.";
  const name = end === "lowest" ? "Lowest value of the scale" : "Highest value of the scale";

  function commit() {
    if (text === shown) return onClose();
    if (problem) return setRefused(true);
    onColorScaleChange({ ...control.setting, rangeMode: "manual", manualMin, manualMax });
    onClose();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") onClose();
    if (event.key !== "Enter") return;
    // The end takes the focus back, and this press would open its field again.
    event.preventDefault();
    commit();
  }

  return (
    <div className={`legend-end-field ${end}`} ref={fieldRef}>
      <NumberInput aria-label={name} text={text} onText={setText} unit={control.units} unitSystem={unitSystem} step={1} aria-invalid={refused && problem ? true : undefined} onBlur={commit} onKeyDown={handleKeyDown} />
      {refused && problem ? <span className="field-error" role="alert">{problem}</span> : null}
    </div>
  );
}

/** What the ends of the scale follow, and how many colors it has. */
export function LegendScaleControls({ control, fixedScale, busy, onColorScaleChange, onScaleEnd }: LegendScaleActions & {
  control: ResultColorScaleControl;
  /** The safety factor is read against the same colors in every result. */
  fixedScale: boolean;
  busy: boolean;
}) {
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; anchor: Element } | null>(null);
  const choice = (range: "limit" | "result", label: string, title: string) => (
    <button type="button" aria-pressed={control.range === range} aria-keyshortcuts="R" title={title} disabled={busy} onClick={() => onScaleEnd(range)}>{label}</button>
  );
  const bands = (value: ResultColorScaleSetting["bands"], label: string) => ({
    id: value,
    label,
    role: "menuitemradio" as const,
    checked: control.setting.bands === value,
    run: () => onColorScaleChange({ ...control.setting, bands: value })
  });
  return (
    <div className="legend-choice">
      <div role="group" aria-label="What the scale ends at">
        {control.limitLabel ? choice("limit", control.limitLabel, "End the scale at the strength the safety factor divides by (R)") : null}
        {fixedScale ? choice("result", "Fixed scale", "Read every result on the scale from 0 to 3") : choice("result", "This result", "End the scale at the lowest and highest value of this result (R)")}
      </div>
      {fixedScale ? null : (
        <button type="button" aria-label="Colors of the scale" aria-haspopup="menu" aria-expanded={menu !== null} title="Colors of the scale" disabled={busy} onClick={(event: MouseEvent<HTMLButtonElement>) => {
          const { left, bottom } = event.currentTarget.getBoundingClientRect();
          setMenu({ at: { x: left, y: bottom }, anchor: event.currentTarget });
        }}><Ellipsis size={14} aria-hidden="true" /></button>
      )}
      {menu ? <PopupMenu label="Colors of the scale" items={[bands("continuous", "Continuous"), bands("bands8", "8 bands")]} at={menu.at} anchor={menu.anchor} onClose={() => setMenu(null)} /> : null}
    </div>
  );
}
