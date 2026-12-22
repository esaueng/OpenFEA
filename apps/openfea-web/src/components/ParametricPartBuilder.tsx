import { useMemo, useState } from "react";
import { Box, Download, Plus } from "lucide-react";
import {
  PARAMETRIC_PARTS,
  buildParametricPartStep,
  defaultPartParameters,
  parametricPartFor,
  validatePartParameters,
  type ParametricPartId
} from "@openfea/step";
import { formatLength, type UnitSystem } from "../unitDisplay";
import { QuantityField } from "./panels/QuantityField";

interface ParametricPartBuilderProps {
  unitSystem: UnitSystem;
  /** Receives the generated STEP file so it imports through the normal upload path. */
  onCreatePart: (file: File) => void;
}

/**
 * Builds an exact analytic STEP solid from a few dimensions, stored in mm. The
 * generated file uses CYLINDRICAL_SURFACE / TOROIDAL_SURFACE / PLANE B-rep
 * faces, so it imports as a smooth, dimension-editable body here and in
 * external CAD tools (Shapr3D, Fusion, FreeCAD) instead of a faceted mesh.
 */
export function ParametricPartBuilder({ unitSystem, onCreatePart }: ParametricPartBuilderProps) {
  const [partId, setPartId] = useState<ParametricPartId>("coat-hook");
  const [valuesByPart, setValuesByPart] = useState<Record<ParametricPartId, Record<string, number>>>(() => ({
    "coat-hook": defaultPartParameters("coat-hook"),
    cylinder: defaultPartParameters("cylinder"),
    ring: defaultPartParameters("ring"),
    plate: defaultPartParameters("plate")
  }));

  const part = parametricPartFor(partId);
  const values = valuesByPart[partId];
  const problems = useMemo(() => validatePartParameters(partId, values, (mm) => formatLength(mm, "mm", unitSystem)), [partId, unitSystem, values]);
  const isValid = problems.length === 0;

  function setValue(key: string, nextValue: number) {
    setValuesByPart((current) => ({ ...current, [partId]: { ...current[partId], [key]: nextValue } }));
  }

  function buildFile(): File | null {
    if (!isValid) return null;
    const { filename, stepText } = buildParametricPartStep(partId, values);
    return new File([stepText], filename, { type: "model/step" });
  }

  function handleAddToProject() {
    const file = buildFile();
    if (file) onCreatePart(file);
  }

  function handleDownload() {
    const file = buildFile();
    if (!file) return;
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="parametric-part-builder">
      <label className="field">
        <span>Part type</span>
        <select value={partId} onChange={(event) => setPartId(event.currentTarget.value as ParametricPartId)}>
          {PARAMETRIC_PARTS.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <p className="panel-copy parametric-part-summary">{part.summary}</p>
      <div className="parametric-part-fields">
        {part.parameters.map((parameter) => (
          <div key={`${partId}-${parameter.key}`} title={parameter.description}>
            <QuantityField
              label={<span>{parameter.label}</span>}
              kind="length"
              value={values[parameter.key] ?? parameter.defaultMm}
              unitSystem={unitSystem}
              onChange={(nextValue) => setValue(parameter.key, nextValue)}
            />
          </div>
        ))}
      </div>
      {!isValid && (
        <ul className="parametric-part-problems" aria-live="polite">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      <div className="button-grid">
        <button className="primary" type="button" onClick={handleAddToProject} disabled={!isValid}>
          <Plus size={16} />
          Add to project
        </button>
        <button className="secondary" type="button" onClick={handleDownload} disabled={!isValid}>
          <Download size={16} />
          Download .step
        </button>
      </div>
      <p className="panel-copy parametric-part-note">
        <Box size={14} aria-hidden="true" />
        Exports an analytic STEP solid with smooth, editable surfaces for any CAD tool.
      </p>
    </div>
  );
}
