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
    // Every check of the answer stands in the list, once, and last where the numbers come from.
    const trust = trustOf({ answer, study, displayModel, unitSystem: project.unitSystem, summary: summaryOf(asked.run) });
    expect(trust.lines.map(({ id }) => id)).toEqual([...answer.checks.map(({ id }) => id), "source"]);
    expect(text).toContain(trust.headline);
    for (const { detail } of trust.lines) expect(text.split(detail.replace(/\s+/g, " ")).length - 1).toBeGreaterThan(0);
  });

  test.each(RUNS)("%s: has none of the old verdicts", (_name, asked) => {
    expect(panelOf(asked).text).not.toMatch(/Likely to fail|Unlikely to yield|Low margin|Buckling margin|carry less than 90%|Mesh convergence/);
  });

  test.each([
    [{ kind: "local_estimate", solver: "opencae-local-heuristic" }, "Estimate, not FEA"],
    [{ kind: "local_estimate", solver: "opencae-core-preview-sdof", meshSource: "structured_block_proxy", resultSource: "computed_preview" }, "Preview (coarse proxy)"],
    [{ kind: "analytical_benchmark", solver: "analytical" }, "Analytical benchmark"]
  ])("$kind of $solver: the list of checks says only what it is, and what was warned of", (origin, label) => {
    const warned = { id: "partial-convergence", severity: "warning", source: "solver", message: "Two shapes are missing.", suggestedActions: [] };
    for (const [, asked] of RUNS) {
      const estimate: AskedRun = { ...asked, other: undefined, change: (summary) => { summary.provenance = { solverVersion: "0.1.0", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa", ...origin }; summary.diagnostics = [warned]; } };
      const { answer, study, displayModel, project, html, text } = panelOf(estimate);
      const trust = trustOf({ answer, study, displayModel, unitSystem: project.unitSystem, summary: summaryOf(estimate.run, estimate.change) });
      expect(trust).toMatchObject({ status: "concern", headline: "1 concern, 1 to check", lines: [{ id: "source", value: label, status: "concern" }, { id: "partly_solved", status: "check", detail: warned.message }] });
      expect(trust.lines).toHaveLength(2);
      expect([...html.matchAll(/data-check="([^"]+)"/g)].map(([, id]) => id)).toEqual(["source", "partly_solved"]);
      expect(text).toContain(trust.lines[0]!.detail);
      expect(text).not.toMatch(/checks? passed|Nothing open/);
    }
  });

  test("an estimate that is hotter than any such material stays solid says so too", () => {
    const { answer, html, text } = panelOf({ run: "heatFine", goal: { maxTemperatureC: 100 }, change: (summary) => { summary.maxTemperature = 16_079; summary.provenance = { ...summary.provenance, kind: "local_estimate", solver: "opencae-local-heuristic" }; } });
    expect(answer.kind).toBe("about");
    expect([...html.matchAll(/data-check="([^"]+)"/g)].map(([, id]) => id)).toEqual(["source", "melting"]);
    expect(text).toMatch(/2 to check.*Heat the material takes.*Too hot.*No metal of the material library stays solid there/);
    expect(text).toContain("Go to Heat loads");
  });

  test("a step that is too long is named with the same number and unit in the text and on the button, and the text keeps them on one line", () => {
    const { answer, html } = panelOf({ run: "dynamic5", other: "dynamic", goal: { maxDisplacementMm: 20 }, change: (summary) => { summary.transient.timeStep = 0.25 / summary.solveRecord.fundamentalFrequencyHz; } });
    expect(answer.buttons[0]!.label).toBe("Run with steps of 0.0016 s");
    expect(html).toContain("Use a step of 0.0016\u00a0s or less.");
    expect(html).toMatch(/<small>At [\d.]+\u00a0s<\/small>/);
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
    expect(text).not.toMatch(/ Figures |Largest movement(?!, at most)|3,510|15,072/);
  });

  test("a part that fails before its goal says why in whole sentences, and the goal is missed", () => {
    const { answer, text } = panelOf({ run: "buckling5", goal: { minLoadFactor: 2 }, change: (summary) => { summary.reference.yieldLoadFactor = 0.6; } });
    expect(text).toMatch(/Yields Missed/);
    expect(text).toContain(`${answer.sentence} ${answer.line}`);
    expect(text).not.toContain("Undecided");
  });

  test("a part that yields has no factor against yield among its figures", () => {
    const { text } = panelOf({ run: "yieldFine", goal: { maxDisplacementMm: 2 }, study: yielding });
    expect(text).toMatch(/Largest permanent strain [\d.]+%/);
    expect(text).not.toContain("Safety factor");
    // The rest of the part is judged by a strain of its own.
    const strain = (share: number) => ({ strain: share, pointMm: [0, 0, 0] });
    const told = (corner: number, rest: number) => panelOf({ run: "yieldFine", goal: { maxDisplacementMm: 2 }, study: yielding, change: (summary) => { summary.solveRecord.plasticStrain = { corner: strain(corner), rest: strain(rest) }; } }).text;
    expect(told(0.0124, 0.006)).toContain("Largest permanent strain, whole part");
    expect(told(0.006, 0.0124)).not.toContain("whole part");
  });

  test("a load over time tells what counts the edge of the support, and scales the load by the rest of the part", () => {
    const { answer, text } = panelOf({ run: "dynamic5", goal: { safetyFactor: 12 }, change: (summary) => { Object.assign(summary.transient, { peakReactionForce: 17.5 }); summary.solveRecord.stress.regions.rest.timeSeconds = 0.018; } });
    expect(answer.goals[0]).toMatchObject({ found: "10.33", place: { region: "rest" } });
    expect(text).toMatch(/Safety factor, at least 12 Away from sharp corners and the edges of supports, at 0\.018 s Show where 10\.33 Missed/);
    expect(text).toContain("Highest stress over time, whole part 8.106 MPa");
    expect(text).toMatch(/Lowest safety factor over time \([^)]*\), whole part 8\.018/);
    // One limit, one number: the one the answer has.
    expect(text).toContain("Load multiplier to the limit 10.33×");
    expect(text).toContain("reaches the material yield limit away from sharp corners and the edges of supports.");
    expect(text).toContain("Largest force at the supports over time 17.5 N");
    expect(text).not.toContain("final frame");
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
