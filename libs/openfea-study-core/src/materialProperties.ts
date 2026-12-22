import type { Material } from "@openfea/schema";
import type { UnitKind } from "@openfea/units";

export type MaterialProperty = "youngsModulus" | "poissonRatio" | "density" | "yieldStrength" | "ultimateStrength" | "thermalConductivity" | "thermalExpansionCoefficient";

export interface MaterialPropertyDefinition {
  label: string;
  kind: UnitKind;
}

export const MATERIAL_PROPERTIES: Record<MaterialProperty, MaterialPropertyDefinition> = {
  youngsModulus: { label: "Young's modulus", kind: "strength" },
  poissonRatio: { label: "Poisson's ratio", kind: "ratio" },
  density: { label: "Density", kind: "density" },
  yieldStrength: { label: "Yield strength", kind: "strength" },
  ultimateStrength: { label: "Ultimate strength", kind: "strength" },
  thermalConductivity: { label: "Thermal conductivity", kind: "thermal_conductivity" },
  thermalExpansionCoefficient: { label: "Thermal expansion", kind: "thermal_expansion" }
};

/** The properties of `required` that `material` does not have. */
export function missingMaterialProperties(material: Material, required: readonly MaterialProperty[]): MaterialProperty[] {
  return required.filter((property) => !(typeof material[property] === "number" && Number.isFinite(material[property])));
}
