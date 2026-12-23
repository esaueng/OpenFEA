// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { formatLogEntry, workspaceLogLevel, writeWorkspaceLogsToClipboard } from "../../runLog";
import { createWorkspace, WorkspaceContext } from "../../state/workspace";
import { patchSlice } from "../../state/workspaceState";
import { clearLogQuestion, LogTab } from "./LogTab";

afterEach(cleanup);

const AT = 1714000000000;
const LOGS = [{ message: "OpenFEA Core solve failed: singular matrix.", at: AT + 1000 }, { message: "Mesh generated in 1.2s.", at: AT }];

function show(logs = LOGS) {
  const workspace = createWorkspace();
  workspace.store.update((state) => patchSlice(state, "messages", { logs }));
  render(<WorkspaceContext value={workspace}><LogTab /></WorkspaceContext>);
  return { logs: () => workspace.store.getState().messages.logs };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const lines = () => [...screen.getByLabelText("Log").children].map((line) => [line.getAttribute("data-level"), ...[...line.children].map((part) => part.textContent)]);

describe("the log", () => {
  test("shows each line with its own time, and a failure apart from the others", () => {
    show();
    const time = (at: number) => new Date(at).toLocaleTimeString([], { hour12: false });
    expect(lines()).toEqual([
      ["ERR", time(AT + 1000), "ERR", "OpenFEA Core solve failed: singular matrix."],
      ["OK", time(AT), "OK", "Mesh generated in 1.2s."]
    ]);
    expect(workspaceLogLevel("Loading gmsh module...")).toBe("INFO");
  });

  test("copies the whole log as text and says so", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    show();
    await act(async () => fireEvent.click(button("Copy log")));
    expect(writeText).toHaveBeenCalledWith(LOGS.map(formatLogEntry).join("\n"));
    expect(screen.getByRole("status").textContent).toBe("Log copied to the clipboard.");
    vi.unstubAllGlobals();
  });

  test("reports clipboard success, rejection, and unavailable support", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    await expect(writeWorkspaceLogsToClipboard("log text", { writeText })).resolves.toBe("copied");
    expect(writeText).toHaveBeenCalledWith("log text");
    await expect(writeWorkspaceLogsToClipboard("log text", { writeText: vi.fn().mockRejectedValue(new Error("denied")) })).resolves.toBe("failed");
    await expect(writeWorkspaceLogsToClipboard("log text")).resolves.toBe("unavailable");
  });

  test("is cleared only after an answer, which a double-click cannot give", () => {
    const { logs } = show();
    fireEvent.click(button("Clear log"), { detail: 1 });
    expect(screen.getByRole("group", { name: "Confirm clearing the log" }).textContent).toContain("Clear 2 lines?");
    expect(document.activeElement).toBe(button("Keep"));
    fireEvent.click(button("Clear"), { detail: 2 });
    expect(logs()).toHaveLength(2);
    fireEvent.click(button("Keep"));
    expect(logs()).toHaveLength(2);
    fireEvent.click(button("Clear log"));
    // A key counts as a click with no number.
    fireEvent.click(button("Clear"), { detail: 0 });
    expect(logs()).toHaveLength(0);
    expect(button("Clear log").disabled).toBe(true);
    expect(clearLogQuestion(1)).toBe("Clear 1 line?");
  });
});
