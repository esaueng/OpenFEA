import type { Study } from "@openfea/schema";
import { loadTableRules } from "./loadTable";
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

/** Only while two results are compared. */
export const COMPARISON_TAB: SheetTabWords = { id: "comparison", label: "Comparison", needsStudy: true, keywords: "difference" };

/** Not every analysis has load cases. */
export const sheetTabsFor = (study: Study | null, isComparing: boolean): SheetTabWords[] => [
  ...(isComparing ? [COMPARISON_TAB] : []),
  ...SHEET_TABS.filter(({ id, needsStudy }) => (id === "loads_and_cases" ? study !== null && loadTableRules(study).hasColumns : study !== null || !needsStudy))
];

/** The table that is open, where the study has it. */
export const openTable = ({ sheet: { tab }, comparison }: WorkspaceState, study: Study | null) => sheetTabsFor(study, comparison !== null).find(({ id }) => id === tab);
