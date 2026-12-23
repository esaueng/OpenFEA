import type { NumberLimit, NumberLimits } from "@openfea/study-core";
import { typedNumber } from "../../../state/typedNumber";

/** The typed text as a number in the setting's unit, or null when a setting with these limits cannot take it. */
export function acceptedNumber(text: string, limits: NumberLimits, integer = false, unit?: string): number | null {
  const typed = typedNumber(text, unit);
  if (!typed.ok || (integer && !Number.isInteger(typed.value))) return null;
  return brokenLimit(typed.value, limits) ? null : typed.value;
}

/** One press of an arrow key, which goes no further than the limits. */
export function steppedNumber(value: number, step: number, limits: NumberLimits): number {
  const next = Number((value + step).toPrecision(12));
  const broken = brokenLimit(next, limits);
  if (!broken) return next;
  return broken.exclusive ? value : broken.value;
}

function brokenLimit(value: number, { lower, upper }: NumberLimits): NumberLimit | undefined {
  if (lower && (value < lower.value || (lower.exclusive && value === lower.value))) return lower;
  if (upper && (value > upper.value || (upper.exclusive && value === upper.value))) return upper;
  return undefined;
}

/** What to enter instead of a refused text: why it cannot be read, or the range and why the limit it broke is there. */
export function refusedNumberMessage(text: string, limits: NumberLimits, unit?: string, integer = false): string {
  const typed = typedNumber(text, unit);
  if (!typed.ok && !typed.empty) return typed.error;
  const because = typed.ok ? brokenLimit(typed.value, limits)?.because : undefined;
  return [limitsMessage(limits, unit, integer), because].filter(Boolean).join(" ");
}

export function limitsMessage({ lower, upper }: NumberLimits, unit?: string, integer = false): string {
  const range = lower && upper && !lower.exclusive && !upper.exclusive
    ? `from ${numberText(lower.value)} to ${numberText(upper.value)}`
    : [
        lower && `${lower.exclusive ? "above" : "of at least"} ${numberText(lower.value)}`,
        upper && `${upper.exclusive ? "below" : "of at most"} ${numberText(upper.value)}`
      ].filter(Boolean).join(" and ");
  return `Enter a ${integer ? "whole " : ""}number${range && ` ${range}`}${unit ? ` ${unit}` : ""}.`;
}

/** A limit without the digits of its floating-point rounding. */
export function numberText(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toPrecision(10))) : "";
}
