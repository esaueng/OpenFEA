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

  test("the last of several edits is the one that is named", () => {
    expect(changed(changed(completed(), "B"), "C", "Support removed.").s?.outdatedBy).toBe("Support removed.");
  });

  test("results that could not be read say why, until they are read or replaced", () => {
    const stored = resultSessionReducer({}, { type: "referenced", studyId: "s", session: sessionRef(completed().s!), currentSignature: "A" });
    const failed = resultSessionReducer(stored, { type: "readFailed", studyId: "s", runId: "r", message: "Gone." });
    expect(failed.s).toMatchObject({ readError: "Gone.", data: null });
    expect(changed(failed, "B").s?.readError).toBe("Gone.");
    expect(resultSessionReducer(failed, { type: "loaded", studyId: "s", runId: "r", bundle: staticResults("r") }).s?.readError).toBeUndefined();
    expect(completed(failed).s?.readError).toBeUndefined();
  });

  test("results of a study edited during its run arrive outdated", () => {
    expect(completed({}, { currentSignature: "B" }).s?.outdatedBy).toBe(EDITED_DURING_RUN_REASON);
  });

  test("late data of a replaced run is dropped", () => {
    const sessions = completed({}, { runId: "r2" });
    expect(resultSessionReducer(sessions, { type: "loaded", studyId: "s", runId: "r", bundle: staticResults("r", 9) })).toBe(sessions);
  });

  test("another load case replaces the shown summary", () => {
    const sessions = completed();
    const variant = { id: "case-2", name: "Side", kind: "case", summary: staticResults("r", 7).summary, fields: staticResults("r", 7).fields } as unknown as RunVariantResult;
    const shown = resultSessionReducer(sessions, { type: "variantShown", studyId: "s", runId: "r", variant });
    expect(shown.s?.data?.summary).toMatchObject({ maxStress: 7 });
  });

  test("the values inside the part follow the shown load case", () => {
    const volumeStates = [{ fields: [{ type: "stress" as const, component: "von_mises" as const, units: "MPa", values: new Float32Array([7]) }] }];
    const volumeMesh = { nodePositions: new Float32Array(3), connectivity: new Uint32Array(4), nodesPerElement: 4 as const };
    const sessions = resultSessionReducer(completed(), { type: "loaded", studyId: "s", runId: "r", bundle: { ...staticResults("r"), volumeMesh, volumeStates: [] } });
    const variant = { id: "case-2", name: "Side", kind: "case", summary: staticResults("r", 7).summary, fields: staticResults("r", 7).fields, volumeStates } as unknown as RunVariantResult;
    const shown = resultSessionReducer(sessions, { type: "variantShown", studyId: "s", runId: "r", variant });
    expect(shown.s?.data).toMatchObject({ volumeMesh, volumeStates });
    expect(resultBundleForSession(shown.s)).toMatchObject({ volumeMesh, volumeStates });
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
