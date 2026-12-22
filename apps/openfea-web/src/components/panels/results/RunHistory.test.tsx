import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { Project, Study } from "@openfea/schema";
import { createRunRecord, withRunRecord } from "../../../runHistory";
import { computedResults, sampleProject } from "../../../state/testSupport";
import { RunHistory } from "./RunHistory";

const { project, displayModel, study } = await sampleProject();
const withRun = (target: Project, runId: string, maxStress: number, nextStudy: Study = study) =>
  withRunRecord(target, createRunRecord({ runId, project: target, study: nextStudy, displayModel, bundle: computedResults(runId, maxStress) })!);
const render = (target: Project) => renderToStaticMarkup(<RunHistory project={target} study={study} />);

describe("the run history table", () => {
  test("is left out before the first run", () => {
    expect(render(project)).toBe("");
  });

  test("answers the last change without being opened", () => {
    const finer = { ...study, meshSettings: { ...study.meshSettings, preset: "ultra" } } as Study;
    const html = render(withRun(withRun(project, "run-1", 100), "run-2", 82, finer));
    expect(html).toContain('<span class="collapsible-subtitle">2 runs · peak stress −18%</span>');
    expect(html).toContain('<th scope="col">Peak stress<small>MPa</small></th>');
    expect(html).toContain("<td>82<small>−18%</small></td>");
    expect(html).toContain(`<li>Mesh: ${study.meshSettings.preset} → ultra</li>`);
    expect(html).toContain("Only the latest run can be shown on the model.");
  });

  test("marks the figures that came with a project file, also on the latest run", () => {
    const own = withRun(project, "run-1", 100);
    expect(render(own)).not.toContain("from file");
    const opened = { ...own, runHistory: own.runHistory!.map((record) => ({ ...record, importedFromFile: true })) };
    expect(render(opened)).toMatch(/Latest <small>[^<]+ · from file/);
    const html = render(withRun(opened, "run-2", 82));
    expect(html.match(/from file/g)).toHaveLength(1);
    expect(html.indexOf("Latest")).toBeLessThan(html.indexOf("from file"));
  });

  test("lists the most recent runs and offers the rest", () => {
    const many = Array.from({ length: 7 }, (_, index) => index).reduce((target, index) => withRun(target, `run-${index}`, 50 + index), project);
    const html = render(many);
    expect(html.match(/<tbody>/g)).toHaveLength(5);
    expect(html).toContain("Show all 7 runs");
  });

  test("offers a comparison only with a study that has runs of the same analysis", () => {
    const other = { ...study, id: "study-other", name: "Steel version" } as Study;
    const once = withRun({ ...project, studies: [study, other] }, "run-1", 100);
    expect(render(once)).not.toContain("Compare with another study");
    expect(render(withRun(once, "run-2", 50, other))).toContain("<option value=\"study-other\">Steel version</option>");
  });
});
