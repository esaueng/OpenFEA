// What a complete support or load stores, as schemas. Apart from the
// definitions, so that a program can solve a study without loading zod.
import { CONSTRAINT_PARAMETER_SCHEMAS, LOAD_PARAMETER_SCHEMAS } from "@openfea/schema";
import type { BoundaryDefinition, ParameterProblem } from "./boundaryDefinition";
import { CONSTRAINT_DEFINITIONS } from "./constraintTypes";
import { LOAD_DEFINITIONS } from "./loadTypes";

/** The part of a zod schema the registries use, so this package needs no zod of its own. */
export interface ParameterSchema {
  safeParse: (value: unknown) => { success: boolean; error?: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey> }> } };
}

/** Absent only for the unsupported stand-in, whose parameters are not ours to read. */
export function parameterSchemaOf(definition: BoundaryDefinition): ParameterSchema | undefined {
  const entries = [...schemasOf(CONSTRAINT_DEFINITIONS, CONSTRAINT_PARAMETER_SCHEMAS), ...schemasOf(LOAD_DEFINITIONS, LOAD_PARAMETER_SCHEMAS)];
  return entries.find(([candidate]) => candidate === definition)?.[1];
}

function schemasOf(definitions: Record<string, BoundaryDefinition>, schemas: Record<string, ParameterSchema>): Array<[BoundaryDefinition, ParameterSchema]> {
  return Object.entries(schemas).map(([type, schema]) => [definitions[type]!, schema]);
}

/** Problems with one entry's parameters, one per kind of problem, each with the first parameter it is about. */
export function parameterProblems(definition: BoundaryDefinition, parameters: unknown): Array<ParameterProblem & { key: string }> {
  const parsed = parameterSchemaOf(definition)?.safeParse(parameters);
  if (!parsed || parsed.success) return [];
  const problems = new Map<string, ParameterProblem & { key: string }>();
  for (const issue of parsed.error?.issues ?? []) {
    const key = String(issue.path[0] ?? "");
    const problem = definition.problems[key] ?? { id: "parameters", message: (name: string) => `${name} has an invalid ${key || "definition"}.` };
    if (!problems.has(problem.id)) problems.set(problem.id, { ...problem, key });
  }
  return [...problems.values()];
}
