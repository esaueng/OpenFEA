import { describe, expect, test } from "vitest";
import { liveStatusMessage, solveOutcomeAnnouncement, statusForDisplay } from "./statusText";

describe("the status in the bottom row", () => {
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
    expect(statusForDisplay("Meshing the volume.", "Meshing")).toBe("Meshing");
    expect(statusForDisplay("OpenFEA Core is not configured.", "Idle")).toBe("Solve failed");
    expect(statusForDisplay("OpenFEA Core solve failed: singular matrix.", "Idle")).toBe("Solve failed");
  });

  test("only claims results are ready when the solver actually finished one", () => {
    // A mesh check leaves the working mesh and the results untouched, and an
    // abandoned run threw its results away: neither means results are ready.
    expect(statusForDisplay("Mesh-convergence study complete: medium. Working mesh and active results were unchanged.", "Idle")).toBe("Ready");
    expect(statusForDisplay("Completed results were ignored because the active project or analysis changed during the run.", "Idle")).toBe("Ready");
    // A real solve still reports it, whatever the message happens to say.
    expect(statusForDisplay("Simulation finished.", "Complete")).toBe("Results ready");
  });

  test("reports cleared results as outdated until the next run", () => {
    expect(statusForDisplay("Load updated.", "Outdated")).toBe("Results outdated");
    expect(statusForDisplay("Load updated.", "Running")).toBe("Simulating");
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

  test("holds one line while a solve or the mesher runs instead of reading every tick", () => {
    expect(liveStatusMessage("Solving 42% · about 8 s remaining", "Running", null)).toBe("Simulation running.");
    expect(liveStatusMessage("Meshing the volume.", "Meshing", null)).toBe("Generating the mesh.");
    expect(liveStatusMessage("Support added.", "Idle", null)).toBe("Support added.");
  });
});
