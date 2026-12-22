import type { ManufacturingParameters, ManufacturingProcess } from "@openfea/materials";

/** The print or process settings of a material, in the words of the report and the run history. */
export function manufacturingSettingsLabel(process: ManufacturingProcess, parameters: ManufacturingParameters): string {
  const buildDirection = `${(parameters.layerOrientation ?? "z").toUpperCase()} build direction`;
  if (process.settingsKind === "fdm") {
    const wallCount = parameters.wallCount ?? 1;
    return `${wallCount} ${wallCount === 1 ? "wall" : "walls"} · ${parameters.infillDensity ?? 100}% infill · ${buildDirection}`;
  }
  if (process.settingsKind === "build_direction") return buildDirection;
  return process.description;
}
