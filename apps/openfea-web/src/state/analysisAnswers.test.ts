import { structuredBlockGrid } from "@openfea/core-adapter";
import { STUDY_TYPES } from "@openfea/study-core";
import type { Project, ResultField, RunVariantResult, StructuralResultSummary, Study, StudyGoal } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { withRunRecord } from "../runHistory";
import { analysisAnswerFor, type AnalysisAnswer } from "./analysisAnswers";
import { askRun, recordOf, said, setupOf, summaryOf, type AskedRun, type Changeable } from "./analysisAnswers.testSupport";
import { definitionFor } from "./analysisDefinitions";
import type { GoalKey } from "./goals";

const BUCKLING = { run: "buckling5", other: "buckling" } as const;
const VIBRATION = { run: "modal5", other: "modal" } as const;
const RESPONSE = { run: "harmonicFine", other: "harmonic" } as const;
const OVER_TIME = { run: "dynamic5", other: "dynamic" } as const;
const YIELDING = { run: "yieldFine", other: "yieldMedium" } as const;
const HEAT = { run: "heatFine", other: "heatMedium" } as const;

const buckles = (loadFactor: number, yieldLoadFactor?: number) => (summary: Changeable) => {
  summary.modes[0].loadFactor = loadFactor;
  summary.reference.yieldLoadFactor = yieldLoadFactor;
};
/** Stress goes with the load. */
const timesTheLoad = (factor: number) => (summary: Changeable) => {
  summary.safetyFactor /= factor;
  for (const region of Object.values(summary.solveRecord.stress.regions) as Changeable[]) region.safetyFactor /= factor;
};
/** Every face to the air, with one value for it. */
const toAir = (coefficient: number) => (study: Study) => ({
  ...study,
  constraints: [{ ...study.constraints[0]!, type: "convection", parameters: { coefficient, ambientTemperature: 20 } }]
}) as Study;
const damping = (settings: object) => (study: Study) => ({ ...study, solverSettings: { ...study.solverSettings, ...settings } }) as Study;
/** At the start nothing is stressed yet, which the solver writes as a zero. */
const momentsWith = (lowest: number, worst: number) => [0, 0.005, worst, 0.03].map((timeSeconds) => ({ id: `sf-${timeSeconds}`, runId: "run-now", type: "safety_factor", location: "element", units: "", values: [], min: timeSeconds === worst ? lowest : timeSeconds && 12, max: 99, timeSeconds }) as ResultField);
const overTime = (goal: StudyGoal): AskedRun => ({ ...OVER_TIME, goal, result: { fields: momentsWith(8.0184003, 0.016) } });

const AT_YIELD_PLACE = "Where it yields is not kept, so a static stress study shows the place.";
const PERFECT = "This is for a perfect shape. Real parts buckle earlier; thin curved shells much earlier.";
const WARMED = "This is after it has warmed up fully. How long that takes is not computed.";

/** The cases of the design, in its order: solved runs, some with a number changed by hand. */
const CASES: Array<[AskedRun, string]> = [
  [{ ...BUCKLING, goal: { minLoadFactor: 3 } }, `No. Buckles at 2.778 times the load, asked 3. | ${PERFECT}`],
  [{ ...BUCKLING, goal: { minLoadFactor: 2.5 } }, "Undecided. Buckles at 2.778 times the load, asked 2.5. | The material yields at 20.13 times the load. Buckling and yielding together can make it give way at 2.44 times."],
  [{ ...BUCKLING, goal: { minLoadFactor: 2.4 } }, `Probably. Buckles at 2.778 times the load, asked 2.4. | ${PERFECT}`],
  [{ ...BUCKLING, goal: { minLoadFactor: 2.77 } }, "Undecided. Buckles at 2.778 times the load, asked 2.77. | It is too close to the goal: a finer mesh could still change the word. [Run with 3.5 mm elements]"],
  [{ run: "buckling5", goal: { minLoadFactor: 2.4 } }, "Probably. Buckles at 2.778 times the load, asked 2.4. | It was solved on one mesh only. [Run with 3.5 mm elements]"],
  [{ ...BUCKLING, goal: {} }, `Buckles at 2.778 times the load. | ${PERFECT}`],
  [{ run: "buckling2000" }, "Probably. Buckles at 5.563 times the load, asked 3. | It was solved on one mesh only. [Run with 3.5 mm elements]"],
  [{ run: "buckling", change: buckles(5, 1.8) }, "Undecided. Buckles at 5 times the load, asked 3. | The material yields before that, at 1.8 times the load. Strength is the limit here."],
  [{ run: "buckling", change: buckles(5.5, 5), goal: { minLoadFactor: 4 } }, "Undecided. Buckles at 5.5 times the load, asked 4. | The material yields at 5 times the load. Buckling and yielding together can make it give way at 2.62 times."],
  [{ run: "buckling", change: buckles(0.7, 5) }, `No. Buckles under this load, at 0.7 of it. | ${PERFECT}`],
  [{ run: "buckling", change: buckles(5, 0.6) }, `No. The material yields under this load, at 0.6 of it. | That is before it buckles, at 5 times the load. ${AT_YIELD_PLACE}`],
  [{ run: "buckling", change: buckles(5, 0.6), goal: {} }, `No. The material yields under this load, at 0.6 of it. | That is before it buckles, at 5 times the load. ${AT_YIELD_PLACE}`],
  [{ run: "buckling", change: buckles(5, 1.8), goal: {} }, "Buckles at 5 times the load. | The material yields before that, at 1.8 times the load."],
  [{ run: "buckling5", change: buckles(12, 8) }, "Probably. Buckles at 12 times the load, asked 3. | It was solved on one mesh only. [Run with 3.5 mm elements]"],

  [{ ...VIBRATION, goal: { clearBandHz: [45, 55] } }, "Yes. No natural frequency between 45 and 55 Hz. | The nearest is 61.47 Hz, 6.47 Hz away. Two meshes agree within 0.14%."],
  [{ ...VIBRATION, goal: { clearBandHz: [30, 32] } }, "No. A natural frequency at 30.92 Hz lies between 30 and 32 Hz. | Shape 1. Something that shakes the part in this range can make it ring."],
  [{ ...VIBRATION, goal: { clearBandHz: [500, 600] } }, "No. A natural frequency at 515.4 Hz lies between 500 and 600 Hz. | Shape 5 moves almost none of the mass as a whole: shaking the support hardly stirs it, a force on the part still can."],
  [{ ...VIBRATION, goal: { clearBandHz: [540, 600] } }, "Undecided. None found between 540 and 600 Hz so far. | The 6 shapes found end at 531.2 Hz. One further up can still lie in the range. [Run with 12 shapes]"],
  [{ ...VIBRATION, goal: { clearBandHz: [61.6, 70] } }, "Undecided. The nearest natural frequency is 61.47 Hz, asked none between 61.6 and 70 Hz. | It is too close to the goal: a finer mesh could still change the word. [Run with 3.5 mm elements]"],
  [{ ...VIBRATION, goal: { clearBandHz: [0, 30] } }, "Yes. No natural frequency between 0 and 30 Hz. | The nearest is 30.92 Hz, 0.923 Hz away. Two meshes agree within 0.16%."],
  [{ ...VIBRATION, goal: { minFrequencyHz: 50 } }, "No. Lowest natural frequency 30.92 Hz, asked at least 50 Hz. | To raise it, stiffen the part where shape 1 moves."],
  [{ ...VIBRATION, goal: { minFrequencyHz: 30.9 } }, "Undecided. Lowest natural frequency 30.92 Hz, asked at least 30.9 Hz. | It is too close to the goal: a finer mesh could still change the word. [Run with 3.5 mm elements]"],
  [{ ...VIBRATION, goal: { minFrequencyHz: 25 } }, "Yes. Lowest natural frequency 30.92 Hz, asked at least 25 Hz. | Two meshes agree within 0.16%."],
  [{ ...VIBRATION, goal: { minFrequencyHz: 25, clearBandHz: [45, 55] } }, "Yes. Lowest natural frequency 30.92 Hz, asked at least 25 Hz. No natural frequency between 45 and 55 Hz. | The nearest is 61.47 Hz, 6.47 Hz away. Two meshes agree within 0.16%."],
  [VIBRATION, "Lowest natural frequency 30.92 Hz. | 6 shapes found, up to 531.2 Hz."],
  [{ run: "modal5", goal: { minFrequencyHz: 25 } }, "Probably. Lowest natural frequency 30.92 Hz, asked at least 25 Hz. | It was solved on one mesh only. [Run with 3.5 mm elements]"],

  [{ ...RESPONSE, goal: { maxDisplacementMm: 1 } }, "Undecided. Moves 1.242 mm at 600.8 Hz, asked at most 1 mm. | With 2.5% damping or more it would hold. The 2% is an assumption. [Enter the damping]"],
  [{ ...RESPONSE, goal: { maxDisplacementMm: 1.5 } }, "Undecided. Moves 1.242 mm at 600.8 Hz, asked at most 1.5 mm. | It holds as long as the damping is above 1.7%. The 2% is an assumption. [Enter the damping]"],
  [{ ...RESPONSE, goal: { maxDisplacementMm: 3 } }, "Undecided. Moves 1.242 mm at 600.8 Hz, asked at most 3 mm. | It holds as long as the damping is above 0.83%. The 2% is an assumption. [Enter the damping]"],
  [{ ...RESPONSE, goal: { maxDisplacementMm: 20 } }, "Probably. Moves 1.242 mm at 600.8 Hz, asked at most 20 mm. | It holds with as little as 0.2% damping, but the damping was not measured. [Enter the damping]"],
  [{ ...RESPONSE, goal: { maxDisplacementMm: 0.5 } }, "No. Moves 1.242 mm at 600.8 Hz, asked at most 0.5 mm. | It would take 5% damping. One metal part has 4% at most."],
  [{ ...RESPONSE, goal: { maxDisplacementMm: 0.25 } }, "No. Moves 1.242 mm at 600.8 Hz, asked at most 0.25 mm. | It would take 10% damping. One metal part has 4% at most."],
  [RESPONSE, "Moves most at 600.8 Hz, by 1.242 mm. | That is with 2% damping, which is assumed."],
  [{ ...RESPONSE, goal: { maxDisplacementMm: 1 }, change: (summary) => { summary.maxDisplacement *= 0.8; summary.frequencyResponse.dampingRatio = 0.025; } }, "Undecided. Moves 0.993 mm at 600.8 Hz, asked at most 1 mm. | It holds as long as the damping is above 2.49%. If the 2.5% was measured on the part, tick that in Solver settings. [Go to that setting]"],
  [{ run: "harmonicHalf" }, "Undecided. With 0.5% damping the material yields at 601 Hz. | With 0.73% or more it does not. If the 0.5% was measured on the part, tick that in Solver settings. [Go to that setting]"],
  [{ run: "harmonicLow" }, "Undecided. With 0.2% damping the material yields at 601 Hz. | With 0.73% or more it does not. If the 0.2% was measured on the part, tick that in Solver settings. [Go to that setting]"],
  [{ run: "harmonicFine", goal: { maxDisplacementMm: 20 }, change: (summary) => { summary.frequencyResponse.peakFrequencyHz = 4500; } }, "Undecided. Moves 1.242 mm at 4,500 Hz, asked at most 20 mm. | The largest swing sits at the end of the range. It can be larger beyond it. [Widen the range / Enter the damping]"],

  [overTime({ safetyFactor: 2, maxDisplacementMm: 12 }), "Probably. Safety factor 8.018 at the worst saved moment, 0.016 s, asked 2. | Stress is looked at in 22 saved moments only. Between them it can be higher. [Save every 0.003 s and run]"],
  [overTime({ maxDisplacementMm: 12 }), "Probably. Moves 10.92 mm at 0.016 s, asked at most 12 mm. | The 2% damping is an assumption, and later swings depend on it. [Enter the damping]"],
  [overTime({ maxDisplacementMm: 11 }), "Undecided. Moves 10.92 mm at 0.016 s, asked at most 11 mm. | It is too close to the goal: a finer mesh could still change the word. [Run with 3.5 mm elements / Enter the damping]"],
  [overTime({ maxDisplacementMm: 10.8 }), "Undecided. Moves 10.92 mm at 0.016 s, asked at most 10.8 mm. | Damping can change this. The 2% is an assumption. [Enter the damping]"],
  [overTime({ maxDisplacementMm: 10 }), "No. Moves 10.92 mm at 0.016 s, asked at most 10 mm. | That is the first swing after the load starts."],
  [overTime({ safetyFactor: 7.5 }), "Undecided. Safety factor 8.018 at the worst saved moment, 0.016 s, asked 7.5. | Stress is looked at in 22 saved moments only. Between them it can be higher. [Save every 0.003 s and run / Enter the damping]"],
  [overTime({ safetyFactor: 9 }), "Undecided. Safety factor 8.018 at the worst saved moment, 0.016 s, asked 9. | Only the edge of the support misses it, and what that edge reads grows with every finer mesh. The rest has 10.33. [Show where]"],
  [overTime({ safetyFactor: 12 }), "No. Safety factor 10.33 away from the edge of the support at the worst saved moment, 0.016 s, asked 12. | That is the first swing after the load starts. That does not even count the edge of the support."],
  [overTime({}), "Moves up to 10.92 mm, at 0.016 s. | Stress up to 6.291 MPa and safety factor 10.33 away from the edge of the support at the worst saved moment."],
  [{ run: "dynamic5All", other: "dynamicAll", result: { fields: momentsWith(7.9626341, 0.018) } }, "Probably. Safety factor 7.963 at the worst saved moment, 0.018 s, asked 2. | The 2% damping is an assumption, and later swings depend on it. [Enter the damping]"],
  [{ run: "dynamic5", goal: { maxDisplacementMm: 20 }, change: (summary) => { summary.transient.peakDisplacementTimeSeconds = 0.1; } }, "Undecided. Moves 10.92 mm at 0.1 s, asked at most 20 mm. | The movement is still growing at the last moment. [Run to 0.2 s / Run with 3.5 mm elements]"],
  [{ run: "dynamic5", goal: {}, change: timesTheLoad(9) }, "Undecided. The material yields at the edge of the support. | What that edge reads grows with every finer mesh. The rest of the part holds. [Show where]"],
  [{ run: "dynamic5", goal: {}, change: timesTheLoad(12) }, "No. The material yields under this load, at 0.861 of it. | This is away from the edge of the support, at the worst saved moment. [Show where]"],

  [{ ...YIELDING, goal: { maxPlasticStrain: 0.02 } }, "Undecided. Carries the whole load, with 1.24% permanent strain, asked at most 2%. | It was 0.822% on the coarser mesh. It grows with the mesh, so it has no settled value. [Judge by movement / Use a part with fillets]"],
  [{ ...YIELDING, goal: { maxPlasticStrain: 0.005 } }, "Undecided. Carries the whole load, with 1.24% permanent strain, asked at most 0.5%. | It was 0.822% on the coarser mesh. It grows with the mesh, so it has no settled value. [Judge by movement / Use a part with fillets]"],
  [{ ...YIELDING, goal: { maxPlasticStrain: 0.05 } }, "Undecided. Carries the whole load, with 1.24% permanent strain, asked at most 5%. | It was 0.822% on the coarser mesh. It grows with the mesh, so it has no settled value. [Judge by movement / Use a part with fillets]"],
  [{ ...YIELDING, goal: { maxDisplacementMm: 2 } }, "Probably. Carries the whole load and moves 1.132 mm, asked at most 2 mm. | It still changes by 3.7% from mesh to mesh. [Run with the ultra mesh]"],
  [{ ...YIELDING, goal: { maxDisplacementMm: 1.1 } }, "Undecided. Carries the whole load and moves 1.132 mm, asked at most 1.1 mm. | It is too close to the goal: a finer mesh could still change the word. [Run with the ultra mesh]"],
  [YIELDING, "No. The material yields under this load, asked a safety factor of 2. | 463 of 7,875 elements yield, not only the sharp corner. A goal for the movement says how much yielding is allowed."],
  [{ ...YIELDING, goal: {} }, "Carries the whole load. The material yields. | 463 of 7,875 elements yield. Moves 1.132 mm."],
  [{ run: "yieldFine", goal: { maxPlasticStrain: 0.02 } }, "Undecided. Carries the whole load, with 1.24% permanent strain, asked at most 2%. | The highest strain of one mesh says little: at a sharp corner it grows with every finer mesh. [Judge by movement / Use a part with fillets]"],
  [{ run: "yield8000" }, "Undecided. The material yields under this load, asked a safety factor of 2. | Only the sharp corner yields, 7 of 3,613 elements. What a sharp corner reads depends on the mesh. [Use a part with fillets]"],
  [{ run: "yield8000", goal: { safetyFactor: 1 } }, "Undecided. The material yields under this load, asked a safety factor of 1. | Only the sharp corner yields, 7 of 3,613 elements. What a sharp corner reads depends on the mesh. [Use a part with fillets]"],
  [{ run: "yield17000", goal: { maxPlasticStrain: 0.01 } }, "No. Permanent strain 58.84%, asked at most 1%. | It stretches more than this calculation can follow."],
  [{ run: "yield17000", goal: { maxPlasticStrain: 0.6 } }, "Undecided. Permanent strain 58.84%, asked at most 60%. | The highest strain of one mesh says little: at a sharp corner it grows with every finer mesh. [Judge by movement]"],
  [{ run: "yield17000", goal: { maxDisplacementMm: 20 } }, "Undecided. Carries the whole load and moves 14.49 mm, asked at most 20 mm. | It stretches more than this calculation can follow, so the numbers past yielding do not hold."],
  [{ run: "yield17000" }, "No. The material yields under this load, asked a safety factor of 2. | It stretches more than this calculation can follow."],
  [{ run: "yield17000", goal: {} }, "The material yields, with permanent strain over 5%. | It stretches more than this calculation can follow, so the numbers past yielding do not hold."],
  [{ run: "yield18500", goal: {} }, "No. Gives way before the full load, at 94.7% of it at the latest. | Past that the part stretches without carrying more. How far it moves there is not shown, because it is not real."],
  [{ run: "yield20000", goal: { maxDisplacementMm: 2 } }, "No. Gives way before the full load, at 90.9% of it at the latest. | Past that the part stretches without carrying more. How far it moves there is not shown, because it is not real."],
  [{ run: "yieldFine", goal: {}, change: (summary) => { summary.nonlinear.loadFraction = 0.4; summary.nonlinear.plasticity.maxPlasticStrain = 0.002; } }, "Undecided. Solved up to 40% of the load only. | Whether the part gives way there is not known. [Run in 40 load steps]"],

  [{ ...HEAT, goal: { maxTemperatureC: 80 } }, `Yes. Warmest place 72.3 °C, asked at most 80 °C. | ${WARMED} Two meshes agree within 0.58%.`],
  [{ ...HEAT, goal: { maxTemperatureC: 72.4 } }, "Undecided. Warmest place 72.3 °C, asked at most 72.4 °C. | It is too close to the goal: a finer mesh could still change the word. [Run with the ultra mesh]"],
  [{ ...HEAT, goal: { maxTemperatureC: 60 } }, `No. Warmest place 72.3 °C, asked at most 60 °C. | ${WARMED}`],
  [{ ...HEAT, goal: { maxTemperatureC: 80, minTemperatureC: 10 } }, `Yes. Warmest place 72.3 °C, asked at most 80 °C. Coldest place 20 °C, asked at least 10 °C. | ${WARMED} Two meshes agree within 0.58%.`],
  [{ ...HEAT, goal: { minTemperatureC: 25 } }, `No. Coldest place 20 °C, asked at least 25 °C. | ${WARMED}`],
  [HEAT, "From 20 °C to 72.3 °C. | This is after it has warmed up fully."],
  [{ run: "heatFine", goal: { maxTemperatureC: 80 } }, "Probably. Warmest place 72.3 °C, asked at most 80 °C. | It was solved on one mesh only. [Run with the ultra mesh]"],
  [{ run: "heatAir10", goal: { maxTemperatureC: 110 }, study: toAir(10) }, "No. Warmest place 185.7 °C, asked at most 110 °C. | It would take about 19.4 W/(m²·K) to the air. 10 were typed in."],
  [{ run: "heatAir20", goal: { maxTemperatureC: 110 }, study: toAir(20) }, "Probably. Warmest place 106.2 °C, asked at most 110 °C. | It holds as long as the air takes at least about 19.1 W/(m²·K). 20 were typed in. [Change the value]"],
  [{ run: "heatAir20", goal: { maxTemperatureC: 28 }, study: toAir(20) }, `No. Warmest place 106.2 °C, asked at most 28 °C. | ${WARMED}`]
];

const describeCase = ({ run, other, goal, change }: AskedRun) => `${run}${other ? " and another mesh" : ""}${change ? ", changed" : ""}, asked ${goal ? JSON.stringify(goal) : "as at the start"}`;

test.each(CASES.map(([asked, sentence]) => [describeCase(asked), asked, sentence] as const))("%s", (_name, asked, sentence) => {
  expect(said(askRun(asked))).toBe(sentence);
});

/* ---- What has to hold for every run and goal ---- */

const RANK = { yes: 0, probably: 1, undecided: 2, no: 3 };

/** Repeatable numbers between 0 and 1. */
function randomNumbers(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

/** Where a goal starts to be met is where its words change, so most tries lie there. */
function limitsAround(value: number, random: () => number): number[] {
  return Array.from({ length: 25 }, () => value * Math.exp((random() - 0.5) * (random() < 0.7 ? 0.4 : 5))).sort((left, right) => left - right);
}

const SUBJECTS: Array<{ asked: AskedRun; key: GoalKey; around: number; looser: "lower" | "higher" }> = [
  { asked: BUCKLING, key: "minLoadFactor", around: 2.778, looser: "lower" },
  { asked: { run: "buckling", change: buckles(5, 1.8) }, key: "minLoadFactor", around: 3, looser: "lower" },
  { asked: VIBRATION, key: "minFrequencyHz", around: 30.92, looser: "lower" },
  { asked: { run: "modal" }, key: "minFrequencyHz", around: 30.92, looser: "lower" },
  { asked: RESPONSE, key: "maxDisplacementMm", around: 1.242, looser: "higher" },
  { asked: { ...RESPONSE, study: damping({ dampingRatio: 0.02, dampingMeasured: true }) }, key: "maxDisplacementMm", around: 1.242, looser: "higher" },
  { asked: { run: "harmonicLow" }, key: "maxDisplacementMm", around: 12, looser: "higher" },
  { asked: OVER_TIME, key: "safetyFactor", around: 8, looser: "lower" },
  { asked: { run: "dynamic5" }, key: "safetyFactor", around: 10, looser: "lower" },
  { asked: { run: "dynamic5", change: timesTheLoad(9) }, key: "safetyFactor", around: 1, looser: "lower" },
  { asked: OVER_TIME, key: "maxDisplacementMm", around: 10.92, looser: "higher" },
  { asked: { ...OVER_TIME, study: damping({ loadProfile: "ramp" }) }, key: "maxDisplacementMm", around: 10.92, looser: "higher" },
  { asked: YIELDING, key: "maxDisplacementMm", around: 1.132, looser: "higher" },
  { asked: YIELDING, key: "maxPlasticStrain", around: 0.0124, looser: "higher" },
  { asked: YIELDING, key: "safetyFactor", around: 1, looser: "lower" },
  { asked: { run: "yield8000" }, key: "safetyFactor", around: 1, looser: "lower" },
  { asked: { run: "yield17000" }, key: "maxPlasticStrain", around: 0.588, looser: "higher" },
  { asked: { run: "yield17000" }, key: "maxDisplacementMm", around: 14.5, looser: "higher" },
  { asked: HEAT, key: "maxTemperatureC", around: 72.3, looser: "higher" },
  { asked: HEAT, key: "minTemperatureC", around: 20, looser: "lower" },
  { asked: { run: "heatAir20", study: toAir(20) }, key: "maxTemperatureC", around: 106.2, looser: "higher" },
  { asked: { run: "heatAir20", study: toAir(20) }, key: "minTemperatureC", around: 97.4, looser: "lower" }
];

describe("a looser goal never gives a worse word", () => {
  const random = randomNumbers(13);
  test.each(SUBJECTS)("$asked.run: $key", ({ asked, key, around, looser }) => {
    const strictFirst = looser === "higher" ? limitsAround(around, random) : limitsAround(around, random).reverse();
    const ranks = strictFirst.map((limit) => RANK[askRun({ ...asked, goal: { [key]: limit } }).kind as keyof typeof RANK]);
    expect(ranks).toEqual([...ranks].sort((left, right) => right - left));
  });

  test("a narrower band", () => {
    for (let round = 0; round < 12; round += 1) {
      const middle = 20 + 560 * random();
      const ranks = [60, 45, 32, 20, 12, 6, 3, 1, 0.3].map((half) => RANK[askRun({ ...VIBRATION, goal: { clearBandHz: [Math.max(0, middle - half), middle + half] } }).kind as keyof typeof RANK]);
      expect(ranks).toEqual([...ranks].sort((left, right) => right - left));
    }
  });
});

/** Lines that are open without a say in any goal: what they tell makes the mesh doubtful, which other meshes settle, or belongs to nothing that is asked. */
const ONLY_TELL = new Set(["shape", "mesh", "stress_jump", "energy_error", "others", "meshes", "load_applied", "contact"]);
/** What a line with a say in one kind of goal bears on. */
const BEARS_ON: Record<string, readonly GoalKey[]> = { between: ["safetyFactor"], spot: ["maxPlasticStrain"], stretch: ["maxDisplacementMm"], displacement_size: ["maxDisplacementMm", "safetyFactor"], peak_location: ["safetyFactor"], yields: ["safetyFactor"], air: ["maxTemperatureC", "minTemperatureC"], radiation: ["minTemperatureC"] };

/** What the word and the list have to agree on. */
function expectOneStory(answer: AnalysisAnswer, story: string) {
  const checks = new Map(answer.checks.map((check) => [check.id, check]));
  expect(checks.size, `${story}: each line once`).toBe(answer.checks.length);
  for (const goal of answer.goals) {
    for (const { checkId } of goal.reasons) {
      expect(checks.get(checkId)?.state, `${story}: ${checkId} lowers ${goal.key}`).toMatch(/open|assumed|concern/);
    }
    if (goal.state !== "met") continue;
    for (const { id, state } of answer.checks) {
      if ((state === "open" || state === "assumed") && !ONLY_TELL.has(id) && (BEARS_ON[id]?.includes(goal.key) ?? true)) expect(goal.reasons.map(({ checkId }) => checkId), `${story}: ${id} is ${state}`).toContain(id);
    }
    if (goal.verdict === "yes") expect(answer.checks.filter(({ state }) => state === "concern"), story).toEqual([]);
  }
}

test("a check that lowers a word is in the list as not settled, and every open or assumed one that bears on a goal lowers it", () => {
  for (const [asked] of CASES) expectOneStory(askRun(asked), describeCase(asked));
  const random = randomNumbers(7);
  for (const { asked, key, around } of SUBJECTS) {
    for (const limit of limitsAround(around, random).slice(0, 12)) expectOneStory(askRun({ ...asked, goal: { [key]: limit } }), `${asked.run} ${key} ${limit}`);
  }
});

/** What is said of a part whose movement is not real. */
const GAVE_WAY: AskedRun[] = [
  { run: "yield20000", goal: { maxDisplacementMm: 2 } },
  { run: "yield18500", goal: { maxPlasticStrain: 0.01 } },
  { run: "yield18500", other: "yieldFine", goal: {} },
  { run: "yieldFine", goal: { maxDisplacementMm: 2, safetyFactor: 2 }, change: (summary) => { summary.nonlinear.loadFraction = 0.4; summary.nonlinear.plasticity.maxPlasticStrain = 0.002; } }
];

test.each(GAVE_WAY)("$run that did not carry the whole load shows no figure of it", (asked) => {
  const answer = askRun(asked);
  const share = /([\d.]+%) of/.exec(answer.sentence)![1];
  const carried = `${answer.kind === "no" ? "Less than" : "Up to"} ${share}`;
  expect(answer).toMatchObject({ figuresAreUnreal: true, checks: expect.arrayContaining([expect.objectContaining({ id: "load_carried", state: "open", value: carried })]) });
  const ids = answer.checks.map(({ id }) => id);
  for (const id of ["displacement_size", "stress_jump", "energy_error", "peak_location", "spot", "stretch", "yields"]) expect(ids).not.toContain(id);
  expect(answer.checks[0]).toMatchObject({ id: "meshes", value: "Not compared" });
  expect(answer.goals.map(({ key }) => key).sort()).toEqual(Object.keys(asked.goal!).sort());
  const said = answer.kind === "no" ? { found: "Gives way", state: "missed", verdict: "no" } : { found: "Not judged", state: "open", verdict: "undecided" };
  for (const goal of answer.goals) expect(goal).toMatchObject({ ...said, decides: false, readings: [] });
  expect(askRun({ ...asked, result: { outdatedBy: "The load changed." } }).figuresAreUnreal).toBe(true);
});

test("the checks of a run that gives way in one load case are those of that case", () => {
  const variants = (["yieldFine", "yield20000"] as const).map((run) => ({ id: run, name: run === "yieldFine" ? "Light" : "Heavy", kind: "case" as const, summary: summaryOf(run), fields: [] }));
  const answer = askRun({ run: "yield20000", goal: { maxDisplacementMm: 2 }, result: { variants, variantRefs: variants.map(({ id, name, kind }) => ({ id, name, kind })), activeVariantId: "yieldFine", summary: variants[0]!.summary } });
  expect(answer).toMatchObject({ kind: "no", figuresAreUnreal: true });
  const ids = answer.checks.map(({ id }) => id);
  expect(ids).toContain("load_carried");
  for (const id of ["peak_location", "stress_jump", "yields"]) expect(ids).not.toContain(id);
});

test("every analysis can be asked what its study can store", () => {
  for (const run of ["buckling5", "modal5", "harmonicFine", "dynamic5", "yieldFine", "heatFine"] as const) {
    const { study } = setupOf({ run });
    expect(Object.keys(definitionFor(study, summaryOf(run))!.goals).sort()).toEqual([...STUDY_TYPES[study.type].goals].sort());
  }
});

/* ---- What fails today stays a failure ---- */

describe("a failing run is never better than before", () => {
  const unbalanced = (summary: Changeable) => { summary.solveRecord.equations.equilibriumError = 0.4; };

  test.each<[string, AskedRun, string]>([
    ["buckles under the load", { run: "buckling", change: buckles(0.99, 20), goal: { minLoadFactor: 0.5 } }, "no"],
    ["yields before it buckles", { run: "buckling", change: buckles(5, 0.99), goal: { minLoadFactor: 0.5 } }, "no"],
    ["does not carry the whole load", { run: "yield18500", goal: { maxDisplacementMm: 1000 } }, "no"],
    ["was solved in part", { run: "yieldFine", change: (summary) => { summary.nonlinear.loadFraction = 0.4; summary.nonlinear.plasticity.maxPlasticStrain = 0.002; }, goal: { maxDisplacementMm: 1000 } }, "undecided"],
    ["is not in balance", { ...OVER_TIME, change: unbalanced, goal: { maxDisplacementMm: 1000 } }, "undecided"],
    ["is not in balance and misses the goal", { ...OVER_TIME, change: unbalanced, goal: { maxDisplacementMm: 0.1 } }, "undecided"],
    ["did not solve its equations", { ...HEAT, change: (summary) => { summary.solveRecord.equations.residual = 0.5; }, goal: { maxTemperatureC: 1000 } }, "undecided"],
    ["missed a shape", { ...VIBRATION, change: (summary) => { summary.convergedModeCount = 5; summary.modes.pop(); }, goal: { minFrequencyHz: 1 } }, "undecided"]
  ])("%s", (_name, asked, kind) => {
    const answer = askRun(asked);
    expect(answer.kind).toBe(kind);
    expectOneStory(answer, _name);
  });

  test("a failed solve is said first, with and without a goal", () => {
    const asked = askRun({ ...OVER_TIME, change: unbalanced, goal: { maxDisplacementMm: 1000 } });
    const [concern] = asked.checks.filter(({ state }) => state === "concern");
    expect(concern!.id).toBe("equilibrium");
    expect(asked.line).toBe(concern!.detail);
    expect(asked.buttons[0]).toEqual({ action: { id: "go_to", step: "supports" }, label: "Go to Supports" });
    expect(askRun({ ...OVER_TIME, change: unbalanced, goal: {} })).toMatchObject({ kind: "figures", line: concern!.detail });
  });

  test("a load that reaches nothing meets no goal", () => {
    const answer = askRun({ run: "dynamic5", change: (summary) => { summary.maxStress = 0; summary.maxDisplacement = 0; summary.safetyFactor = 0; } });
    expect(answer).toMatchObject({ kind: "undecided", buttons: [{ label: "Go to Loads" }] });
  });

  test("no shape at all is no number to judge", () => {
    const warning = "This load does not buckle the part. Buckling needs compression.";
    const answer = askRun({ run: "buckling", change: (summary) => { summary.modes = []; summary.convergedModeCount = 0; summary.warning = warning; } });
    expect(said(answer)).toBe(`Undecided. No buckling shape was found. | ${warning} [Go to Loads]`);
    expect(answer.goals[0]).toMatchObject({ found: "none", state: "open" });
  });

  test("a goal is not open where the part fails before it, whatever its figure", () => {
    const early = (summary: Changeable) => { summary.reference.yieldLoadFactor = 0.6; };
    expect(askRun({ run: "buckling5", goal: { minLoadFactor: 2 }, change: early })).toMatchObject({ kind: "no", goals: [{ found: "Yields", state: "missed", verdict: "no", readings: [], reasons: [] }] });
    const weak = (summary: Changeable) => { summary.modes[0].loadFactor = 0.8; };
    expect(askRun({ run: "buckling5", goal: { minLoadFactor: 0.5 }, change: weak }).goals[0]).toMatchObject({ found: "Buckles", state: "missed" });
    const answer = askRun({ run: "dynamic5All", change: timesTheLoad(14), goal: { maxDisplacementMm: 1000 } });
    expect(answer).toMatchObject({ kind: "no", goals: [{ found: "Yields", state: "missed", decides: false }] });
  });

  test("yielding before buckling is only open where a finer mesh keeps changing it", () => {
    const early = (summary: Changeable) => { summary.reference.yieldLoadFactor /= 25; };
    expect(askRun({ run: "buckling5", change: early, goal: { minLoadFactor: 2 } }).kind).toBe("no");
    const answer = askRun({ run: "buckling5", other: "buckling", change: early, goal: { minLoadFactor: 2 } });
    expect(answer).toMatchObject({ kind: "undecided", sentence: "The material yields somewhere under this load, at 0.805 of it.", line: "What yields grows with a finer mesh, so it can be a sharp corner or a support edge." });
    expect(answer.checks.find(({ id }) => id === "meshes")).toMatchObject({ state: "open", value: "Yielding changes by 13%" });
    expect(answer.goals[0]!.state).not.toBe("met");
    // Far above the load it changes nothing.
    expect(askRun({ run: "buckling5", other: "buckling", goal: { minLoadFactor: 1 } }).checks.find(({ id }) => id === "meshes")!.state).toBe("ok");
    const thick = (summary: Changeable) => { summary.modes[0].loadFactor *= 100; };
    expect(askRun({ run: "buckling5", goal: { minLoadFactor: 18.5 }, change: thick }).kind).toBe("probably");
    expect(askRun({ run: "buckling5", other: "buckling", goal: { minLoadFactor: 18.5 }, change: thick })).toMatchObject({ kind: "undecided", line: answer.line });
  });

  test("a sure miss is told, also where the strength is undecided", () => {
    expect(askRun({ run: "harmonicLow", goal: { maxDisplacementMm: 0.1 } }).kind).toBe("no");
    expect(askRun({ run: "harmonicLow", goal: { maxDisplacementMm: 100 } }).sentence).toContain("the material yields");
    expect(askRun({ run: "dynamic5", change: timesTheLoad(9) }).sentence).toBe("Safety factor 1.148 away from the edge of the support at the worst saved moment, asked 2.");
  });
});

/* ---- What a second mesh is ---- */

describe("another mesh of the same setup", () => {
  const goal = { minFrequencyHz: 25 };
  const setup = setupOf({ run: "modal5", goal });
  const summary = summaryOf("modal5");
  const heavier = damping({ modeCount: 7 })(setup.study);
  const now = recordOf("modal5", setup, "run-now");
  const answerWith = (...records: ReturnType<typeof recordOf>[]) => analysisAnswerFor({
    ...setup,
    project: [...records, now].reduce(withRunRecord, setup.project),
    result: { runId: "run-now", summary, fields: [], variants: [], variantRefs: [], activeVariantId: "", outdatedBy: null }
  })!;
  const onPreset = (preset: "coarse" | "medium") => ({ ...setup, study: { ...setup.study, meshSettings: { preset, status: "not_started" } } as Study });
  const other = recordOf("modal", onPreset("coarse"));

  test("is found under another preset, however many runs lie between", () => {
    expect(answerWith(other).kind).toBe("yes");
    const between = Array.from({ length: 18 }, (_, index) => recordOf("modal5", setup, `run-${index}`));
    expect(answerWith(other, ...between).kind).toBe("yes");
    // The history keeps the newest 20 runs of a study.
    expect(answerWith(other, ...between, recordOf("modal5", setup, "run-18"), recordOf("modal5", setup, "run-19")).kind).toBe("probably");
  });

  test.each<[string, ReturnType<typeof recordOf>[]]>([
    ["a changed setup", [recordOf("modal", { ...setup, study: heavier })]],
    ["another study", [{ ...other, studyId: "study-other" }]],
    ["a record of an earlier version", [{ ...other, setupFingerprint: undefined }, { ...other, runId: "run-older", mesh: { nodes: 10, elements: 100 } }]],
    ["other elements", [{ ...other, mesh: { ...other.mesh!, elementType: "Tet4" } }]],
    ["the same run once more", [recordOf("modal5", setup, "run-before")]]
  ])("is not %s", (_name, records) => {
    expect(answerWith(...records)).toMatchObject({ kind: "probably", line: "It was solved on one mesh only." });
  });

  test("is not one of almost the same size, and then the next run takes a size that differs", () => {
    const alike = [{ ...other, mesh: { ...other.mesh!, elements: 6_000 } }];
    expect(answerWith(...alike)).toMatchObject({ kind: "probably", line: "The meshes of its runs are nearly the same size, so they show nothing about each other." });
    // The cells of the column are longer along it, and a size from their longest side came out coarser, or alike once more.
    const medium = onPreset("medium");
    const { buttons } = analysisAnswerFor({ ...medium, project: [...alike, now].reduce(withRunRecord, setup.project), result: { runId: "run-now", summary, fields: [], variants: [], variantRefs: [], activeVariantId: "", outdatedBy: null } })!;
    expect(buttons).toEqual([{ action: { id: "run_on_mesh", preset: "medium", targetSizeMm: expect.any(Number) }, label: expect.stringMatching(/^Run with [\d.]+ mm elements$/) }]);
    const { action } = buttons[0]!;
    const elements = (meshSettings: Pick<Study["meshSettings"], "preset" | "targetSizeMm">) => structuredBlockGrid(setup.displayModel, { ...medium.project.studies[0]!, meshSettings: { ...meshSettings, status: "not_started" } }).elements;
    expect(elements(action as { preset: "medium"; targetSizeMm: number })).toBeGreaterThan(1.1 ** 3 * elements({ preset: "medium" }));
  });

  test("is not a record from a project file, which can be run again", () => {
    expect(answerWith({ ...other, importedFromFile: true })).toMatchObject({
      kind: "probably", line: "The run on the other mesh came with a project file. Run it again to compare.",
      buttons: [{ action: { id: "run_on_mesh", preset: "coarse" }, label: "Run with the coarse mesh" }]
    });
    // A typed size is not read back from its text.
    expect(answerWith({ ...recordOf("modal", setup), importedFromFile: true }).buttons).toEqual([{ action: { id: "use_finer_mesh" }, label: "Run with 3.5 mm elements" }]);
    // One of this computer that is too poorly shaped is the nearer reason.
    expect(answerWith({ ...other, importedFromFile: true }, { ...other, runId: "run-poor", mesh: { ...other.mesh!, flaggedElements: 400 } }).line).toBe("The other mesh has too many poorly shaped elements to compare with.");
  });

  test("shows nothing while too many of its elements are poorly shaped", () => {
    const poor = { ...other, mesh: { ...other.mesh!, flaggedElements: 400 } };
    expect(answerWith(poor)).toMatchObject({ kind: "probably", line: "The other mesh has too many poorly shaped elements to compare with." });
    const { line } = askRun({ ...VIBRATION, goal, change: (changed) => { changed.solveRecord.mesh.flaggedElements = 3_000; } });
    expect(line).toBe("This mesh has too many poorly shaped elements to compare it with another.");
  });

  test("may be the finer one, and then this one is the less certain", () => {
    const close = { minFrequencyHz: 30.9 };
    const coarse = { ...onPreset("medium"), study: { ...onPreset("medium").study, goal: close } as Study };
    const answer = analysisAnswerFor({
      ...coarse,
      project: withRunRecord(coarse.project, recordOf("modal5", coarse, "run-fine")),
      result: { runId: "run-now", summary: summaryOf("modal"), fields: [], variants: [], variantRefs: [], activeVariantId: "", outdatedBy: null }
    })!;
    expect(answer.kind).toBe("undecided");
    expect(answer.checks[0]).toMatchObject({ id: "meshes", state: "open", detail: "Runs on 5,915 and 13,195 nodes with the same setup. What is asked for hardly changes." });
  });
});

/* ---- Everything around the goals ---- */

describe("whose result it is", () => {
  test("nothing was run yet", () => {
    const { project, study, displayModel } = setupOf({ run: "buckling5" });
    expect(analysisAnswerFor({ project, study, displayModel, result: null })).toMatchObject({ kind: "not_run", goal: { minLoadFactor: 3 }, isStartingGoal: true, buttons: [{ action: { id: "run" } }] });
    const still = setupOf({ run: "yieldFine" });
    expect(analysisAnswerFor({ ...still, result: null })).toBeNull();
  });

  test("a plain static run is not judged here", () => {
    expect(askRun({ run: "yieldFine", change: (summary) => { delete summary.nonlinear; } })).toBeNull();
  });

  test.each([
    [{ kind: "local_estimate", solver: "opencae-local-heuristic" }, "Estimate, not FEA"],
    [{ kind: "local_estimate", solver: "opencae-core-preview-sdof", meshSource: "structured_block_proxy", resultSource: "computed_preview" }, "Preview (coarse proxy)"],
    [{ kind: "analytical_benchmark", solver: "analytical" }, "Analytical benchmark"]
  ])("$kind keeps its own label and gets no word", (origin, label) => {
    const answer = askRun({ run: "buckling5", goal: { minLoadFactor: 1 }, change: (summary) => { summary.provenance = { solverVersion: "0.1.0", meshSource: "actual_volume_mesh", resultSource: "computed", units: "mm-N-s-MPa", ...origin }; } });
    expect(answer).toMatchObject({ kind: "about", word: label, sentence: "Buckles at 2.778 times the load.", goals: [{ label: "Times the load before it buckles", found: "Not judged", asked: "1", state: "open" }] });
    expect(answer.goals[0]).not.toHaveProperty("value");
  });

  test("a result from a project file is confirmed by a run only", () => {
    const answer = askRun({ run: "modal5", goal: { minFrequencyHz: 25 }, change: (summary) => { summary.provenance.importedFromFile = true; } });
    expect(answer).toMatchObject({ kind: "probably", buttons: [{ action: { id: "run_again" } }] });
    expect(answer.line).toBe("This result came with a project file. Run it again to confirm it.");
  });

  test("an outdated one says what it was before the change, and holds no goal", () => {
    const answer = askRun({ ...VIBRATION, goal: { minFrequencyHz: 25 }, result: { outdatedBy: "The material changed since this run." } });
    expect(answer).toMatchObject({
      kind: "outdated", word: "Outdated", sentence: "The material changed since this run.",
      line: "Before the change: Yes. Lowest natural frequency 30.92 Hz, asked at least 25 Hz.",
      buttons: [{ action: { id: "run_again" } }]
    });
    expect(answer.goals.map(({ state }) => state)).toEqual(["open"]);
  });

  test("an outdated one is compared by the setup it solved, not by the one there is now", () => {
    const setup = setupOf({ run: "modal5", goal: { minFrequencyHz: 25 } });
    const changed = damping({ modeCount: 7 })(setup.study);
    const project = [recordOf("modal", { ...setup, study: changed }), recordOf("modal5", setup, "run-now")].reduce(withRunRecord, setup.project);
    const answer = analysisAnswerFor({ ...setup, project, study: changed, result: { runId: "run-now", summary: summaryOf("modal5"), fields: [], variants: [], variantRefs: [], activeVariantId: "", outdatedBy: "The settings changed since this run." } })!;
    expect(answer.line).toMatch(/^Before the change: Probably\./);
  });
});

describe("damping", () => {
  const measured = damping({ dampingRatio: 0.02, dampingMeasured: true });

  test("that was measured leaves nothing open", () => {
    expect(said(askRun({ ...RESPONSE, study: measured, goal: { maxDisplacementMm: 3 } }))).toBe("Yes. Moves 1.242 mm at 600.8 Hz, asked at most 3 mm. | Two meshes agree within 0.12%.");
    expect(said(askRun({ ...RESPONSE, study: measured, goal: { maxDisplacementMm: 1 } }))).toBe("No. Moves 1.242 mm at 600.8 Hz, asked at most 1 mm. | That is with the measured damping of 2%.");
    expect(askRun({ run: "harmonicHalf", study: damping({ dampingRatio: 0.005, dampingMeasured: true }) }).kind).toBe("no");
    // The study says another value by now than the run used.
    expect(askRun({ ...RESPONSE, study: damping({ dampingRatio: 0.01, dampingMeasured: true }), goal: { maxDisplacementMm: 3 } }).kind).toBe("undecided");
  });

  test("changes nothing away from a natural frequency", () => {
    const answer = askRun({ ...RESPONSE, goal: { maxDisplacementMm: 1 }, change: (summary) => { summary.frequencyResponse.peakFrequencyHz = 300; } });
    expect(answer).toMatchObject({ kind: "no", line: "It is not at a natural frequency, so damping changes little there." });
  });

  test("bears on every later swing, unlike on the first", () => {
    const later = (summary: Changeable) => { summary.transient.peakDisplacementTimeSeconds = 0.08; };
    expect(askRun({ ...OVER_TIME, change: later, goal: { maxDisplacementMm: 12 } })).toMatchObject({ kind: "undecided", line: "With less damping it could miss. The 2% is an assumption." });
    expect(askRun({ ...OVER_TIME, change: later, goal: { maxDisplacementMm: 100 } }).kind).toBe("probably");
    expect(askRun({ ...OVER_TIME, change: later, goal: { maxDisplacementMm: 10 } })).toMatchObject({ kind: "undecided", line: "Damping can change this. The 2% is an assumption." });
    expect(askRun({ ...OVER_TIME, change: later, goal: { maxDisplacementMm: 1 } }).kind).toBe("no");
  });

  test("is judged for the strength by its own worst moment", () => {
    const late = { fields: momentsWith(8.0184003, 0.08) };
    expect(askRun({ ...OVER_TIME, goal: { safetyFactor: 10.4 }, result: late }).kind).toBe("undecided");
    expect(askRun({ ...OVER_TIME, goal: { maxDisplacementMm: 12 }, result: late }).kind).toBe("probably");
  });

  test("can turn a part that only just yields, unless it was measured", () => {
    const justYields: AskedRun = { run: "dynamic5", goal: {}, change: timesTheLoad(10.5) };
    expect(said(askRun(justYields))).toBe("Undecided. The material yields under this load, at 0.984 of it. | Damping can change this. The 2% is an assumption. [Enter the damping]");
    expect(askRun({ ...justYields, study: damping({ dampingRatio: 0.02, dampingMeasured: true }) }).kind).toBe("no");
  });
});

test("stress at a support edge or a corner is no yes until there is ample room", () => {
  const everyMoment = (summary: Changeable) => { summary.transient.outputInterval = 0.001; };
  const asked = (safetyFactor: number) => askRun({ ...OVER_TIME, change: everyMoment, study: damping({ dampingRatio: 0.02, dampingMeasured: true }), goal: { safetyFactor }, result: { fields: momentsWith(8.0184003, 0.016) } });
  expect(asked(2)).toMatchObject({ kind: "probably", line: "The highest stress sits at the edge of the support. What that edge reads grows with every finer mesh." });
  expect(asked(0.5).kind).toBe("yes");
});

test("a run in which nothing yields stays with the static answer, except for the strain it was asked", () => {
  const elastic = (summary: Changeable) => { summary.nonlinear.plasticity = { maxPlasticStrain: 0, yieldedElements: 0, elementCount: 7875 }; summary.safetyFactor = 5; };
  expect(askRun({ run: "yieldFine", change: elastic })).toBeNull();
  expect(said(askRun({ run: "yieldFine", change: elastic, goal: { maxPlasticStrain: 0.02 } }))).toBe("Probably. Carries the whole load, with 0% permanent strain, asked at most 2%. | It was solved on one mesh only. [Run with the ultra mesh]");
});

describe("where the run does not keep the rest of the part apart", () => {
  const without = (peakSite?: string) => (summary: Changeable) => {
    delete summary.solveRecord.stress.regions;
    summary.solveRecord.stress.peakSite = peakSite;
  };

  test("a miss at a support edge or at an unknown place is undecided", () => {
    for (const site of ["support_edge", "inside_corner", undefined]) {
      const answer = askRun({ ...OVER_TIME, goal: { safetyFactor: 12 }, change: without(site) });
      expect(answer.kind).toBe("undecided");
      expect(answer.line).toContain("not known");
    }
    expect(askRun({ ...OVER_TIME, goal: { safetyFactor: 12 }, change: without("elsewhere") }).kind).toBe("no");
  });

  test("so is yielding there", () => {
    const yields = (site?: string) => (summary: Changeable) => { timesTheLoad(12)(summary); without(site)(summary); };
    expect(askRun({ run: "dynamic5", change: yields("support_edge") }).line).toBe("What that edge reads grows with every finer mesh. What the rest of the part has is not known.");
    expect(askRun({ run: "dynamic5", change: yields() }).kind).toBe("undecided");
    expect(askRun({ run: "dynamic5", change: yields("elsewhere") }).kind).toBe("no");
  });
});

describe("what a run says of every step", () => {
  /** As a run is that looked at the stress of every time step. */
  const followed = (summary: Changeable) => {
    summary.transient.peakStressTimeSeconds = 0.017;
    summary.solveRecord.stress.worstMomentSeconds = 0.017;
    summary.solveRecord.stress.regions.rest.timeSeconds = 0.018;
  };
  const measured = (study: Study) => ({ ...study, solverSettings: { ...study.solverSettings, dampingMeasured: true } }) as Study;
  const overAllSteps = (goal: StudyGoal, more: (summary: Changeable) => void = () => {}) => askRun({ run: "dynamic5", other: "dynamic", goal, study: measured, change: (summary) => { followed(summary); more(summary); } });

  test("stress that was looked at in every step leaves nothing open between the saved moments", () => {
    const yes = overAllSteps({ safetyFactor: 0.8 });
    expect(said(yes)).toMatch(/^Yes\. Safety factor 8\.018 at the worst moment, 0\.017 s, asked 0\.8\. \| Two meshes agree within \d/);
    expect(yes.checks.map(({ id }) => id)).not.toContain("between");
    expect(said(overAllSteps({}))).toContain("safety factor 10.33 away from the edge of the support at the worst moment.");
    // Close to the goal it is the edge that keeps it open now, and no longer the moments in between.
    expect(overAllSteps({ safetyFactor: 9 })).toMatchObject({ kind: "undecided", line: expect.stringMatching(/^Only the edge of the support misses it/) });
    expect(overAllSteps({ safetyFactor: 12 }).kind).toBe("no");
  });

  test("a part that yields away from the edge does so at its own moment", () => {
    const { kind, line, limit } = overAllSteps({}, timesTheLoad(12));
    expect([kind, line]).toEqual(["no", "This is away from the edge of the support, at 0.018 s."]);
    expect(limit).toMatchObject({ timeSeconds: 0.018, place: { region: "rest", timeSeconds: 0.018 } });
  });

  const history = [0.2, 0.4, 0.6, 0.8, 0.85, 1].map((loadFraction, step) => ({ loadFraction, maxDisplacement: 14 * loadFraction, maxPlasticStrain: [0, 0.001, 0.004, 0.03, 0.09, 0.588][step] }));
  const peak = (strain: number) => ({ strain, pointMm: [1, 2, 3] });
  /** The largest strain sits in this region, and the rest of the part has this much on every mesh. */
  const strainAt = (region: "corner" | "held_edge" | "rest", steps = history, rest = 0.00124) => (summary: Changeable) => {
    const { maxPlasticStrain } = summary.nonlinear.plasticity;
    const share = region === "rest" ? 1 : rest / steps.at(-1)!.maxPlasticStrain!;
    summary.nonlinear.loadStepHistory = steps;
    summary.solveRecord.plasticStrain = {
      rest: { strain: rest, pointMm: [4, 5, 6] },
      [region]: peak(maxPlasticStrain),
      restSteps: steps.map(({ maxPlasticStrain: strain = 0 }) => share * strain)
    };
  };

  test("the load steps say at which load the strain passes a limit", () => {
    const passes = "It passes 5% between 80% and 85% of the load.";
    const stretched = askRun({ run: "yield17000", goal: { maxPlasticStrain: 0.01 }, change: strainAt("rest") });
    expect(stretched).toMatchObject({ kind: "no", line: "It passes 1% between 60% and 80% of the load. It stretches more than this calculation can follow." });
    expect(stretched.checks.find(({ id }) => id === "stretch")!.detail).toContain(passes);
    expect(askRun({ run: "yield17000", goal: {}, change: strainAt("rest") }).line).toBe(`It stretches more than this calculation can follow, so the numbers past yielding do not hold. ${passes}`);
    // One step up to the full load says nothing about where.
    expect(askRun({ run: "yield17000", goal: {}, change: strainAt("rest", history.slice(-1)) }).line).toBe("It stretches more than this calculation can follow, so the numbers past yielding do not hold.");
    expect(askRun({ run: "yield17000", goal: { maxPlasticStrain: 0.01 }, change: strainAt("rest", history.slice(-1)) }).line).toBe("It stretches more than this calculation can follow.");
    expect(askRun({ run: "yield17000", goal: { maxPlasticStrain: 0.0005 }, change: strainAt("rest", history.slice(1)) }).line).toContain("It passes 0.05% within the first 40% of the load.");
  });

  test("a part that is pushed through the whole load after it let go has given way", () => {
    // At 90% the movement still says little, the last step says it all.
    const letGo = [[0.8, 1.289, 0.0177], [0.9, 2.085, 0.0597], [1, 173.8, 9.36]].map(([loadFraction, maxDisplacement, maxPlasticStrain]) => ({ loadFraction: loadFraction!, maxDisplacement: maxDisplacement!, maxPlasticStrain }));
    const asked = (steps: typeof letGo, region: "corner" | "rest" = "rest", rest?: number) => askRun({ run: "yield17000", goal: { maxDisplacementMm: 1.5 }, change: strainAt(region, steps, rest) });
    const early = { loadFraction: 0.4, maxDisplacement: 0.2, maxPlasticStrain: 0 };
    const answer = asked([early, ...letGo]);
    expect(answer).toMatchObject({ kind: "no", figuresAreUnreal: true, sentence: "Gives way before the full load, at 90% of it at the latest.", goals: [{ found: "Gives way", state: "missed" }], limit: { found: "At least 80%, less than 90% of the load" } });
    expect(answer.checks.find(({ id }) => id === "load_carried")).toMatchObject({ state: "open", value: "At least 80%, less than 90%" });
    expect(answer.checks.map(({ id }) => id)).not.toContain("stretch");
    expect(asked([early, letGo[0]!, letGo[2]!]).sentence).toBe("Gives way before the full load, past 80% of it.");
    // A support that is moved by hand strains the part as far, but does not run away.
    expect(asked(history).figuresAreUnreal).toBe(false);
    // Nor does a strain that only the mesh at a corner drives up say that anything gives way.
    expect(asked([early, ...letGo], "corner", 0.02).figuresAreUnreal).toBe(false);
  });

  test("a run that stopped says what its last steps tell, and offers more of them once", () => {
    const stopped = (last: number, loadSteps?: number) => askRun({
      run: "yieldFine", goal: {},
      study: (study) => ({ ...study, solverSettings: { ...study.solverSettings, yielding: true, loadSteps } }) as Study,
      change: (summary) => {
        Object.assign(summary.nonlinear, { loadFraction: 0.5, loadStepHistory: [{ loadFraction: 0.4, maxDisplacement: 0.4, maxPlasticStrain: 0 }, { loadFraction: 0.5, maxDisplacement: last, maxPlasticStrain: 0.007 }] });
        summary.nonlinear.plasticity.maxPlasticStrain = 0.007;
      }
    });
    const labels = (answer: AnalysisAnswer) => answer.buttons.map(({ label }) => label);
    expect(stopped(0.6)).toMatchObject({ kind: "undecided", line: "Whether the part gives way there is not known." });
    expect(labels(stopped(0.6))).toEqual(["Run in 40 load steps"]);
    expect(labels(stopped(0.6, 40))).toEqual(["Go to Loads"]);
    expect(stopped(3)).toMatchObject({ kind: "undecided", line: expect.stringMatching(/^The part probably gives way there/), buttons: [{ label: "Go to Loads" }] });
    // A no by the goal takes that line, and the check says it still.
    const carried = (last: number) => stopped(last).checks.find(({ id }) => id === "load_carried")!.detail;
    expect([carried(0.6), carried(3)].map((detail) => detail.includes("The part probably gives way there"))).toEqual([false, true]);
  });

  describe("a run that stopped after it had passed its goal", () => {
    type Steps = Array<[loadFraction: number, maxDisplacement: number, maxPlasticStrain: number]>;
    const GROWS: Steps = [[0.25, 0.5, 0], [0.5, 1, 0.002], [0.875, 2.4, 0.02]];
    const stopped = (goal: StudyGoal, { steps = GROWS, region = "rest", study, more }: { steps?: Steps; region?: "corner" | "rest"; study?: (study: Study) => Study; more?: (summary: Changeable) => void } = {}) => askRun({
      run: "yieldFine", goal, study,
      change: (summary) => {
        const [loadFraction, maxDisplacement, strain] = steps.at(-1)!;
        summary.maxDisplacement = maxDisplacement;
        summary.nonlinear.loadFraction = loadFraction;
        summary.nonlinear.plasticity.maxPlasticStrain = strain;
        strainAt(region, steps.map(([share, moved, strained]) => ({ loadFraction: share, maxDisplacement: moved, maxPlasticStrain: strained })), region === "rest" ? strain : 0.001)(summary);
        more?.(summary);
      }
    });
    const undecided = { kind: "undecided", sentence: "Solved up to 87.5% of the load only.", goals: [{ found: "Not judged", state: "open", decides: false }] };

    test("misses a movement that only grows with the load", () => {
      expect(stopped({ maxDisplacementMm: 1.5 })).toMatchObject({
        kind: "no", figuresAreUnreal: true,
        sentence: "Moves 2.4 mm at 87.5% of the load already, asked at most 1.5 mm.",
        line: "It passes 1.5 mm between 50% and 87.5% of the load.",
        goals: [{ found: "2.4 mm", state: "missed", decides: true, loadFraction: 0.875 }]
      });
    });

    test("misses a permanent strain of the rest of the part, which never goes back", () => {
      expect(stopped({ maxPlasticStrain: 0.01 })).toMatchObject({
        kind: "no",
        sentence: "Has 2% permanent strain at 87.5% of the load already, asked at most 1%.",
        line: "It passes 1% between 50% and 87.5% of the load."
      });
    });

    test("says nothing of a goal that it still meets", () => {
      expect(stopped({ maxDisplacementMm: 5 })).toMatchObject(undecided);
      expect(stopped({ maxDisplacementMm: 1.5, maxPlasticStrain: 0.05 }).goals).toMatchObject([{ key: "maxDisplacementMm", state: "missed" }, { key: "maxPlasticStrain", found: "Not judged", state: "open" }]);
    });

    test.each<[string, Parameters<typeof stopped>[0], Parameters<typeof stopped>[1]]>([
      ["a miss that a finer mesh could turn", { maxDisplacementMm: 2.39 }, {}],
      ["a movement that slowed down", { maxDisplacementMm: 1.5 }, { steps: [[0.25, 1, 0], [0.5, 1.9, 0.002], [0.875, 2.4, 0.02]] }],
      ["one step, which has no direction", { maxDisplacementMm: 1.5 }, { steps: GROWS.slice(-1) }],
      ["a support that moves the part", { maxDisplacementMm: 1.5 }, { study: (study) => ({ ...study, constraints: [...study.constraints, { ...study.constraints[0]!, id: "moved", type: "prescribed_displacement", parameters: { component: "z", value: 1 } }] }) as Study }],
      ["a temperature, which can pull the part back", { maxDisplacementMm: 1.5 }, { study: (study) => ({ ...study, loads: [...study.loads, { ...study.loads[0]!, id: "warm", type: "temperature", parameters: { value: 80, units: "degC" } }] }) as Study }],
      ["a strain at the corner alone", { maxPlasticStrain: 0.01 }, { region: "corner" }]
    ])("stays undecided for %s", (_name, goal, how) => {
      expect(stopped(goal, how)).toMatchObject(undecided);
    });

    test("stays undecided where the solve itself failed", () => {
      expect(stopped({ maxDisplacementMm: 1.5 }, { more: (summary) => { summary.solveRecord.equations.equilibriumError = 0.4; } })).toMatchObject({ kind: "undecided", goals: [{ found: "Not judged" }] });
    });

    describe("of two load cases", () => {
      const summary = (loadFraction: number, maxDisplacement: number, steps: Steps) => {
        const own = summaryOf("yieldFine") as Changeable;
        own.maxDisplacement = maxDisplacement;
        own.nonlinear.loadFraction = loadFraction;
        own.nonlinear.loadStepHistory = steps.map(([share, moved, strain]) => ({ loadFraction: share, maxDisplacement: moved, maxPlasticStrain: strain }));
        return own as unknown as StructuralResultSummary;
      };
      /** `onOtherMesh` moved there under the whole load in one of the cases. */
      const asked = (light: number, { heavy = 0.5, onOtherMesh }: { heavy?: number; onOtherMesh?: { caseName: string; moved: number } } = {}) => {
        const variants = [["light", summary(1, light, [[0.5, light / 2, 0], [1, light, 0.002]])], ["heavy", summary(0.5, heavy, [[0.25, heavy / 2, 0], [0.5, heavy, 0.002]])]] as const;
        const listed = variants.map(([id, own]) => ({ id, name: id === "light" ? "Light" : "Heavy", kind: "case" as const, summary: own, fields: [] }));
        const withOther = (project: Project) => {
          const other = recordOf("yieldMedium", setupOf({ run: "yieldMedium" }), "run-other", (own) => { own.maxDisplacement = onOtherMesh!.moved; });
          return withRunRecord(project, { ...other, caseName: onOtherMesh!.caseName });
        };
        return askRun({ run: "yieldFine", goal: { maxDisplacementMm: 1.5 }, ...(onOtherMesh ? { project: withOther } : {}), result: { variants: listed, variantRefs: listed.map(({ id, name, kind }) => ({ id, name, kind })), activeVariantId: "light", summary: listed[0]!.summary } });
      };
      const open = { kind: "undecided", sentence: "Solved up to 50% of the load only for Heavy." };
      const missedBy = (variantId: string) => ({ kind: "no", goals: [{ place: { variantId }, decides: true }] });

      test("speaks for the study where one has passed the goal", () => {
        expect(asked(1.1)).toMatchObject(open);
        expect(asked(3)).toMatchObject({ ...missedBy("light"), sentence: expect.stringContaining("for Light and moves 3 mm, asked at most 1.5 mm.") });
      });

      test("speaks by the worse one where both have passed it", () => {
        expect(asked(3, { heavy: 2.4 })).toMatchObject(missedBy("light"));
        expect(asked(2, { heavy: 2.4 })).toMatchObject({ ...missedBy("heavy"), sentence: "Moves 2.4 mm for Heavy at 50% of the load already, asked at most 1.5 mm." });
      });

      test("is only sure of a miss that another mesh does not speak against", () => {
        const light = (moved: number) => asked(1.7, { onOtherMesh: { caseName: "Light", moved } });
        expect(light(1.72)).toMatchObject(missedBy("light"));
        // Two meshes this far apart leave room on both sides.
        for (const moved of [1.35, 2.2]) expect(light(moved)).toMatchObject(open);
        // Under the whole load it moved less there than here under half of it.
        expect(asked(1.1, { heavy: 1.7, onOtherMesh: { caseName: "Heavy", moved: 1.35 } })).toMatchObject(open);
        expect(asked(1.1, { heavy: 1.7, onOtherMesh: { caseName: "Heavy", moved: 9 } })).toMatchObject(missedBy("heavy"));
      });
    });
  });

  const upTo80 = history.slice(0, 4);

  test("a strain that only the corner or edge passes is undecided", () => {
    const asked = (region: "corner" | "held_edge") => askRun({ ...YIELDING, goal: { maxPlasticStrain: 0.005 }, change: strainAt(region, upTo80) });
    const place = { region: "corner", pointMm: [1, 2, 3], quantity: { resultMode: "plastic_strain" } };
    const atCorner = asked("corner");
    expect(atCorner).toMatchObject({ kind: "undecided", line: "Only the sharp corner passes it, and what that reads grows with every finer mesh. The rest has 0.124%.", goals: [{ value: 0.012398145, place }] });
    expect(atCorner.buttons.map(({ label }) => label)).toEqual(["Judge by movement", "Use a part with fillets"]);
    expect(atCorner.checks.find(({ id }) => id === "spot")).toMatchObject({ state: "open", value: "Sharp inside corner", button: { action: { id: "show_where", place }, label: "Show where" } });
    // Fillets do nothing for a support.
    const atEdge = asked("held_edge");
    expect(atEdge.checks.find(({ id }) => id === "spot")).toMatchObject({ value: "Edge of the support" });
    expect(atEdge).toMatchObject({ kind: "undecided", buttons: [{ label: "Judge by movement" }] });
    expect(atEdge.goals[0]!.reasons.flatMap(({ buttons }) => buttons.map(({ label }) => label))).not.toContain("Use a part with fillets");
  });

  test("a strain that the rest of the part passes too is a no, by the rest", () => {
    // The corner has 1.24%.
    const answer = askRun({ ...YIELDING, goal: { maxPlasticStrain: 0.003 }, change: strainAt("corner", upTo80, 0.0062) });
    expect(said(answer)).toBe("No. Carries the whole load, with 0.62% permanent strain away from the sharp corner, asked at most 0.3%. | It passes 0.3% between 60% and 80% of the load. That does not even count the sharp corner.");
    expect(answer.goals[0]).toMatchObject({ state: "missed", place: { region: "rest", pointMm: [4, 5, 6], quantity: { resultMode: "plastic_strain" } } });
    // The other mesh is compared by the rest as well, not by the corner.
    expect(answer.goals[0]!.meshes.map(({ value }) => value)).toEqual([0.0062, 0.0062]);
    expect(answer.checks.find(({ id }) => id === "spot")).toMatchObject({ state: "info", detail: "It sits at the sharp corner, where every finer mesh reads more, so it has no true value. Away from it the largest is 0.62%." });
    // Close to the limit a finer mesh can turn it.
    expect(askRun({ run: "yieldFine", goal: { maxPlasticStrain: 0.006 }, change: strainAt("corner", upTo80, 0.0062) })).toMatchObject({ kind: "undecided", line: "It is too close to the goal to tell on one mesh." });
    const past = askRun({ run: "yield17000", goal: { maxPlasticStrain: 0.01 }, change: strainAt("corner", history, 0.294) });
    expect(past).toMatchObject({ kind: "no", sentence: "Permanent strain 29.4% away from the sharp corner, asked at most 1%." });
  });

  test("a strain away from corners and edges is judged like any other value", () => {
    expect(askRun({ run: "yieldFine", goal: { maxPlasticStrain: 0.003 }, change: strainAt("rest", upTo80) })).toMatchObject({ kind: "no", line: "It passes 0.3% between 40% and 60% of the load." });
    const elsewhere = askRun({ ...YIELDING, goal: { maxPlasticStrain: 0.02 }, change: strainAt("rest", upTo80) });
    expect(elsewhere.checks.find(({ id }) => id === "spot")).toMatchObject({ state: "ok", value: "Away from sharp corners" });
    expect(elsewhere.reasons.join(" ")).not.toContain("no settled value");
    expect(elsewhere.goals[0]!.meshes).toHaveLength(2);
  });
});

describe("where the rest of the part misses the goal as well as the edge", () => {
  const measured = damping({ dampingRatio: 0.02, dampingMeasured: true });
  const later = (summary: Changeable) => {
    summary.solveRecord.stress.worstMomentSeconds = 0.017;
    summary.solveRecord.stress.regions.rest.timeSeconds = 0.018;
  };

  test("it answers with its own factor, place and moment", () => {
    const { kind, sentence, goals: [goal] } = askRun({ ...OVER_TIME, study: measured, goal: { safetyFactor: 12 }, change: later });
    expect([kind, sentence]).toEqual(["no", "Safety factor 10.33 away from the edge of the support at the worst saved moment, 0.018 s, asked 12."]);
    expect(goal).toMatchObject({ value: 10.333018, timeSeconds: 0.018, place: { region: "rest", pointMm: [0, 5, 15], timeSeconds: 0.018 } });
    expect(goal!.meshes.map(({ value }) => value)).toEqual([10.174339, 10.333018]);
    // The edge alone misses this one, and holds its own moment.
    expect(askRun({ ...OVER_TIME, study: measured, goal: { safetyFactor: 9 }, change: later }).goals[0]).toMatchObject({ value: 8.0184003, timeSeconds: 0.017, place: { region: "held_edge" } });
  });

  test("the damping and the mesh have only to make up for what the rest lacks", () => {
    // By 1.6%, where the edge misses by a quarter.
    expect(said(askRun({ ...OVER_TIME, goal: { safetyFactor: 10.5 } }))).toBe("Undecided. Safety factor 10.33 away from the edge of the support at the worst saved moment, asked 10.5. | It is too close to the goal: a finer mesh could still change the word. [Run with 3.5 mm elements / Enter the damping]");
    const alike = (summary: Changeable) => { summary.solveRecord.stress.regions.rest.safetyFactor = 10.3; };
    expect(askRun({ ...OVER_TIME, goal: { safetyFactor: 10.5 }, change: alike })).toMatchObject({ kind: "undecided", line: "Damping can change this. The 2% is an assumption." });
    expect(askRun({ ...OVER_TIME, study: measured, goal: { safetyFactor: 10.5 }, change: alike }).kind).toBe("no");
    expect(askRun({ ...OVER_TIME, goal: { safetyFactor: 11 }, change: alike }).kind).toBe("no");
  });

  test("of several load cases one whose rest misses speaks before one of which only the edge does", () => {
    const solved = (id: string, edge: number, rest: number): RunVariantResult => ({ id: `case:${id}`, name: id, kind: "case", caseId: id, fields: [], summary: summaryOf("dynamic5", (summary) => {
      summary.safetyFactor = Math.min(edge, rest);
      Object.assign(summary.solveRecord.stress.regions, { held_edge: { ...summary.solveRecord.stress.regions.held_edge, safetyFactor: edge }, rest: { ...summary.solveRecord.stress.regions.rest, safetyFactor: rest } });
    }) });
    const variants = [solved("Lift", 1.5, 6), solved("Push", 2, 3)];
    const answer = askRun({ run: "dynamic5", study: measured, goal: { safetyFactor: 4 }, result: { variants, variantRefs: variants.map(({ id, name, kind }) => ({ id, name, kind })), activeVariantId: variants[0]!.id, summary: variants[0]!.summary } });
    expect(answer).toMatchObject({ kind: "no", sentence: "Safety factor 3 away from the edge of the support for Push at the worst saved moment, asked 4." });
    expect(answer.goals[0]!.cases).toMatchObject([{ caseName: "Push", found: "3", state: "missed", place: { region: "rest" } }, { caseName: "Lift", found: "1.5", state: "open", place: { region: "held_edge" } }]);
  });

  test("how often a run is saved does not say whether the movement still grows", () => {
    const answers = [0.001, 0.05].map((outputInterval) => askRun({ ...OVER_TIME, study: measured, goal: { maxDisplacementMm: 20 }, change: (summary) => {
      summary.transient.peakStressTimeSeconds = 0.017;
      summary.transient.peakDisplacementTimeSeconds = 0.06;
      summary.transient.outputInterval = outputInterval;
    } }));
    expect(answers[0]!.kind).toBe("yes");
    expect([answers[1]!.kind, answers[1]!.line, answers[1]!.checks]).toEqual([answers[0]!.kind, answers[0]!.line, answers[0]!.checks]);
  });
});

describe("several load cases", () => {
  const variant = (id: string, factor: number, moves = 1): RunVariantResult => ({
    id: `case:${id}`, name: id, kind: "case", caseId: id, fields: [],
    summary: summaryOf("dynamic5", (summary) => { timesTheLoad(factor)(summary); summary.maxDisplacement *= moves; })
  });
  const lift = variant("Lift", 1);
  const push = variant("Push", 2, 0.5);
  const ref = ({ id, name, kind }: RunVariantResult) => ({ id, name, kind });
  const asked = (goal: StudyGoal, variants = [lift, push], variantRefs = [lift, push].map(ref)) => askRun({ run: "dynamic5", goal, result: { variants, variantRefs, activeVariantId: lift.id, summary: lift.summary } });

  test("the one that does worst answers, by its name", () => {
    expect(asked({ safetyFactor: 3 }).sentence).toBe("Safety factor 4.009 for Push at the worst saved moment, asked 3.");
    expect(asked({ maxDisplacementMm: 5 }).sentence).toBe("Moves 10.92 mm for Lift at 0.016 s, asked at most 5 mm.");
    expect(asked({ safetyFactor: 3 }).goals[0]!.place).toMatchObject({ variantId: "case:Push", caseName: "Push", region: "held_edge" });
    expect(asked({}, [lift, variant("Push", 12)])).toMatchObject({ kind: "no", sentence: "The material yields under this load for Push, at 0.861 of it." });
  });

  test("all of them answer while only one is in memory, whichever that is", () => {
    const withSummary = (item: RunVariantResult) => ({ ...ref(item), persistedSeparately: true, summary: item.summary });
    for (const shown of [lift, push]) {
      const answer = (goal: StudyGoal) => askRun({ run: "dynamic5", goal, result: { variants: [shown], variantRefs: [lift, push].map(withSummary), activeVariantId: shown.id, summary: shown.summary } });
      expect(answer({ safetyFactor: 3 })).toMatchObject({ sentence: "Safety factor 4.009 for Push at the worst saved moment, asked 3.", goals: [{ place: { variantId: "case:Push" }, cases: [{ variantId: "case:Push" }, { variantId: "case:Lift" }] }] });
      expect(answer({ maxDisplacementMm: 5 }).sentence).toContain("for Lift");
      expect(answer({ safetyFactor: 3 }).checks.map(({ id }) => id)).not.toContain("cases");
    }
  });

  test("the one that yields is what the answer rests on, with its place and moment", () => {
    const yields = variant("Push", 12);
    (yields.summary as Changeable).solveRecord.stress.worstMomentSeconds = 0.016;
    expect(asked({ maxDisplacementMm: 100 }, [lift, yields])).toMatchObject({
      kind: "no", goals: [{ decides: false }],
      limit: { key: "safetyFactor", found: "0.861", timeSeconds: 0.016, place: { variantId: "case:Push", caseName: "Push", region: "rest", pointMm: [0, 5, 15] } },
      buttons: [{ action: { id: "show_where", place: { variantId: "case:Push" } } }]
    });
  });

  test("one of which nothing is known keeps a met goal open", () => {
    const answer = asked({ maxDisplacementMm: 12 }, [lift]);
    expect(answer).toMatchObject({ kind: "undecided", line: "What this load case gave is not known until it is shown. It can do worse.", buttons: [{ action: { id: "show_result", variantId: "case:Push" }, label: "Show Push" }, {}] });
    expect(asked({ maxDisplacementMm: 5 }, [lift]).kind).toBe("no");
  });
});

describe("in US units", () => {
  const us = (project: AskedRun["project"] extends ((value: infer P) => unknown) | undefined ? P : never) => ({ ...project, unitSystem: "US" as const });
  test.each<[AskedRun, string]>([
    [{ ...YIELDING, project: us, goal: { maxDisplacementMm: 2.54 } }, "Probably. Carries the whole load and moves 0.04455 in, asked at most 0.1 in. | It still changes by 3.7% from mesh to mesh. [Run with the ultra mesh]"],
    [{ ...HEAT, project: us, goal: { maxTemperatureC: 80 } }, `Yes. Warmest place 162.1 °F, asked at most 176 °F. | ${WARMED} Two meshes agree within 0.58%.`],
    [{ run: "heatAir20", project: us, study: toAir(20), goal: { maxTemperatureC: 110 } }, "Probably. Warmest place 223.2 °F, asked at most 230 °F. | It holds as long as the air takes at least about 3.36 BTU/(h·ft²·°F). 3.522 were typed in. [Change the value]"]
  ])("%#", (asked, sentence) => {
    expect(said(askRun(asked))).toBe(sentence);
  });
});

test("a movement stored in metres is the same movement", () => {
  const inMetres = (summary: Changeable) => { summary.maxDisplacement /= 1000; summary.maxDisplacementUnits = "m"; };
  expect(said(askRun({ ...OVER_TIME, goal: { maxDisplacementMm: 12 }, change: inMetres }))).toBe(said(askRun({ ...OVER_TIME, goal: { maxDisplacementMm: 12 } })));
});

test("temperatures stored in kelvin are the same temperatures", () => {
  const inKelvin = (summary: Changeable) => { summary.minTemperature += 273.15; summary.maxTemperature += 273.15; summary.temperatureUnits = "K"; };
  expect(said(askRun({ ...HEAT, goal: { maxTemperatureC: 80 }, change: inKelvin }))).toBe(said(askRun({ ...HEAT, goal: { maxTemperatureC: 80 } })));
});

test("rounding never makes a shortfall read as met", () => {
  expect(askRun({ run: "buckling", change: buckles(2.99996, 50) }).sentence).toBe("Buckles at just under 3 times the load, asked 3.");
});

test("loads count for the frequencies once buckling was looked at", () => {
  const asked: AskedRun = { ...VIBRATION, goal: { minFrequencyHz: 25 } };
  expect(askRun(asked).checks.find(({ id }) => id === "loads")!.state).toBe("info");
  const beside = askRun({ ...asked, project: (project) => {
    const { study } = setupOf({ run: "buckling" });
    return withRunRecord({ ...project, studies: [...project.studies, { ...study, id: "study-buckling" } as Study] }, { ...recordOf("buckling", setupOf({ run: "buckling" })), studyId: "study-buckling" });
  } });
  expect(beside.kind).toBe("probably");
  expect(beside.line).toMatch(/^Pressing on a part lowers these frequencies/);
});
