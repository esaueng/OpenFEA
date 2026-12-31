import { ChartLine, Columns2, Grid2x2Check, History, ScrollText, Table2, TrendingUp, Triangle, type LucideIcon } from "lucide-react";
import type { SheetTab } from "../../state/workspaceState";

/** The sign of each table, at its tab and in the menu that opens it. */
export const TABLE_ICONS: Record<SheetTab, LucideIcon> = {
  comparison: Columns2,
  analysis: ChartLine,
  load_steps: TrendingUp,
  loads_and_cases: Table2,
  mesh_check: Grid2x2Check,
  runs: History,
  element_shapes: Triangle,
  log: ScrollText
};
