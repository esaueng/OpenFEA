import type { MaterialProperty } from "./materialProperties";
import { displayUnit, toDisplayUnit, type ProjectUnitSystem, type UnitKind } from "@openfea/units";

export type Physics = "structural" | "thermal";

/** One number a support or load asks for. The unit kind is required: nothing shows a bare number. */
export interface QuantityInput {
  /** Key in the entry's `parameters`. */
  key: string;
  label: string;
  kind: UnitKind;
  /** What a new entry starts with, in the kind's stored unit. Absent when only the user knows it: it is never guessed. */
  defaultValue?: number;
  /** What could be typed, for the empty field. */
  example: Readonly<Record<ProjectUnitSystem, string>>;
  /** True when a negative value is meaningful, such as cooling. */
  signed?: boolean;
}

/** A non-numeric choice the entry's form shows. */
export type BoundaryControl =
  | "held_components"
  | "displacement_component"
  | "direction"
  | "payload_object"
  | "remote_point"
  | "opposing_face"
  | "temperature_source";

export interface DescribeContext {
  unitSystem: ProjectUnitSystem;
  formatNumber: (value: number) => string;
  /** The global axis a symmetry face holds, when its faces are known. */
  heldAxis?: string;
}

export interface DescribedEntry {
  type: string;
  parameters: Record<string, unknown>;
  unsupportedType?: string;
}

/** How a missing or invalid parameter is reported: `<prefix>-<id>-<entry id>`. */
export interface ParameterProblem {
  id: string;
  message: (entryName: string) => string;
}

/** The part of a zod schema the registries use, so this package needs no zod of its own. */
export interface ParameterSchema {
  safeParse: (value: unknown) => { success: boolean; error?: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey> }> } };
}

export interface BoundaryDefinition {
  /** Standard engineering name, shown as the choice in the panels. */
  label: string;
  /** The same thing in running text: "Add fixed support", "Fixed support added". */
  noun: string;
  /** What it does, in one plain sentence. */
  help: string;
  /** Limits of the model the user should know before relying on it. */
  caution?: string;
  physics: Physics | null;
  selection: "face" | "body";
  /** Prefix of the entry's label in lists and on viewer markers. */
  labelPrefix: string;
  /** Text stored in `parameters.units`; absent when the type stores no unit. */
  storedUnits?: string;
  quantities: readonly QuantityInput[];
  controls: readonly BoundaryControl[];
  /** The load acts along the face's own normal, so its direction is only into or out of the face. */
  alongFaceNormal?: boolean;
  /** The load presses on one side of a round hole or pin, so its faces are one cylinder and its direction crosses the axis. */
  acrossCylinder?: boolean;
  /**
   * How several faces share one entry: `shared` splits a total between them by
   * area, `each` applies the full value on every face. False means one face.
   */
  multiFace: false | "shared" | "each";
  multiFaceNote?: { row: string; form: (faceCount: number) => string };
  /** Absent only for the unsupported stand-in, whose parameters are not ours to read. */
  parameters?: ParameterSchema;
  problems: Record<string, ParameterProblem>;
  /** Properties this entry needs the material to have, besides those of the study type. */
  requiredMaterialProperties?: readonly MaterialProperty[];
  /** What to say when a study type does not accept this entry, if the default sentence is not enough. */
  restriction?: ParameterProblem;
  /** Parameters of a new entry, before its label. */
  defaultParameters: () => Record<string, unknown>;
  /** One line for lists and reports, in the project's units. */
  describe: (entry: DescribedEntry, context: DescribeContext) => string;
}

/** The entry's stored label ("FS 1"), else its id. */
export function boundaryEntryName(entry: { id: string; parameters?: Record<string, unknown> }): string {
  const label = entry.parameters?.label;
  return typeof label === "string" && label.trim() ? label.trim() : entry.id;
}

/** "20 °C" for a stored value, or a dash when it is not a number. */
export function describeQuantity(value: unknown, kind: UnitKind, context: DescribeContext): string {
  const unit = displayUnit(kind, context.unitSystem).symbol;
  if (typeof value !== "number" || !Number.isFinite(value)) return `-- ${unit}`.trim();
  return `${context.formatNumber(toDisplayUnit(value, kind, context.unitSystem))}\u00a0${unit}`.trim();
}

export function defaultQuantities(quantities: readonly QuantityInput[], storedUnits?: string): Record<string, unknown> {
  return {
    ...Object.fromEntries(quantities.flatMap(({ key, defaultValue }) => (defaultValue === undefined ? [] : [[key, defaultValue]]))),
    ...(storedUnits ? { units: storedUnits } : {})
  };
}

/** Problems with one entry's parameters, one per kind of problem, each with the first parameter it is about. */
export function parameterProblems(definition: BoundaryDefinition, parameters: unknown): Array<ParameterProblem & { key: string }> {
  const parsed = definition.parameters?.safeParse(parameters);
  if (!parsed || parsed.success) return [];
  const problems = new Map<string, ParameterProblem & { key: string }>();
  for (const issue of parsed.error?.issues ?? []) {
    const key = String(issue.path[0] ?? "");
    const problem = definition.problems[key] ?? { id: "parameters", message: (name: string) => `${name} has an invalid ${key || "definition"}.` };
    if (!problems.has(problem.id)) problems.set(problem.id, { ...problem, key });
  }
  return [...problems.values()];
}

