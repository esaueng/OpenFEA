// @vitest-environment happy-dom
import { cleanup, fireEvent, render as renderInPage, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Project, Study } from "@openfea/schema";
import { PHONE_QUERY } from "../../hooks/useMediaQuery";
import { createRunRecord, withRunRecord, type JudgedFigures } from "../../runHistory";
import { computedResults, sampleProject } from "../../state/testSupport";
import { RunsTab } from "./RunsTab";

const { project, displayModel, study } = await sampleProject();
const withRun = (target: Project, runId: string, maxStress: number, nextStudy: Study = study) =>
  withRunRecord(target, createRunRecord({ runId, project: target, study: nextStudy, displayModel, bundle: computedResults(runId, maxStress) })!);
const show = (target: Project, props: Partial<ComponentProps<typeof RunsTab>> = {}) => <RunsTab project={target} study={study} onCompare={vi.fn()} onReplace={vi.fn()} onStopComparing={vi.fn()} {...props} />;
const render = (target: Project, shownRunId?: string, judged?: ReadonlyMap<string, JudgedFigures>) => renderToStaticMarkup(show(target, { shownRunId, judged }));

afterEach(cleanup);

const rows = (html: string) => html.slice(html.indexOf("<tbody>")).split("<tr").slice(1);

describe("the runs of a study", () => {
  test("say what will stand here before the first run", () => {
    expect(render(project)).toContain("No finished run yet.");
    expect(render(project)).not.toContain("<table");
  });

  test("have one row each, the newest first, with what changed and how far the figures moved", () => {
    const finer = { ...study, meshSettings: { ...study.meshSettings, preset: "ultra" } } as Study;
    const html = render(withRun(withRun(project, "run-1", 100), "run-2", 82, finer), "run-2");
    expect(html).toContain('<th scope="col" class="is-number">Highest stress<small>MPa</small></th>');
    const [latest, first] = rows(html);
    expect(rows(html)).toHaveLength(2);
    expect(latest).toContain('<td class="is-number">82<small>−18%</small></td>');
    expect(latest).toContain(`<p>Mesh: ${study.meshSettings.preset} → ultra</p>`);
    expect(first).toContain("<p>First run</p>");
    expect(rows(html).map((row) => /<th scope="row">([^<]+)/.exec(row)![1])).toEqual(["Run 2", "Run 1"]);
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
    expect(partly([{ id: "plastic_strain", value: 0.02, units: "" }])).toContain("Solved up to 99.9% of the load, so it has no figures");
    expect(partly([{ id: "plastic_strain", value: 0.1, units: "" }])).toContain("Gives way before 99.9% of the load, so it has no figures");
    expect(partly([{ id: "plastic_strain", value: 0.1, units: "" }])).not.toContain("250");
  });

  test("of a part that was replaced say so", () => {
    const [file] = project.geometryFiles;
    const own = withRun(project, "run-1", 100);
    expect(render(own)).not.toContain("the part before");
    const replaced = { ...own, geometryFiles: [{ ...file!, filename: "fillet.step" }] };
    expect(render(replaced)).toContain(`<p class="muted">Runs of ${file!.filename}, the part before fillet.step.</p>`);
  });

  test("do not call the oldest listed one the first when earlier ones are gone", () => {
    const own = withRun(project, "run-6", 100);
    const html = render({ ...own, runHistory: own.runHistory!.map((record) => ({ ...record, number: 6 })) });
    expect(html).toContain("<p>The run before it is no longer listed</p>");
    expect(html).not.toContain("First run");
  });

  test("are all listed", () => {
    const many = Array.from({ length: 7 }, (_, index) => index).reduce((target, index) => withRun(target, `run-${index}`, 50 + index), project);
    expect(rows(render(many))).toHaveLength(7);
  });

  test("show what the answer judges, and say where only the whole part is known", () => {
    const twice = withRun(withRun(project, "run-1", 100), "run-2", 82);
    const figures = [{ id: "stress", value: 40, units: "MPa" }, { id: "safety_factor", value: 6.9, units: "" }];
    const html = render(twice, "run-2", new Map([["run-2", { figures, strength: "yield" }]]));
    expect(html).toContain("Highest stress, judged<small>MPa</small>");
    const [latest, first] = rows(html);
    expect(latest).toContain('<td class="is-number">40</td>');
    expect(first).toContain('<td class="is-number">100<small>whole part</small></td>');
    expect(html).toContain("the stress away from a sharp corner or held edge is not known any more");
    expect(render(twice, "run-2")).not.toContain("whole part");
  });

  test("are compared by a tick at two of them, the older one first", () => {
    const three = withRun(withRun(withRun(project, "run-1", 100), "run-2", 82), "run-3", 60);
    const [onCompare, onStopComparing] = [vi.fn(), vi.fn()];
    const page = renderInPage(show(three, { shownRunId: "run-3", onCompare, onStopComparing }));
    const box = (run: number) => screen.getByRole<HTMLInputElement>("checkbox", { name: `Compare Run ${run}` });
    expect([1, 2, 3].map((run) => box(run).checked)).toEqual([false, false, true]);
    fireEvent.click(box(1));
    expect(onCompare).toHaveBeenLastCalledWith("run-1", "run-3");

    fireEvent.click(box(3));
    fireEvent.click(box(2));
    expect(onCompare).toHaveBeenCalledTimes(1);
    fireEvent.click(box(1));
    expect(onCompare).toHaveBeenLastCalledWith("run-1", "run-2");

    page.rerender(show(three, { shownRunId: "run-3", compared: ["run-1", "run-2"], onCompare, onStopComparing }));
    expect([1, 2, 3].map((run) => box(run).checked)).toEqual([true, true, false]);
    fireEvent.click(box(1));
    expect(onStopComparing).toHaveBeenCalledTimes(1);
  });

  test("take a new tick in the place of the other two, where those are runs of other studies", () => {
    const onReplace = vi.fn();
    const onCompare = vi.fn();
    const twice = withRun(withRun(project, "run-1", 100), "run-2", 82);
    const page = renderInPage(show(twice, { shownRunId: "run-2", compared: ["run-elsewhere", "run-2"], onCompare, onReplace }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Compare Run 1" }));
    expect(onCompare).toHaveBeenLastCalledWith("run-1", "run-2");
    page.rerender(show(twice, { shownRunId: "run-2", compared: ["run-2", "run-elsewhere"], onCompare, onReplace }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Compare Run 1" }));
    expect(onCompare).toHaveBeenCalledTimes(2);
    page.rerender(show(twice, { shownRunId: "run-2", compared: ["run-elsewhere", "run-other"], onCompare, onReplace }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Compare Run 1" }));
    expect(onReplace).toHaveBeenLastCalledWith("run-1");
  });

  test("say which has no picture any more", () => {
    const twice = withRun(withRun(project, "run-1", 100), "run-2", 82);
    expect(rows(renderToStaticMarkup(show(twice, { pictured: new Set(["run-2"]) }))).map((row) => row.includes("no picture"))).toEqual([false, true]);
    expect(render(twice)).not.toContain("no picture");
  });

  test("stand on a phone with their figures in the width and the words under them", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === PHONE_QUERY, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const own = withRun(withRun(project, "run-1", 100), "run-2", 82);
    renderInPage(show({ ...own, runHistory: own.runHistory!.map((record) => ({ ...record, mesh: { nodes: 1200, elements: 500 } })) }, { shownRunId: "run-2" }));
    expect(screen.getAllByRole("columnheader").map((head) => head.textContent)).toEqual(expect.arrayContaining(["Compare", "Safety factor, yield"]));
    expect(screen.queryByRole("columnheader", { name: /What changed|Nodes/ })).toBeNull();
    const [latest, words] = screen.getAllByRole("row").slice(1);
    expect(latest!.querySelectorAll("th, td")).toHaveLength(screen.getAllByRole("columnheader").length);
    expect(words!.textContent).toMatch(/^Same setup as the run before.*shown on the part.* · 1,200 nodes$/);
    expect(words!.querySelector("td")!.colSpan).toBe(screen.getAllByRole("columnheader").length);
    vi.unstubAllGlobals();
  });

  test("have bars for what is asked today, and a safety factor only where it was judged against today's strength", () => {
    const asking = { ...study, goal: { safetyFactor: 2, maxDisplacementMm: 0.005 } } as Study;
    const own = withRun(withRun(project, "run-1", 200), "run-2", 82);
    const figures = (factor: number) => [{ id: "stress", value: 40, units: "MPa" }, { id: "displacement", value: 0.01, units: "mm" }, { id: "safety_factor", value: factor, units: "" }];
    const judged = new Map([["run-2", { figures: figures(3), strength: "yield" }], ["run-1", { figures: figures(1.4), strength: "allowable 100 MPa" }]]);
    const draw = (props: Partial<ComponentProps<typeof RunsTab>>) => renderToStaticMarkup(show(own, { study: asking, judged, ...props }));
    const bars = (html: string) => rows(html).map((row) => [...row.matchAll(/class="goal-bar" style="--at:([\d.]+)"/g)].map(([, at]) => Number(at) > 0.5));
    // The movement is past what is allowed, in both.
    expect(bars(draw({ strength: "yield" }))).toEqual([[false, true], [false]]);
    expect(bars(draw({}))).toEqual([[false], [false]]);
    expect(draw({ strength: "yield" })).toContain("The bars show how each figure stands to what you ask for today, with the goal in the middle.");
    const unasked = draw({ study: { ...study, goal: {} } as Study, strength: "yield" });
    expect(unasked).not.toContain("goal-bar");
    expect(unasked).not.toContain("The bars show");
  });

  test("have no tick where there is only one", () => {
    expect(render(withRun(project, "run-1", 100), "run-1")).not.toContain("checkbox");
  });
});
