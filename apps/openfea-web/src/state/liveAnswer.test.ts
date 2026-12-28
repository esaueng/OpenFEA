import type { Load, Study } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { answerAtSize, holdsToText, liveAnswerFor, liveStrip, type LiveStripInput } from "./liveAnswer";
import type { LiveFigures } from "./liveFigures";
import { sampleProject } from "./testSupport";

const { study } = await sampleProject();
const load = study.loads[0]!;
const figures = (change: Partial<LiveFigures> = {}): LiveFigures => ({
  state: "holds", safetyFactor: { value: 2.4621 }, movementMm: { value: 0.215 }, missed: { safetyFactor: false, movement: false }, leftOut: ["corner"], isBeyondYield: false, ...change
});
const at = (size: number, leftOut: LiveFigures["leftOut"] = ["corner"]) => ({ size, leftOut });
const strip = (change: Partial<LiveStripInput> = {}, of: Study = study) => liveStrip({ study: of, unitSystem: "SI", answer: null, isSolving: false, refusal: null, before: null, isPulled: false, runs: { id: "run_again" }, ...change });

describe("the words of a live answer", () => {
  test("never say yes", () => {
    const said = strip({ answer: liveAnswerFor(figures(), at(3694.9), 3000, load, "SI") })!;
    expect(said).toMatchObject({ sign: "holding", word: "Holds so far", sentence: "This follows the load. Run it for the answer.", actions: [{ id: "run_again" }] });
    expect(said.progress!.text).toBe("Safety factor 2.462 away from the sharp corner, asked 2. Moves 0.215 mm.");
    expect(said.reason).toBe("Holds to 3,690 N, the sharp corner left out.");
    expect(JSON.stringify(said)).not.toMatch(/\bYes\b/);
  });

  test("are few in the card over the part, with each figure by its name", () => {
    const short = (change: Partial<LiveFigures>, holdsTo = 3694.9) => {
      const { word, brief, figures: named } = strip({ answer: liveAnswerFor(figures(change), at(holdsTo, change.leftOut), 1000, load, "SI") })!;
      return { said: [word, brief].filter(Boolean).join(" "), named: named!.map(({ name, value }) => `${name}: ${value}`) };
    };
    expect(short({})).toEqual({
      said: "Holds so far to 3,690 N, the sharp corner left out",
      named: ["Holds to: 3,690 N", "Safety factor: 2.462, 2 asked", "Moves: 0.215 mm", "Left out: The sharp corner"]
    });
    expect(short({ state: "misses", safetyFactor: { value: 1.2, caseName: "Lift" }, leftOut: [] }, 600).said).toBe("Misses your goal holds to 600 N");
    expect(short({ state: "misses", safetyFactor: { value: 1.2 }, leftOut: [] }, 5000).said).toBe("Misses your goal safety factor 1.2");
    expect(short({ state: "open", leftOut: [] }, 5000).said).toMatch(/^[A-Z]/);
  });

  test("name what is missed, and no verdict where there is none", () => {
    expect(strip({ answer: { figures: figures({ state: "misses", safetyFactor: { value: 1.2, caseName: "Lift" }, missed: { safetyFactor: true, movement: false } }) } })).toMatchObject({ sign: "missed", word: "Misses your goal", progress: { text: expect.stringContaining("Lift") } });
    const open = strip({ answer: { figures: figures({ state: "open" }) } })!;
    expect(open.word).toBeUndefined();
    expect(open.sign).toBeUndefined();
  });

  test("keep the last answer with its size until the new one is there", () => {
    const before = answerAtSize(study, load, "Undecided.", "SI")!;
    expect(before).toBe("At 1,000 N: Undecided.");
    expect(answerAtSize({ ...study, loads: [load, { ...load, id: "second" }] } as Study, load, "Yes.", "SI")).toMatch(/^With .+ at 1,000 N: Yes\.$/);
    expect(strip({ before, isSolving: true })).toMatchObject({ sign: "before", sentence: before, progress: { text: "Working out what the new load does." } });
    expect(strip({ before, isPulled: true, refusal: "nonlinear" })).toMatchObject({ sign: "before", reason: expect.stringContaining("parts can separate") });
    expect(strip({ before })).toBeNull();
    expect(strip({ isPulled: true })).toBeNull();
  });
});

describe("the size a part holds to", () => {
  test("is rounded down, never up, in the unit on screen", () => {
    expect(holdsToText(3699.9, "force", "SI")).toBe("3,690 N");
    expect(holdsToText(0.012_399, "force", "SI")).toBe("0.0123 N");
    // 3,699.9 N are 831.77 lbf.
    expect(holdsToText(3699.9, "force", "US")).toBe("831 lbf");
    expect(holdsToText(100, "force", "SI")).toBe("100 N");
  });

  test("is passed by a larger load, and is not there for one that has no arrow", () => {
    expect(liveAnswerFor(figures(), at(500), 501, load, "SI").holdsTo).toMatchObject({ isPassed: true });
    expect(liveAnswerFor(figures(), at(500), 500, load, "SI").holdsTo).toMatchObject({ isPassed: false });
    expect(liveAnswerFor(figures(), at(500), 1, { ...load, type: "temperature" } as Load, "SI").holdsTo).toBeUndefined();
    expect(liveAnswerFor(figures(), undefined, 1, load, "SI").holdsTo).toBeUndefined();
  });

  test("names what is left out there, which can be judged at the size on screen", () => {
    const said = strip({ answer: liveAnswerFor(figures({ leftOut: [] }), at(1850, ["held_edge"]), 1000, load, "SI") })!;
    expect(said.progress!.text).toBe("Safety factor 2.462, asked 2. Moves 0.215 mm.");
    expect(said.reason).toBe("Holds to 1,850 N, the edge of the held face left out.");
  });

  test("is not said of a smaller load that misses the goal, or beside an answer that judges what it leaves out", () => {
    const missed = figures({ state: "misses" });
    expect(liveAnswerFor(missed, at(500), 100, load, "SI").holdsTo).toBeUndefined();
    expect(liveAnswerFor(missed, at(500), 600, load, "SI").holdsTo).toMatchObject({ isPassed: true });
    expect(liveAnswerFor(figures(), at(500), 100, load, "SI", ["corner"]).holdsTo).toBeUndefined();
    expect(liveAnswerFor(figures(), at(500), 100, load, "SI", ["held_edge"]).holdsTo).toBeDefined();
  });

  test("says where the part still shows the last run", () => {
    expect(strip({ answer: { figures: figures() }, showsLastRun: true })!.sentence).toBe("This follows the load. The part still shows the last run. Run it for the answer.");
  });
});
