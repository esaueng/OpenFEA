import { renderToStaticMarkup } from "react-dom/server";
import type { Study } from "@openfea/schema";
import { describe, expect, test, vi } from "vitest";
import { askRun, setupOf, summaryOf, type AskedRun } from "../../../state/analysisAnswers.testSupport";
import { trustOf } from "../../../state/trust";
import { RightPanel, type RightPanelProps } from "../../RightPanel";

const yielding = (study: Study) => ({ ...study, solverSettings: { ...study.solverSettings, yielding: true } }) as Study;

/** The Results panel over a real run of the analysis, as text. */
function panelOf(asked: AskedRun, patch: Partial<RightPanelProps> = {}) {
  const { project, study, displayModel } = setupOf(asked);
  const answer = askRun(asked);
  const props = { activeStep: "results", project, study, displayModel, answer, resultSummary: summaryOf(asked.run, asked.change), resultFields: [], onAnswerAction: vi.fn(), onStepSelect: vi.fn(), ...patch } as unknown as RightPanelProps;
  const html = renderToStaticMarkup(<RightPanel {...props} />);
  return { answer, study, displayModel, project, text: html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " "), html };
}

const RUNS: Array<[string, AskedRun]> = [
  ["buckling", { run: "buckling5", other: "buckling" }],
  ["vibration", { run: "modal5", other: "modal", goal: { minFrequencyHz: 50 } }],
  ["frequency response", { run: "harmonicFine", other: "harmonic", goal: { maxDisplacementMm: 1 } }],
  ["load over time", { run: "dynamic5", other: "dynamic" }],
  ["yielding", { run: "yieldFine", other: "yieldMedium", study: yielding }],
  ["heat", { run: "heatFine", other: "heatMedium", goal: { maxTemperatureC: 100 } }]
];

describe("the Results panel of the other analyses", () => {
  test.each(RUNS)("%s: goals, checks, figures and details follow each other, from one answer", (_name, asked) => {
    const { answer, study, displayModel, project, text } = panelOf(asked);
    const places = [/ Goal /, /Can it be trusted\?/, / Figures | Modes | Buckling modes | Results for /, /Run details/].map((part) => text.search(part));
    expect(places.every((place) => place > 0)).toBe(true);
    expect([...places].sort((left, right) => left - right)).toEqual(places);
    for (const { asked: limit, found } of answer.goals) expect(text).toContain(found.replace(/\s+/g, " ") || limit);
    // Every check of the answer stands in the list, once.
    const trust = trustOf({ answer, study, displayModel, unitSystem: project.unitSystem, summary: summaryOf(asked.run) });
    expect(trust.lines.map(({ id }) => id)).toEqual(answer.checks.map(({ id }) => id));
    expect(text).toContain(trust.headline);
    for (const { detail } of trust.lines) expect(text.split(detail.replace(/\s+/g, " ")).length - 1).toBeGreaterThan(0);
  });

  test.each(RUNS)("%s: has none of the old verdicts", (_name, asked) => {
    expect(panelOf(asked).text).not.toMatch(/Likely to fail|Unlikely to yield|Low margin|Buckling margin|carry less than 90%|Mesh convergence/);
  });

  test("with nothing asked it says so, and offers to ask", () => {
    const { text } = panelOf({ run: "modal5", other: "modal" });
    expect(text).toContain("Nothing is asked of the part, so there is no yes or no.");
    expect(text).toContain("Set a goal");
  });

  test("a part that gives way has no figure in the panel", () => {
    const { answer, text } = panelOf({ run: "yield20000", goal: { maxDisplacementMm: 2 }, study: yielding });
    expect(answer.word).toBe("No");
    expect(text).toContain("Run details");
    expect(text).not.toMatch(/ Figures |Max displacement|3,510|15,072/);
  });

  test("a part that fails before its goal says why in whole sentences, and the goal is missed", () => {
    const { answer, text } = panelOf({ run: "buckling5", goal: { minLoadFactor: 2 }, change: (summary) => { summary.reference.yieldLoadFactor = 0.6; } });
    expect(text).toMatch(/Yields Missed/);
    expect(text).toContain(`${answer.sentence} ${answer.line}`);
    expect(text).not.toContain("Undecided");
  });

  test("a part that yields has no factor against yield among its figures", () => {
    const { text } = panelOf({ run: "yieldFine", goal: { maxDisplacementMm: 2 }, study: yielding });
    expect(text).toContain("Largest permanent strain");
    expect(text).not.toContain("Safety factor");
  });

  test("heat that the air takes has a row", () => {
    const { text } = panelOf({ run: "heatAir10", goal: { maxTemperatureC: 100 } });
    expect(text).toMatch(/Heat out to the air [\d.]+ W/);
  });

  test("outdated figures are held against no goal", () => {
    const { text } = panelOf({ run: "buckling5", other: "buckling", result: { outdatedBy: "Load updated." } }, { resultsOutdated: true, resultsNote: "These are the figures of the run before the change." });
    expect(text).toContain("These are the figures of the run before the change.");
    expect(text).not.toMatch(/ Found .*Met or missed/);
  });
});
