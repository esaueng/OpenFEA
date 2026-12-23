import type { ResultSummary, SupportedStudyType } from "@openfea/schema";
import { describe, expect, test } from "vitest";
import { bucklingSummary } from "../newAnalysisFixtures";
import type { LocalResultBundle } from "../projectFile";
import { libraryStudyOf } from "./libraryStudy";
import { resultSessionReducer } from "./resultSession";
import { computedResults, sampleWorkspace, staticResults } from "./testSupport";
import { studyOf, type WorkspaceState } from "./workspaceState";

const production = computedResults("run").summary.provenance;

/** A sample whose study was solved with these results. */
async function solved(type: SupportedStudyType, bundle: LocalResultBundle, currentSignature = "same"): Promise<WorkspaceState> {
  const state = await sampleWorkspace(type);
  const results = resultSessionReducer({}, { type: "completed", studyId: studyOf(state)!.id, runId: "run", bundle, inputsSignature: "same", currentSignature, elapsedMs: null });
  return { ...state, results };
}

const withSummary = (summary: object): LocalResultBundle => ({ ...computedResults("run"), summary: { ...summary, provenance: production } as ResultSummary });

describe("what the list of projects says about the open study", () => {
  test("is the word and the short sentence of the one answer", async () => {
    expect(libraryStudyOf(await sampleWorkspace())).toEqual({ type: "static_stress", answer: { word: "Not run yet", tone: "plain" } });
    expect(libraryStudyOf(await solved("static_stress", computedResults("run", 200)))).toEqual({ type: "static_stress", answer: { word: "Undecided", sentence: "Safety factor 1.38, asked 2.", tone: "caution" } });
  });

  test("is only that a result is outdated once the setup has changed", async () => {
    expect(libraryStudyOf(await solved("static_stress", computedResults("run"), "changed"))?.answer).toEqual({ word: "Outdated", sentence: "The study changed while the simulation was running.", tone: "plain" });
  });

  test("is nothing while the results are not in memory", async () => {
    const state = await solved("static_stress", computedResults("run"));
    const results = Object.fromEntries(Object.entries(state.results).map(([id, session]) => [id, { ...session, data: null }]));
    expect(libraryStudyOf({ ...state, results })).toEqual({ type: "static_stress", answer: undefined });
  });

  test("names the shortfall of a buckling study, and leaves its margin to the results", async () => {
    const buckling = (loadFactor: number) => withSummary({ ...bucklingSummary, modes: [{ ...bucklingSummary.modes[0]!, loadFactor }], reference: { ...bucklingSummary.reference, yieldLoadFactor: undefined } });
    expect(libraryStudyOf(await solved("linear_buckling", buckling(0.5)))?.answer).toMatchObject({ word: "Buckles under the applied load", tone: "bad" });
    expect(libraryStudyOf(await solved("linear_buckling", buckling(2)))?.answer).toMatchObject({ word: "Low margin against buckling", tone: "caution" });
    expect(libraryStudyOf(await solved("linear_buckling", buckling(8)))?.answer).toMatchObject({ word: "Solved", tone: "plain" });
  });

  test("keeps the label of a result that is no solve of the part", async () => {
    const estimate = staticResults("run");
    for (const type of ["static_stress", "dynamic_structural"] as const) {
      const state = await solved(type, { ...estimate, summary: { ...estimate.summary, provenance: { ...production, kind: "local_estimate", resultSource: "generated" } } as ResultSummary });
      expect(libraryStudyOf(state)?.answer).toMatchObject({ word: "Estimate, not FEA", tone: "plain" });
    }
    expect(libraryStudyOf(await solved("dynamic_structural", computedResults("run")))?.answer).toEqual({ word: "Solved", tone: "plain" });
  });
});
