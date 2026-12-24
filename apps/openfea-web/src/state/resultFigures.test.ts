import { describe, expect, test } from "vitest";
import type { StructuralResultSummary, Study } from "@openfea/schema";
import { nonlinearSummary } from "../newAnalysisFixtures";
import { askRun, setupOf, summaryOf, type AskedRun, type Changeable } from "./analysisAnswers.testSupport";
import { answerFor } from "./answer";
import { wholePartText } from "./answerRule";
import { goalLinesOf } from "./answerWords";
import { figuresBesides, loadCapacity, resultFigures, type FigurePart } from "./resultFigures";

const namesOf = (parts: readonly FigurePart[]) => parts.map(({ title, rows }) => [title, ...rows.map(({ label }) => label)]);

/** All figures of a run, and those that nothing beside them in the panel has. */
function figuresOf(asked: AskedRun) {
  const { study, project } = setupOf(asked);
  const answer = askRun(asked);
  const all = resultFigures({ study, answer, unitSystem: project.unitSystem, summary: summaryOf(asked.run, asked.change) });
  return { all, besides: figuresBesides(all, answer), answer };
}

describe("the panel has each figure once", () => {
  test("buckling leaves the factors to its table", () => {
    const { all, besides } = figuresOf({ run: "buckling5", goal: { minLoadFactor: 3 } });
    expect(all[0]!.rows.map(({ label, value }) => `${label}: ${value}`)).toEqual([
      "Buckles at: 2.778×", expect.stringMatching(/^Material yields at: [\d.]+×$/), expect.stringMatching(/^Highest stress under the applied load: /), expect.stringMatching(/^Largest movement under the applied load: /), expect.stringMatching(/^Highest stress when it buckles: /)
    ]);
    expect(namesOf(besides)).toEqual([["Figures", "Highest stress under the applied load", "Largest movement under the applied load", "Highest stress when it buckles"]]);
  });

  test("stress no longer grows with the load once the material has yielded", () => {
    const { all } = figuresOf({ run: "buckling5", change: (summary) => { summary.reference.yieldLoadFactor = 1.5; } });
    expect(all[0]!.rows.map(({ label }) => label)).not.toContain("Highest stress when it buckles");
  });

  test("vibration leaves the frequencies and the mass that moves to its table", () => {
    const { all, besides } = figuresOf({ run: "modal5" });
    expect(namesOf(all)).toEqual([["Figures", "Lowest natural frequency", "Highest frequency found", "Mass of the part", "Free to move"]]);
    expect(namesOf(besides)).toEqual([["Figures", "Mass of the part"]]);
  });

  test("heat leaves the warmest place to its goal, or both ends to the strip when nothing is asked", () => {
    const asked = figuresOf({ run: "heatMedium", goal: { maxTemperatureC: 90 } });
    expect(namesOf(asked.all)[0]).toEqual(["Figures", "Warmest place", "Coldest place", "Largest heat flux"]);
    expect(namesOf(asked.besides)[0]).toEqual(["Figures", "Coldest place", "Largest heat flux"]);
    expect(namesOf(asked.besides)[1]!.slice(0, 3)).toEqual(["Heat balance", "Applied surface heat", "Generated heat"]);
    const open = figuresOf({ run: "heatMedium", goal: {} });
    expect(open.answer.sentence).toMatch(/^From .* to /);
    expect(namesOf(open.besides)[0]).toEqual(["Figures", "Largest heat flux"]);
  });

  test("a load over time leaves out the movement that its goal has, with its moment, and keeps the rest", () => {
    const { all, besides, answer } = figuresOf({ run: "dynamic5", goal: { maxDisplacementMm: 20 } });
    const names = namesOf(besides)[0]!;
    expect(namesOf(all)[0]).toEqual(expect.arrayContaining(["Largest movement over time", "Time of the largest movement"]));
    expect(names).not.toContain("Largest movement over time");
    expect(names).toContain("Highest stress over time, whole part");
    const time = all[0]!.rows.find(({ label }) => label === "Time of the largest movement")!.value;
    // Only the row of the goal can have said the moment.
    expect([goalLinesOf(answer)[0]!.where.includes(time), names.includes("Time of the largest movement")]).toEqual([true, false]);
  });

  test("a safety factor stays where the goal holds another one", () => {
    const { besides } = figuresOf({ run: "dynamic5", goal: { safetyFactor: 12 } });
    // 10.33 away from the edge of the support is judged, 8.018 is the lowest of all.
    expect(besides[0]!.rows.find(({ goal }) => goal === "safetyFactor")).toMatchObject({ label: expect.stringMatching(/, whole part$/), value: "8.018" });
  });

  test("figures of a held edge stay those of the whole part when the answer is outdated", () => {
    const asked = { run: "dynamic5", goal: { safetyFactor: 12 } } as const;
    const { study, project, displayModel } = setupOf(asked);
    const summary = summaryOf("dynamic5") as StructuralResultSummary;
    const old = answerFor({ project, study: { ...study, type: "static_stress" } as Study, displayModel, result: { summary, variants: [], outdatedBy: "A load was changed." } });
    expect(old).toMatchObject({ kind: "outdated", openPoints: [] });
    expect(wholePartText(old, summary)).toBe(", whole part");
  });

  test("a frequency response leaves its frequency to the curve, and a value is only left out as a whole", () => {
    const { besides, answer } = figuresOf({ run: "harmonicFine", goal: { maxDisplacementMm: 1 } });
    expect(besides[0]!.rows.map(({ label }) => label)).not.toEqual(expect.arrayContaining(["Frequency of the largest movement"]));
    const kept = (value: string) => figuresBesides([{ title: "Figures", rows: [{ label: "Movement", value, goal: "maxDisplacementMm" }] }], answer).length > 0;
    const { found } = goalLinesOf(answer)[0]!;
    expect([kept(found), kept(found.slice(1)), kept(`1${found}`), kept(`${found}²`)]).toEqual([false, true, true, true]);
  });

  test("yielding has its own part, without a safety factor", () => {
    const { study, project } = setupOf({ run: "yieldFine" });
    const parts = resultFigures({ study, answer: null, unitSystem: project.unitSystem, summary: nonlinearSummary });
    expect(namesOf(parts)).toEqual([["Figures", "Highest stress", "Largest movement", "Force at the supports"], ["Yielding", "Largest permanent strain", "Yielded elements"]]);
  });
});

test("heat says which way it goes, and what the air takes has its own rows", () => {
  const heatOf = (patch: object) => {
    const { study } = setupOf({ run: "heatMedium" });
    const summary = summaryOf("heatMedium", (stored) => { delete stored.convectedHeat; Object.assign(stored, patch); });
    return resultFigures({ study, answer: null, unitSystem: "SI", summary })[1]!.rows.slice(2).map(({ label, value }) => `${label}: ${value}`);
  };
  expect(heatOf({ reactionHeat: -6.12 })).toEqual(["Heat out at fixed temperatures: 6.12 W"]);
  expect(heatOf({ reactionHeat: 3 })).toEqual(["Heat in at fixed temperatures: 3 W"]);
  expect(heatOf({ reactionHeat: 0, convectedHeat: { gained: 0, lost: 12, share: 1 } }).slice(1)).toEqual(["Heat out to the air: 12 W"]);
  expect(heatOf({ reactionHeat: 0, convectedHeat: { gained: 3, lost: 12, share: 1 } }).slice(1)).toEqual(["Heat out to the air: 12 W", "Heat in from the air: 3 W"]);
  // What is left of rounding is no flow.
  expect(heatOf({ reactionHeat: 2e-15, convectedHeat: { gained: 1.58e-16, lost: 3.789, share: 1 } })).toEqual(["Heat in at fixed temperatures: 0 W", "Heat out to the air: 3.789 W"]);
  // Without the record of the run no check has the balance.
  expect(heatOf({ reactionHeat: 3, solveRecord: undefined })).toEqual(["Heat in at fixed temperatures: 3 W", expect.stringMatching(/^Heat balance error: /)]);
});

describe("the force at the supports of a part that only moved faces drive", () => {
  const NOTE = "No force from outside acts on the part, so the forces at its supports cancel out and no sum of them is shown.";
  const constraints = [{ id: "moved", type: "prescribed_displacement", selectionRef: "f", parameters: { value: 0.5, direction: [0, 0, 1] }, status: "complete" }];
  const moved = (study: Study) => ({ ...study, loads: [], constraints: [...study.constraints, ...constraints] }) as Study;
  /** What the solver gives for it. */
  const cancelled = (summary: Changeable) => { delete summary.loadSummary; summary.reactionForce = 1.2e-9; };
  const shown = (asked: AskedRun) => {
    const { rows, note } = figuresOf(asked).all[0]!;
    return [rows.some(({ label }) => /at the supports/.test(label)), note];
  };

  test("is no figure, because it cancels out", () => {
    expect(shown({ run: "yieldFine", study: moved, change: cancelled })).toEqual([false, NOTE]);
    expect(shown({ run: "yieldFine" })).toEqual([true, undefined]);
  });

  test("goes by what was solved once the study has changed", () => {
    const result = { outdatedBy: "Load removed." };
    const withLoad = (summary: Changeable) => { summary.loadSummary = { appliedLoadMagnitude: 3000 }; summary.reactionForce = 3000; };
    // An envelope and earlier versions do not have the load.
    const withoutRecord = (summary: Changeable) => { delete summary.loadSummary; summary.reactionForce = 3000; };
    expect([withLoad, withoutRecord].map((change) => shown({ run: "yieldFine", study: moved, change, result }))).toEqual([[true, undefined], [true, undefined]]);
    expect(shown({ run: "yieldFine", change: cancelled, result })).toEqual([false, NOTE]);
  });

  test("is one over time, where the part speeds up", () => {
    expect(shown({ run: "dynamic5", study: moved })).toEqual([true, undefined]);
  });
});

test("a load capacity needs units, and names what grows", () => {
  const asked = { run: "dynamic5", goal: { safetyFactor: 12 } } as const;
  const { study, displayModel } = setupOf(asked);
  const summary = summaryOf("dynamic5") as StructuralResultSummary;
  const input = { summary, study, displayModel, answer: askRun(asked), unitSystem: "SI" as const, fields: [], caseCount: 1 };
  expect(loadCapacity(input)).toMatchObject({ label: "Load multiplier to the limit", value: expect.stringMatching(/^10\.33×/), note: expect.stringMatching(/^Every load.* times this just reaches the material yield limit away from sharp corners/) });
  expect(loadCapacity({ ...input, summary: { ...summary, maxStressUnits: "" } as StructuralResultSummary })).toBeNull();
});
