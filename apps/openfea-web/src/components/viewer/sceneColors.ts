import type { ThemeMode } from "../../workspaceViewTypes";

/** What the view draws with. WebGL cannot read the CSS tokens of the same meaning, so
    tokensContrast.test.ts keeps the two equal. */
export const SCENE_COLORS = {
  dark: { ground: "#15181d", text: "#eef0f3", muted: "#a9b1bc", load: "#8fa3ff", warning: "#ffbe73" },
  light: { ground: "#dfe4e8", text: "#12161d", muted: "#545d69", load: "#2f49d1", warning: "#8a4b00" }
} satisfies Record<ThemeMode, Record<string, string>>;

/** What a picture on white paper draws with. */
export const PAPER_COLORS = { ...SCENE_COLORS.light, ground: "#ffffff" };

/** The stage of a wide window: the ground, lighter behind the part, and the floor under it. The text over it keeps its contrast to the ground of the theme, which lies between the two. */
export const STAGE_COLORS = {
  dark: { inner: "#262d37", outer: "#101318", line: "#8fa3c4", lineOpacity: 0.3, shadow: "#05070a", shadowOpacity: 0.62 },
  light: { inner: "#f6f8fa", outer: "#d3dae1", line: "#5a6d86", lineOpacity: 0.3, shadow: "#27364a", shadowOpacity: 0.34 }
} satisfies Record<ThemeMode, { inner: string; outer: string; line: string; lineOpacity: number; shadow: string; shadowOpacity: number }>;

/** Bare metal in both themes: on the part, colour is left to loads and to results. */
export const PART_COLOR = "#a3b1c2";
export const PART_EDGE_COLOR = "#e4eaf0";
