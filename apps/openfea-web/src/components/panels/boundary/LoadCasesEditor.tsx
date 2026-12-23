import { Plus, X } from "lucide-react";
import type { LoadCase, LoadCombination } from "@openfea/schema";
import { holdsOneLoad } from "@openfea/study-core";
import { SectionTitle } from "../PanelChrome";
import { SettingNumberField } from "../solver/SettingNumberField";

export function LoadCasesEditor({ studyType, loadCases, loadCombinations, onChange }: {
  studyType: "static_stress" | "dynamic_structural";
  loadCases: LoadCase[];
  loadCombinations: LoadCombination[];
  onChange: (loadCases: LoadCase[], loadCombinations: LoadCombination[]) => void;
}) {
  const referencedCaseIds = new Set(loadCombinations.flatMap((combination) => combination.factors.map((factor) => factor.caseId)));
  const shownCases = loadCases.filter((loadCase) => !holdsOneLoad(loadCase));
  const updateCase = (caseId: string, patch: Partial<LoadCase>) => onChange(
    loadCases.map((loadCase) => loadCase.id === caseId ? { ...loadCase, ...patch } : loadCase),
    loadCombinations
  );
  const updateCombination = (combinationId: string, patch: Partial<LoadCombination>) => onChange(
    loadCases,
    loadCombinations.map((combination) => combination.id === combinationId ? { ...combination, ...patch } : combination)
  );
  return (
    <section className="load-case-editor" aria-label="Load cases">
      {shownCases.map((loadCase) => {
        const canDelete = loadCases.length > 1 && loadCase.loadIds.length === 0 && !referencedCaseIds.has(loadCase.id);
        return (
          <div className="load-case-row" key={loadCase.id}>
            <input aria-label={`Load case name ${loadCase.name}`} value={loadCase.name} onChange={(event) => updateCase(loadCase.id, { name: event.currentTarget.value || "Untitled case" })} />
            {/* An enabled empty case blocks the run; say so where it was made, not only on Run. */}
            <small className={loadCase.enabled && loadCase.loadIds.length === 0 ? "load-case-empty" : undefined} title={loadCase.enabled && loadCase.loadIds.length === 0 ? "Enabled cases need at least one load. Assign a load or turn the case off." : undefined}>{loadCase.loadIds.length} load{loadCase.loadIds.length === 1 ? "" : "s"}</small>
            <label className="toggle compact-toggle">
              <input type="checkbox" aria-label={`Enable load case ${loadCase.name}`} checked={loadCase.enabled} onChange={(event) => updateCase(loadCase.id, { enabled: event.currentTarget.checked })} />
              <span>Enabled</span>
            </label>
            <button type="button" className="remove-glyph" aria-label={`Delete load case ${loadCase.name}`} disabled={!canDelete} onClick={() => onChange(loadCases.filter((candidate) => candidate.id !== loadCase.id), loadCombinations)}><X size={15} /></button>
          </div>
        );
      })}
      <button className="outline-action wide" type="button" onClick={() => onChange([
        ...loadCases,
        { id: `case-${crypto.randomUUID()}`, name: `Case ${shownCases.length + 1}`, enabled: true, loadIds: [] }
      ], loadCombinations)}><Plus size={16} />Add load case</button>
      {studyType === "static_stress" && (
        <>
          <SectionTitle helpId="loadCombinations">Combinations</SectionTitle>
          {loadCombinations.map((combination) => (
            <div className="load-combination-row" key={combination.id}>
              <input aria-label={`Combination name ${combination.name}`} value={combination.name} onChange={(event) => updateCombination(combination.id, { name: event.currentTarget.value || "Untitled combination" })} />
              <label className="toggle compact-toggle">
                <input type="checkbox" aria-label={`Enable combination ${combination.name}`} checked={combination.enabled} onChange={(event) => updateCombination(combination.id, { enabled: event.currentTarget.checked })} />
                <span>Enabled</span>
              </label>
              {combination.factors.map((factor) => (
                <SettingNumberField
                  key={factor.caseId}
                  className="combination-factor"
                  label={loadCases.find((loadCase) => loadCase.id === factor.caseId)?.name ?? factor.caseId}
                  value={factor.factor}
                  limits={{}}
                  step={0.1}
                  onCommit={(value) => updateCombination(combination.id, {
                    factors: combination.factors.map((candidate) => candidate.caseId === factor.caseId ? { ...candidate, factor: value ?? candidate.factor } : candidate)
                  })}
                />
              ))}
              <button type="button" className="text-button danger-text load-combination-delete" onClick={() => onChange(loadCases, loadCombinations.filter((candidate) => candidate.id !== combination.id))}>Delete combination</button>
            </div>
          ))}
          <button className="outline-action wide" type="button" disabled={!loadCases.length} onClick={() => onChange(loadCases, [
            ...loadCombinations,
            {
              id: `combination-${crypto.randomUUID()}`,
              name: `Combination ${loadCombinations.length + 1}`,
              enabled: true,
              factors: loadCases.slice(0, 2).map((loadCase) => ({ caseId: loadCase.id, factor: 1 }))
            }
          ])}><Plus size={16} />Add combination</button>
        </>
      )}
    </section>
  );
}
