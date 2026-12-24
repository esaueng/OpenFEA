import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { KofiLink } from "./KofiLink";

const kofiSource = readFileSync(resolve(__dirname, "KofiLink.tsx"), "utf8");

// Strip tags until nothing changes: one pass can leave a partial tag such as "<script"
// behind (CodeQL js/incomplete-multi-character-sanitization).
function textContent(html: string) {
  let text = html;
  let previous: string;
  do {
    previous = text;
    text = text.replace(/<[^>]*>/g, "");
  } while (text !== previous);
  return text;
}

describe("KofiLink", () => {
  test("renders decorative coffee animation elements and wave text without changing link copy", () => {
    const html = renderToStaticMarkup(<KofiLink />);

    expect(html).toContain('href="https://ko-fi.com/esau"');
    expect(html).toContain('class="donate-link"');
    expect(html).toContain('class="coffee-mark"');
    expect(html).toContain('class="coffee-steam coffee-steam-one"');
    expect(html).toContain('class="coffee-steam coffee-steam-two"');
    expect(html).toContain('class="coffee-sparkle"');
    expect(html).toContain('class="coffee-label"');
    expect(html).toContain('class="coffee-letter"');
    expect(html).toContain("--coffee-letter-index:0");
    expect(html).toContain("--coffee-letter-index:14");
    expect(textContent(html)).toContain("Buy me a coffee");
    // Not letter by letter.
    expect(html).toContain('aria-label="Buy me a coffee"');
    expect(html).toContain('class="coffee-label" aria-hidden="true"');
  });

  test("moves only while someone points at it", () => {
    const css = readFileSync(resolve(__dirname, "../styles/app.css"), "utf8");
    const moving = [...css.matchAll(/^([^{}@]*(?:donate|coffee)[^{}]*)\{[^}]*\banimation(?:-delay)?:/gm)].map((match) => match[1]!.trim());
    expect(moving).toHaveLength(5);
    for (const selector of moving) expect(selector).toMatch(/^\.donate-link:hover /);
    expect(kofiSource).not.toMatch(/setTimeout|setInterval|useEffect/);
  });
});
