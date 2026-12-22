import type { z } from "zod";
import { UNSUPPORTED_TYPE } from "./analysisTypes";

const MAX_TYPE_LENGTH = 128;

/**
 * Forward compatibility for one tagged entry (a study, support or load). An
 * entry whose `type` this version does not know becomes an inert
 * `"unsupported"` entry instead of rejecting the whole project: fields the
 * base shape can hold stay in place, so ids, selections and load cases keep
 * resolving, and everything else moves to `unsupportedFields` untouched.
 *
 * Reading an `"unsupported"` entry first restores the original, so a project
 * saved by this version opens as the real entry in a version that knows the
 * type. An entry of a known type is returned as is and validates as usual.
 */
export function carryUnsupportedEntry(
  knownTypes: readonly string[],
  baseShape: Record<string, z.ZodType>,
  fallbacks: () => Record<string, unknown>
): (value: unknown) => unknown {
  return (value) => {
    if (!isRecord(value)) return value;
    const entry = restoredEntry(value);
    const type = entry.type;
    if (typeof type !== "string" || !type || type.length > MAX_TYPE_LENGTH || knownTypes.includes(type)) return entry;
    const kept: Array<[string, unknown]> = [];
    const carried: Array<[string, unknown]> = [];
    for (const [key, item] of Object.entries(entry)) {
      if (key === "type") continue;
      const fits = Object.hasOwn(baseShape, key) && baseShape[key]!.safeParse(item).success;
      (fits ? kept : carried).push([key, item]);
    }
    return {
      ...fallbacks(),
      ...Object.fromEntries(kept),
      type: UNSUPPORTED_TYPE,
      unsupportedType: type,
      ...(carried.length ? { unsupportedFields: Object.fromEntries(carried) } : {})
    };
  };
}

function restoredEntry(value: Record<string, unknown>): Record<string, unknown> {
  if (value.type !== UNSUPPORTED_TYPE || typeof value.unsupportedType !== "string") return value;
  const { unsupportedType, unsupportedFields, ...base } = value;
  return { ...base, ...(isRecord(unsupportedFields) ? unsupportedFields : {}), type: unsupportedType };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
