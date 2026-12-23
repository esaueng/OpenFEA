import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Ellipsis } from "lucide-react";
import { validManualResultRange, type ResultColorScaleSetting } from "../../../resultColorScale";
import type { ResultColorScaleControl } from "../../../state/colorScale";
import { typedNumber } from "../../../state/typedNumber";
import type { UnitSystem } from "../../../unitDisplay";
import { NumberInput } from "../../panels/NumberInput";
import { numberText } from "../../panels/solver/numberSetting";
import { MenuButton } from "../../ui/PopupMenu";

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

export interface LegendScaleProps extends LegendScaleActions {
  control: ResultColorScaleControl;
  /** The safety factor is read against the same colors in every result. */
  fixedScale: boolean;
  busy: boolean;
  singleKeys: boolean;
}

const backLabel = (fixedScale: boolean) => (fixedScale ? "Back to the fixed scale" : "Back to this result");

/** What the ends of the scale follow, where there is a choice. */
export function ScaleEndChoice({ control, fixedScale, busy, singleKeys, onScaleEnd }: LegendScaleProps) {
  const { limit, limitMissing, range } = control;
  const button = (end: "limit" | "result", label: string, title: string, pressed?: boolean) => (
    <button type="button" aria-pressed={pressed} aria-keyshortcuts={singleKeys ? "R" : undefined} title={singleKeys ? `${title} (R)` : title} disabled={busy} onClick={({ currentTarget }) => {
      // Its way back goes away with the typed ends.
      if (!limit) currentTarget.closest(".analysis-legend")?.querySelector<HTMLElement>(".legend-end.highest")?.focus();
      onScaleEnd(end);
    }}>{label}</button>
  );
  return (
    <>
      {limit ? (
        <div className="legend-choice" role="group" aria-label="What the scale ends at">
          {button("limit", limit.label, "End the scale at the strength the safety factor divides by", range === "limit")}
          {button("result", "This result", "End the scale at the lowest and highest value of this result", range === "result")}
        </div>
      ) : range === "typed" ? <div className="legend-choice">{button("result", backLabel(fixedScale), "Drop the typed ends of the scale")}</div> : null}
      {limitMissing ? <span className="legend-basis">No limit shown: {limitMissing}.</span> : null}
    </>
  );
}

/** The colors of the scale, and on a narrow screen also its ends. */
export function ScaleMenu({ control, fixedScale, busy, onColorScaleChange, onScaleEnd, withEnds }: LegendScaleProps & { withEnds: boolean }) {
  const { limit, range, setting } = control;
  const end = (value: "limit" | "result", label: string) => ({ id: value, label, role: "menuitemradio" as const, checked: range === value, run: () => onScaleEnd(value) });
  const bands = (value: ResultColorScaleSetting["bands"], label: string) => ({ id: value, label, role: "menuitemradio" as const, checked: setting.bands === value, run: () => onColorScaleChange({ ...setting, bands: value }) });
  const items = [
    ...(!withEnds ? [] : limit ? [end("limit", limit.label), end("result", "This result")] : range === "typed" ? [{ id: "result", label: backLabel(fixedScale), run: () => onScaleEnd("result") }] : []),
    ...(fixedScale ? [] : [bands("continuous", "Continuous"), bands("bands8", "8 bands")])
  ];
  return items.length ? <MenuButton className="legend-menu" label="Colors of the scale" items={() => items} disabled={busy}><Ellipsis size={14} aria-hidden="true" /></MenuButton> : null;
}
