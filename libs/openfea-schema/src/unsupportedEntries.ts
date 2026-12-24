import { z } from "zod";
import { UNSUPPORTED_TYPE } from "./analysisTypes";
import type { Constraint, Project, Study } from "./index";
import { boundedLocalInput } from "./localPayloadValidation";

const MAX_TYPE_LENGTH = 128;

/**
 * What an elastic support that waits for a stiffness is called in storage.
 * Versions that demand both stiffnesses would refuse the whole project. A type
 * they do not know they carry along, and only refuse to run its study.
 */
const UNFINISHED_ELASTIC_SUPPORT = "elastic_support_without_stiffness";

/** The project as it is stored. Reading it gives the same project back. */
export function projectForStorage(project: Project): Project {
  const unfinished = ({ type, parameters }: Constraint) => type === "elastic_support" && (parameters.normalStiffness === undefined || parameters.tangentialStiffness === undefined);
  if (!project.studies.some((study) => study.constraints.some(unfinished))) return project;
  return {
    ...project,
    studies: project.studies.map((study) => ({
      ...study,
      constraints: study.constraints.map((support) => (unfinished(support) ? { ...support, type: UNFINISHED_ELASTIC_SUPPORT } : support))
    }) as Study)
  };
}

/**
 * Forward compatibility for one tagged entry (a study, support or load). An
 * entry whose `type` this version does not know becomes an inert
 * `"unsupported"` entry instead of rejecting the whole project: fields the
 * base shape can hold stay in place, so ids, selections and load cases keep
 * resolving, and everything else moves to `unsupportedFields` untouched. So
 * does a field that the base shape reads only in part.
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
    const restored = restoredEntry(value);
    const entry = restored.type === UNFINISHED_ELASTIC_SUPPORT ? { ...restored, type: "elastic_support" } : restored;
    const type = entry.type;
    if (typeof type !== "string" || !type || type.length > MAX_TYPE_LENGTH || knownTypes.includes(type)) return entry;
    const kept: Array<[string, unknown]> = [];
    const carried: Array<[string, unknown]> = [];
    for (const [key, item] of Object.entries(entry)) {
      if (key === "type") continue;
      const read = Object.hasOwn(baseShape, key) ? baseShape[key]!.safeParse(item) : undefined;
      const fits = read?.success && keepsAll(item, read.data);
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

/**
 * `schema` for a field of an unsupported entry. Objects inside it keep the
 * fields that this version has no name for, which `z.object` would drop.
 */
export function keepingUnknownFields<Schema extends z.ZodType>(schema: Schema) {
  const bounded = boundedLocalInput(schema);
  return z.unknown().transform((value, context): z.output<Schema> => {
    const parsed = bounded.safeParse(value);
    if (parsed.success) return withUnknownFields(value, parsed.data) as z.output<Schema>;
    for (const issue of parsed.error.issues) context.addIssue({ code: "custom", path: issue.path, message: issue.message });
    return z.NEVER;
  });
}

function withUnknownFields(original: unknown, parsed: unknown): unknown {
  if (original === parsed) return parsed;
  if (Array.isArray(original) && Array.isArray(parsed)) return parsed.map((item, index) => withUnknownFields(original[index], item));
  // An entry of an unknown type inside this one carries its own fields.
  if (!isRecord(original) || !isRecord(parsed) || parsed.type === UNSUPPORTED_TYPE) return parsed;
  return Object.fromEntries([
    ...Object.entries(parsed).map(([key, item]) => [key, Object.hasOwn(original, key) ? withUnknownFields(original[key], item) : item]),
    ...Object.entries(original).filter(([key]) => !Object.hasOwn(parsed, key))
  ]);
}

/** Whether everything in the original is still in what a schema made of it. */
function keepsAll(original: unknown, parsed: unknown): boolean {
  if (Object.is(original, parsed) || original === undefined) return true;
  if (typeof original === "string") return parsed === original.trim();
  if (Array.isArray(original)) return Array.isArray(parsed) && parsed.length === original.length && original.every((item, index) => keepsAll(item, parsed[index]));
  if (!isRecord(original) || !isRecord(parsed)) return false;
  return parsed.type === UNSUPPORTED_TYPE || Object.entries(original).every(([key, item]) => keepsAll(item, Object.hasOwn(parsed, key) ? parsed[key] : undefined));
}

function restoredEntry(value: Record<string, unknown>): Record<string, unknown> {
  if (value.type !== UNSUPPORTED_TYPE || typeof value.unsupportedType !== "string") return value;
  const { unsupportedType, unsupportedFields, ...base } = value;
  return { ...base, ...(isRecord(unsupportedFields) ? unsupportedFields : {}), type: unsupportedType };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
