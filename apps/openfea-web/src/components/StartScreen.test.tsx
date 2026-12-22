import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { SAMPLE_ANALYSIS_OPTIONS } from "./sampleAnalysisOptions";
import { StartSamplesSection, StartScreen } from "./StartScreen";
import type { SampleAnalysisType } from "../lib/api";
import { advanceOfflineReadiness, resetOfflineReadinessForTests } from "../lib/offlineStatus";

afterEach(() => {
  resetOfflineReadinessForTests();
});

describe("StartScreen", () => {
  test("links the Esau Engineering credit to the company website", () => {
    const html = renderToStaticMarkup(
      <StartScreen onLoadSample={vi.fn()} onCreateProject={vi.fn()} onOpenProject={vi.fn()} onOpenStored={vi.fn()} />
    );

    expect(html).toContain('href="https://esauengineering.com/"');
    expect(html).toContain("Built by Esau Engineering");
    expect(html).toContain('href="https://github.com/esaueng/OpenFEA"');
    // Same casing as the workspace status bar's GitHub link.
    expect(html).toContain(">GitHub</a>");
    // Ko-fi moved here from the workspace status bar (plan 035 increment 6), beside GitHub.
    expect(html).toContain('href="https://ko-fi.com/esau"');
    expect(html.indexOf('href="https://ko-fi.com/esau"')).toBeLessThan(html.indexOf('href="https://github.com/esaueng/OpenFEA"'));
    expect(html).toContain('class="start-footer-links"');
    expect(html).toContain("Runs locally in your browser");
    expect(html).not.toContain("v0.1.0-mvp");
    expect(html).not.toContain("local mode");
  });

  test("claims nothing about offline readiness before the service worker reports it", () => {
    const html = renderToStaticMarkup(
      <StartScreen onLoadSample={vi.fn()} onCreateProject={vi.fn()} onOpenProject={vi.fn()} onOpenStored={vi.fn()} />
    );

    expect(html).toContain("Runs locally");
    expect(html).not.toContain("Offline-ready");
    expect(html).not.toContain("Preparing offline assets");
  });

  test("shows the caching progress, then Offline-ready, as text in the footer", () => {
    advanceOfflineReadiness("preparing");
    const preparing = renderToStaticMarkup(
      <StartScreen onLoadSample={vi.fn()} onCreateProject={vi.fn()} onOpenProject={vi.fn()} onOpenStored={vi.fn()} />
    );
    expect(preparing).toContain("Preparing offline assets…");
    expect(preparing).not.toContain("Offline-ready");

    advanceOfflineReadiness("ready");
    const ready = renderToStaticMarkup(
      <StartScreen onLoadSample={vi.fn()} onCreateProject={vi.fn()} onOpenProject={vi.fn()} onOpenStored={vi.fn()} />
    );
    expect(ready).toContain("Offline-ready");
    expect(ready).not.toContain("Preparing offline assets");
    // A11y: the state is conveyed as text (role=status), never color-only.
    expect(ready).toContain('role="status"');
  });

  test("says nothing misleading when the service worker is unsupported or failed", () => {
    advanceOfflineReadiness("unsupported");
    const html = renderToStaticMarkup(
      <StartScreen onLoadSample={vi.fn()} onCreateProject={vi.fn()} onOpenProject={vi.fn()} onOpenStored={vi.fn()} />
    );
    expect(html).toContain("Runs locally");
    expect(html).not.toContain("Offline");
  });

  test("leads with the Guided header, three action cards and an inline sample gallery (plan 035, 5)", () => {
    const html = renderToStaticMarkup(
      <StartScreen onLoadSample={vi.fn()} onCreateProject={vi.fn()} onOpenProject={vi.fn()} onOpenStored={vi.fn()} />
    );

    expect(html).toContain("Check a part before you make it");
    expect(html).toContain("your files stay on this device");
    expect(html).toMatch(/<button class="start-action primary sample-action"[^>]*><span><strong>Try a sample<\/strong>/);
    expect(html).toContain("<strong>New study</strong>");
    expect(html).toContain("<strong>Open a project file</strong>");
    expect(html).toContain("<kbd>N</kbd>");
    expect(html).toContain("<kbd>O</kbd>");
    // The second "sample menu" page is gone: the gallery is on the first screen.
    expect(html).not.toContain("Open sample menu");
    expect(html).not.toContain("Load sample project");
    expect(html).toContain("Bracket Demo");
    expect(html).toContain("Beam Demo");
    expect(html).toContain("Cantilever Demo");
    expect(html).toContain("Static stress");
    expect(html).toContain("<small>Bracket · static stress</small>");
    expect(html).not.toContain("start-tagline");
  });
});

describe("StartSamplesSection", () => {
  test("lists every analysis with the question it answers, and one-click sample cards", () => {
    const html = renderToStaticMarkup(
      <StartSamplesSection analysisType="modal_analysis" onSelectAnalysisType={vi.fn()} onLoadSample={vi.fn()} />
    );

    expect(html).toContain(">Samples</h2>");
    expect(html).toContain('role="group" aria-label="Analysis type"');
    for (const option of SAMPLE_ANALYSIS_OPTIONS) expect(html).toContain(`<strong>${option.name}</strong><small>${option.question}</small>`);
    expect(html.match(/<button type="button" aria-pressed=/g)).toHaveLength(6);
    expect(html).toMatch(/aria-pressed="true"><strong>Modal</);
    expect(html).toContain('aria-label="Open Bracket Demo sample"');
    expect(html).toContain('aria-label="Open Cantilever Demo sample"');
    // Cards open, they do not select, so they carry no pressed state.
    expect(html).not.toMatch(/sample-option-card[^>]*aria-pressed/);
    expect(html).toContain("6 natural modes");
  });

  test("offers only the parts that teach something about the chosen analysis", () => {
    const cards = (analysisType: SampleAnalysisType) => [...renderToStaticMarkup(
      <StartSamplesSection analysisType={analysisType} onSelectAnalysisType={vi.fn()} onLoadSample={vi.fn()} />
    ).matchAll(/aria-label="Open (\w+) Demo sample"/g)].map((match) => match[1]);

    expect(cards("static_stress")).toEqual(["Bracket", "Beam", "Cantilever"]);
    expect(cards("linear_buckling")).toEqual(["Column"]);
    expect(cards("modal_analysis")).toEqual(["Bracket", "Cantilever"]);
    expect(cards("harmonic_response")).toEqual(["Cantilever", "Bracket"]);
    expect(cards("dynamic_structural")).toEqual(["Column", "Cantilever"]);
    expect(cards("steady_state_thermal")).toEqual(["Bracket", "Cantilever"]);
  });

  test("does not fire single-key shortcuts from a focused descendant", () => {
    // The workspace guards its single keys on an editable target, a user preference and
    // any open dialog, with a comment citing WCAG 2.1.4. The start screen fired n and o
    // from anywhere inside <main>, with nothing on screen announcing them.
    const source = readFileSync(resolve(__dirname, "StartScreen.tsx"), "utf8");
    expect(source).toContain("if (event.target !== event.currentTarget) return;");
    const guardIndex = source.indexOf("if (event.target !== event.currentTarget) return;");
    expect(guardIndex).toBeGreaterThan(-1);
    expect(guardIndex).toBeLessThan(source.indexOf('event.key.toLowerCase() === "n"'));
    expect(guardIndex).toBeLessThan(source.indexOf('event.key.toLowerCase() === "o"'));
  });
});

describe("start screen busy and continue states (2026-09 review D23)", () => {
  test("reads as busy while the workspace chunk loads", () => {
    const html = renderToStaticMarkup(<StartScreen busy onLoadSample={vi.fn()} onCreateProject={vi.fn()} onOpenProject={vi.fn()} onOpenStored={vi.fn()} />);
    expect(html).toContain("Opening the workspace…");
    expect(html).toContain('aria-busy="true"');
    expect(html).toMatch(/<button class="start-action secondary" type="button" disabled=""[^>]*><span><strong>New study<\/strong>/);
    expect(html).toMatch(/aria-label="Open Bracket Demo sample"/);
    expect(html).toMatch(/<button class="sample-option-card[^"]*" type="button" disabled=""/);
  });

  test("offers to continue the project still held after Back to start", () => {
    const html = renderToStaticMarkup(<StartScreen continueProject={{ name: "Bracket Demo", onContinue: vi.fn() }} onLoadSample={vi.fn()} onCreateProject={vi.fn()} onOpenProject={vi.fn()} onOpenStored={vi.fn()} />);
    expect(html).toContain("Continue Bracket Demo");
    expect(html).toContain("This project is still open");
    // Continue takes the one primary fill; Try a sample steps down.
    expect(html).toMatch(/<button class="start-action secondary sample-action"[^>]*><span><strong>Try a sample/);
    expect(renderToStaticMarkup(<StartScreen onLoadSample={vi.fn()} onCreateProject={vi.fn()} onOpenProject={vi.fn()} onOpenStored={vi.fn()} />)).not.toContain("Continue ");
  });
});
