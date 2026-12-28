import type { ResultField } from "@openfea/schema";
import { pressureToPascals } from "@openfea/units";
import { outOfRangeSide, resolveResultColorScale, validManualResultRange, type ResolvedResultColorScale, type ResultColorScaleSetting } from "../resultColorScale";
import type { StressLimit } from "../safetyFactorBasis";
import { formatMaterialStress, resultValueForUnits, resultValueFromDisplayUnits, type UnitSystem } from "../unitDisplay";
import type { ResultMode, StressComponent } from "../workspaceViewTypes";

export interface ResultColorScaleControl {
  setting: ResultColorScaleSetting;
  /** What the ends of the scale follow. */
  range: "typed" | "limit" | "result";
  /** Where the scale can end at what is allowed. The label has its value: "Goal 138 MPa". */
  limit: { name: string; label: string } | null;
  /** Why the scale does not end at the limit, although that was chosen. */
  limitMissing: string | null;
  /** What is over the limit the scale ends at: colors, or only the highest element value, which is not averaged. */
  overLimit: "colors" | "peak" | null;
  displayMin: number;
  displayMax: number;
  units: string;
}

/** Settings are stored in the solver's units; the legend and its editor use the project's. */
export function colorScaleSettingForDisplay(field: ResultField, setting: ResultColorScaleSetting, unitSystem: UnitSystem): ResultColorScaleSetting {
  return convertBounds(setting, (value) => resultValueForUnits(field, value, unitSystem).value);
}

export function colorScaleSettingFromDisplay(field: ResultField, setting: ResultColorScaleSetting, unitSystem: UnitSystem): ResultColorScaleSetting {
  return convertBounds({ rangeMode: setting.rangeMode, bands: setting.bands, manualMin: setting.manualMin, manualMax: setting.manualMax }, (value) => resultValueFromDisplayUnits(field, value, unitSystem));
}

function convertBounds({ manualMin, manualMax, ...rest }: ResultColorScaleSetting, convert: (value: number) => number): ResultColorScaleSetting {
  return {
    ...rest,
    ...(manualMin === undefined ? {} : { manualMin: convert(manualMin) }),
    ...(manualMax === undefined ? {} : { manualMax: convert(manualMax) })
  };
}

export function resultColorScaleFor(input: {
  /** The shown field in the solver's units, or null when nothing is shown. */
  field: ResultField | null;
  /** The automatic range of `field` in the solver's units. */
  automaticRange: { min: number; max: number };
  setting: ResultColorScaleSetting;
  /** The stress that is allowed, or why that is not known; it only applies to von Mises stress. */
  limit: StressLimit | { missing: string } | null;
  scaleToLimit: boolean;
  /** Units of the converted field on screen. */
  displayUnits: string | undefined;
  unitSystem: UnitSystem;
  resultMode: ResultMode;
  stressComponent: StressComponent;
  /** The part shows other loads than those of the run, whose range this is. */
  isLive?: boolean;
}): { scale: ResolvedResultColorScale; control: ResultColorScaleControl | undefined } {
  const { field, unitSystem } = input;
  if (!field) {
    return {
      scale: resolveResultColorScale({
        type: input.resultMode,
        component: input.resultMode === "stress" ? input.stressComponent : undefined,
        automaticRange: { min: 0, max: 1 }
      }),
      control: undefined
    };
  }
  const automaticRange = {
    min: resultValueForUnits(field, input.automaticRange.min, unitSystem).value,
    max: resultValueForUnits(field, input.automaticRange.max, unitSystem).value
  };
  const setting = colorScaleSettingForDisplay(field, input.setting, unitSystem);
  const known = field.type === "stress" && (field.component ?? "von_mises") === "von_mises" ? input.limit : null;
  const limit = known && "pascals" in known ? known : null;
  const range = setting.rangeMode === "manual" && validManualResultRange(setting.manualMin, setting.manualMax) ? "typed" : limit && input.scaleToLimit ? "limit" : "result";
  const scale = resolveResultColorScale({
    type: field.type,
    component: field.component,
    automaticRange,
    limit: limit && range === "limit" ? resultValueForUnits(field, limit.pascals / pressureToPascals(1, field.units), unitSystem).value : undefined,
    setting
  });
  return {
    // The ends stay, so that the colors can be compared with those of the run. What is past them must not pass for the highest value.
    scale: input.isLive && !scale.markOutOfRange ? { ...scale, markOutOfRange: "above" } : scale,
    control: {
      setting,
      range,
      limit: limit && { name: limit.name, label: `${limit.name} ${formatMaterialStress(limit.pascals, unitSystem)}` },
      limitMissing: known && "missing" in known && input.scaleToLimit && range === "result" ? known.missing : null,
      overLimit: range !== "limit" ? null : input.isLive || outOfRangeSide(automaticRange.max, scale) === "above" ? "colors" : limit?.exceeded ? "peak" : null,
      displayMin: scale.min,
      displayMax: scale.max,
      units: input.displayUnits ?? field.units
    }
  };
}
