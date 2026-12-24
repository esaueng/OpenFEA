import type { Study } from "@openfea/schema";
import { openingContacts, yields } from "@openfea/study-core";
import { loadTableRules } from "./loadTable";
import type { SheetTab } from "./workspaceState";

interface SheetTabWords { id: SheetTab; label: string; needsStudy: boolean; keywords: string }

/** The tables of the sheet, in the order of the row. All but the log are about the open study. */
const SHEET_TABS: readonly SheetTabWords[] = [
  { id: "loads_and_cases", label: "Loads and cases", needsStudy: true, keywords: "load case combination factor envelope table" },
  { id: "mesh_check", label: "Mesh check", needsStudy: true, keywords: "convergence finer meshes accuracy corner singularity judge stress from distance" },
  { id: "runs", label: "Runs", needsStudy: true, keywords: "history earlier results compare what changed" },
  { id: "element_shapes", label: "Element shapes", needsStudy: true, keywords: "mesh quality worst elements jacobian aspect ratio" },
  { id: "log", label: "Log", needsStudy: false, keywords: "messages output errors" }
];

interface AnalysisTabWords { id: Extract<SheetTab, "analysis" | "load_steps">; label: string; keywords: string }

const ANALYSIS_TABS: Partial<Record<Study["type"], AnalysisTabWords>> = {
  linear_buckling: { id: "analysis", label: "Buckling shapes", keywords: "buckling load factor yield mode" },
  modal_analysis: { id: "analysis", label: "Natural frequencies", keywords: "vibration shape mode effective mass participation band resonance" },
  harmonic_response: { id: "analysis", label: "Frequencies", keywords: "frequency response curve amplitude peak resonance" },
  dynamic_structural: { id: "analysis", label: "Over time", keywords: "moments history curve time pinned points probes" }
};
const CONTACTS_TAB: AnalysisTabWords = { id: "analysis", label: "Contacts", keywords: "contact pressure gap sliding friction touching" };
const LOAD_STEPS_TAB: AnalysisTabWords = { id: "load_steps", label: "Load steps", keywords: "yielding plastic permanent strain load displacement curve nonlinear" };

/** The tables that an analysis has of its own, which stand first. Only a static study with contacts that also yields has two. */
export function analysisTabsOf(study: Study): AnalysisTabWords[] {
  const own = ANALYSIS_TABS[study.type];
  if (own) return [own];
  return study.type === "static_stress" ? [...(openingContacts(study).length ? [CONTACTS_TAB] : []), ...(yields(study) ? [LOAD_STEPS_TAB] : [])] : [];
}

/** Only while two results are compared. */
const COMPARISON_TAB: SheetTabWords = { id: "comparison", label: "Comparison", needsStudy: true, keywords: "difference" };

/** Not every analysis has a table of its own, or load cases. */
export function sheetTabsFor(study: Study | null, isComparing: boolean): SheetTabWords[] {
  const own = study ? analysisTabsOf(study) : [];
  return [
    ...(isComparing ? [COMPARISON_TAB] : []),
    ...own.map((words) => ({ ...words, needsStudy: true })),
    ...SHEET_TABS.filter(({ id, needsStudy }) => (id === "loads_and_cases" ? study !== null && loadTableRules(study).hasColumns : study !== null || !needsStudy))
  ];
}
