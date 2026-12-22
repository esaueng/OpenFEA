import type { NormalizedOpenFEAModel } from "@openfea/core";

export function stressToMpaScale(model: NormalizedOpenFEAModel): number {
  return model.coordinateSystem.solverUnits === "mm-N-s-MPa" ? 1 : 1 / 1_000_000;
}

export function stressToPaScale(model: NormalizedOpenFEAModel): number {
  return model.coordinateSystem.solverUnits === "mm-N-s-MPa" ? 1_000_000 : 1;
}

export function lengthToMmScale(model: NormalizedOpenFEAModel): number {
  return model.coordinateSystem.solverUnits === "mm-N-s-MPa" ? 1 : 1000;
}

export function lengthToMScale(model: NormalizedOpenFEAModel): number {
  return model.coordinateSystem.solverUnits === "mm-N-s-MPa" ? 1 / 1000 : 1;
}
