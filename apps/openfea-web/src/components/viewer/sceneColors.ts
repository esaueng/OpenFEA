import type { ThemeMode } from "../../workspaceViewTypes";

/** What the view draws with. WebGL cannot read the CSS tokens of the same meaning, so
    tokensContrast.test.ts keeps the two equal. */
export const SCENE_COLORS = {
  dark: { ground: "#0f1113", text: "#eef0f2", muted: "#bac0c6", load: "#bda6ff", warning: "#ffa257" },
  light: { ground: "#ffffff", text: "#14171a", muted: "#434a51", load: "#5a35c7", warning: "#9a4600" }
} satisfies Record<ThemeMode, Record<string, string>>;

/** Grey in both themes: on the part, colour is left to loads and to results. */
export const PART_COLOR = "#8f979f";
export const PART_EDGE_COLOR = "#c8cdd2";
