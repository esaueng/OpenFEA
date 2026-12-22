/**
 * The unit registry: what every displayed quantity is stored in, and what each
 * project unit system shows it in. A result field, load, support or material
 * property names a kind; nothing infers a unit from a magnitude.
 *
 * `storedPerUnit` is the size of one display unit in the stored unit. Only
 * temperature has an `offset`, so a temperature difference is its own kind and
 * converts by 9/5 alone.
 */
export interface DisplayUnit {
  /** Screen text, with superscripts. */
  symbol: string;
  storedPerUnit: number;
  /** Added after scaling: display = stored / storedPerUnit + offset. */
  offset?: number;
}

export interface UnitKindDefinition {
  label: string;
  /** Unit of the value in studies, results and the material catalogue. */
  stored: string;
  SI: DisplayUnit;
  US: DisplayUnit;
}

export const MM_PER_INCH = 25.4;
export const KILOGRAMS_PER_POUND = 0.45359237;
export const KPA_PER_PSI = 6.894757293168361;
export const NEWTONS_PER_LBF = 4.4482216152605;
/** International table BTU, exact. */
export const JOULES_PER_BTU = 1055.05585262;
const METRES_PER_FOOT = 0.3048;
const SECONDS_PER_HOUR = 3600;
/** Kelvins per Fahrenheit degree, for differences. */
const KELVINS_PER_FAHRENHEIT_DEGREE = 5 / 9;
const WATTS_PER_BTU_PER_HOUR = JOULES_PER_BTU / SECONDS_PER_HOUR;

const same = (symbol: string): DisplayUnit => ({ symbol, storedPerUnit: 1 });

export const UNIT_KINDS = {
  length: { label: "Length", stored: "mm", SI: same("mm"), US: { symbol: "in", storedPerUnit: MM_PER_INCH } },
  velocity: { label: "Velocity", stored: "mm/s", SI: same("mm/s"), US: { symbol: "in/s", storedPerUnit: MM_PER_INCH } },
  acceleration: { label: "Acceleration", stored: "mm/s^2", SI: same("mm/s²"), US: { symbol: "in/s²", storedPerUnit: MM_PER_INCH } },
  force: { label: "Force", stored: "N", SI: same("N"), US: { symbol: "lbf", storedPerUnit: NEWTONS_PER_LBF } },
  pressure: { label: "Pressure", stored: "kPa", SI: same("kPa"), US: { symbol: "psi", storedPerUnit: KPA_PER_PSI } },
  /** Result stresses, as the solver reports them. */
  stress: { label: "Stress", stored: "MPa", SI: same("MPa"), US: { symbol: "ksi", storedPerUnit: KPA_PER_PSI } },
  /** Material moduli and strengths, stored in Pa. */
  strength: { label: "Strength", stored: "Pa", SI: { symbol: "MPa", storedPerUnit: 1e6 }, US: { symbol: "ksi", storedPerUnit: KPA_PER_PSI * 1e6 } },
  mass: { label: "Mass", stored: "kg", SI: same("kg"), US: { symbol: "lb", storedPerUnit: KILOGRAMS_PER_POUND } },
  density: { label: "Density", stored: "kg/m^3", SI: same("kg/m³"), US: { symbol: "lb/in³", storedPerUnit: KILOGRAMS_PER_POUND / 0.0254 ** 3 } },
  force_density: { label: "Force per volume", stored: "N/m^3", SI: same("N/m³"), US: { symbol: "lbf/in³", storedPerUnit: NEWTONS_PER_LBF / 0.0254 ** 3 } },
  foundation_modulus: { label: "Foundation modulus", stored: "N/m^3", SI: { symbol: "N/mm³", storedPerUnit: 1e9 }, US: { symbol: "lbf/in³", storedPerUnit: NEWTONS_PER_LBF / 0.0254 ** 3 } },
  temperature: { label: "Temperature", stored: "°C", SI: same("°C"), US: { symbol: "°F", storedPerUnit: KELVINS_PER_FAHRENHEIT_DEGREE, offset: 32 } },
  temperature_difference: { label: "Temperature difference", stored: "K", SI: same("°C"), US: { symbol: "°F", storedPerUnit: KELVINS_PER_FAHRENHEIT_DEGREE } },
  heat_rate: { label: "Heat rate", stored: "W", SI: same("W"), US: { symbol: "BTU/h", storedPerUnit: WATTS_PER_BTU_PER_HOUR } },
  heat_flux: { label: "Heat flux", stored: "W/m^2", SI: same("W/m²"), US: { symbol: "BTU/(h·ft²)", storedPerUnit: WATTS_PER_BTU_PER_HOUR / METRES_PER_FOOT ** 2 } },
  heat_generation: { label: "Heat generation", stored: "W/m^3", SI: same("W/m³"), US: { symbol: "BTU/(h·ft³)", storedPerUnit: WATTS_PER_BTU_PER_HOUR / METRES_PER_FOOT ** 3 } },
  heat_transfer_coefficient: { label: "Heat transfer coefficient", stored: "W/(m^2·K)", SI: same("W/(m²·K)"), US: { symbol: "BTU/(h·ft²·°F)", storedPerUnit: WATTS_PER_BTU_PER_HOUR / METRES_PER_FOOT ** 2 / KELVINS_PER_FAHRENHEIT_DEGREE } },
  thermal_conductivity: { label: "Thermal conductivity", stored: "W/(m·K)", SI: same("W/(m·K)"), US: { symbol: "BTU/(h·ft·°F)", storedPerUnit: WATTS_PER_BTU_PER_HOUR / METRES_PER_FOOT / KELVINS_PER_FAHRENHEIT_DEGREE } },
  thermal_expansion: { label: "Thermal expansion", stored: "1/K", SI: { symbol: "µm/(m·°C)", storedPerUnit: 1e-6 }, US: { symbol: "µin/(in·°F)", storedPerUnit: 1e-6 / KELVINS_PER_FAHRENHEIT_DEGREE } },
  frequency: { label: "Frequency", stored: "Hz", SI: same("Hz"), US: same("Hz") },
  time: { label: "Time", stored: "s", SI: same("s"), US: same("s") },
  /** Stored as length per length. */
  strain: { label: "Strain", stored: "", SI: { symbol: "%", storedPerUnit: 0.01 }, US: { symbol: "%", storedPerUnit: 0.01 } },
  /** A true ratio, such as a safety factor or a mode shape scaled to 1. */
  ratio: { label: "Ratio", stored: "", SI: same(""), US: same("") }
} as const satisfies Record<string, UnitKindDefinition>;

export type UnitKind = keyof typeof UNIT_KINDS;
export type ProjectUnitSystem = "SI" | "US";

export function displayUnit(kind: UnitKind, unitSystem: ProjectUnitSystem): DisplayUnit {
  return UNIT_KINDS[kind][unitSystem];
}

/** A stored value in the unit the project shows. */
export function toDisplayUnit(stored: number, kind: UnitKind, unitSystem: ProjectUnitSystem): number {
  const unit = displayUnit(kind, unitSystem);
  return stored / unit.storedPerUnit + (unit.offset ?? 0);
}

/** A value typed in the project's unit, converted for storage. */
export function fromDisplayUnit(shown: number, kind: UnitKind, unitSystem: ProjectUnitSystem): number {
  const unit = displayUnit(kind, unitSystem);
  return (shown - (unit.offset ?? 0)) * unit.storedPerUnit;
}
