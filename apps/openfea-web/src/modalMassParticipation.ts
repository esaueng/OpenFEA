import type { ModalMassParticipation } from "@openfea/schema";
import { solverMassToKilograms } from "@openfea/units";
import { joinWords } from "./textCase";
import { massForUnits, type UnitSystem } from "./unitDisplay";

export const MODAL_DIRECTIONS = ["X", "Y", "Z"] as const;

export const PROJECTED_PARTICIPATION_NOTE = "Mass participation is computed on the projected linear Tet4 model used for the frequency solve.";

/** A share of the mass that is free to move. It never rounds up, so that 89.9% does not read as the 90% that is enough. */
export function massShareText(share: number): string {
  const percent = share * 100 + 1e-6;
  if (share <= 0) return "0%";
  if (percent < 0.1) return "<0.1%";
  return `${percent < 10 ? Math.floor(percent * 10) / 10 : Math.floor(percent)}%`;
}

export function formatModalMass(value: number, units: ModalMassParticipation["massUnits"], unitSystem: UnitSystem): string {
  const mass = massForUnits(solverMassToKilograms(value, units), "kg", unitSystem);
  return `${Number(mass.value.toPrecision(4))} ${mass.units}`;
}

export function cumulativeParticipation(participation: ModalMassParticipation): [number, number, number] {
  return participation.modes.at(-1)?.cumulativeEffectiveMassRatio ?? [0, 0, 0];
}

/** For each shape the share of the mass free to move that it moves along X, Y and Z. */
function massShares({ modes, unconstrainedMass }: ModalMassParticipation): number[][] {
  return modes.map(({ effectiveMass }) => effectiveMass.map((moved, direction) => (unconstrainedMass[direction]! > 0 ? moved / unconstrainedMass[direction]! : 0)));
}

/** One mass, or one for each axis where a support holds them unlike. */
export function massFreeToMove({ unconstrainedMass, massUnits }: ModalMassParticipation, unitSystem: UnitSystem): string {
  const masses = unconstrainedMass.map((value) => formatModalMass(value, massUnits, unitSystem));
  return new Set(masses).size === 1 ? masses[0]! : joinWords(masses);
}

/** Below this share of the mass a shape is not said to move the part as a whole. */
const MOVES_MASS = 0.01;

function howItMoves(shares: readonly number[]): string {
  const along = MODAL_DIRECTIONS.map((direction, index) => ({ direction, share: shares[index] ?? 0 })).filter(({ share }) => share >= MOVES_MASS).sort((left, right) => Math.round((right.share - left.share) * 20));
  return along.length ? `Sways along ${joinWords(along.map(({ direction }) => direction))}` : "Shifts no mass as a whole";
}

/** What each shape does with the mass that is free to move, and all of them together. */
export function massRows(participation: ModalMassParticipation): { shapes: Array<{ moves: string; along: string[] }>; together: string[] } {
  const shares = massShares(participation);
  return {
    shapes: shares.map((share) => ({ moves: howItMoves(share), along: share.map(massShareText) })),
    together: MODAL_DIRECTIONS.map((_, direction) => massShareText(shares.reduce((sum, share) => sum + share[direction]!, 0)))
  };
}

export function formatMassPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

export function formatModalMassTriple(values: readonly number[], units: ModalMassParticipation["massUnits"], unitSystem: UnitSystem): string {
  return values.map((value) => formatModalMass(value, units, unitSystem)).join(" / ");
}
