import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

const fonts = readFileSync(resolve(__dirname, "fonts.css"), "utf8");
const tokens = readFileSync(resolve(__dirname, "tokens.css"), "utf8");
const faces = fonts.match(/@font-face\s*\{[^}]*\}/g) ?? [];

describe("app typeface", () => {
  test("loads the family --font-ui declares, in every weight the stylesheet uses", () => {
    expect(tokens).toMatch(/--font-ui: 'Archivo'/);
    // One variable file has them all.
    const face = faces.find((block) => block.includes("font-family: 'Archivo'"));
    expect(face).toContain("archivo-latin-wght-normal.woff2");
    const [lightest, boldest] = face!.match(/font-weight: (\d+) (\d+);/)!.slice(1).map(Number);
    const weights = [...tokens.matchAll(/--fw-\w+:\s*(\d+);/g)].map((match) => Number(match[1]));
    expect(weights.length).toBeGreaterThan(2);
    for (const weight of weights) {
      expect(weight).toBeGreaterThanOrEqual(lightest!);
      expect(weight).toBeLessThanOrEqual(boldest!);
    }
  });

  test("loads the family --font-mono declares, so values render alike on every platform", () => {
    expect(tokens).toMatch(/--font-mono: 'IBM Plex Mono'/);
    for (const weight of ["400", "500"]) {
      const face = faces.find((block) => block.includes("'IBM Plex Mono'") && block.includes(`font-weight: ${weight};`) && block.includes(`ibm-plex-mono-latin-${weight}-normal.woff2`));
      expect(face, `mono face for weight ${weight}`).toBeDefined();
    }
  });

  test("every face swaps instead of blocking text, and none is a TTF", () => {
    expect(faces.length).toBeGreaterThan(0);
    for (const face of faces) {
      expect(face).toContain("font-display: swap;");
      expect(face).toMatch(/format\("woff2"\)/);
    }
  });
});
