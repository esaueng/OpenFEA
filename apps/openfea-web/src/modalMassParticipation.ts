import type { ModalMassParticipation } from "@openfea/schema";
import { solverMassToKilograms } from "@openfea/units";
import { massForUnits, type UnitSystem } from "./unitDisplay";

export const MODAL_DIRECTIONS = ["X", "Y", "Z"] as const;

export const PROJECTED_PARTICIPATION_NOTE = "Mass participation is computed on the projected linear Tet4 model used for the frequency solve.";

export function formatMassPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

export function formatModalMass(value: number, units: ModalMassParticipation["massUnits"], unitSystem: UnitSystem): string {
  const mass = massForUnits(solverMassToKilograms(value, units), "kg", unitSystem);
  return `${Number(mass.value.toPrecision(4))} ${mass.units}`;
}

export function formatModalMassTriple(values: readonly number[], units: ModalMassParticipation["massUnits"], unitSystem: UnitSystem): string {
  return values.map((value) => formatModalMass(value, units, unitSystem)).join(" / ");
}

export function cumulativeParticipation(participation: ModalMassParticipation): [number, number, number] {
  return participation.modes.at(-1)?.cumulativeEffectiveMassRatio ?? [0, 0, 0];
}
