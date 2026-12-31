import { SCENE_COLORS } from "../components/viewer/sceneColors";

/** Black and grey on white. The other colors belong to the answer, the goals and the checks: a missed
    goal is `past`, and `error` is only for what makes a result untrustworthy. A PDF cannot read the
    CSS tokens of the same meaning, so tokensContrast.test.ts keeps the two equal. */
export const REPORT_THEME = {
  ink: SCENE_COLORS.light.text,
  muted: SCENE_COLORS.light.muted,
  line: "#c5ccd3",
  /** Under the answer. */
  card: "#e9ecef",
  success: "#1d6b3a",
  warning: SCENE_COLORS.light.warning,
  past: "#ad3a0a",
  error: "#b0261d"
} as const;

/** The two sides of the gauge: `past` and `success` at 38 % on the card, as in the app. */
export const REPORT_GAUGE_SIDES = { missed: "#d2a898", met: "#9bbbaa" } as const;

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
