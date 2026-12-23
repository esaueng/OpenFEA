import type { SheetTab } from "./workspaceState";

/** The tables of the sheet, in the order of the row. All but the log are about the open study. */
export const SHEET_TABS: ReadonlyArray<{ id: SheetTab; label: string; needsStudy: boolean; keywords: string }> = [
  { id: "mesh_check", label: "Mesh check", needsStudy: true, keywords: "convergence finer meshes accuracy corner singularity judge stress from distance" },
  { id: "runs", label: "Runs", needsStudy: true, keywords: "history earlier results compare what changed" },
  { id: "element_shapes", label: "Element shapes", needsStudy: true, keywords: "mesh quality worst elements jacobian aspect ratio" },
  { id: "log", label: "Log", needsStudy: false, keywords: "messages output errors" }
];

export const sheetTabsFor = (hasStudy: boolean) => SHEET_TABS.filter(({ needsStudy }) => hasStudy || !needsStudy);
