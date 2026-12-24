import type { Study } from "@openfea/schema";
import { openingContacts, yields } from "@openfea/study-core";
import { loadTableRules } from "./loadTable";
import type { WorkspaceSelectors } from "./derived";
import type { SheetTab, WorkspaceState } from "./workspaceState";

interface SheetTabWords { id: SheetTab; label: string; needsStudy: boolean; keywords: string }

/** The tables of the sheet, in the order of the row. All but the log are about the open study. */
const SHEET_TABS: readonly SheetTabWords[] = [
  { id: "loads_and_cases", label: "Loads and cases", needsStudy: true, keywords: "load case combination factor envelope table" },
  { id: "mesh_check", label: "Mesh check", needsStudy: true, keywords: "convergence finer meshes accuracy corner singularity judge stress from distance" },
  { id: "runs", label: "Runs", needsStudy: true, keywords: "history earlier results compare what changed" },
  { id: "element_shapes", label: "Element shapes", needsStudy: true, keywords: "mesh quality worst elements jacobian aspect ratio" },
  { id: "log", label: "Log", needsStudy: false, keywords: "messages output errors" }
];

/** Each is one object, so that asking for the open one gives the same again. */
type AnalysisTabWords = SheetTabWords & { id: Extract<SheetTab, "analysis" | "load_steps">; needsStudy: true };

const ANALYSIS_TABS: Partial<Record<Study["type"], AnalysisTabWords>> = {
  linear_buckling: { id: "analysis", label: "Buckling shapes", needsStudy: true, keywords: "buckling load factor yield mode" },
  modal_analysis: { id: "analysis", label: "Natural frequencies", needsStudy: true, keywords: "vibration shape mode effective mass participation band resonance" },
  harmonic_response: { id: "analysis", label: "Frequencies", needsStudy: true, keywords: "frequency response curve amplitude peak resonance" },
  dynamic_structural: { id: "analysis", label: "Over time", needsStudy: true, keywords: "moments history curve time pinned points probes" }
};
const CONTACTS_TAB: AnalysisTabWords = { id: "analysis", label: "Contacts", needsStudy: true, keywords: "contact pressure gap sliding friction touching" };
const LOAD_STEPS_TAB: AnalysisTabWords = { id: "load_steps", label: "Load steps", needsStudy: true, keywords: "yielding plastic permanent strain load displacement curve nonlinear" };

/** The tables that an analysis has of its own, which stand first. Only a static study with contacts that also yields has two. */
export function analysisTabsOf(study: Study): AnalysisTabWords[] {
  const own = ANALYSIS_TABS[study.type];
  if (own) return [own];
  return study.type === "static_stress" ? [...(openingContacts(study).length ? [CONTACTS_TAB] : []), ...(yields(study) ? [LOAD_STEPS_TAB] : [])] : [];
}

/** Only while two results are compared. */
export const COMPARISON_TAB: SheetTabWords = { id: "comparison", label: "Comparison", needsStudy: true, keywords: "difference" };

/** Not every analysis has a table of its own, or load cases. */
export const sheetTabsFor = (study: Study | null, isComparing: boolean): SheetTabWords[] => [
  ...(isComparing ? [COMPARISON_TAB] : []),
  ...(study ? analysisTabsOf(study) : []),
  ...SHEET_TABS.filter(({ id, needsStudy }) => (id === "loads_and_cases" ? study !== null && loadTableRules(study).hasColumns : study !== null || !needsStudy))
];

/** The table that is open, where the study has it. That of an analysis goes over to the next study that has one. One that opened by itself waits for the first result there. */
export function openTable(state: WorkspaceState, study: Study | null, select: Pick<WorkspaceSelectors, "resultData">): SheetTabWords | undefined {
  const { sheet: { tab, isChosen }, comparison } = state;
  if (tab !== "analysis" && tab !== "load_steps") return sheetTabsFor(study, comparison !== null).find(({ id }) => id === tab);
  if (!study || (!isChosen && !select.resultData(state))) return undefined;
  const own = analysisTabsOf(study);
  return own.find(({ id }) => id === tab) ?? own[0];
}
