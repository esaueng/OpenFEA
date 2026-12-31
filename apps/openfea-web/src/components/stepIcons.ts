import { Anchor, ArrowDownToLine, Box, ChartColumn, Grid3x3, Layers3, Link2, SlidersHorizontal, Target, type LucideIcon } from "lucide-react";
import type { StepId } from "../state/steps";

/** The sign of a section, in the setup and at the head of its form. */
export const STEP_ICONS: Record<StepId, LucideIcon> = {
  model: Box,
  material: Layers3,
  supports: Anchor,
  loads: ArrowDownToLine,
  connections: Link2,
  mesh: Grid3x3,
  run: SlidersHorizontal,
  goal: Target,
  results: ChartColumn
};
