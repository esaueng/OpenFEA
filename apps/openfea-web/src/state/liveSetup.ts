import type { DisplayModel, Project, Study } from "@openfea/schema";
import { unitLoadFactor, unitLoadsFor, type UnitLoad } from "@openfea/core-adapter";
import { boundaryDefinition, solvedColumns } from "@openfea/study-core";
import { LIMITS } from "../resultQuality";
import { criticalPrintAxisOf, effectiveAssignedMaterial, resolveSafetyFactorBasis } from "../safetyFactorBasis";
import type { LivePart, UnitField } from "../workers/liveProtocol";
import { goalOf } from "./goals";
import type { LiveColumn, LiveSetup } from "./liveFigures";
import { loadSignature, stiffnessSignature } from "./runInputs";

/** What the live worker solved for one stiffness of a study. The fields stay right while the loads change size or direction. */
export interface LiveFields {
  stiffnessKey: string;
  part: LivePart;
  /** What the prescribed displacements do. */
  base?: UnitField;
  /** By `loadSignature` of their unit load. */
  byLoad: ReadonlyMap<string, UnitField>;
}

export interface LiveNeeds {
  stiffnessKey: string;
  loads: ReadonlyArray<{ unit: UnitLoad; key: string }>;
}

/** The material as it is solved. That of a printed part depends on which load is the critical one, and so on the sizes and directions of all. */
const solvedMaterials = ({ customMaterials = [] }: Pick<Project, "customMaterials">, study: Study, displayModel: DisplayModel): string =>
  JSON.stringify(study.materialAssignments.map((assignment) => effectiveAssignedMaterial(study, assignment, customMaterials, displayModel)?.effective));

/** What must be solved before the loads of a study can be added up. Undefined where they cannot. */
export function liveNeedsOf(project: Pick<Project, "customMaterials" | "geometryFiles" | "studies">, study: Study, displayModel: DisplayModel): LiveNeeds | undefined {
  const columns = solvedColumns(study);
  // A run reads a missing or foreign unit in its own way for each type. The app always stores the usual one.
  const hasUsualUnits = study.loads.every(({ id, type, parameters }) => parameters.units === boundaryDefinition(type).storedUnits || columns.every(({ factors }) => !factors.has(id)));
  const units = columns.length && hasUsualUnits ? unitLoadsFor(study) : undefined;
  return units && { stiffnessKey: `${stiffnessSignature(project, study, displayModel)} ${solvedMaterials(project, study, displayModel)}`, loads: units.map((unit) => ({ unit, key: loadSignature(study, unit.load) })) };
}

/** Whether the part is of the same material with another size of a load. One load alone is always the critical one. */
export function hasSameMaterialAt(project: Pick<Project, "customMaterials">, study: Study, displayModel: DisplayModel, loadId: string, size: number): boolean {
  if (study.loads.length < 2) return true;
  const resized = { ...study, loads: study.loads.map((load) => (load.id === loadId ? { ...load, parameters: { ...load.parameters, value: size } } : load)) } as Study;
  return criticalPrintAxisOf(resized, displayModel) === criticalPrintAxisOf(study, displayModel) || solvedMaterials(project, resized, displayModel) === solvedMaterials(project, study, displayModel);
}

/** The unit loads that are not solved yet. */
export const missingLoads = ({ stiffnessKey, loads }: LiveNeeds, fields: LiveFields | null) =>
  loads.filter(({ key }) => fields?.stiffnessKey !== stiffnessKey || !fields.byLoad.has(key));

/** The load cases of a study as sums of its unit loads, with the size of one load left open. */
export function liveSetupOf({ customMaterials, unitSystem }: Pick<Project, "customMaterials" | "unitSystem">, study: Extract<Study, { type: "static_stress" }>, displayModel: DisplayModel, { loads }: LiveNeeds, fields: LiveFields, pulledId: string | undefined): LiveSetup {
  const { part, base, byLoad } = fields;
  const columns = solvedColumns(study).map(({ id, name, factors }): LiveColumn => {
    const termsOf = (isPulled: boolean) => loads.flatMap(({ unit: { loadId, axis }, key }) => {
      const factor = factors.get(loadId);
      const load = study.loads.find((item) => item.id === loadId)!;
      if (!factor || (loadId === pulledId) !== isPulled) return [];
      return [{ field: byLoad.get(key)!, factor: factor * unitLoadFactor(load, axis, isPulled ? 1 : Number(load.parameters.value)) }];
    }).filter(({ factor }) => factor !== 0);
    return { id, name, loadIds: [...factors.keys()], rest: [...(base ? [{ field: base, factor: 1 }] : []), ...termsOf(false)], slope: termsOf(true) };
  });
  const { x, y, z, units } = displayModel.dimensions ?? { x: Infinity, y: Infinity, z: Infinity, units: "mm" };
  return {
    part,
    columns,
    goal: goalOf(study),
    basisFactor: resolveSafetyFactorBasis({ study, customMaterials, displayModel, unitSystem }).factor,
    judgedFromMm: study.judgedFromMm,
    largestMovementMm: LIMITS.displacementSize[1] * Math.max(x, y, z) * (units === "m" ? 1000 : 1)
  };
}
