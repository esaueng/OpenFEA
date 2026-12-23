import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { Project, Study } from "@openfea/schema";
import { createRunRecord, withRunRecord } from "../../runHistory";
import { computedResults, sampleProject } from "../../state/testSupport";
import { RunsTab } from "./RunsTab";

const { project, displayModel, study } = await sampleProject();
const withRun = (target: Project, runId: string, maxStress: number, nextStudy: Study = study) =>
  withRunRecord(target, createRunRecord({ runId, project: target, study: nextStudy, displayModel, bundle: computedResults(runId, maxStress) })!);
const render = (target: Project, shownRunId?: string) => renderToStaticMarkup(<RunsTab project={target} study={study} shownRunId={shownRunId} />);

const rows = (html: string) => html.slice(html.indexOf("<tbody>")).split("<tr").slice(1);

describe("the runs of a study", () => {
  test("say what will stand here before the first run", () => {
    expect(render(project)).toContain("No finished run yet.");
    expect(render(project)).not.toContain("<table");
  });

  test("have one row each, the newest first, with what changed and how far the figures moved", () => {
    const finer = { ...study, meshSettings: { ...study.meshSettings, preset: "ultra" } } as Study;
    const html = render(withRun(withRun(project, "run-1", 100), "run-2", 82, finer), "run-2");
    expect(html).toContain('<th scope="col" class="is-number">Peak stress<small>MPa</small></th>');
    const [latest, first] = rows(html);
    expect(rows(html)).toHaveLength(2);
    expect(latest).toContain('<td class="is-number">82<small>−18%</small></td>');
    expect(latest).toContain(`<p>Mesh: ${study.meshSettings.preset} → ultra</p>`);
    expect(first).toContain("<p>First run</p>");
    expect(html).toContain("Only the latest run can be shown on the part.");
  });

  test("mark the one the part shows", () => {
    const html = render(withRun(withRun(project, "run-1", 100), "run-2", 82), "run-2");
    expect(rows(html).map((row) => row.includes('aria-current="true"') && row.includes("shown on the part"))).toEqual([true, false]);
  });

  test("mark the figures that came with a project file, also on the latest run", () => {
    const own = withRun(project, "run-1", 100);
    expect(render(own)).not.toContain("from file");
    const opened = { ...own, runHistory: own.runHistory!.map((record) => ({ ...record, importedFromFile: true })) };
    expect(rows(render(opened))[0]).toContain("from file");
    expect(rows(render(withRun(opened, "run-2", 82))).map((row) => row.includes("from file"))).toEqual([false, true]);
  });

  test("that were solved in part say how far, and only a part that yields has no figures", () => {
    const partly = (figures: object[] = []) => {
      const own = withRun(project, "run-1", 250);
      return rows(render({ ...own, runHistory: own.runHistory!.map((record) => ({ ...record, loadFraction: 0.9996, figures: [...record.figures, ...figures] })) as Project["runHistory"] }))[0]!;
    };
    expect(partly()).toContain("Solved up to 99.9% of the load, and the figures are from the last state that held");
    expect(partly()).toContain("250");
    expect(partly([{ id: "plastic_strain", value: 0.1, units: "" }])).toContain("Solved up to 99.9% of the load, so it has no figures");
    expect(partly([{ id: "plastic_strain", value: 0.1, units: "" }])).not.toContain("250");
  });

  test("are all listed", () => {
    const many = Array.from({ length: 7 }, (_, index) => index).reduce((target, index) => withRun(target, `run-${index}`, 50 + index), project);
    expect(rows(render(many))).toHaveLength(7);
  });

  test("can be compared only with a study that has runs of the same analysis", () => {
    const other = { ...study, id: "study-other", name: "Steel version" } as Study;
    const once = withRun({ ...project, studies: [study, other] }, "run-1", 100);
    expect(render(once)).not.toContain("Compare with another study");
    expect(render(withRun(once, "run-2", 50, other))).toContain("<option value=\"study-other\">Steel version</option>");
  });
});
