import { SCENE_COLORS } from "../components/viewer/sceneColors";

/** Black and grey on white. The three colors belong to the answer, the goals and the checks. A PDF
    cannot read the CSS tokens of the same meaning, so tokensContrast.test.ts keeps the two equal. */
export const REPORT_THEME = {
  ink: SCENE_COLORS.light.text,
  muted: SCENE_COLORS.light.muted,
  line: "#c5ccd3",
  success: "#1d6b3a",
  warning: SCENE_COLORS.light.warning,
  error: "#b0261d"
} as const;

/** In millimetres. */
export const REPORT_LAYOUT = {
  margin: 18,
  footerHeight: 17
} as const;

/** In points. */
export const REPORT_TYPE = {
  title: 16,
  heading: 11,
  body: 9,
  caption: 8
} as const;
