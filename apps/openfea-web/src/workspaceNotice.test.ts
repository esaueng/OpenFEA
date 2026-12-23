import { describe, expect, test } from "vitest";
import { workspaceNoticeFor } from "./workspaceNotice";

const quiet = { solverRunning: false, dismissedKey: null };

describe("workspaceNoticeFor", () => {
  test("shows a rejected import without mislabeling the retained simulation as failed", () => {
    const message = "Invalid STEP geometry in part.step. The current model, study, and results were kept.";
    const notice = workspaceNoticeFor({ ...quiet, importError: message });
    expect(notice).toMatchObject({ tone: "error", title: "Model import failed", step: "model", message: "Invalid STEP geometry in part.step." });
    expect(workspaceNoticeFor({ ...quiet, importError: message, dismissedKey: notice!.key })).toBeNull();
  });
  test("is silent when nothing needs attention", () => {
    expect(workspaceNoticeFor(quiet)).toBeNull();
  });

  test("is one sentence, whatever the reason is", () => {
    const message = (text: string) => workspaceNoticeFor({ ...quiet, failed: { title: "Load case not shown", message: text } })!.message;
    expect(message("Wind has 1.5 mm elements in part.step. Run it again. Then look.")).toBe("Wind has 1.5 mm elements in part.step.");
    expect(message("Wind cannot be read")).toBe("Wind cannot be read");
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
