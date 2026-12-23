import { UNIT_KINDS, displayUnit, parseQuantity, toDisplayUnit, type UnitKind } from "@openfea/units";
import { displayUnitText, type UnitSystem } from "../unitDisplay";

export type TypedNumber =
  | { ok: true; value: number; /** A unit was typed too, so the value may differ from the digits. */ converted: boolean }
  | { ok: false; empty: boolean; error: string };

/**
 * The text of a number field in the unit that stands beside it, such as s, Hz,
 * %, the unit of a result, or a word such as "walls". Another unit of the same
 * kind is converted ("5 ms" is 0.005 s). Any other one is refused with the
 * reason, so no number is ever taken without its unit.
 */
export function typedNumber(text: string, unit = "", unitSystem: UnitSystem = "SI"): TypedNumber {
  const kind = kindShownIn(unit, unitSystem);
  const plain = parseQuantity(kind ? text : withoutWord(text, unit), "ratio", unitSystem);
  if (plain.ok && plain.unit === null) return { ok: true, value: plain.stored, converted: false };
  if (!kind) return plain.ok ? { ok: false, empty: false, error: `Type the number without ${plain.unit}.` } : plain;
  const parsed = parseQuantity(text, kind, unitSystem);
  // 12 digits: the typed decimal, without the last-bit noise of the factors.
  return parsed.ok ? { ok: true, value: Number(toDisplayUnit(parsed.stored, kind, unitSystem).toPrecision(12)), converted: true } : parsed;
}

function withoutWord(text: string, word: string): string {
  const trimmed = text.trim();
  return word && trimmed.toLowerCase().endsWith(word.toLowerCase()) ? trimmed.slice(0, -word.length) : trimmed;
}

/** Kinds that share a symbol also share its size, so the first one will do. */
function kindShownIn(unit: string, unitSystem: UnitSystem): UnitKind | undefined {
  return (Object.keys(UNIT_KINDS) as UnitKind[]).find((kind) => displayUnit(kind, unitSystem).symbol === displayUnitText(unit));
}
