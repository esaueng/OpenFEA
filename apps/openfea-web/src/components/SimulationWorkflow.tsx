import { useEffect, useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { compatibleManufacturingProcessesFor, materialCategoryLabel, starterMaterials } from "@openfea/materials";
import { MAX_THERMAL_EXPANSION_PER_KELVIN, type CustomMaterial, type Material } from "@openfea/schema";
import { MATERIAL_PROPERTIES, type MaterialProperty } from "@openfea/study-core";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { displayUnitText, formatMaterialProperty, type UnitSystem } from "../unitDisplay";
import { QuantityField } from "./panels/QuantityField";

interface MaterialLibraryModalProps {
  open: boolean;
  selectedMaterialId: string;
  assignedSelectionLabel: string;
  unitSystem: UnitSystem;
  materials?: Material[];
  customMaterialIds?: string[];
  assignedMaterialIds?: string[];
  onApply: (materialId: string) => void;
  onSaveCustomMaterial?: (material: CustomMaterial) => void;
  onDeleteCustomMaterial?: (materialId: string) => void;
  onClose: () => void;
}

const PROPERTY_ORDER = Object.keys(MATERIAL_PROPERTIES) as MaterialProperty[];
const OPTIONAL_PROPERTIES: readonly MaterialProperty[] = ["ultimateStrength", "thermalConductivity", "thermalExpansionCoefficient"];

type MaterialEditorDraft = {
  id: string;
  name: string;
  category: NonNullable<Material["category"]>;
  /** In stored units. NaN while a field is empty, which leaves an optional property unspecified, and while its text cannot be read. */
  values: Record<MaterialProperty, number>;
  /** The fields whose text cannot be read. */
  unreadable?: readonly MaterialProperty[];
  printProfile?: Material["printProfile"];
};

export function MaterialLibraryModal({
  open,
  selectedMaterialId,
  assignedSelectionLabel,
  unitSystem,
  materials = starterMaterials,
  customMaterialIds = [],
  assignedMaterialIds = [],
  onApply,
  onSaveCustomMaterial,
  onDeleteCustomMaterial,
  onClose
}: MaterialLibraryModalProps) {
  const dialogRef = useFocusTrap<HTMLElement>(open, onClose);
  const [query, setQuery] = useState("");
  const [draftMaterialId, setDraftMaterialId] = useState(selectedMaterialId);
  const [editor, setEditor] = useState<MaterialEditorDraft | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setDraftMaterialId(selectedMaterialId);
      setQuery("");
      setEditor(null);
      setEditorError(null);
    }
  }, [open, selectedMaterialId]);
  const selectedMaterial = materialForId(draftMaterialId, materials) ?? materials[0] ?? starterMaterials[0]!;
  const selectedIsCustom = customMaterialIds.includes(selectedMaterial.id);
  const selectedIsAssigned = assignedMaterialIds.includes(selectedMaterial.id);
  const groupedMaterials = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const filtered = materials.filter((material) => !normalized || material.name.toLowerCase().includes(normalized));
    return [
      { id: "metal", label: "Metals", materials: filtered.filter((material) => material.category === "metal") },
      { id: "plastic", label: "Thermoplastics", materials: filtered.filter((material) => material.category === "plastic") },
      { id: "composite", label: "Composites", materials: filtered.filter((material) => material.category === "composite") },
      { id: "resin", label: "Photopolymer resins", materials: filtered.filter((material) => material.category === "resin") }
    ].filter((group) => group.materials.length > 0);
  }, [materials, query]);
  const compatibleProcesses = compatibleManufacturingProcessesFor(selectedMaterial);
  function beginEditor(source: Material, preserveId: boolean) {
    setEditor({
      id: preserveId ? source.id : crypto.randomUUID(),
      name: preserveId ? source.name : `${source.name} copy`,
      category: source.category ?? "metal",
      values: Object.fromEntries(PROPERTY_ORDER.map((property) => [property, source[property] ?? Number.NaN])) as Record<MaterialProperty, number>,
      ...(source.printProfile ? { printProfile: structuredClone(source.printProfile) } : {})
    });
    setEditorError(null);
  }
  function updateEditor(patch: Partial<MaterialEditorDraft>) {
    setEditor((current) => current ? { ...current, ...patch } : current);
    setEditorError(null);
  }
  function saveEditor() {
    if (!editor || !onSaveCustomMaterial) return;
    const result = customMaterialFromDraft(editor);
    if ("error" in result) return setEditorError(result.error);
    onSaveCustomMaterial(result.material);
    setDraftMaterialId(result.material.id);
    setEditor(null);
  }
  if (!open) return null;
  return (
    <div className="workflow-modal-backdrop" role="presentation">
      <section ref={dialogRef} className="workflow-modal material-library-dialog" role="dialog" aria-modal="true" aria-labelledby="material-library-title">
        <header className="workflow-modal-header">
          <h2 id="material-library-title">Material library</h2>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Close material library">
            <X size={18} />
          </button>
        </header>
        <div className="material-library-layout">
          <aside className="material-list-pane">
            <label className="material-search">
              <span className="visually-hidden">Search materials</span>
              <input value={query} onChange={(event) => setQuery(event.currentTarget.value)} placeholder="Search materials" />
              <Search size={18} />
            </label>
            {groupedMaterials.map((group) => (
              <div className="material-list-group" key={group.id}>
                <h3>{group.label}</h3>
                <div className="material-list">
                  {group.materials.map((material) => {
                    const processCount = compatibleManufacturingProcessesFor(material).length;
                    return (
                      <button key={material.id} className={material.id === draftMaterialId ? "active" : ""} type="button" aria-pressed={material.id === draftMaterialId} onClick={() => setDraftMaterialId(material.id)} onDoubleClick={() => onApply(material.id)}>
                        <span>
                          <strong>{material.name}</strong>
                          <small>{processCount} compatible {processCount === 1 ? "process" : "processes"}</small>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            {groupedMaterials.length === 0 ? <p className="material-list-empty">No materials match “{query}”.</p> : null}
          </aside>
          <article className="material-preview-pane">
            {editor ? (
              <MaterialEditor draft={editor} unitSystem={unitSystem} error={editorError} onChange={updateEditor} onCancel={() => setEditor(null)} onSave={saveEditor} />
            ) : (
              <>
                <h3>{selectedMaterial.name}</h3>
                <p className="material-preview-category">{materialCategoryLabel(selectedMaterial)}</p>
                {selectedIsCustom ? <p className="material-unverified">User-supplied · unverified</p> : null}
                <PreviewRow label="Material behavior" value="Linear elastic" />
                <PreviewRow label="Directional dependency" value="Isotropic" />
                {PROPERTY_ORDER.map((property) => (
                  <PreviewRow key={property} label={MATERIAL_PROPERTIES[property].label} value={formatMaterialProperty(selectedMaterial, property, unitSystem)} />
                ))}
                <div className="material-editor-actions">
                  <button className="secondary" type="button" onClick={() => beginEditor(selectedMaterial, false)} disabled={!onSaveCustomMaterial}>Duplicate &amp; edit</button>
                  {selectedIsCustom ? <button className="secondary" type="button" onClick={() => beginEditor(selectedMaterial, true)}>Edit</button> : null}
                  {selectedIsCustom ? (
                    <button
                      className="secondary"
                      type="button"
                      disabled={selectedIsAssigned}
                      title={selectedIsAssigned ? "Assigned custom materials cannot be deleted." : undefined}
                      onClick={() => {
                        onDeleteCustomMaterial?.(selectedMaterial.id);
                        setDraftMaterialId(materials.find((material) => !customMaterialIds.includes(material.id))?.id ?? starterMaterials[0]!.id);
                      }}
                    >Delete</button>
                  ) : null}
                </div>
                <div className="material-compatible-processes">
                  <strong>Compatible processes</strong>
                  <ul>
                    {compatibleProcesses.map((process) => <li key={process.id}>{process.label}</li>)}
                  </ul>
                </div>
                <div className="assigned-volumes">
                  <strong>Apply to</strong>
                  <span>{assignedSelectionLabel}</span>
                </div>
              </>
            )}
          </article>
        </div>
        <footer className="workflow-modal-footer">
          <button className="secondary" type="button" onClick={onClose}>Cancel</button>
          <button className="primary" type="button" disabled={Boolean(editor)} onClick={() => onApply(draftMaterialId)}>Select material</button>
        </footer>
      </section>
    </div>
  );
}

/** The edited material in stored units, or what is wrong with it. An empty optional field stays unspecified. */
export function customMaterialFromDraft(draft: MaterialEditorDraft): { material: CustomMaterial } | { error: string } {
  const name = draft.name.trim();
  const { youngsModulus, poissonRatio, density, yieldStrength, ultimateStrength, thermalConductivity, thermalExpansionCoefficient } = draft.values;
  if (!name) return { error: "Enter a material name." };
  const [unreadable] = draft.unreadable ?? [];
  if (unreadable) return { error: `${MATERIAL_PROPERTIES[unreadable].label} cannot be read. Correct it${OPTIONAL_PROPERTIES.includes(unreadable) ? " or clear the field" : ""}.` };
  if (![youngsModulus, density, yieldStrength].every((value) => value > 0 && Number.isFinite(value))) {
    return { error: "Modulus, density, and yield strength must be finite positive values." };
  }
  if (!(poissonRatio > -1 && poissonRatio < 0.5)) {
    return { error: "Poisson's ratio must be greater than -1 and less than 0.5." };
  }
  if (ultimateStrength <= 0 || thermalConductivity <= 0) {
    return { error: "Ultimate strength and thermal conductivity must be positive. Leave a field empty if you do not know the value." };
  }
  if (ultimateStrength < yieldStrength) {
    return { error: "Ultimate strength cannot be below the yield strength." };
  }
  if (Math.abs(thermalExpansionCoefficient) > MAX_THERMAL_EXPANSION_PER_KELVIN) {
    return { error: "Thermal expansion is too large for a solid. Check its unit." };
  }
  const material: CustomMaterial = {
    id: draft.id,
    name,
    category: draft.category,
    youngsModulus,
    poissonRatio,
    density,
    yieldStrength,
    ...Object.fromEntries(OPTIONAL_PROPERTIES.flatMap((property) => Number.isFinite(draft.values[property]) ? [[property, draft.values[property]]] : [])),
    ...(draft.printProfile ? { printProfile: draft.printProfile } : {}),
    verification: "user_supplied_unverified"
  };
  return { material };
}

function materialForId(materialId: string, materials: readonly Material[]): Material | undefined {
  return materials.find((material) => material.id === materialId);
}

function MaterialEditor({ draft, unitSystem, error, onChange, onCancel, onSave }: {
  draft: MaterialEditorDraft;
  unitSystem: UnitSystem;
  error: string | null;
  onChange: (patch: Partial<MaterialEditorDraft>) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  return (
    <div className="material-editor">
      <h3>Edit custom material</h3>
      <p className="material-unverified">User-supplied · unverified</p>
      <label>Name<input value={draft.name} onChange={(event) => onChange({ name: event.currentTarget.value })} /></label>
      <label>Category<select value={draft.category} onChange={(event) => onChange({ category: event.currentTarget.value as MaterialEditorDraft["category"] })}>
        <option value="metal">Metal</option><option value="plastic">Plastic</option><option value="composite">Composite</option><option value="resin">Resin</option>
      </select></label>
      {PROPERTY_ORDER.map((property) => (
        <QuantityField
          key={property}
          label={`${MATERIAL_PROPERTIES[property].label}${OPTIONAL_PROPERTIES.includes(property) ? " (optional)" : ""}`}
          kind={MATERIAL_PROPERTIES[property].kind}
          value={draft.values[property]}
          unitSystem={unitSystem}
          onChange={(value, empty) => onChange({
            values: { ...draft.values, [property]: value },
            unreadable: [...(draft.unreadable ?? []).filter((other) => other !== property), ...(Number.isNaN(value) && !empty ? [property] : [])]
          })}
        />
      ))}
      {draft.printProfile ? <p className="material-editor-profile">Copied {draft.printProfile.process} print profile retained.</p> : <p className="material-editor-profile">No additive profile. CNC/bulk use is unvalidated.</p>}
      {error ? <p className="material-editor-error" role="alert">{error}</p> : null}
      <div className="material-editor-actions"><button className="secondary" type="button" onClick={onCancel}>Cancel edit</button><button className="primary" type="button" onClick={onSave}>Save custom material</button></div>
    </div>
  );
}

function PreviewRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="material-preview-row">
      <span>{label}</span>
      <strong>{displayUnitText(value)}</strong>
    </div>
  );
}
