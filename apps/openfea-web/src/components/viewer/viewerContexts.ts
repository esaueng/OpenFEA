import { createContext, useContext } from "react";
import type { ResolvedResultColorScale } from "../../resultColorScale";
import type { StressComponent, ThemeMode } from "../../workspaceViewTypes";
import { SCENE_COLORS } from "./sceneColors";

export const ResultColorScaleContext = createContext<ResolvedResultColorScale | null>(null);
export const StressComponentContext = createContext<StressComponent>("von_mises");
/* Scene labels are drawn into the canvas, so no DOM contrast check can see them — which is
   how a palette built entirely for the dark viewport survived: pale text on a near-white
   ground measured about 1.7:1 in light mode, and the report's boundary figure inherits it. */
export const SceneThemeContext = createContext<ThemeMode>("dark");

/** Whether the solid is drawn, or only there for picks on what stands for it. */
export const SolidShownContext = createContext(true);

export function useSceneColors() {
  return SCENE_COLORS[useContext(SceneThemeContext)];
}
