import { JOULES_PER_BTU, KILOGRAMS_PER_POUND, NEWTONS_PER_LBF, UNIT_KINDS, displayUnit, fromDisplayUnit, type ProjectUnitSystem, type UnitKind } from "./unitKinds";

/** Exponents of mass, length, time and temperature. */
type Dimension = readonly [mass: number, length: number, time: number, temperature: number];

interface UnitValue {
  /** Size of one unit in kg, m, s and K. */
  si: number;
  dimension: Dimension;
}

const NONE: Dimension = [0, 0, 0, 0];
const METRES_PER_INCH = 0.0254;
const METRES_PER_FOOT = 0.3048;
const PASCALS_PER_PSI = NEWTONS_PER_LBF / METRES_PER_INCH ** 2;
const STANDARD_GRAVITY = 9.80665;
const KELVINS_PER_FAHRENHEIT_DEGREE = 5 / 9;

/**
 * Every unit a field accepts, by what it measures. The factors are exact by
 * definition. The first name is the one messages use. Compound units such as
 * kN/m³ or W/(m²·K) are built from these.
 */
const UNITS: readonly { dimension: Dimension; units: readonly (readonly [si: number, ...names: string[]])[] }[] = [
  {
    dimension: [0, 1, 0, 0],
    units: [
      [1, "m"], [1e-3, "mm"], [1e-2, "cm"], [1e-6, "µm", "um", "micron", "microns"],
      [METRES_PER_INCH, "in", "inch", "inches", "\""], [METRES_PER_FOOT, "ft", "foot", "feet", "'"], [METRES_PER_INCH / 1000, "mil", "mils", "thou"], [METRES_PER_INCH / 1e6, "µin", "uin"]
    ]
  },
  {
    dimension: [1, 0, 0, 0],
    units: [
      [1, "kg"], [1e-3, "g"], [1e3, "t", "tonne", "tonnes"],
      [KILOGRAMS_PER_POUND, "lb", "lbs", "lbm", "pound", "pounds"], [KILOGRAMS_PER_POUND / 16, "oz"], [NEWTONS_PER_LBF / METRES_PER_FOOT, "slug", "slugs"]
    ]
  },
  { dimension: [0, 0, 1, 0], units: [[1, "s", "sec"], [1e-3, "ms"], [1e-6, "µs", "us"], [60, "min"], [3600, "h", "hr"]] },
  { dimension: [0, 0, -1, 0], units: [[1, "Hz"], [1e3, "kHz"], [1e6, "MHz"], [1 / 60, "rpm"]] },
  { dimension: [0, 0, 0, 1], units: [[1, "K"], [1, "°C", "C"], [KELVINS_PER_FAHRENHEIT_DEGREE, "°F", "F"]] },
  {
    dimension: [1, 1, -2, 0],
    units: [[1, "N"], [1e3, "kN"], [1e6, "MN"], [NEWTONS_PER_LBF, "lbf"], [NEWTONS_PER_LBF * 1000, "kip", "kips"], [STANDARD_GRAVITY, "kgf"]]
  },
  {
    dimension: [1, -1, -2, 0],
    units: [
      [1, "Pa"], [1e3, "kPa"], [1e6, "MPa"], [1e9, "GPa"], [1e5, "bar"], [1e2, "mbar"], [101_325, "atm"],
      [PASCALS_PER_PSI, "psi"], [PASCALS_PER_PSI * 1e3, "ksi"], [PASCALS_PER_PSI * 1e6, "Msi"], [NEWTONS_PER_LBF / METRES_PER_FOOT ** 2, "psf"]
    ]
  },
  { dimension: [1, 2, -2, 0], units: [[1, "J"], [1e3, "kJ"], [JOULES_PER_BTU, "BTU"]] },
  { dimension: [1, 2, -3, 0], units: [[1, "W"], [1e-3, "mW"], [1e3, "kW"], [1e6, "MW"]] },
  { dimension: NONE, units: [[0.01, "%"], [1e-6, "ppm", "µε"]] }
];

/** Units that mean something else in one kind of field. */
const UNITS_BY_KIND: Partial<Record<UnitKind, Readonly<Record<string, UnitValue>>>> = {
  acceleration: { g: { si: STANDARD_GRAVITY, dimension: [0, 1, -2, 0] } }
};

/** Zero of each scale in its own degrees, relative to 0 °C. Only a single temperature uses it, never a difference. */
const TEMPERATURE_ZERO: ReadonlyMap<string, number> = new Map([["K", 273.15], ["°C", 0], ["°F", 32]]);

const UNIT_ENTRIES = UNITS.flatMap(({ dimension, units }) => units.flatMap(([si, ...names]) => names.map((name) => ({ name, canonical: names[0]!, unit: { si, dimension } }))));
const BY_NAME = new Map(UNIT_ENTRIES.map((entry) => [entry.name, entry]));
const BY_CASE_FOLDED_NAME = new Map(UNIT_ENTRIES.map((entry) => [foldCase(entry.name), entry]));
const BY_LOWER_CASE_NAME = new Map(UNIT_ENTRIES.map((entry) => [entry.name.toLowerCase(), entry]));

/**
 * Lower case except m and M: "kpa" can only be kPa, but m means milli or metre
 * and M means mega, so "mpa" and "Mm" stay unread instead of being off by 10⁹.
 */
function foldCase(name: string): string {
  return name.replace(/[^mM]/g, (letter) => letter.toLowerCase());
}

/** Matches the start only. Matching what follows as well took seconds on long pasted text with line breaks. */
const LEADING_NUMBER = /^[+-]?(?:\d{1,3}(?: \d{3})+(?!\d)|[\d.,]*)(?:[.,]\d+)?(?:[eE][+-]?\d+)?/;

export type ParsedQuantity =
  | { ok: true; /** In the kind's stored unit. */ stored: number; /** The unit as typed; null for a number alone. */ unit: string | null }
  | { ok: false; empty: boolean; error: string };

/**
 * Reads "5 kN", "12", "0,5 mm" or "40 °F" as a stored value. A number alone is
 * in the unit the project shows. Anything that has two readings, an unknown
 * unit or a unit of something else is refused with the reason in words.
 */
export function parseQuantity(text: string, kind: UnitKind, unitSystem: ProjectUnitSystem): ParsedQuantity {
  const trimmed = text.replace(/[\u00a0\u2009\u202f]/g, " ").replace(/\u2212/g, "-").trim();
  if (!trimmed) return { ok: false, empty: true, error: "Enter a value." };
  const numberText = LEADING_NUMBER.exec(trimmed)?.[0] ?? "";
  const unitText = trimmed.slice(numberText.length).trimStart();
  const number = parseNumber(numberText);
  if ("error" in number) return refuse(number.error);
  if (!unitText) return { ok: true, stored: fromDisplayUnit(number.value, kind, unitSystem), unit: null };
  const stored = storedValue(number.value, unitText, kind, unitSystem);
  if (typeof stored === "string") return refuse(stored);
  return Number.isFinite(stored) ? { ok: true, stored, unit: unitText } : refuse("This number is too large.");
}

function refuse(error: string): ParsedQuantity {
  return { ok: false, empty: false, error };
}

/**
 * A dot is a decimal point. A comma is a decimal comma ("1,5"), or groups
 * thousands where a group count or a dot proves it ("1,234,567", "1,234.5").
 * "1,500" could be either, so it is refused.
 */
function parseNumber(text: string): { value: number } | { error: string } {
  const [, sign = "", mantissa = "", exponent = ""] = /^([+-]?)([\d., ]*)([eE][+-]?\d+)?$/.exec(text) ?? [];
  if (!/\d/.test(mantissa)) return { error: "Start with a number, for example 12." };
  if (/^[1-9]\d{0,2},\d{3}$/.test(mantissa)) {
    const [whole, group] = mantissa.split(",") as [string, string];
    return { error: `"${mantissa}" can mean ${Number(`${whole}.${group}`)} or ${whole}${group}. Type it without the comma.` };
  }
  const plain = plainDecimal(mantissa);
  const value = plain === null ? Number.NaN : Number(`${sign}${plain}${exponent}`);
  if (Number.isNaN(value)) return { error: `"${mantissa}" is not a number. Type it without separators, for example 1234.5.` };
  return Number.isFinite(value) ? { value } : { error: "This number is too large." };
}

/** The mantissa with a decimal point and no grouping, or null when its separators do not fit together. */
function plainDecimal(mantissa: string): string | null {
  const decimal = decimalSeparator(mantissa);
  const [whole = "", fraction] = decimal ? mantissa.split(decimal) : [mantissa];
  const grouped = /^\d{1,3}(?:([., ])\d{3})(?:\1\d{3})*$/.test(whole);
  if (/[., ]/.test(whole) && !grouped) return null;
  return fraction === undefined ? whole.replace(/[., ]/g, "") : `${whole.replace(/[., ]/g, "")}.${fraction}`;
}

function decimalSeparator(mantissa: string): "." | "," | null {
  const last = Math.max(mantissa.lastIndexOf("."), mantissa.lastIndexOf(","));
  if (last < 0) return null;
  const separator = mantissa[last] as "." | ",";
  return mantissa.indexOf(separator) === last ? separator : null;
}

/** The value in the kind's stored unit, or why the unit was refused. */
function storedValue(value: number, unitText: string, kind: UnitKind, unitSystem: ProjectUnitSystem): number | string {
  const normalized = normalizeUnitText(unitText);
  if (normalized === normalizeUnitText(displayUnit(kind, unitSystem).symbol)) return fromDisplayUnit(value, kind, unitSystem);
  const target = storedUnit(kind);
  const readings = [readUnit(normalized, kind, false), readUnit(normalized, kind, true)];
  const match = readings.find((reading): reading is UnitValue => typeof reading !== "string" && sameDimension(reading.dimension, target.dimension));
  if (match) {
    const zero = kind === "temperature" ? temperatureZero(normalized) : 0;
    if (zero === undefined) return `Type one temperature, such as ${examples(kind)}.`;
    // 15 digits: the typed decimal, without the last-bit noise of the factor.
    return Number(((value - zero) * (match.si / target.si)).toPrecision(15));
  }
  const reading = readings[0]!;
  if (typeof reading === "string") return `${reading} Use ${examples(kind)}.`;
  const measured = measuredBy(reading.dimension);
  return `${measured ? `${unitText} measures ${measured}, which does not fit here.` : `${unitText} does not fit here.`} Use ${examples(kind)}.`;
}

function normalizeUnitText(text: string): string {
  return text
    // First, so that no later pattern has to try a long gap from each of its characters.
    .replace(/\s+/g, " ")
    .replace(/℃/g, "°C").replace(/℉/g, "°F").replace(/º/g, "°")
    .replace(/\bdeg\s*(?=[CFcf]\b)/gi, "°").replace(/°\s+/g, "°")
    .replace(/μ/g, "µ")
    .replace(/[⋅•*×]/g, "·")
    .replace(/(⁻?)([²³⁴¹])/g, (_match, minus: string, digit: string) => `^${minus ? "-" : ""}${{ "¹": 1, "²": 2, "³": 3, "⁴": 4 }[digit]}`)
    // Data sheets drop the dot: "W/mK" (millikelvin is not offered) and "W/m²K",
    // where a digit only ends an exponent, so the next letter starts a unit.
    .replace(/\bmK\b/g, "m·K")
    .replace(/(\d)(?=[a-z°µ])/gi, "$1·")
    .replace(/\s*([/·()])\s*/g, "$1")
    .trim();
}

function storedUnit(kind: UnitKind): UnitValue {
  const unit = readUnit(normalizeUnitText(UNIT_KINDS[kind].stored), kind, false);
  if (typeof unit === "string") throw new Error(`The stored unit of ${kind} cannot be read: ${unit}`);
  return unit;
}

/**
 * A unit expression as one factor and dimension, or why it cannot be read.
 * Data sheets write "W/m·K" for W/(m·K): `slashCoversRest` reads it that way,
 * and the dimension of the field decides which reading is meant.
 */
function readUnit(text: string, kind: UnitKind, slashCoversRest: boolean): UnitValue | string {
  const tokens = text.match(/[/·()]|\s+|[^\s/·()]+/g) ?? [];
  let position = 0;

  const product = (nested: boolean): UnitValue | string => {
    let result: UnitValue = { si: 1, dimension: NONE };
    let power: 1 | -1 = 1;
    let divided = false;
    let operandExpected = tokens[position] !== "/";
    if (operandExpected && position >= tokens.length) return result;
    while (position < tokens.length || operandExpected) {
      const token = tokens[position++];
      if (token === undefined) return "The unit is not complete.";
      if (operandExpected) {
        const factor = token === "(" ? product(true) : unitFactor(token, kind, position === 1);
        if (typeof factor === "string") return factor;
        result = multiply(result, factor, power);
        operandExpected = false;
      } else if (token === ")") {
        return nested ? result : "A bracket is missing in the unit.";
      } else if (token === "/") {
        power = -1;
        divided = true;
        operandExpected = true;
      } else if (token === "·" || /^\s+$/.test(token)) {
        power = divided && slashCoversRest ? -1 : 1;
        operandExpected = true;
      } else {
        return "Type one number and one unit.";
      }
    }
    return nested ? "A bracket is missing in the unit." : result;
  };

  return product(false);
}

function unitFactor(token: string, kind: UnitKind, first: boolean): UnitValue | string {
  // "1/K": the 1 only stands for "per".
  if (token === "1" && first) return { si: 1, dimension: NONE };
  const [, name = "", exponentText = "1"] = /^([^\d^-]+)(?:\^?(-?\d))?$/.exec(token) ?? [];
  if (!name) return /\d/.test(token) ? "Type one number and one unit." : `"${token}" is not a unit.`;
  const unit = UNITS_BY_KIND[kind]?.[name] ?? (BY_NAME.get(name) ?? BY_CASE_FOLDED_NAME.get(foldCase(name)))?.unit;
  if (unit) return multiply({ si: 1, dimension: NONE }, unit, Number(exponentText));
  const otherCase = BY_LOWER_CASE_NAME.get(name.toLowerCase());
  return otherCase ? `"${name}" is not a unit here: m and M differ. Did you mean ${otherCase.canonical}?` : `"${name}" is not a unit this field knows.`;
}

function multiply(left: UnitValue, right: UnitValue, power: number): UnitValue {
  return {
    // Dividing keeps 1/1000 exact where multiplying by a rounded inverse would not.
    si: power < 0 ? left.si / right.si ** -power : left.si * right.si ** power,
    dimension: left.dimension.map((exponent, index) => exponent + right.dimension[index]! * power) as unknown as Dimension
  };
}

function sameDimension(left: Dimension, right: Dimension): boolean {
  return left.every((exponent, index) => exponent === right[index]);
}

function temperatureZero(name: string): number | undefined {
  const entry = BY_NAME.get(name) ?? BY_CASE_FOLDED_NAME.get(foldCase(name));
  return entry && TEMPERATURE_ZERO.get(entry.canonical);
}

/** What a dimension measures, in words, when one of the registry's kinds has it. */
function measuredBy(dimension: Dimension): string | undefined {
  if (sameDimension(dimension, NONE)) return undefined;
  const kind = (Object.keys(UNIT_KINDS) as UnitKind[]).find((candidate) => sameDimension(storedUnit(candidate).dimension, dimension));
  return kind && UNIT_KINDS[kind].label.toLowerCase();
}

function examples(kind: UnitKind): string {
  const { SI, US } = UNIT_KINDS[kind];
  if (!SI.symbol) return "a number without a unit";
  return SI.symbol === US.symbol ? SI.symbol : `${SI.symbol} or ${US.symbol}`;
}
