import type { ResultField } from "@openfea/schema";
import { resolveResultColorScale, type ResolvedResultColorScale, type ResultColorScaleSetting } from "../resultColorScale";
import { resultValueForUnits, resultValueFromDisplayUnits, type UnitSystem } from "../unitDisplay";
import type { ResultMode, StressComponent } from "../workspaceViewTypes";

export interface ResultColorScaleControl {
  setting: ResultColorScaleSetting;
  automaticMin: number;
  automaticMax: number;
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
  /** Units of the converted field on screen. */
  displayUnits: string | undefined;
  unitSystem: UnitSystem;
  resultMode: ResultMode;
  stressComponent: StressComponent;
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
  const scale = resolveResultColorScale({ type: field.type, component: field.component, automaticRange, setting });
  return {
    scale,
    control: {
      setting,
      automaticMin: automaticRange.min,
      automaticMax: automaticRange.max,
      displayMin: scale.min,
      displayMax: scale.max,
      units: input.displayUnits ?? field.units
    }
  };
}
