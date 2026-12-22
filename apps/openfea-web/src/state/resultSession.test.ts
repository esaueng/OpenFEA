import { describe, expect, test } from "vitest";
import type { RunVariantResult } from "@openfea/schema";
import { EDITED_DURING_RUN_REASON, resultBundleForSession, resultSessionReducer, sessionRef, type ResultSessions } from "./resultSession";
import { staticResults } from "./testSupport";

const completed = (sessions: ResultSessions = {}, overrides: { currentSignature?: string; runId?: string } = {}) => resultSessionReducer(sessions, {
  type: "completed", studyId: "s", runId: overrides.runId ?? "r", bundle: staticResults("r"), inputsSignature: "A", currentSignature: overrides.currentSignature ?? "A", elapsedMs: 1200
});
const changed = (sessions: ResultSessions, signature: string, reason = "Load updated.") => resultSessionReducer(sessions, { type: "inputsChanged", signatures: { s: signature }, reason });

describe("resultSessionReducer", () => {
  test("an edit marks results outdated and keeps every field of them", () => {
    const before = completed();
    const after = changed(before, "B");
    expect(after.s?.outdatedBy).toBe("Load updated.");
    expect(after.s?.data).toBe(before.s?.data);
  });

  test("taking the edit back makes the results current again", () => {
    expect(changed(changed(completed(), "B"), "A").s?.outdatedBy).toBeNull();
  });

  test("a change that the solve does not read leaves the sessions as they are", () => {
    const sessions = completed();
    expect(changed(sessions, "A")).toBe(sessions);
  });

  test("each further outdating edit counts, so a dismissed notice comes back", () => {
    const first = changed(completed(), "B");
    const second = changed(first, "C", "Support removed.");
    expect(second.s?.outdatedSequence).toBe((first.s?.outdatedSequence ?? 0) + 1);
    expect(second.s?.outdatedBy).toBe("Support removed.");
  });

  test("results of a study edited during its run arrive outdated", () => {
    expect(completed({}, { currentSignature: "B" }).s?.outdatedBy).toBe(EDITED_DURING_RUN_REASON);
  });

  test("late data of a replaced run is dropped", () => {
    const sessions = completed({}, { runId: "r2" });
    expect(resultSessionReducer(sessions, { type: "loaded", studyId: "s", runId: "r", bundle: staticResults("r", 9) })).toBe(sessions);
    expect(resultSessionReducer(sessions, { type: "captured", studyId: "s", runId: "r", captures: {} as never })).toBe(sessions);
  });

  test("another load case drops the figures rendered for the first", () => {
    const sessions = resultSessionReducer(completed(), { type: "captured", studyId: "s", runId: "r", captures: { stress: "png" } as never });
    const variant = { id: "case-2", name: "Side", kind: "case", summary: staticResults("r", 7).summary, fields: staticResults("r", 7).fields } as unknown as RunVariantResult;
    const shown = resultSessionReducer(sessions, { type: "variantShown", studyId: "s", runId: "r", variant });
    expect(shown.s?.data?.captures).toBeNull();
    expect(shown.s?.data?.summary).toMatchObject({ maxStress: 7 });
  });

  test("a session survives storage: referenced again it is current or outdated as it was", () => {
    const outdated = changed(completed(), "B");
    for (const [sessions, expected] of [[completed(), null], [outdated, "Load updated."]] as const) {
      const ref = JSON.parse(JSON.stringify(sessionRef(sessions.s!)));
      const restored = resultSessionReducer({}, { type: "referenced", studyId: "s", session: ref, currentSignature: "whatever this version computes" });
      expect(restored.s).toMatchObject({ runId: "r", elapsedMs: 1200, outdatedBy: expected, data: null });
    }
  });

  test("the bundle for a file holds what the run returned", () => {
    expect(resultBundleForSession(completed().s)).toMatchObject({ completedRunId: "r", summary: { maxStress: 3 }, surfaceMesh: { id: "surface" } });
    expect(resultBundleForSession(undefined)).toBeUndefined();
  });
});
