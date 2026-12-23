import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  BottomPanel,
  KeyboardShortcutGuide,
  liveStatusMessage,
  solveOutcomeAnnouncement,
  statusForDisplay,
  studySummaryLine,
  WORKSPACE_SHORTCUT_GUIDE,
  clearLogsQuestion,
  isDeliberateClick,
  workspaceLogLevel,
  writeWorkspaceLogsToClipboard
} from "./BottomPanel";

const bottomPanelSource = readFileSync(resolve(__dirname, "BottomPanel.tsx"), "utf8");

function textContent(html: string) {
  let text = "";
  let insideTag = false;
  for (const char of html) {
    if (char === "<") {
      insideTag = true;
      continue;
    }
    if (char === ">") {
      insideTag = false;
      continue;
    }
    if (!insideTag) text += char;
  }
  return text;
}

describe("BottomPanel", () => {
  test("keeps feedback and attribution in the status bar; Ko-fi and GitHub moved out", () => {
    const html = renderToStaticMarkup(
      <BottomPanel
        status="Results ready"
        logs={[{ message: "Ready", at: 1714000000000 }]}
        solverStatus="Complete"
        onClearLogs={() => undefined}
      />
    );

    expect(html).toContain('class="status-links"');
    expect(html).toContain('href="https://form.esauengineering.com/opencae-feedback"');
    expect(html).toContain(">Feedback</a>");
    expect(html).toContain('class="status-attribution"');
    expect(html).toContain("Built by Esau Engineering");
    expect(html.indexOf("Results ready")).toBeLessThan(html.indexOf("Built by Esau Engineering"));
    // Plan 035 increment 6: these live in the start-screen footer and the Project menu now.
    expect(html).not.toContain("ko-fi.com");
    expect(html).not.toContain("Buy me a coffee");
    expect(html).not.toContain("github.com/esaueng/OpenFEA");
  });

  test("omits backend and verbose workspace metadata from the status strip", () => {
    const html = renderToStaticMarkup(
      <BottomPanel
        status="Ready"
        logs={[{ message: "Ready", at: 1714000000000 }]}
        solverStatus="Idle"
        onClearLogs={() => undefined}
      />
    );

    expect(html).not.toContain('class="backend-pill"');
    expect(html).not.toContain("<b>project</b>");
    expect(html).not.toContain("<b>study</b>");
    expect(html).not.toContain("<b>mesh</b>");
    expect(html).not.toContain("<b>solver</b>");
  });

  test("shows OpenFEA Core errors instead of collapsing them to ready", () => {
    const html = renderToStaticMarkup(
      <BottomPanel
        status="OpenFEA Core solve failed: singular matrix."
        logs={[{ message: "OpenFEA Core solve failed: singular matrix.", at: 1714000000000 }]}
        solverStatus="Idle"
        onClearLogs={() => undefined}
      />
    );

    expect(html).toContain('<span class="status-state error"><i></i><span class="status-state-label">Solve failed</span></span>');
  });

  test("defines visible and assistive copy-log feedback inside the logs drawer", () => {
    expect(bottomPanelSource).toContain('className="log-copy-button"');
    expect(bottomPanelSource).toContain("Copy logs");
    expect(bottomPanelSource).toContain('role="status" aria-live="polite"');
    expect(bottomPanelSource).toContain("Logs copied to clipboard.");
    expect(bottomPanelSource).toContain("Select the logs and copy manually.");
  });

  test("reports clipboard success, rejection, and unavailable support", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    await expect(writeWorkspaceLogsToClipboard("log text", { writeText })).resolves.toBe("copied");
    expect(writeText).toHaveBeenCalledWith("log text");
    await expect(writeWorkspaceLogsToClipboard("log text", { writeText: vi.fn().mockRejectedValue(new Error("denied")) })).resolves.toBe("failed");
    await expect(writeWorkspaceLogsToClipboard("log text")).resolves.toBe("unavailable");
  });

  test("renders the real log entry timestamp instead of a fabricated offset", () => {
    expect(bottomPanelSource).toContain("new Date(entry.at).toLocaleTimeString");
    expect(bottomPanelSource).not.toContain("Date.now() - index * 15000");
  });

  test("only claims results are ready when the solver actually finished one", () => {
    const pill = (status: string, solverStatus: string) =>
      renderToStaticMarkup(
        <BottomPanel status={status} logs={[]} solverStatus={solverStatus} onClearLogs={() => undefined} />
      );

    // A mesh-convergence study leaves the working mesh and the active results untouched,
    // and an abandoned run threw its results away — neither means results are ready.
    expect(pill("Mesh-convergence study complete: medium. Working mesh and active results were unchanged.", "Idle"))
      .not.toContain(">Results ready</span>");
    expect(pill("Completed results were ignored because the active project or analysis changed during the run.", "Idle"))
      .not.toContain(">Results ready</span>");
    // A real solve still reports it, whatever the message happens to say.
    expect(pill("Simulation finished.", "Complete")).toContain(">Results ready</span>");
  });

  test("shows a warning state for failed actions instead of collapsing them to ready", () => {
    const html = renderToStaticMarkup(
      <BottomPanel
        status="Could not open local project."
        logs={[{ message: "Could not open local project.", at: 1714000000000 }]}
        solverStatus="Idle"
        onClearLogs={() => undefined}
      />
    );

    expect(html).toContain(">Needs attention</span>");
    expect(html).toContain('class="status-state warning"');
    expect(html).not.toContain('class="status-state ready"');
  });

  test("shows a failed log line as a failure instead of muting it like every other", () => {
    // The level was computed for every line and then flattened straight back into a padded
    // string, so a mesh crash rendered in exactly the same muted colour as "Mesh generated"
    // and only the word differed.
    expect(workspaceLogLevel("Mesh generated in 1.2s.")).toBe("OK");
    expect(workspaceLogLevel("OpenFEA Core solve failed: singular matrix.")).toBe("ERR");
    expect(workspaceLogLevel("Loading gmsh module...")).toBe("INFO");

    // Rendered as structure rather than one joined string, which is what makes it
    // colourable at all. (The drawer is closed by default, so this is not in static markup.)
    expect(bottomPanelSource).toContain('className={`log-line log-${level.toLowerCase()}`}');
    expect(bottomPanelSource).toContain('<span className="log-level">{level}</span>');
    expect(bottomPanelSource).toContain('<span className="log-message">{message}</span>');
    // Copying still yields the flat text form.
    expect(bottomPanelSource).toContain("formattedLogs.join");
    // No scroll-following: the newest entry comes first (state/workspaceState.test.ts), so
    // chasing the bottom would scroll away from it.
    expect(bottomPanelSource).not.toContain("scrollTop = ");
  });

  test("a double-click can neither open nor accept the clear-logs confirm", () => {
    expect(isDeliberateClick(0)).toBe(true); // keyboard activation
    expect(isDeliberateClick(1)).toBe(true);
    expect(isDeliberateClick(2)).toBe(false);
    expect(isDeliberateClick(3)).toBe(false);
    expect(clearLogsQuestion(1)).toBe("Clear 1 log line?");
    expect(clearLogsQuestion(12)).toBe("Clear 12 log lines?");
  });

  test("clears run logs only through an explicit inline confirm", () => {
    expect(bottomPanelSource).toContain('className="log-clear-button"');
    expect(bottomPanelSource).toContain("Clear logs");
    // Both steps reject a double-click's follow-up click before acting.
    expect(bottomPanelSource).toMatch(/function requestClearLogs[^}]*!isDeliberateClick\(event\.detail\)\) return;\s*setClearConfirmOpen\(true\);/);
    expect(bottomPanelSource).toMatch(/function confirmClearLogs[\s\S]*?if \(!isDeliberateClick\(event\.detail\)\) return;\s*setClearConfirmOpen\(false\);\s*onClearLogs\(\);/);
    // onClearLogs runs from the confirm only, and the old "click again" arm is gone.
    expect(bottomPanelSource.match(/onClearLogs\(\)/g)).toHaveLength(1);
    expect(bottomPanelSource).not.toContain("Double-click to clear");
    expect(bottomPanelSource).toContain('aria-label="Confirm clearing run logs"');
    expect(bottomPanelSource).toContain("Keep logs");
    expect(bottomPanelSource).toContain("onClick={confirmClearLogs}");
  });

  test("defines the active workspace shortcuts shown in the tips drawer", () => {
    expect(WORKSPACE_SHORTCUT_GUIDE).toEqual([
      { keys: ["Ctrl/Cmd", "K"], label: "Search commands" },
      { keys: ["Ctrl/Cmd", "Enter"], label: "Run simulation" },
      { keys: ["N"], label: "Next section" },
      { keys: ["H"], label: "Fit view / home view" },
      { keys: ["S"], label: "Picked face: hold it, or set its temperature" },
      { keys: ["F"], label: "Picked face: add a force or a heat flux" },
      { keys: ["P"], label: "Picked face: add a pressure" },
      { keys: ["Arrows"], label: "In the view: go through the faces" },
      { keys: ["Enter"], label: "In the view: pick the face, then do the filled action of its card" },
      { keys: ["1"], label: "On a result: show stress" },
      { keys: ["2"], label: "On a result: show displacement" },
      { keys: [","], label: "On a result: load case before" },
      { keys: ["."], label: "On a result: load case after" },
      { keys: ["B"], label: "On a result: bent shape" },
      { keys: ["E"], label: "On a result: mesh" },
      { keys: ["R"], label: "On a result: end the color scale at the limit or at this result" },
      { keys: ["Esc"], label: "Clear the picked faces" },
      { keys: ["Ctrl/Cmd", "S"], label: "Save project" },
      { keys: ["Ctrl/Cmd", "Z"], label: "Undo" },
      { keys: ["Shift", "Ctrl/Cmd", "Z"], label: "Redo" }
    ]);
  });

  test("renders a keyboard shortcuts guide for the tips drawer", () => {
    const html = renderToStaticMarkup(<KeyboardShortcutGuide />);

    expect(html).toContain('class="shortcut-guide"');
    expect(html).toContain("Keyboard shortcuts");
    expect(html).toContain("<kbd>N</kbd>");
    expect(html).toContain("Next section");
    expect(html).toContain("<kbd>Ctrl/Cmd</kbd>");
    expect(html).toContain("Save project");
  });
  test("reports run health from the run state, not from words in the log message", () => {
    // The reported defect: this rejection contains "openfea core" but none of
    // the error words, so the footer read "OpenFEA Core active" while the run
    // had just been refused.
    const rejection = "OpenFEA Core requires a load with a finite positive value and direction";
    expect(statusForDisplay(rejection, "Error")).toBe("Solve failed");
    // A rejection message with no run failure is just a log line; the pill
    // no longer names the solver product for it (2026-09 review F12).
    expect(statusForDisplay(rejection, "Idle")).toBe("Ready");
    expect(statusForDisplay("Simulation complete.", "Error")).toBe("Solve failed");
  });

  test("keeps the existing status wording when no run has failed", () => {
    expect(statusForDisplay("Ready", "Idle")).toBe("Ready");
    expect(statusForDisplay("Simulation complete.", "Complete")).toBe("Results ready");
    expect(statusForDisplay("Could not update study.", "Idle")).toBe("Needs attention");
    expect(statusForDisplay("OpenFEA Core solving.", "Running")).toBe("Simulating");
    expect(statusForDisplay("OpenFEA Core is not configured.", "Idle")).toBe("Solve failed");
  });

  test("reports cleared results as outdated until the next run", () => {
    expect(statusForDisplay("Load updated.", "Outdated")).toBe("Results outdated");
    expect(statusForDisplay("Load updated.", "Running")).toBe("Simulating");
  });

  test("shows the status dot, status text and study summary, with Help · Logs · Feedback on the right", () => {
    const html = renderToStaticMarkup(
      <BottomPanel status="Ready" logs={[]} solverStatus="Idle" studySummary="1 support, 1 load" onClearLogs={() => undefined} />
    );
    expect(html).toContain('<span class="status-state ready"><i></i><span class="status-state-label">Ready</span></span>');
    // "Ready" judges nothing: green is for a goal that is met, orange for something open.
    const css = readFileSync(resolve(__dirname, "../styles/app.css"), "utf8");
    expect(css).toMatch(/\n\.status-state i \{[^}]*background: var\(--color-text-subtle\);/);
    expect(css).not.toContain(".status-state.ready");
    expect(html).toContain('<span class="status-summary">1 support, 1 load</span>');
    // Tips now lives under Help; there is no separate Tips tab.
    expect(textContent(html)).not.toContain("Tips");
    const links = html.slice(html.indexOf('class="status-links"'));
    expect(links.indexOf(">Help<")).toBeGreaterThan(-1);
    expect(links.indexOf(">Help<")).toBeLessThan(links.indexOf(">Logs<"));
    expect(links.indexOf(">Logs<")).toBeLessThan(links.indexOf(">Feedback</a>"));
    expect(html.indexOf("1 support, 1 load")).toBeLessThan(html.indexOf('class="status-links"'));
    expect(bottomPanelSource).toContain('tab === "help"');
  });

  test("shows the latest message in a polite live region, not only the derived state word", () => {
    const html = renderToStaticMarkup(
      <BottomPanel status="Support added." logs={[]} solverStatus="Idle" onClearLogs={() => undefined} />
    );
    expect(html).toContain('<span class="status-message" role="status" aria-live="polite" aria-atomic="true" title="Support added.">Support added.</span>');
    // While a solve runs the region holds one line instead of reading every ETA tick.
    const running = renderToStaticMarkup(
      <BottomPanel status="Solving 42% · about 8 s remaining" logs={[]} solverStatus="Running" onClearLogs={() => undefined} />
    );
    expect(running).toContain(">Simulation running.</span>");
    expect(liveStatusMessage("Meshing the volume.", "Meshing", null)).toBe("Generating the mesh.");
    expect(statusForDisplay("Meshing the volume.", "Meshing")).toBe("Meshing");
  });

  test("announces solve completion and failure when a run settles", () => {
    expect(solveOutcomeAnnouncement("Running", "Complete")).toBe("Simulation complete. Results are ready.");
    expect(solveOutcomeAnnouncement("Running", "Error")).toBe("Simulation failed.");
    expect(solveOutcomeAnnouncement("Running", "Idle")).toBe("Simulation stopped.");
    expect(solveOutcomeAnnouncement("Idle", "Complete")).toBeNull();
    expect(solveOutcomeAnnouncement("Running", "Running")).toBeNull();
    const outcome = { text: "Simulation failed.", status: "Singular matrix." };
    expect(liveStatusMessage("Singular matrix.", "Error", outcome)).toBe("Simulation failed. Singular matrix.");
    // A newer message replaces the outcome prefix.
    expect(liveStatusMessage("Load updated.", "Error", outcome)).toBe("Load updated.");
  });

  test("omits the summary when there is no study", () => {
    const html = renderToStaticMarkup(<BottomPanel status="Ready" logs={[]} solverStatus="Idle" onClearLogs={() => undefined} />);
    expect(html).not.toContain("status-summary");
    expect(studySummaryLine(null)).toBe("");
  });

  test("summarises the study in one line by its own boundary-condition vocabulary", () => {
    const bc = (n: number) => Array.from({ length: n }, () => ({}) as never);
    expect(studySummaryLine({ type: "static_stress", constraints: bc(1), loads: bc(1) })).toBe("1 support, 1 load");
    expect(studySummaryLine({ type: "dynamic_structural", constraints: bc(2), loads: bc(0) })).toBe("2 supports, 0 loads");
    expect(studySummaryLine({ type: "modal_analysis", constraints: bc(3), loads: bc(0) })).toBe("3 supports");
    expect(studySummaryLine({ type: "steady_state_thermal", constraints: bc(1), loads: bc(2) })).toBe("1 thermal boundary, 2 heat loads");
  });
});
