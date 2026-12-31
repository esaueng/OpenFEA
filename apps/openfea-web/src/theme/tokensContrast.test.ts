import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { SCENE_COLORS, STAGE_COLORS } from "../components/viewer/sceneColors";
import { REPORT_GAUGE_SIDES, REPORT_THEME } from "../report/reportTheme";

/* WCAG contrast for the colour tokens, computed from tokens.css itself so a token edit
   that drops a pair below its floor fails here rather than in an audit. */

const tokens = readFileSync(resolve(__dirname, "tokens.css"), "utf8").replace(/\r\n/g, "\n");
const stylesDir = resolve(__dirname, "../styles");
const sheets = [tokens, ...readdirSync(stylesDir).filter((name) => name.endsWith(".css")).map((name) => readFileSync(resolve(stylesDir, name), "utf8").replace(/\r\n/g, "\n"))];

/** Every rule of every sheet, without comments and without the at-rule around it. */
const rules = sheets.flatMap((sheet) => [...sheet.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)])
  .map((match) => ({ selector: (match[1] ?? "").trim().replace(/\s+/g, " "), body: match[2] ?? "" }));

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function block(selector: string): string {
  const body = tokens.match(new RegExp(`^${escapeRegExp(selector)}\\s*\\{(?<body>[\\s\\S]*?)\\n\\}`, "m"))?.groups?.body;
  if (!body) throw new Error(`Missing ${selector} block`);
  return body;
}

const darkBlock = block(":root");
const lightBlock = block(".theme-light");

type Theme = "dark" | "light";

function token(theme: Theme, name: string): string {
  // The light theme only overrides what it changes; everything else is inherited from :root.
  const sources = theme === "light" ? [lightBlock, darkBlock] : [darkBlock];
  for (const source of sources) {
    const value = source.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`))?.[1];
    if (value) return value;
  }
  throw new Error(`Missing ${theme} token ${name}`);
}

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16)) as [number, number, number];
}

function luminance(hex: string): number {
  const [red, green, blue] = channels(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** As color-mix() in sRGB makes it. */
function mixed(color: string, share: number, other: string): string {
  return `#${[1, 3, 5].map((at) => {
    const [first, second] = [color, other].map((hex) => Number.parseInt(hex.slice(at, at + 2), 16));
    return Math.round(first! * share + second! * (1 - share)).toString(16).padStart(2, "0");
  }).join("")}`;
}

export function contrastRatio(foreground: string, background: string): number {
  const light = Math.max(luminance(foreground), luminance(background));
  const dark = Math.min(luminance(foreground), luminance(background));
  return (light + 0.05) / (dark + 0.05);
}

const THEMES: Theme[] = ["dark", "light"];
const GROUNDS = ["--color-bg", "--color-surface", "--color-surface-2", "--color-surface-hover", "--color-selected", "--color-field"];
const STATUSES = ["--color-past", "--color-warning", "--color-error", "--color-success"];

describe("design token contrast", () => {
  test("form-control borders reach 3:1 against every ground (WCAG 1.4.11)", () => {
    for (const theme of THEMES) {
      for (const ground of GROUNDS) {
        expect(contrastRatio(token(theme, "--color-border-input"), token(theme, ground)), `${theme} input border on ${ground}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  test("keeps decorative dividers on their own, quieter token", () => {
    // --color-border draws ~94 card edges and dividers; darkening it to 3:1 would have
    // turned every one of them into a hard rule. Only form controls take the input token.
    for (const theme of THEMES) {
      expect(token(theme, "--color-border-input")).not.toBe(token(theme, "--color-border"));
      expect(contrastRatio(token(theme, "--color-border"), token(theme, "--color-surface"))).toBeLessThan(3);
    }
    expect(tokens).toMatch(/input, select, textarea \{[^}]*border:\s*var\(--border-input\);/);
    expect(tokens).toMatch(/--border-input:\s*1px solid var\(--color-border-input\);/);
  });

  test("text, links, loads and statuses reach 4.5:1 on every ground", () => {
    const inks = ["--color-text", "--color-text-muted", "--color-text-subtle", "--color-link", "--color-load", ...STATUSES];
    for (const theme of THEMES) {
      for (const name of inks) {
        for (const ground of [...GROUNDS, "--color-viewport-bg"]) {
          expect(contrastRatio(token(theme, name), token(theme, ground)), `${theme} ${name} on ${ground}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  test("the names on the view cube and the letters of its axes stay legible", () => {
    for (const theme of THEMES) {
      for (const side of ["--color-cube", "--color-cube-turned", "--color-cube-hover"]) {
        expect(contrastRatio(token(theme, "--color-text"), token(theme, side)), `${theme} name on ${side}`).toBeGreaterThanOrEqual(4.5);
      }
      for (const axis of ["x", "y", "z"]) {
        expect(contrastRatio(token(theme, `--color-axis-${axis}`), token(theme, "--color-viewport-bg")), `${theme} ${axis}`).toBeGreaterThanOrEqual(4.5);
        // On the buttons of a direction, chosen or not.
        for (const ground of ["--color-segment", "--color-surface-2"]) {
          expect(contrastRatio(mixed(token(theme, `--color-axis-${axis}`), 0.5, token(theme, "--color-text")), token(theme, ground)), `${theme} ${axis} on ${ground}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  test("each status and the text beside it stay legible on its tint", () => {
    for (const theme of THEMES) {
      // A missed goal is told by its word and its colour, on no ground of its own.
      for (const name of STATUSES.filter((status) => status !== "--color-past")) {
        for (const ink of [name, "--color-text", "--color-text-muted"]) {
          expect(contrastRatio(token(theme, ink), token(theme, `${name}-tint`)), `${theme} ${ink} on ${name}-tint`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  test("subtle text stays a step quieter than muted text", () => {
    for (const theme of THEMES) {
      const surface = token(theme, "--color-surface");
      expect(contrastRatio(token(theme, "--color-text-subtle"), surface)).toBeLessThan(contrastRatio(token(theme, "--color-text-muted"), surface));
    }
  });

  test("every rule that sets both its text and its ground keeps them 4.5:1 apart", () => {
    const pairs = rules.flatMap(({ selector, body }) => {
      const ink = body.match(/(?:^|[\s;])color:\s*var\((--color-[\w-]+)\)/)?.[1];
      const ground = body.match(/(?:^|[\s;])background(?:-color)?:\s*var\((--color-[\w-]+)\)/)?.[1];
      return ink && ground ? [{ selector, ink, ground }] : [];
    });
    // The main button, a chosen segment, a destructive button and the plain surfaces are among them.
    expect(pairs.length).toBeGreaterThan(40);
    expect(pairs).toContainEqual({ selector: ".primary", ink: "--color-on-action", ground: "--color-action" });
    expect(pairs).toContainEqual({ selector: ".segmented button.active", ink: "--color-text", ground: "--color-segment" });
    for (const theme of THEMES) {
      for (const { selector, ink, ground } of pairs) {
        expect(contrastRatio(token(theme, ink), token(theme, ground)), `${theme} ${selector}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test("main and destructive buttons keep their label legible, pointed at or not", () => {
    // Both take their label from .primary and change only the fill.
    const fills = new Map(rules.map(({ selector, body }) => [selector, body.match(/background:\s*var\((--color-[\w-]+)\)/)?.[1]]));
    expect(fills.get(".primary.danger")).toBe("--color-danger");
    for (const selector of [".primary:hover", ".primary.danger"]) {
      for (const theme of THEMES) {
        expect(contrastRatio(token(theme, "--color-on-action"), token(theme, fills.get(selector)!)), `${theme} ${selector}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test("the view draws with the same colours as the frame", () => {
    for (const theme of THEMES) {
      expect(SCENE_COLORS[theme]).toEqual({
        ground: token(theme, "--color-viewport-bg"),
        text: token(theme, "--color-text"),
        muted: token(theme, "--color-text-muted"),
        load: token(theme, "--color-load"),
        warning: token(theme, "--color-warning")
      });
      expect(STAGE_COLORS[theme].inner).toBe(token(theme, "--color-stage-lit"));
    }
  });

  test("the report prints with the same colours as the frame", () => {
    expect(REPORT_THEME).toEqual({
      ink: token("light", "--color-text"),
      muted: token("light", "--color-text-muted"),
      line: token("light", "--color-border-strong"),
      card: token("light", "--color-surface-2"),
      success: token("light", "--color-success"),
      warning: token("light", "--color-warning"),
      past: token("light", "--color-past"),
      error: token("light", "--color-error")
    });
    // The bar of the answer is mixed by the browser in the app, and before it is printed here.
    const onCard = (name: string) => mixed(token("light", name), 0.38, token("light", "--color-surface-2"));
    expect(REPORT_GAUGE_SIDES).toEqual({ missed: onCard("--color-past"), met: onCard("--color-success") });
  });

  test("the fill of a chosen load case or view reaches 3:1 on the bar (WCAG 1.4.11)", () => {
    for (const theme of THEMES) {
      expect(contrastRatio(token(theme, "--color-action"), token(theme, "--color-surface")), theme).toBeGreaterThanOrEqual(3);
    }
  });

  test("the ring of what is chosen reaches 3:1 on every ground (WCAG 1.4.11)", () => {
    for (const theme of THEMES) {
      for (const ground of GROUNDS) {
        expect(contrastRatio(token(theme, "--color-chosen"), token(theme, ground)), `${theme} ring on ${ground}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  test("cobalt means what can be acted on, and comes only from the tokens for that", () => {
    const COBALT = ["--color-action", "--color-action-hover", "--color-selected", "--color-chosen", "--color-link", "--color-load"];
    // A blue leads both other channels; the greys lead by a few steps.
    const isBlue = ([red, green, blue]: number[]) => blue! - green! > 24 && blue! - red! > 24 && green! >= red!;
    const blueTokens = [...new Set([darkBlock, lightBlock].flatMap((body) => [...body.matchAll(/(--color-[\w-]+):\s*(#[0-9a-fA-F]{6});/g)])
      .filter((match) => isBlue(channels(match[2]!)))
      .map((match) => match[1]!))];
    expect(blueTokens).toContain("--color-action");
    // Z is blue in every CAD program.
    expect(blueTokens.filter((name) => !COBALT.includes(name))).toEqual(["--color-axis-z"]);

    const written = sheets.slice(1).flatMap((sheet) => [...sheet.matchAll(/#([0-9a-fA-F]{6})\b|#([0-9a-fA-F]{3})\b|rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/g)]).filter((match) => {
      const hex = match[1] ?? (match[2] ? [...match[2]].map((digit) => digit + digit).join("") : undefined);
      return isBlue(hex ? channels(`#${hex}`) : [Number(match[3]), Number(match[4]), Number(match[5])]);
    });
    expect(written.map(([text]) => text)).toEqual([]);
    // Sliders and checkboxes are drawn by the browser, in its own blue unless told otherwise.
    expect(rules.find(({ selector }) => selector === "input, select, textarea")?.body).toMatch(/accent-color:\s*var\(--color-chosen\);/);
  });

  test("draws the focus as a solid 2px ring in the text colour on every control", () => {
    const ring = rules.find(({ selector }) => selector.startsWith("button:focus-visible"));
    for (const control of ["a", "summary", "input", "select", "textarea", "[tabindex]"]) {
      expect(ring?.selector.split(", ")).toContain(`${control}:focus-visible`);
    }
    expect(ring?.body).toMatch(/outline:\s*2px solid var\(--color-text\);/);
    // `input:focus { outline: none }` used to override it and leave only a faint halo.
    expect(rules.find(({ selector }) => selector === "input:focus, select:focus, textarea:focus")?.body).not.toMatch(/outline/);
    for (const theme of THEMES) {
      for (const ground of GROUNDS) {
        expect(contrastRatio(token(theme, "--color-text"), token(theme, ground)), `${theme} focus ring on ${ground}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
