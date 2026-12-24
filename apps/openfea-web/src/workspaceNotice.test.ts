import { describe, expect, test } from "vitest";
import { workspaceNoticeFor } from "./workspaceNotice";

const quiet = { solverRunning: false, dismissedKey: null };

describe("workspaceNoticeFor", () => {
  test("shows a rejected import without mislabeling the retained simulation as failed", () => {
    const message = "Bracket Rev. B Fa. Müller.step has 900 MiB. A file of this kind can have up to 32 MiB. Your project is unchanged.";
    const notice = workspaceNoticeFor({ ...quiet, importError: message });
    expect(notice).toMatchObject({ tone: "error", title: "The part could not be read", step: "model", message });
    expect(workspaceNoticeFor({ ...quiet, importError: message, dismissedKey: notice!.key })).toBeNull();
  });
  test("is silent when nothing needs attention", () => {
    expect(workspaceNoticeFor(quiet)).toBeNull();
  });

  test("says why a load case is not shown, before what this browser could not keep", () => {
    const notice = workspaceNoticeFor({ ...quiet, storageWarning: "x", failed: { title: "Load case not shown", message: "The stored fields of Wind cannot be read." } });
    expect(notice).toMatchObject({ tone: "error", title: "Load case not shown", message: "The stored fields of Wind cannot be read." });
  });

  test("stays dismissed for the same event and returns for a new one", () => {
    const first = workspaceNoticeFor({ ...quiet, failed: { title: "Load case not shown", message: "Wind cannot be read." } })!;
    expect(workspaceNoticeFor({ ...quiet, failed: { title: "Load case not shown", message: "Wind cannot be read." }, dismissedKey: first.key })).toBeNull();
    expect(workspaceNoticeFor({ ...quiet, failed: { title: "Load case not shown", message: "Snow cannot be read." }, dismissedKey: first.key })).not.toBeNull();
  });
});
