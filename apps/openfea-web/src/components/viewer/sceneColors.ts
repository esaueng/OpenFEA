import type { ThemeMode } from "../../workspaceViewTypes";

/** What the view draws with. WebGL cannot read the CSS tokens of the same meaning, so
    tokensContrast.test.ts keeps the two equal. */
export const SCENE_COLORS = {
  dark: { ground: "#15181d", text: "#eef0f3", muted: "#a9b1bc", load: "#8fa3ff", warning: "#ffbe73" },
  light: { ground: "#dfe4e8", text: "#12161d", muted: "#545d69", load: "#2f49d1", warning: "#8a4b00" }
} satisfies Record<ThemeMode, Record<string, string>>;

/** What a picture on white paper draws with. */
export const PAPER_COLORS = { ...SCENE_COLORS.light, ground: "#ffffff" };

/** Grey in both themes: on the part, colour is left to loads and to results. */
export const PART_COLOR = "#8f979f";
export const PART_EDGE_COLOR = "#c8cdd2";
