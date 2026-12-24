// The curves and tables of the report say what the table under the part says.
import { expect, test } from "vitest";
import type { Project, ResultField, StructuralResultSummary } from "@openfea/schema";
import { nonlinearDetails, nonlinearSummary } from "../newAnalysisFixtures";
import { askRun, setupOf, summaryOf, type AskedRun } from "../state/analysisAnswers.testSupport";
import { dynamicResults } from "../state/testSupport";
import { resultSummaryForUnits } from "../unitDisplay";
import type { ValueCurve } from "../valueCurve";
import { analysisSections } from "./analysisSections";

function sectionsOf(asked: AskedRun, summary = summaryOf(asked.run, asked.change), fields: ResultField[] = [], isUnreal = false) {
  const { study, project: { unitSystem } } = setupOf(asked);
  return analysisSections({ study, summary: resultSummaryForUnits(summary, unitSystem), fields, answer: askRun(asked), unitSystem }, isUnreal);
}

const inUs = (project: Project): Project => ({ ...project, unitSystem: "US" });

/** What the axis says at this height, from two of its numbers. */
function valueAt({ asked }: ValueCurve, ticks: ValueCurve["xTicks"], logarithmic: boolean): number {
  const [low, high] = [ticks[0]!, ticks.at(-1)!];
  const scale = logarithmic ? Math.log10 : Number;
  const [from, to] = [scale(Number(low.label)), scale(Number(high.label))];
  const value = from + ((asked! - low.at) / (high.at - low.at)) * (to - from);
  return logarithmic ? 10 ** value : value;
}

test("the line of what is asked stands at its value on an axis in inches too", () => {
  for (const [project, scale, units] of [[undefined, 1, "mm"], [inUs, 1 / 25.4, "in"]] as const) {
    const { charts: [response] } = sectionsOf({ run: "harmonicFine", goal: { maxDisplacementMm: 0.5 }, project });
    expect(response!.yLabel).toMatch(new RegExp(`^Movement, ${units}`));
    expect(valueAt(response!.curve, response!.curve.yTicks, response!.curve.logarithmic) / (0.5 * scale)).toBeCloseTo(1, 6);
    const history = [0.5, 1].map((loadFraction) => ({ loadFraction, maxDisplacement: 4 * loadFraction, maxPlasticStrain: 0.01 * loadFraction }));
    const { charts: [steps] } = sectionsOf({ run: "yieldFine", goal: { maxDisplacementMm: 3 }, project }, { ...nonlinearSummary, nonlinear: { ...nonlinearDetails, loadStepHistory: history } } as StructuralResultSummary);
    expect(steps).toMatchObject({ xLabel: `Largest movement, ${units}`, yLabel: "Load, %", curve: { isAskedAlong: true } });
    expect(valueAt(steps!.curve, steps!.curve.xTicks, false) / (3 * scale)).toBeCloseTo(1, 6);
  }
});

const field = (type: ResultField["type"], position: number, value: number) => ({ id: `${type}-${position}`, runId: "run", type, location: "element", ...(type === "stress" ? { component: "von_mises" } : {}), values: [value], min: 0, max: 9, units: { stress: "MPa", displacement: "mm" }[type as string] ?? "ratio", frameIndex: position * 2, timeSeconds: position * 0.004 }) as ResultField;

test("a load over time has a curve of the movement and one of what is judged, each with its worst moment", () => {
  const fields = [0, 2, 9, 4].flatMap((size, position) => [field("displacement", position, size), field("stress", position, size * 1.5), field("safety_factor", position, size ? 40 / size : 0)]);
  const { summary } = dynamicResults("run");
  const shown = (goal: AskedRun["goal"], largest = 9) => sectionsOf({ run: "dynamic5", goal }, { ...summary, maxDisplacement: largest, transient: { ...(summary as StructuralResultSummary).transient, peakDisplacementTimeSeconds: 0.008 } } as StructuralResultSummary, fields).charts;

  const [movement, stress] = shown({ maxDisplacementMm: 10 });
  expect(movement).toMatchObject({ title: "Largest movement", asked: "at most 10 mm", hasDots: true, point: { index: 2, label: "9 mm at 0.008 s" }, caption: "The highest value of the part at each of the 4 saved moments." });
  expect(stress).toMatchObject({ point: { index: 2, label: "13.5 MPa at 0.008 s" } });
  expect(stress!.asked).toBeUndefined();
  // The least safe moment is the lowest point of that curve.
  expect(shown({ safetyFactor: 2 })[1]).toMatchObject({ asked: "at least 2", point: { index: 2, label: "4.444 at 0.008 s" } });
  expect(stress!.caption).toBe("The highest value of the part at each of the 4 saved moments. What it was between them is not kept.");
  // Only some of the steps are saved.
  expect(shown({ maxDisplacementMm: 10 }, 9.4)[0]!.caption).toMatch(/Between them it reaches 9\.4 mm at 0\.008 s\.$/);
});

test("a curve over time that counts the edge of the support says so, and what the answer goes by", () => {
  const summary = summaryOf("dynamic5") as StructuralResultSummary;
  const fields = [0, 0.004].flatMap((_, position) => [field("stress", position, position ? 8.1 : 0), field("safety_factor", position, position ? 8.02 : 0)]);
  const chart = (goal: AskedRun["goal"], run = summary) => sectionsOf({ run: "dynamic5", goal }, run, fields).charts.at(-1)!;
  expect(chart({ safetyFactor: 12 })).toMatchObject({
    title: "Lowest safety factor, whole part",
    caption: expect.stringMatching(/The lowest value sits at the edge of the support\. Away from sharp corners and the edges of supports it is 10\.33, which is what the answer counts\.$/)
  });
  expect(chart({})).toMatchObject({ title: "Highest stress, von Mises, whole part", caption: expect.stringMatching(/it is 6\.291 MPa, which is what the answer counts\.$/) });
  // Here even the edge meets the goal, so the answer counts all of the part.
  expect(chart({ safetyFactor: 2 }).caption).toMatch(/it is 10\.33\.$/);
  const every = { ...summary, transient: { ...summary.transient!, peakStressTimeSeconds: 0.005 } };
  expect(chart({}, every).caption).toContain("Between them it reaches 8.106 MPa at 0.005 s.");
});

test("load steps are drawn with what is asked, and their table starts where the material does", () => {
  const history = [0.25, 0.5, 0.75, 1].map((loadFraction, index) => ({ loadFraction, maxDisplacement: index + 1, maxPlasticStrain: [0, 0, 0.004, 0.012][index]! }));
  const summary = { ...nonlinearSummary, nonlinear: { ...nonlinearDetails, loadStepHistory: history } } as StructuralResultSummary;
  const { charts: [chart], analysisTables } = sectionsOf({ run: "yieldFine", goal: { maxDisplacementMm: 3.5 } }, summary);
  expect(chart).toMatchObject({ title: "Load against the largest movement", asked: "at most 3.5 mm", point: { index: 4, label: "100% of the load: 4 mm" }, caption: "It passes 3.5 mm between 75% and 100% of the load." });
  const [contacts, steps] = analysisTables;
  expect(contacts).toMatchObject({ title: "Contacts", table: { rows: [[expect.any(String), "480", "25%", "42", "0.05", "20%"]] } });
  expect(steps!.table).toMatchObject({ headers: ["Load (%)", "Movement (mm)", "Permanent strain (%)"], rows: [["50", "2", "0"], ["75", "3", "0.4"], ["100", "4", "1.2"]], footnote: "Up to 50% of the load nothing yields." });
});

test("a run that stopped short has its real steps, and no forces of contacts in the state after them", () => {
  const summary = { ...nonlinearSummary, nonlinear: { ...nonlinearDetails, loadFraction: 0.5, loadStepHistory: [{ loadFraction: 0.25, maxDisplacement: 1, maxPlasticStrain: 0 }, { loadFraction: 0.5, maxDisplacement: 2, maxPlasticStrain: 0.01 }] } } as StructuralResultSummary;
  const { charts, analysisTables } = sectionsOf({ run: "yield20000", goal: { maxDisplacementMm: 2 } }, summary, [], true);
  expect(charts[0]!.caption).toMatch(/^Solved up to 50% of the load only\./);
  expect(analysisTables.map(({ title }) => title)).toEqual(["Load steps"]);
});
