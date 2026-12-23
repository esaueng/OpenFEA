import { describe, expect, test } from "vitest";
import { workspaceNoticeFor } from "./workspaceNotice";

const quiet = { solverRunning: false, dismissedKey: null };

describe("workspaceNoticeFor", () => {
  test("shows a rejected import without mislabeling the retained simulation as failed", () => {
    const message = "Invalid STEP geometry. The current model, study, and results were kept.";
    const notice = workspaceNoticeFor({ ...quiet, importError: message });
    expect(notice).toMatchObject({ tone: "error", title: "Model import failed", step: "model", message });
    expect(workspaceNoticeFor({ ...quiet, importError: message, dismissedKey: notice!.key })).toBeNull();
  });
  test("is silent when nothing needs attention", () => {
    expect(workspaceNoticeFor(quiet)).toBeNull();
  });

  test("announces a file-open consequence and points at the Mesh step", () => {
    const notice = workspaceNoticeFor({ ...quiet, openNote: "The saved mesh was not restored." });
    expect(notice).toMatchObject({ tone: "warning", title: "Opened from file", step: "mesh" });
  });

  test("says why a load case is not shown, above the note of an opened file", () => {
    const notice = workspaceNoticeFor({ ...quiet, openNote: "x", failed: { title: "Load case not shown", message: "The stored fields of Wind cannot be read." } });
    expect(notice).toMatchObject({ tone: "error", title: "Load case not shown", message: "The stored fields of Wind cannot be read." });
  });

  test("stays dismissed for the same event and returns for a new one", () => {
    const first = workspaceNoticeFor({ ...quiet, failed: { title: "Load case not shown", message: "Wind cannot be read." } })!;
    expect(workspaceNoticeFor({ ...quiet, failed: { title: "Load case not shown", message: "Wind cannot be read." }, dismissedKey: first.key })).toBeNull();
    expect(workspaceNoticeFor({ ...quiet, failed: { title: "Load case not shown", message: "Snow cannot be read." }, dismissedKey: first.key })).not.toBeNull();
  });
});
