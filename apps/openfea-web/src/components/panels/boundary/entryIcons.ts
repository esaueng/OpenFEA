import { Anchor, ArrowDownToLine, ArrowRightFromLine, ChevronsDown, CircleDashed, Flame, FlipHorizontal2, Heater, MoveDownRight, MoveHorizontal, Nut, Orbit, Shell, Thermometer, Weight, Wind, type LucideIcon } from "lucide-react";
import type { EntryType } from "../../../state/entryCommands";

/** What each kind of support and load looks like, for the buttons that add one. */
export const ENTRY_ICONS: Record<EntryType, LucideIcon> = {
  fixed: Anchor,
  prescribed_displacement: MoveHorizontal,
  symmetry: FlipHorizontal2,
  elastic_support: Shell,
  prescribed_temperature: Thermometer,
  convection: Wind,
  force: ArrowDownToLine,
  pressure: ChevronsDown,
  bearing_load: CircleDashed,
  surface_traction: ArrowRightFromLine,
  volume_force: Orbit,
  remote_force: MoveDownRight,
  gravity: Weight,
  bolt_preload: Nut,
  temperature: Thermometer,
  heat_flux: Heater,
  heat_generation: Flame
};
