import { massKgForPayloadMaterial, payloadMaterialForId, payloadMaterials, type PayloadMaterialCategory } from "@openfea/materials";
import type { Load } from "@openfea/schema";
import type { ReactNode } from "react";
import { equivalentForceForLoad, payloadObjectForLoad } from "../../../loadPreview";
import { DEFAULT_PAYLOAD_MATERIAL, payloadVolumeM3, weighsItsMaterial } from "../../../state/entryCommands";
import { capitalize } from "../../../textCase";
import { formatDensity, formatMass, formatVolume, type UnitSystem } from "../../../unitDisplay";
import { Callout, formatEquivalentForce, Info } from "../PanelChrome";

const CATEGORIES: readonly PayloadMaterialCategory[] = ["metal", "plastic", "composite", "resin", "ceramic-glass", "semiconductor", "rubber", "wood", "concrete-stone", "liquid", "misc"];

/** The mass of an object the part carries: from its material and volume, or typed. */
export function PayloadFields({ load, unitSystem, massField, onChange }: {
  load: Load;
  unitSystem: UnitSystem;
  /** Where the mass is typed. */
  massField: ReactNode;
  onChange: (materialId: string, mode: "material" | "manual") => void;
}) {
  const payload = payloadObjectForLoad(load);
  const material = payloadMaterialForId(String(load.parameters.payloadMaterialId ?? DEFAULT_PAYLOAD_MATERIAL));
  const volume = payloadVolumeM3(load);
  const typed = !weighsItsMaterial(load);
  const source = payload?.volumeStatus === "estimated" ? "estimated from bounds" : payload?.volumeSource ?? "from the part";
  return (
    <>
      <Info label="Carried object" value={payload?.label ?? "Not known"} />
      <Info label="Volume" value={volume ? `${formatVolume(volume, "m^3", unitSystem)} · ${source}` : "Not known, so its mass has to be typed"} />
      {volume ? (
        <>
          <label className="toggle material-print-toggle">
            <input type="checkbox" checked={typed} aria-describedby="payload-mass-note" onChange={(event) => onChange(material.id, event.currentTarget.checked ? "manual" : "material")} />
            <strong>Type the mass</strong>
          </label>
          <p id="payload-mass-note" className="field-note">Use a measured mass instead of material density times model volume.</p>
        </>
      ) : null}
      {typed ? massField : (
        <>
          <label className="field">
            <span>Payload material</span>
            <select value={material.id} onChange={(event) => onChange(event.currentTarget.value, "material")}>
              {CATEGORIES.map((category) => (
                <optgroup key={category} label={capitalize(category.replace("-", " and "))}>
                  {payloadMaterials.filter((item) => item.category === category).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <Info label="Density" value={formatDensity(material.density, "kg/m^3", unitSystem)} />
          {volume ? <Info label="Mass" value={formatMass(massKgForPayloadMaterial(material.id, volume), "kg", unitSystem)} /> : null}
        </>
      )}
      {Number(load.parameters.value) > 0 ? <p className="boundary-effect">It weighs {formatEquivalentForce(equivalentForceForLoad(load), unitSystem)}.</p> : null}
      <Callout>A carried object is weight, not bonded structure. Add each one as a load of its own; objects without a load add no weight.</Callout>
    </>
  );
}
