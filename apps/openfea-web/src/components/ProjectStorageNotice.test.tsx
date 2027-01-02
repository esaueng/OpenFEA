import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { ProjectStorageNotice } from "./ProjectStorageNotice";

describe("ProjectStorageNotice", () => {
  test("offers remembered cloud and local choices without modal semantics", () => {
    const html = renderToStaticMarkup(
      <ProjectStorageNotice preference={null} busy={false} recoveryNeeded analyticsEnabled={true} onChooseCloud={vi.fn()} onChooseLocal={vi.fn()} onAnalyticsEnabledChange={vi.fn()} onDismiss={vi.fn()} />
    );

    expect(html).toContain("Choose how to protect this project");
    expect(html).toContain("Encrypted recovery");
    expect(html).toContain("Local only");
    expect(html).toContain("Remembered in this browser");
    expect(html).toContain('aria-labelledby="project-storage-title"');
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('aria-modal="true"');
  });

  test("can be dismissed without choosing a preference", () => {
    // The card is deliberately not modal — nothing behind it is blocked — but it had no
    // close control and ignored Escape, so the only way out was to make the choice it
    // was asking for. Meanwhile it floated over the viewer and survived step navigation.
    const onDismiss = vi.fn();
    const html = renderToStaticMarkup(
      <ProjectStorageNotice
        preference={null}
        busy={false}
        recoveryNeeded
        analyticsEnabled={true}
        onChooseCloud={vi.fn()}
        onChooseLocal={vi.fn()}
        onAnalyticsEnabledChange={vi.fn()}
        onDismiss={onDismiss}
      />
    );

    expect(html).toContain('aria-label="Close project storage"');
  });

  test("shows and marks a previously saved local preference", () => {
    const html = renderToStaticMarkup(
      <ProjectStorageNotice preference="local" busy={false} recoveryNeeded={false} analyticsEnabled={true} onChooseCloud={vi.fn()} onChooseLocal={vi.fn()} onAnalyticsEnabledChange={vi.fn()} onDismiss={vi.fn()} />
    );

    expect(html).toContain("This project stays local");
    expect(html).toMatch(/storage-choice local selected[^>]*aria-pressed="true"/);
    expect(html).toContain("OpenFEA will not upload recovery data");
    expect(html).toContain("No project upload");
  });

  test("explains the saved preference before a new project needs overflow recovery", () => {
    const html = renderToStaticMarkup(
      <ProjectStorageNotice preference={null} busy={false} recoveryNeeded={false} analyticsEnabled={true} onChooseCloud={vi.fn()} onChooseLocal={vi.fn()} onAnalyticsEnabledChange={vi.fn()} onDismiss={vi.fn()} />
    );

    expect(html).toContain("Choose your recovery preference");
    expect(html).toContain("Browser autosave is active for this project");
    expect(html).not.toContain("The complete project is larger than browser autosave can hold");
  });

  test("offers the full project download alongside the recovery choices", () => {
    const html = renderToStaticMarkup(
      <ProjectStorageNotice preference="local" busy={false} recoveryNeeded={false} analyticsEnabled={true} onChooseCloud={vi.fn()} onChooseLocal={vi.fn()} onAnalyticsEnabledChange={vi.fn()} onDownloadProject={vi.fn()} onDismiss={vi.fn()} />
    );
    const withoutHandler = renderToStaticMarkup(
      <ProjectStorageNotice preference="local" busy={false} recoveryNeeded={false} analyticsEnabled={true} onChooseCloud={vi.fn()} onChooseLocal={vi.fn()} onAnalyticsEnabledChange={vi.fn()} onDismiss={vi.fn()} />
    );

    expect(html).toContain("Download project file");
    expect(html).toContain("Complete project, saved to your disk");
    expect(withoutHandler).not.toContain("Download project file");
  });

  test("discloses optional analytics with an explicit opt-in and immediate withdrawal", () => {
    const html = renderToStaticMarkup(
      <ProjectStorageNotice preference="local" busy={false} recoveryNeeded={false} analyticsEnabled={true} onChooseCloud={vi.fn()} onChooseLocal={vi.fn()} onAnalyticsEnabledChange={vi.fn()} onDismiss={vi.fn()} />
    );
    const optedOut = renderToStaticMarkup(
      <ProjectStorageNotice preference="local" busy={false} recoveryNeeded={false} analyticsEnabled={false} onChooseCloud={vi.fn()} onChooseLocal={vi.fn()} onAnalyticsEnabledChange={vi.fn()} onDismiss={vi.fn()} />
    );

    expect(html).toContain("Optional usage analytics");
    expect(html).toContain("Allow Glimpse to count feature categories");
    expect(html).toContain("No model contents, geometry, filenames, project names, or identity.");
    expect(html).toContain("stop collection immediately");
    expect(html).toContain("This expanded scope requires a fresh choice");
    expect(html).toContain("Download diagnostic report");
    expect(html).toContain("which mesher made each mesh and, where it was Gmsh, a fixed code for the reason");
    expect(html).toContain("only in the report and are never sent");
    expect(html).toContain("No automatic upload");
    expect(html).toContain('type="checkbox"');
    expect(optedOut).toContain("Count visits");
    expect(optedOut).toContain("Optional usage analytics");
    // What is counted without the choice is said beside it.
    expect(optedOut).toContain("counts only how often it is opened");
    expect(optedOut).toContain("Do Not Track and Global Privacy Control turn off the count of opens");
  });

  test("lays out the analytics choice with a rule that exists", () => {
    // The class named a rule of another component. That rule went, and title and text ran together.
    const html = renderToStaticMarkup(
      <ProjectStorageNotice preference={null} busy={false} recoveryNeeded={false} analyticsEnabled={false} onChooseCloud={vi.fn()} onChooseLocal={vi.fn()} onAnalyticsEnabledChange={vi.fn()} onDismiss={vi.fn()} />
    );
    const css = readFileSync(resolve(__dirname, "../styles/storage.css"), "utf8");
    const classes = html.match(/<label class="([^"]*)"/)![1]!.split(" ");
    for (const name of classes) expect(css, name).toMatch(new RegExp(`^\\.${name} \\{\\s*display: grid;`, "m"));
    expect(css).toMatch(/\.storage-recovery-card strong,\s*\.storage-recovery-card small \{\s*display: block;/);
  });
});
