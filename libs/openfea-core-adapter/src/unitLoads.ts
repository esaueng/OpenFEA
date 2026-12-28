import type { Load, Study } from "@openfea/schema";
import { boundaryDefinition, solvedColumns } from "@openfea/study-core";
import { normalize, vector3 } from "./frames";
import { thermalSourceOf } from "./studyConditions";

/**
 * Loads in the size 1 and along the axes, so that what a study's loads do can
 * be added up from what these do. A load whose direction only turns its force
 * is made of three; one that acts another way in another direction, such as a
 * bearing load, keeps the direction it has.
 */
const AXES = [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const;
const TURNS_FREELY: ReadonlySet<Load["type"]> = new Set(["force", "surface_traction", "remote_force", "volume_force"]);

export interface UnitLoad {
  /** The study's load it is made from. */
  loadId: string;
  /** Along x, y or z of the displayed part, for a load that turns freely. */
  axis?: 0 | 1 | 2;
  /** The unit load as a load of the study. */
  load: Load;
}

/** The unit loads of everything a run of the study would solve. Undefined where a load cannot be scaled: one that takes its temperatures from another study. */
export function unitLoadsFor(study: Study): UnitLoad[] | undefined {
  const used = new Set(solvedColumns(study).flatMap(({ factors }) => [...factors.keys()]));
  const loads = study.loads.filter(({ id }) => used.has(id));
  if (loads.some((load) => thermalSourceOf(load) !== undefined)) return undefined;
  return loads.flatMap((load): UnitLoad[] => {
    const { storedUnits } = boundaryDefinition(load.type);
    const { label: _label, ...own } = load.parameters;
    const sized = (id: string, parameters: Record<string, unknown>): Load => ({ ...load, id, parameters: { ...own, ...parameters } }) as Load;
    if (load.type === "temperature") {
      const reference = Number(own.referenceTemperature);
      return [{ loadId: load.id, load: sized(load.id, { value: reference + 1 }) }];
    }
    const unit = { value: 1, ...(storedUnits ? { units: storedUnits } : {}) };
    if (!TURNS_FREELY.has(load.type)) return [{ loadId: load.id, load: sized(load.id, unit) }];
    return AXES.map((direction, axis) => ({ loadId: load.id, axis: axis as 0 | 1 | 2, load: sized(`${load.id}/${axis}`, { ...unit, direction: [...direction] }) }));
  });
}

/** By how much a unit load is multiplied for a load of the given size, in the unit new loads of its type are stored in. */
export function unitLoadFactor({ parameters, type }: Load, axis: UnitLoad["axis"], size: number): number {
  if (type === "temperature") return Number(parameters.value) - Number(parameters.referenceTemperature);
  return axis === undefined ? size : size * (normalize(vector3(parameters.direction))?.[axis] ?? 0);
}

/** The study with some of its unit loads in the place of its loads, all in one case. */
export function studyOfUnitLoads(study: Study, units: readonly UnitLoad[]): Study {
  const { loadCases: _cases, loadCombinations: _combinations, ...rest } = study as Study & { loadCases?: unknown; loadCombinations?: unknown };
  return { ...rest, loads: units.map(({ load }) => load) } as Study;
}
