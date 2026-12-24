// What each check and each chosen limit does to the word, one value on either side.
import type { Project, ResultField, RunVariantResult, Study, StudyGoal } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { withRunRecord } from "../runHistory";
import { analysisAnswerFor } from "./analysisAnswers";
import { askRun, recordOf, said, setupOf, summaryOf, type AskedRun, type Changeable } from "./analysisAnswers.testSupport";

const settings = (patch: object) => (study: Study) => ({ ...study, solverSettings: { ...study.solverSettings, ...patch } }) as Study;
const MEASURED = settings({ dampingRatio: 0.02, dampingMeasured: true });

const HEAT: AskedRun = { run: "heatFine", other: "heatMedium", goal: { maxTemperatureC: 1000 } };
/** Nothing but the check under test can lower this one: the damping is measured, the mesh compared, the load over in three swings. */
const OVER_TIME: AskedRun = { run: "dynamic5", other: "dynamic", study: MEASURED, goal: { maxDisplacementMm: 1000 } };
const YIELDING: AskedRun = { run: "yieldFine", goal: { maxDisplacementMm: 1000 } };
const check = (answer: ReturnType<typeof askRun>, id: string) => answer.checks.find((item) => item.id === id)!;

test("the runs that the checks are tried on have the best word without them", () => {
  expect([HEAT, OVER_TIME].map((asked) => askRun(asked).kind)).toEqual(["yes", "yes"]);
});

/** For each: the run, the check, its state, the word, and what is offered. */
test.each<[string, AskedRun, string, string, string, string | undefined]>([
  ["no record of the solve", { ...HEAT, change: (summary) => { delete summary.solveRecord; } }, "record", "open", "probably", "Run again"],
  ["a small remainder in the balance", { ...HEAT, change: (summary) => { summary.solveRecord.equations.equilibriumError = 0.005; } }, "equilibrium", "open", "probably", "Go to Temperatures"],
  ["no balance", { ...HEAT, change: (summary) => { summary.solveRecord.equations.equilibriumError = 0.02; } }, "equilibrium", "concern", "undecided", "Go to Temperatures"],
  ["a small remainder in the equations", { ...HEAT, change: (summary) => { summary.solveRecord.equations.residual = 1e-5; } }, "residual", "open", "probably", "Go to Mesh"],
  ["equations that are not solved", { ...HEAT, change: (summary) => { summary.solveRecord.equations.residual = 0.5; } }, "residual", "concern", "undecided", "Go to Mesh"],
  ["a movement of 7% of the part", { ...OVER_TIME, change: movesOfLength(0.07) }, "displacement_size", "open", "probably", undefined],
  ["a movement of 12% of the part", { ...OVER_TIME, change: movesOfLength(0.12) }, "displacement_size", "open", "undecided", undefined],
  ["10 steps in one swing", { ...OVER_TIME, change: (summary) => { summary.transient.timeStep = 0.1 / 30.922767; } }, "time_step", "open", "probably", "Run with steps of 0.0016 s"],
  ["4 steps in one swing", { ...OVER_TIME, change: (summary) => { summary.transient.timeStep = 0.25 / 30.922767; } }, "time_step", "open", "undecided", "Run with steps of 0.0016 s"],
  ["contact that is only roughly settled", { ...YIELDING, other: "yieldMedium", change: (summary) => { summary.nonlinear.warning = "Contact forces are approximate."; } }, "contact_settled", "open", "probably", "Go to Connections"],
  ["contact on elements that are too large", { ...YIELDING, other: "yieldMedium", change: (summary) => { summary.nonlinear.warning = "The faces in contact still overlap a little. Use a finer mesh there."; } }, "contact_settled", "open", "probably", "Go to Mesh"],
  ["natural frequencies that may be missing", { run: "harmonicFine", other: "harmonic", study: MEASURED, change: (summary) => { summary.frequencyResponse.warning = "Not every natural frequency was used."; } }, "range", "open", "probably", "Change the range"],
  ["a strength that is not known", { run: "buckling5", other: "buckling", goal: { minLoadFactor: 1 }, change: (summary) => { delete summary.reference.yieldLoadFactor; } }, "yield", "open", "probably", undefined]
])("%s", (_name, asked, id, state, kind, button) => {
  const answer = askRun({ ...asked, goal: asked.goal ?? { maxDisplacementMm: 1000 } });
  expect(answer.kind).toBe(kind);
  expect(check(answer, id).state).toBe(state);
  const reason = answer.goals[0]!.reasons.find(({ checkId }) => checkId === id)!;
  expect(reason.to).toBe(kind);
  expect(reason.buttons.map(({ label }) => label)).toEqual(button ? [button] : []);
});

const summaryAsAny = (run: AskedRun["run"]) => summaryOf(run) as Changeable;
const timesTheFactor = (share: number) => (summary: Changeable) => {
  summary.safetyFactor *= share;
  for (const region of Object.values(summary.solveRecord.stress.regions) as Changeable[]) region.safetyFactor *= share;
};

function movesOfLength(share: number) {
  return (summary: Changeable) => {
    const { x, y, z } = setupOf({ run: "dynamic5" }).displayModel.dimensions!;
    summary.maxDisplacement = share * Math.max(x, y, z);
  };
}

test("loads that cancel each other answer nothing in any analysis", () => {
  const atRest = (summary: Changeable) => { Object.assign(summary, { maxStress: 3e-16, maxDisplacement: 5e-19, safetyFactor: 9e17 }); };
  const runs: AskedRun[] = [
    { run: "dynamic5", other: "dynamic", goal: { safetyFactor: 2 }, change: atRest },
    { run: "harmonicFine", other: "harmonic", goal: { safetyFactor: 2 }, change: atRest },
    { run: "buckling5", other: "buckling", goal: { minLoadFactor: 3 }, change: (summary) => { for (const mode of summary.modes) mode.loadFactor = 3e16; } }
  ];
  for (const asked of runs) expect(askRun(asked)).toMatchObject({ kind: "undecided", sentence: "No load reaches the part.", buttons: [{ label: "Go to Loads" }] });
});

test("a goal that is met but for the rounding of the solver is met", () => {
  const goals = askRun({ run: "buckling5", other: "buckling", goal: { minLoadFactor: 2.5 }, change: (summary) => { summary.modes[0].loadFactor = 2.5 * (1 - 1e-12); } }).goals;
  expect(goals[0]!.state).not.toBe("missed");
});

test("what is balanced has the name of what flows, and is off by the error", () => {
  const off = (error: number) => (summary: Changeable) => { summary.solveRecord.equations.equilibriumError = error; };
  expect(check(askRun({ ...HEAT, change: off(0.4) }), "equilibrium")).toMatchObject({ label: "Heat balance error", value: "Off by 40%" });
  expect(check(askRun(HEAT), "equilibrium")).toMatchObject({ label: "Heat balance error", state: "ok", detail: "What goes in comes out." });
  expect(check(askRun({ ...OVER_TIME, change: off(0.4) }), "equilibrium")).toMatchObject({ label: "Force balance error", value: "Off by 40%" });
  expect(check(askRun(OVER_TIME), "equilibrium").detail).toBe("Loads, inertia and supports cancel out at every saved moment.");
});

describe("load over time", () => {
  /** At the start nothing is stressed yet, which the solver writes as a zero. */
  const worstAt = (seconds: number): AskedRun["result"] => ({ fields: [{ id: "sf", runId: "run-now", type: "safety_factor", location: "element", units: "", values: [], min: 8.0184003, max: 99, timeSeconds: seconds } as ResultField] });

  test("a run that ends before the third swing may miss a larger one", () => {
    const until = (swings: number) => (summary: Changeable) => { summary.transient.endTime = swings / 30.922767; };
    expect(askRun({ ...OVER_TIME, change: until(3.01) }).kind).toBe("yes");
    const short = askRun({ ...OVER_TIME, change: until(2) });
    expect(short).toMatchObject({ kind: "probably", line: "The calculated time is 2 times as long as one swing. The load stays on, and a later swing can go further.", buttons: [{ label: "Run to 0.13 s" }] });
    expect(check(short, "late").state).toBe("open");
    // Three swings are asked for at least.
    expect(askRun({ ...OVER_TIME, change: until(0.75) }).buttons[0]).toMatchObject({ action: { settings: { endTime: 0.098 } } });
    const unknown = askRun({ ...OVER_TIME, change: (summary) => { delete summary.solveRecord.fundamentalFrequencyHz; } });
    expect(unknown).toMatchObject({ kind: "probably", line: "How many swings the calculated time covers is not known. The load stays on, and a later swing can go further." });
    // A load that rises slowly has no such second swing.
    expect(askRun({ ...OVER_TIME, change: (summary) => { until(2)(summary); summary.transient.loadProfile = "ramp"; } }).kind).toBe("yes");
  });

  test("no longer run is offered than one can be", () => {
    const growing = (summary: Changeable) => { summary.transient.endTime = 10; summary.transient.peakDisplacementTimeSeconds = 10; };
    expect(askRun({ ...OVER_TIME, change: growing })).toMatchObject({ kind: "undecided", buttons: [] });
    const almost = (summary: Changeable) => { summary.transient.endTime = 8; summary.transient.peakDisplacementTimeSeconds = 8; };
    expect(askRun({ ...OVER_TIME, change: almost }).buttons[0]!.label).toBe("Run to 10 s");
  });

  describe.each(["ramp", "quasi_static"])("under a load that is full at the end (%s)", (loadProfile) => {
    const ramped = (summary: Changeable) => { summary.transient.loadProfile = loadProfile; summary.transient.peakDisplacementTimeSeconds = summary.transient.endTime; };
    const slowly = (summary: Changeable) => { summary.transient.endTime = 1; ramped(summary); };

    test("the largest movement belongs at the end, so no longer run is asked for", () => {
      const answer = askRun({ ...OVER_TIME, change: ramped });
      expect(answer).toMatchObject({ kind: "yes", buttons: [] });
      expect(check(answer, "late")).toEqual({ id: "late", state: "info", label: "After the end", value: "Not computed", detail: "The load is full at the end; what comes after is not computed." });
    });

    test("every run that is offered on the way leads to another word or another offer, and the last one settles it", () => {
      const goal = { safetyFactor: 2, maxDisplacementMm: 30 };
      let transient = { ...summaryAsAny("dynamic5").transient, timeStep: 0.005, outputInterval: 0.005 };
      const told: string[] = [];
      for (;;) {
        const answer = askRun({ ...OVER_TIME, study: settings({}), goal, change: (summary) => { Object.assign(summary.transient, transient); ramped(summary); } });
        told.push(said(answer));
        const next = answer.buttons.find(({ action }) => action.id === "run_with_settings")?.action;
        if (next?.id !== "run_with_settings") break;
        expect(next.settings).not.toHaveProperty("endTime");
        transient = { ...transient, ...next.settings };
        expect(told.length).toBeLessThan(4);
      }
      expect(new Set(told).size).toBe(told.length);
      expect(told.at(-1)).toMatch(/^Probably\./);
    });

    test("damping only counts by how far the part swings about the load", () => {
      const asked = (maxDisplacementMm: number, change = slowly) => askRun({ ...OVER_TIME, study: settings({}), change, goal: { maxDisplacementMm } });
      // Over 31 swings that is half a percent to either side.
      expect(asked(10.924899 * 1.02)).toMatchObject({ kind: "yes" });
      expect(check(asked(1000), "damping")).toMatchObject({ state: "info", detail: "The load comes on so slowly that the part hardly swings, so damping changes little." });
      expect(asked(10.924899 * 1.009)).toMatchObject({ kind: "undecided" });
      // Over three swings it is a twentieth.
      expect(asked(10.924899 * 1.08, ramped)).toMatchObject({ kind: "undecided", line: "With less damping it could miss. The 2% is an assumption." });
      expect(asked(1000, ramped)).toMatchObject({ kind: "probably", line: "The 2% damping is an assumption, and how far the part swings depends on it." });
    });
  });

  test("a load that rises and falls once is another load over a longer time, so none is offered", () => {
    const answer = askRun({ ...OVER_TIME, change: (summary) => { summary.transient.loadProfile = "half_sine"; summary.transient.peakDisplacementTimeSeconds = 0.1; } });
    expect(answer).toMatchObject({ kind: "undecided", line: "The movement is still growing at the last moment, and what comes after is not computed.", buttons: [] });
  });

  test("a step that is far too long is told as such, and one press gives the one that follows a swing", () => {
    const steps = (perSwing: number, loadProfile = "step") => (summary: Changeable) => { Object.assign(summary.transient, { timeStep: 1 / perSwing / 30.922767, loadProfile }); };
    // Asked 2 and found 5.865 this once read "too close to the goal", and half the step came time after time.
    const answer = askRun({ ...OVER_TIME, goal: { safetyFactor: 2 }, change: (summary) => { timesTheFactor(5.865 / 8.0184003)(summary); steps(3)(summary); }, result: worstAt(0.016) });
    expect(answer).toMatchObject({ kind: "undecided", line: "With 3 steps in one swing the calculation can be off by more than what is left to the goal.", buttons: [{ label: "Run with steps of 0.0016 s" }] });
    // Under a slow load there is hardly a swing to follow.
    const slow = askRun({ ...OVER_TIME, goal: { maxDisplacementMm: 11.5 }, change: (summary) => { steps(3, "ramp")(summary); summary.transient.endTime = 1; } });
    expect(slow).toMatchObject({ kind: "probably", buttons: [{ label: "Run with steps of 0.0016 s" }] });
  });

  test("a goal within what the time step can be off by is undecided", () => {
    // 20.2 steps in one swing leave 2% of the 10.92 mm; the meshes leave 0.8%.
    const measured = (share: number) => askRun({ ...OVER_TIME, goal: { maxDisplacementMm: 10.924899 * share }, change: (summary) => { summary.transient.timeStep = 0.0016; } });
    expect([0.978, 0.982, 1.018, 1.022].map((share) => measured(share).kind)).toEqual(["no", "undecided", "undecided", "yes"]);
    for (const share of [0.982, 1.018]) expect(measured(share)).toMatchObject({ line: "It is too close to the goal: a shorter time step could still change the word.", buttons: [{ action: { id: "run_with_settings", settings: { timeStep: 0.0013 } } }] });
    // It goes with the square of the step.
    const half = askRun({ ...OVER_TIME, goal: { maxDisplacementMm: 10.924899 * 1.01 }, change: (summary) => { summary.transient.timeStep = 0.0008; } });
    expect(half.kind).toBe("yes");
    // At the shortest step there is none to offer.
    const shortest = askRun({ ...OVER_TIME, goal: { maxDisplacementMm: 11 }, change: (summary) => { summary.transient.timeStep = 1.5e-6; summary.transient.endTime = 0.02; } });
    expect(shortest.goals[0]!.reasons.flatMap(({ buttons }) => buttons).filter(({ action }) => action.id === "run_with_settings" && action.settings.timeStep)).toEqual([]);
  });

  test("a miss at the last moment is still weighed against more damping", () => {
    const growing = (summary: Changeable) => { summary.transient.peakDisplacementTimeSeconds = 0.1; };
    const asked = (maxDisplacementMm: number) => askRun({ ...OVER_TIME, study: settings({}), change: growing, goal: { maxDisplacementMm } });
    expect(asked(10.5)).toMatchObject({ kind: "undecided", line: "Damping can change this. The 2% is an assumption." });
    expect(asked(1).kind).toBe("no");
  });

  test("the first swing ends at 0.6 of one, after a sudden load only", () => {
    const at = (swings: number, loadProfile = "step") => askRun({
      ...OVER_TIME, study: settings({}), goal: { maxDisplacementMm: 10 },
      change: (summary) => { summary.transient.peakDisplacementTimeSeconds = swings / 30.922767; summary.transient.loadProfile = loadProfile; }
    });
    expect(at(0.59)).toMatchObject({ kind: "no", line: "That is the first swing after the load starts." });
    expect(at(0.75).kind).toBe("undecided");
    expect(at(0.59, "ramp").line).not.toContain("first swing");
  });

  test("without damping the first swing goes further, and a later one further still", () => {
    const met = (maxDisplacementMm: number) => askRun({ ...OVER_TIME, study: settings({}), goal: { maxDisplacementMm } });
    // 1.05 times the 3.2% that one shape alone gains.
    expect(met(10.924899 * 1.08)).toMatchObject({ kind: "undecided", line: "With less damping it could miss. The 2% is an assumption." });
    expect(met(10.924899 * 1.086)).toMatchObject({ kind: "probably" });
    expect(met(1000).line).toBe("The 2% damping is an assumption, and later swings depend on it.");
    // No damping at all is the worst there is.
    expect(askRun({ ...OVER_TIME, study: settings({}), change: (summary) => { summary.transient.dampingRatio = 0; } }).kind).toBe("yes");
  });

  test("the stress between saved moments may be a tenth higher", () => {
    const asked = (safetyFactor: number) => askRun({ ...OVER_TIME, goal: { safetyFactor }, result: worstAt(0.016) });
    expect(asked(7.1).goals[0]!.reasons.find(({ checkId }) => checkId === "between")!.to).toBe("probably");
    expect(asked(7.3).goals[0]!.reasons.find(({ checkId }) => checkId === "between")!.to).toBe("undecided");
    expect(askRun({ ...OVER_TIME, change: (summary) => { summary.transient.frameCount = 1; } }).checks.find(({ id }) => id === "between")!.detail).toMatch(/^Stress is kept at 1 saved moment;/);
  });

  test("before the change it says what it said then", () => {
    const goal = { maxDisplacementMm: 12 };
    const now = askRun({ run: "dynamic5", other: "dynamic", goal });
    const then = askRun({ run: "dynamic5", other: "dynamic", goal, result: { outdatedBy: "The load changed." } });
    expect(then.line).toBe(`Before the change: ${now.word}. ${now.sentence}`);
    const missed = { maxDisplacementMm: 10 };
    expect(askRun({ run: "dynamic5", goal: missed }).word).toBe("No");
    expect(askRun({ run: "dynamic5", goal: missed, result: { outdatedBy: "The load changed." } }).line).toMatch(/^Before the change: No\./);
  });
});

describe("the strength the study asks for", () => {
  const allowable = (study: Study) => ({ ...MEASURED(study), safetyFactorBasis: { strength: "allowable", allowableStress: 40e6 } }) as unknown as Study;
  const asked = (goal: StudyGoal, study = allowable) => askRun({ ...OVER_TIME, study, goal });
  const yieldFactor = 8.0184003;

  test("counts for the value, for the rest of the part and for the other mesh", () => {
    const onYield = asked({ safetyFactor: 2 }, MEASURED).goals[0]!;
    const changed = asked({ safetyFactor: 2 }).goals[0]!;
    const factor = changed.value! / onYield.value!;
    expect(onYield.value).toBeCloseTo(yieldFactor, 6);
    expect(factor).toBeLessThan(0.9);
    expect(changed.meshes.map(({ value }) => value / factor)).toEqual(onYield.meshes.map(({ value }) => expect.closeTo(value, 6)));
    // The rest has 10.33 against yield: enough for 10, but not on this strength.
    expect(asked({ safetyFactor: 10 }, MEASURED).kind).toBe("undecided");
    expect(asked({ safetyFactor: 10 }).kind).toBe("no");
  });
});

describe("heat and the air", () => {
  /** One end to one fluid, the other to another or held; 6.12 W come in by the load. */
  const air = (coefficient: number, fluid = 20, id = "air") => ({ id, type: "convection", selectionRef: "selection-base", parameters: { coefficient, ambientTemperature: fluid, units: "W/(m^2*K)" }, status: "complete" });
  const held = (value: number, id = "held") => ({ id, type: "prescribed_temperature", selectionRef: "selection-base", parameters: { value, units: "°C" }, status: "complete" });
  const supported = (constraints: object[], keepsLoads = true) => (study: Study) => ({ ...study, constraints, ...(keepsLoads ? {} : { loads: [] }) }) as Study;
  const share = (value: number, gained = 0) => (summary: Changeable) => { summary.convectedHeat = { gained, lost: 6.12, share: value }; };
  const asked = (rest: Partial<AskedRun>) => askRun({ run: "heatAir20", study: supported([air(20)]), goal: { maxTemperatureC: 1000 }, ...rest });

  test("between two fluids all heat passes through the air, though none is left over", () => {
    const answer = asked({ study: supported([air(20, 200), air(100, 20, "other")], false), change: (summary) => { summary.appliedHeat = 0; share(1, 6.12)(summary); } });
    expect(answer).toMatchObject({ kind: "probably", line: "All of the heat passes through the air. How much depends on the values that were typed in." });
    expect(check(answer, "air").state).toBe("assumed");
  });

  test("a result that does not keep it is no yes", () => {
    const answer = asked({ change: (summary) => { delete summary.convectedHeat; } });
    expect(answer).toMatchObject({ kind: "probably", line: "This result was saved before the heat through the air was kept, so a new run can tell how much it counts. It depends on the 20 W/(m²·K) that were typed in.", buttons: expect.arrayContaining([{ action: { id: "run_again" }, label: "Run again" }]) });
  });

  test("counts from a tenth of the heat on", () => {
    const word = (value: number) => check(asked({ change: share(value) }), "air");
    expect(word(0.09)).toMatchObject({ state: "info", detail: "9.0% of the heat leaves to the air. How much depends on the 20 W/(m²·K) that were typed in." });
    expect(word(0.11).state).toBe("assumed");
    expect(word(0.0004).detail).toMatch(/^Less than 0.1% of the heat/);
    expect(check(asked({ study: supported([air(1)]) }), "air").detail).toMatch(/depends on the 1 W\/\(m²·K\) that was typed in\.$/);
  });

  test("a value typed in after the run is not said of it", () => {
    expect(check(asked({ study: supported([air(50)]), result: { outdatedBy: "The supports changed." } }), "air")).toMatchObject({ value: "Typed in", detail: "All of the heat leaves to the air. How much depends on the values that were typed in." });
  });

  test("names a value only where all heat leaves to one fluid and the part conducts well", () => {
    const line = (rest: Partial<AskedRun>) => asked({ goal: { maxTemperatureC: 110 }, ...rest }).line;
    expect(line({})).toMatch(/^It holds as long as the air takes at least about 19\.1 /);
    // Two digits more, so that it does not read as the one in use.
    expect(line({ goal: { maxTemperatureC: 106.43 } })).toBe("It holds as long as the air takes at least about 19.96 W/(m²·K). 20 were typed in.");
    const note = /^(All|98%) of the heat leaves to the air\. How much depends on /;
    expect(line({ change: share(0.98) })).toMatch(note);
    expect(line({ study: supported([air(20), air(10, 20, "other")]) })).toMatch(note);
    expect(line({ study: supported([air(20), held(100)]) })).toMatch(note);
    // 12 degrees inside the part, against 77 over the air, then 11.
    expect(line({ change: (summary) => { summary.minTemperature = 94; } })).toMatch(note);
    expect(line({ change: (summary) => { summary.minTemperature = 96; } })).toMatch(/^It holds as long as/);
  });

  test("the held temperature decides what no fluid can pass", () => {
    const study = supported([held(100), air(30)], false);
    const change = (summary: Changeable) => { summary.appliedHeat = 0; summary.reactionHeat = 6.12; summary.maxTemperature = 100.00000000000003; };
    const hot = asked({ study, change, goal: { maxTemperatureC: 100 } });
    expect(hot.line).toBe("The held temperature of 100 °C decides.");
    // No mesh changes it, so one is enough.
    expect(hot).toMatchObject({ kind: "yes", goals: [{ found: "100 °C" }], checks: expect.arrayContaining([expect.objectContaining({ id: "meshes", state: "ok", value: "Not needed" })]) });
    expect(asked({ study, change, goal: { maxTemperatureC: 90 } })).toMatchObject({ kind: "no", line: "The held temperature of 100 °C decides." });
    // The other end is as cold as the air makes it.
    const cold = asked({ study, change, goal: { minTemperatureC: 50 } });
    expect(cold.goals[0]!.reasons.map(({ checkId }) => checkId)).toEqual(expect.arrayContaining(["air", "radiation"]));
    expect(cold.line).toBe("All of the heat leaves to the air. How much depends on the 30 W/(m²·K) that were typed in. A higher value would cool the coldest place further.");
    // Hotter air can pass it.
    expect(asked({ study: supported([held(100), air(30, 120)], false), change, goal: { maxTemperatureC: 130 } }).line).toMatch(/^All of the heat/);
  });

  describe("a warmest place that no solid of the material library stands", () => {
    const made = (...materialIds: string[]) => (study: Study) => ({ ...study, materialAssignments: materialIds.map((materialId, index) => ({ ...study.materialAssignments[0]!, id: `made-${index}`, materialId })) }) as Study;
    const hot = (maxTemperature: number) => (summary: Changeable) => { summary.maxTemperature = maxTemperature; };
    const melting = (maxTemperature: number, rest: Partial<AskedRun>) => check(askRun({ ...HEAT, change: hot(maxTemperature), ...rest }), "melting");

    test("is never a yes, whichever end is asked for, and a miss stays one", () => {
      const plastic = { ...HEAT, study: made("mat-acrylic"), change: hot(16079) };
      const line = "No plastic of the material library stays solid there: the last one melts at 343 °C.";
      const button = { action: { id: "go_to", step: "loads" }, label: "Go to Heat loads" };
      expect(askRun({ ...plastic, goal: { maxTemperatureC: 20000 } })).toMatchObject({ kind: "undecided", line, buttons: [button] });
      expect(askRun({ ...plastic, goal: { minTemperatureC: 0 } })).toMatchObject({ kind: "undecided", line });
      expect(askRun({ ...plastic, goal: { maxTemperatureC: 100 } })).toMatchObject({ kind: "no", line });
      const unasked = askRun({ ...plastic, goal: {} });
      expect(unasked).toMatchObject({ kind: "figures", line });
      expect(check(unasked, "melting")).toMatchObject({ state: "open", value: "Too hot", button });
      const held = (study: Study) => ({ ...plastic.study(study), loads: [] }) as Study;
      expect(check(askRun({ ...plastic, study: held }), "melting").button).toEqual({ action: { id: "go_to", step: "supports" }, label: "Go to Temperatures" });
    });

    test("depends on what the part is made of", () => {
      expect(melting(343, { study: made("mat-acrylic") })).toMatchObject({ state: "info", value: "Not known", detail: "The material data does not say how hot Acrylic PMMA may get. Compare the warmest place with a data sheet." });
      for (const material of ["mat-acrylic", "mat-nylon-cf", "mat-sla-standard-resin"]) expect(melting(344, { study: made(material) }).state, material).toBe("open");
      // The metal body can be the hot one.
      for (const bodies of [["mat-steel"], ["mat-acrylic", "mat-steel"]]) {
        expect(melting(1670, { study: made(...bodies) }).state, bodies.join()).toBe("info");
        expect(melting(1671, { study: made(...bodies) }).state, bodies.join()).toBe("open");
      }
    });

    test("is found for a material of your own and said in the units of the project", () => {
      const own = { id: "00000000-0000-4000-8000-000000000001", verification: "user_supplied_unverified", name: "Own plastic", category: "plastic", youngsModulus: 1e9, poissonRatio: 0.3, density: 1000, yieldStrength: 1e7, thermalConductivity: 0.2 };
      const project = (sample: Project) => ({ ...sample, unitSystem: "US", customMaterials: [own] }) as Project;
      expect(melting(400, { study: made(own.id), project }).detail).toBe("No plastic of the material library stays solid there: the last one melts at 649.4 °F.");
    });
  });

  test("a part without heat flow is neither out of balance nor doubtful", () => {
    const still = (summary: Changeable) => {
      Object.assign(summary, { appliedHeat: 0, reactionHeat: 1e-12, minTemperature: 19.999999999999, maxTemperature: 20.000000000001, convectedHeat: { gained: 1e-12, lost: 0, share: 1 } });
      summary.solveRecord.equations.equilibriumError = 0.8;
    };
    for (const goal of [{ maxTemperatureC: 30 }, { minTemperatureC: 20 }]) {
      const answer = askRun({ run: "heatFine", other: "heatMedium", study: supported([air(20)], false), change: still, goal });
      expect(answer).toMatchObject({ kind: "yes", line: "No heat flows through this part." });
      expect(check(answer, "equilibrium")).toMatchObject({ state: "ok", detail: "No heat flows through this part." });
    }
  });
});

describe("frequency response", () => {
  const asked = (dampingRatio: number, peakFrequencyHz: number, maxDisplacementMm: number, change = (_summary: Changeable) => {}) => askRun({
    run: "harmonicFine", goal: { maxDisplacementMm },
    change: (summary) => { summary.maxDisplacement = 1; Object.assign(summary.frequencyResponse, { dampingRatio, peakFrequencyHz }); change(summary); }
  });
  const first = (summaryOf("harmonicFine") as Changeable).frequencyResponse.modeFrequenciesHz[0] as number;

  // Solved with both dampings: ranges that end 3%, 2%, 1.5% and 5% before the first natural frequency.
  test.each([[0.02, 0.9704, 0.7228], [0.005, 0.9804, 0.4598], [0.002, 0.9854, 0.3516], [0.02, 0.9505, 0.8452]])("with %d damping at %d of a natural frequency, 4% leaves %d of the swing", (ratio, place, left) => {
    expect(asked(ratio, place * first, left * 0.97).kind).toBe("no");
    expect(asked(ratio, place * first, left * 1.03)).toMatchObject({ kind: "undecided", line: expect.stringMatching(/^With [\d.]+% damping or more it would hold\./) });
  });

  test("a miss beside a natural frequency names the damping it takes", () => {
    expect(asked(0.02, 0.9704 * first, 0.3).line).toMatch(/^It would take 12% damping\. One metal part has 4% at most\.$/);
    expect(asked(0.02, 0.5 * first, 0.9).line).toBe("It is not at a natural frequency, so damping changes little there.");
  });

  test("more damping than a metal part has is only said to be assumed", () => {
    expect(asked(0.08, first, 0.5)).toMatchObject({ kind: "no", line: "That is with 8% damping, which is assumed." });
  });

  test("a damping that was entered is asked where it comes from, not for a number again", () => {
    const own = (summary: any) => { summary.frequencyResponse.dampingRatio = 0.03; };
    const damping = (change?: AskedRun["change"]) => askRun({ run: "harmonicFine", goal: { maxDisplacementMm: 1.3 }, change }).buttons[0];
    expect(damping()).toMatchObject({ label: "Enter the damping", action: { key: "dampingRatio" } });
    expect(damping(own)).toMatchObject({ label: "Go to that setting", action: { key: "dampingMeasured" } });
  });

  test("with less damping the largest swing moves onto the natural frequency", () => {
    // Solved: 20% damping swings 0.12677 mm at 577.3 Hz, and 7.1% swings 0.3499 mm at 601.
    const answer = asked(0.2, 577.3 / 601.9 * first, 0.3169 / 0.12677);
    expect(answer.line).toBe("It holds as long as the damping is above 7.9%. If the 20% was measured on the part, tick that in Solver settings.");
  });

  test("the same holds for a part that yields", () => {
    const yields = (summary: Changeable) => { for (const region of Object.values(summary.solveRecord.stress.regions) as Changeable[]) region.safetyFactor = 0.8; summary.safetyFactor = 0.8; };
    expect(asked(0.02, 0.9704 * first, 100, yields)).toMatchObject({ kind: "undecided", buttons: [{ label: "Enter the damping" }] });
    expect(asked(0.02, 0.5 * first, 100, yields)).toMatchObject({ kind: "no", line: "It is not at a natural frequency, so damping changes little there." });
    expect(asked(0.035, first, 100, yields)).toMatchObject({ kind: "no", line: "It would take 4.4% damping. One metal part has 4% at most." });
  });

  test("the range is widened at the end where the swing is largest", () => {
    const { maximumHz } = (summaryOf("harmonicFine") as Changeable).frequencyResponse;
    expect(asked(0.02, 700, 1000, (summary) => { summary.frequencyResponse.minimumHz = 700; }).buttons[0]).toEqual({ action: { id: "edit_setting", key: "minimumFrequency" }, label: "Widen the range" });
    expect(asked(0.02, maximumHz, 1000).buttons[0]).toEqual({ action: { id: "edit_setting", key: "maximumFrequency" }, label: "Widen the range" });
  });
});

describe("yielding", () => {
  const regions = (corner: number, edge: number, rest: number, yieldedElements: number) => (summary: Changeable) => {
    Object.assign(summary.solveRecord.stress.regions, { corner: { ...summary.solveRecord.stress.regions.corner, safetyFactor: corner }, held_edge: { ...summary.solveRecord.stress.regions.held_edge, safetyFactor: edge }, rest: { ...summary.solveRecord.stress.regions.rest, safetyFactor: rest } });
    summary.safetyFactor = Math.min(corner, edge, rest);
    Object.assign(summary.nonlinear.plasticity, { yieldedElements, maxPlasticStrain: yieldedElements ? 0.002 : 0 });
  };

  test("a rest that is at the yield strength yields, whatever the last digit", () => {
    const answer = askRun({ run: "yieldFine", goal: { safetyFactor: 2 }, change: regions(3, 0.999999999999998, 0.999999999999998, 187) });
    expect(answer).toMatchObject({ kind: "no", line: "187 of 7,875 elements yield, not only the edge of the support. A goal for the movement says how much yielding is allowed." });
    expect(answer.goals[0]).toMatchObject({ found: "Yields", readings: [], meshes: [] });
    expect(answer.goals[0]).not.toHaveProperty("value");
    expect(askRun({ run: "yieldFine", goal: { safetyFactor: 2 }, change: regions(3, 1, 1.0002, 187) }).kind).toBe("undecided");
  });

  test("no strain is no yes while a place is close to yielding", () => {
    const asked = (corner: number, edge: number, rest: number) => askRun({ run: "yieldFine", other: "yieldMedium", goal: { maxPlasticStrain: 0.001 }, change: regions(corner, edge, rest, 0) });
    expect(asked(1.6, 1.6, 1.1).kind).toBe("yes");
    expect(asked(1.6, 1.49, 2)).toMatchObject({ kind: "probably", line: "Nothing yields on this mesh, but the edge of the support is close to it. What that edge reads grows with every finer mesh." });
    expect(check(asked(1.6, 1.49, 2), "yields").state).toBe("open");
    expect(asked(1.6, 1.51, 2).kind).toBe("yes");
    expect(asked(1.6, 1.6, 1.04)).toMatchObject({ kind: "probably", line: "Nothing yields on this mesh, but the stress is only just below that. A finer mesh can read more." });
  });

  test("the list tells the same comparison as the line", () => {
    const answer = askRun({ run: "yieldFine", other: "yieldMedium", goal: { maxPlasticStrain: 0.02 } });
    expect(answer.line).toMatch(/^It was 0\.822% on the coarser mesh\./);
    expect(answer.checks[0]).toMatchObject({ id: "meshes", state: "open", value: "Changes by 34%" });
  });

});

describe("shapes", () => {
  const ending = (requested: number) => askRun({ run: "modal5", goal: { clearBandHz: [560, 600] }, change: (summary) => {
    summary.requestedModeCount = requested;
    summary.convergedModeCount = requested;
    while (summary.modes.length < requested) summary.modes.push({ ...summary.modes.at(-1), modeIndex: summary.modes.length + 1, fieldId: `mode-${summary.modes.length + 1}-shape` });
    delete summary.massParticipation;
  } });

  test("no more are offered than can be found", () => {
    expect(ending(6).buttons[0]!.label).toBe("Run with 12 shapes");
    expect(ending(20).buttons[0]!.label).toBe("Run with 30 shapes");
    expect(ending(30).goals[0]!.reasons[0]!.buttons).toEqual([]);
  });

  test("one is one", () => {
    const only = askRun({ run: "modal5", goal: { clearBandHz: [45, 55] }, change: (summary) => { summary.modes.length = 1; summary.requestedModeCount = 1; summary.convergedModeCount = 1; } });
    expect(only.line).toBe("The one shape found is at 30.92 Hz. One further up can still lie in the range.");
    expect(askRun({ run: "modal5", goal: { minFrequencyHz: 1 }, change: (summary) => { summary.modes.length = 1; summary.requestedModeCount = 2; summary.convergedModeCount = 1; } }).line).toBe("Only 1 of 2 shapes was found, so a lower one can be missing.");
  });

  test("a band speaks of the shape that decides, not of one far from it", () => {
    const setup = setupOf({ run: "modal5", goal: { clearBandHz: [45, 55] } });
    const answerWith = (change: (summary: Changeable) => void) => {
      const other = recordOf("modal", { ...setup, study: { ...setup.study, meshSettings: { preset: "coarse", status: "not_started" } } as Study }, "run-other", change);
      return analysisAnswerFor({ ...setup, project: [other, recordOf("modal5", setup, "run-now")].reduce(withRunRecord, setup.project), result: { runId: "run-now", summary: summaryOf("modal5"), fields: [], variants: [], variantRefs: [], activeVariantId: "", outdatedBy: null } })!;
    };
    const far = answerWith((summary) => { summary.modes[5].frequencyHz *= 0.8; });
    expect(far.kind).toBe("yes");
    expect(far.checks[0]).toMatchObject({ state: "ok", value: "Agrees within 0.14%" });
    // The second shape is the one next to the band.
    const near = answerWith((summary) => { summary.modes[1].frequencyHz *= 0.9; });
    expect(near).toMatchObject({ kind: "undecided" });
    const fewer = answerWith((summary) => { summary.modes.length = 1; summary.convergedModeCount = 1; });
    expect(fewer).toMatchObject({ kind: "probably", line: "The run on the other mesh has no value to compare with this one." });
  });
});

test("nearly all of the load does not read as all of it", () => {
  const buckles = (loadFactor: number, yieldLoadFactor: number) => askRun({ run: "buckling", change: (summary) => { summary.modes[0].loadFactor = loadFactor; summary.reference.yieldLoadFactor = yieldLoadFactor; } }).sentence;
  expect(buckles(0.99996, 5)).toBe("Buckles under this load, at just under 1 of it.");
  expect(buckles(5, 0.99996)).toBe("The material yields under this load, at just under 1 of it.");
});

describe("what a goal tells the screens", () => {
  test("the one that decides, where and when, and both meshes", () => {
    const { goals } = askRun({ ...OVER_TIME, goal: { safetyFactor: 2, maxDisplacementMm: 5 } });
    expect(goals.map(({ label, decides }) => [label, decides])).toEqual([["Safety factor", false], ["Largest movement", true]]);
    expect(goals[1]).toMatchObject({ value: 10.924899, timeSeconds: 0.016, meshes: [{ nodes: 5915, value: 10.896841 }, { nodes: 13195, value: 10.924899 }], cases: [] });
    expect(askRun({ run: "harmonicFine", goal: { maxDisplacementMm: 1 } }).goals[0]!.frequencyHz).toBeCloseTo(600.8, 1);
    expect(askRun({ run: "buckling5" }).goals[0]).toMatchObject({ label: "Times the load before it buckles", shape: 1, meshes: [] });
  });

  test("each shape against the band", () => {
    const [goal] = askRun({ run: "modal5", other: "modal", goal: { clearBandHz: [25, 40] } }).goals;
    expect(goal).toMatchObject({ state: "missed", shape: 1 });
    expect(goal!.readings.slice(0, 2)).toEqual([
      { value: expect.closeTo(30.92, 1), shape: 1, state: "missed", distance: expect.closeTo(-5.92, 1) },
      { value: expect.closeTo(61.47, 1), shape: 2, state: "met", distance: expect.closeTo(21.47, 1) }
    ]);
  });
});

describe("cases, a combination and the envelope", () => {
  const variant = (name: string, kind: RunVariantResult["kind"], factor: number, moves: number) => {
    const id = kind === "envelope" ? "envelope" : `${kind}:${name}`;
    const summary = summaryOf("dynamic5", (changed) => {
      changed.safetyFactor /= factor;
      for (const region of Object.values(changed.solveRecord.stress.regions) as Changeable[]) region.safetyFactor /= factor;
      changed.maxDisplacement *= moves;
    });
    return { id, name, kind, ...(kind === "case" ? { caseId: name } : {}), fields: [], summary } as RunVariantResult;
  };
  const lift = variant("Lift", "case", 1, 1);
  const push = variant("Push", "case", 2, 0.5);
  const both = variant("Both", "combination", 0.5, 0.4);
  const envelope = variant("Envelope", "envelope", 3, 1.5);
  const ref = ({ id, name, kind }: RunVariantResult) => ({ id, name, kind });
  const asked = (goal: StudyGoal, variants = [lift, push, both, envelope], caseOfRecord?: string) => {
    const setup = setupOf({ run: "dynamic5", goal, study: (study) => ({ ...MEASURED(study), loadCases: ["Lift", "Push"].map((name, index) => ({ id: name, name, enabled: true, loadIds: index ? [] : study.loads.map(({ id }) => id) })) }) as unknown as Study });
    const other = { ...recordOf("dynamic", { ...setup, study: { ...setup.study, meshSettings: { ...setup.study.meshSettings, preset: "coarse" } } as Study }), ...(caseOfRecord ? { caseName: caseOfRecord } : {}) };
    return analysisAnswerFor({ ...setup, project: caseOfRecord ? withRunRecord(setup.project, other) : setup.project, result: { runId: "run-now", summary: lift.summary, fields: [], variants, variantRefs: variants.map(ref), activeVariantId: lift.id, outdatedBy: null } })!;
  };

  test("each case has its value, and the envelope is none", () => {
    const { goals: [goal], sentence } = asked({ maxDisplacementMm: 5 });
    expect(sentence).toMatch(/for Lift at/);
    expect(goal!.cases.map(({ caseName, state }) => [caseName, state]).sort()).toEqual([["Both", "met"], ["Lift", "missed"], ["Push", "missed"]]);
    expect(goal!.cases[0]).toMatchObject({ variantId: "case:Lift", value: 10.924899, found: "10.92 mm" });
  });

  test("the run of another mesh counts for the case it names, or for the worst one as the envelope", () => {
    const meshes = (caseName: string) => asked({ maxDisplacementMm: 20 }, undefined, caseName).goals[0]!.meshes.length;
    expect([meshes("Lift"), meshes("Envelope"), meshes("Push")]).toEqual([2, 2, 0]);
  });

  test("a combination may cancel out, a case may not", () => {
    const nothing = (item: RunVariantResult) => ({ ...item, summary: { ...item.summary, maxStress: 0, maxDisplacement: 0, safetyFactor: 0 } }) as RunVariantResult;
    expect(asked({ maxDisplacementMm: 20 }, [lift, nothing(both)]).checks.map(({ id }) => id)).not.toContain("load");
    expect(asked({ maxDisplacementMm: 20 }, [lift, nothing(push)]).checks.map(({ id }) => id)).toContain("load");
  });

  test("with nothing asked, movement and strength each come from the case that is worst for it", () => {
    expect(said(asked({}))).toBe("Moves up to 10.92 mm for Lift, at 0.016 s. | Stress up to 6.291 MPa and safety factor 5.167 away from the edge of the support for Push at the worst saved moment.");
  });

  test("a check of one case alone names it, and one that does not weigh on the word is not open", () => {
    const { displayModel, project, study } = setupOf({ run: "yield17000", goal: { maxPlasticStrain: 0.01 } });
    const regions = { rest: { stress: 270, safetyFactor: 1.02, pointMm: [0, 0, 0] } };
    const elastic = structuredClone(summaryOf("yieldFine")) as Changeable;
    Object.assign(elastic, { safetyFactor: 1.02 });
    Object.assign(elastic.nonlinear.plasticity, { maxPlasticStrain: 0, yieldedElements: 0 });
    elastic.solveRecord.stress = { ...elastic.solveRecord.stress, regions };
    const [push, side] = [["Push", summaryOf("yield17000")], ["Side", elastic]].map(([name, summary]) => ({ id: `case:${name}`, name, kind: "case", caseId: name, fields: [], summary })) as unknown as [RunVariantResult, RunVariantResult];
    const { checks, kind } = analysisAnswerFor({ project, study, displayModel, result: { runId: "run-now", summary: push.summary, fields: [], variants: [push, side], variantRefs: [push, side].map(ref), activeVariantId: push.id, outdatedBy: null } })!;
    expect(kind).toBe("no");
    expect(checks.find(({ id }) => id === "stretch")!.label).toBe("Size of the strain for Push");
    expect(checks.find(({ id }) => id === "yields")).toMatchObject({ state: "info" });
  });

  test("a part that gives way names its case", () => {
    const { displayModel, project, study } = setupOf({ run: "yield20000", goal: {} });
    const gaveWay = { id: "case:Push", name: "Push", kind: "case", caseId: "Push", fields: [], summary: summaryOf("yield20000") } as RunVariantResult;
    const holds = { id: "case:Lift", name: "Lift", kind: "case", caseId: "Lift", fields: [], summary: summaryOf("yieldMedium") } as RunVariantResult;
    const answer = analysisAnswerFor({ project, study, displayModel, result: { runId: "run-now", summary: holds.summary, fields: [], variants: [holds, gaveWay], variantRefs: [holds, gaveWay].map(ref), activeVariantId: holds.id, outdatedBy: null } })!;
    expect(answer.sentence).toMatch(/^Gives way before the full load for Push, at 90\.9%/);
    // The other case carries the whole load.
    expect(answer.checks.find(({ id }) => id === "load_carried")!.label).toBe("Load carried for Push");
    // Also before the movement of the other case, which misses its goal.
    const missed = analysisAnswerFor({ project, study: { ...study, goal: { maxDisplacementMm: 0.1 } } as Study, displayModel, result: { runId: "run-now", summary: holds.summary, fields: [], variants: [holds, gaveWay], variantRefs: [holds, gaveWay].map(ref), activeVariantId: holds.id, outdatedBy: null } })!;
    expect(missed).toMatchObject({ kind: "no", sentence: answer.sentence, limit: { place: { variantId: gaveWay.id } } });
  });
});

test("the coarser of two meshes is off by their difference as well", () => {
  // 72 and 72.3 °C on 3,613 and 7,875 elements leave 1 °C for the finer mesh and 1.3 °C for the coarser one.
  const word = (run: "heatMedium" | "heatFine", maxTemperatureC: number) => askRun({ run, other: run === "heatFine" ? "heatMedium" : "heatFine", goal: { maxTemperatureC } }).kind;
  expect([word("heatMedium", 73.2), word("heatMedium", 73.4)]).toEqual(["undecided", "probably"]);
  expect([word("heatFine", 73.2), word("heatFine", 73.4)]).toEqual(["undecided", "yes"]);
});

describe("which other mesh is taken", () => {
  const setup = setupOf({ run: "modal5", goal: { minFrequencyHz: 25 } });
  const other = recordOf("modal", { ...setup, study: { ...setup.study, meshSettings: { preset: "coarse", status: "not_started" } } as Study }, "run-other");
  const nodesWith = (...records: Array<Partial<typeof other>>) => analysisAnswerFor({
    ...setup,
    project: [...records.map((record) => ({ ...other, ...record })), recordOf("modal5", setup, "run-now")].reduce(withRunRecord, setup.project),
    result: { runId: "run-now", summary: summaryOf("modal5"), fields: [], variants: [], variantRefs: [], activeVariantId: "", outdatedBy: null }
  })!.goals[0]!.meshes.map(({ nodes }) => nodes);

  test("the finest", () => {
    const coarse = { runId: "run-coarse", mesh: { ...other.mesh!, nodes: 900, elements: 500 } };
    expect(nodesWith(coarse, {})).toEqual([5915, 13195]);
    expect(nodesWith({}, coarse)).toEqual([5915, 13195]);
  });

  test("not one that carried only part of the load, nor one whose shapes are unknown", () => {
    expect(nodesWith({ loadFraction: 0.5 })).toEqual([]);
    expect(nodesWith({ mesh: { ...other.mesh!, flaggedElements: undefined } })).toEqual([]);
  });
});
