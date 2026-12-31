import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import { afterEach, describe, expect, test, vi } from "vitest";
import { responseCurve, valueCurve } from "../valueCurve";
import { frequencyResponse } from "../newAnalysisFixtures";
import type { ReportChart, ReportData } from "./reportTypes";
import { TRUST_LABELS } from "../state/trust";
import { pictureHeight, renderReportPdf } from "./reportPdf";
import { REPORT_THEME } from "./reportTheme";

const ONE_PIXEL_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4XmOQz7/wHwAEbQJe8AlDgQAAAABJRU5ErkJggg==";

const responseChart: ReportChart = {
  title: "Largest movement of the part",
  curve: responseCurve(frequencyResponse, 0.4),
  xLabel: "Frequency, Hz",
  yLabel: "Movement, mm, logarithmic scale",
  point: { index: responseCurve(frequencyResponse).peak, label: "0.505 mm at 120 Hz" },
  asked: "at most 0.4 mm",
  caption: "Every load swings as a sine wave at the same frequency."
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("renderReportPdf", () => {
  test("renders a multi-page PDF and tolerates a font fetch failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const blob = await renderReportPdf(fixtureReport());
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const text = new TextDecoder("latin1").decode(bytes);

    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("%PDF");
    expect([...text.matchAll(/\/Type \/Page\b/g)].length).toBeGreaterThanOrEqual(2);
    expect(blob.type).toBe("application/pdf");
  });

  // Visual QA: `REPORT_PDF_QA_OUTPUT=<path>.pdf npx vitest run src/report/reportPdf.test.ts`
  // writes the fixture with the real fonts and a representative 1600x900 capture,
  // plus a `-variant.pdf` with a benchmark label, a missed goal and a response curve.
  test.skipIf(!process.env.REPORT_PDF_QA_OUTPUT)("writes QA PDFs with real fonts and a representative capture", async () => {
    const qaOutput = process.env.REPORT_PDF_QA_OUTPUT!;
    const render = await rendererWithFonts();
    const capture = syntheticStressCapture(1600, 900);
    const data = fixtureReport();
    data.figures[0]!.png = capture;
    data.figures[1]!.png = capture;
    data.boundaryFigure.png = capture;
    mkdirSync(dirname(qaOutput), { recursive: true });
    writeFileSync(qaOutput, new Uint8Array(await (await render(data)).arrayBuffer()));

    const variant = fixtureReport();
    variant.figures[0]!.png = capture;
    variant.provenanceTier = "analytical_benchmark";
    variant.provenanceLabel = "Analytical benchmark";
    variant.statement = { sign: "missed", word: "No", sentence: "Safety factor 0.8, asked 2.", reasons: ["Highest stress 345 MPa, 138 MPa allowed."], gauge: { found: "0.8", caption: "Safety factor", asked: "asked 2", position: 0.8 / 2.8, isSettled: true } };
    variant.charts = [responseChart];
    writeFileSync(qaOutput.replace(/\.pdf$/, "") + "-variant.pdf", new Uint8Array(await (await render(variant)).arrayBuffer()));
  });

  test("prints in the typeface of the app, and letters it lacks in the wider one", async () => {
    const render = await rendererWithFonts();
    const fontsOf = async (data: ReportData) => new Set(Buffer.from(await (await render(data)).arrayBuffer()).toString("latin1").match(/(?<=\/BaseFont \/)[\w-]+/g));
    const usual = fixtureReport();
    usual.projectName = "Träger → 2,5 m² · ≤ 3 × 10⁴ ± 5 µm, Łódź";
    usual.results = [{ label: "Force", value: "13\u202f488,5 N" }];
    expect(await fontsOf(usual)).toEqual(new Set(["Archivo"]));
    const greek = { ...usual, projectName: "Βραχίονας" };
    expect(await fontsOf(greek)).toEqual(new Set(["Archivo", "IBMPlexSans"]));
    const cell = fixtureReport();
    cell.loads.rows[0]![0] = "Нагрузка";
    expect(await fontsOf(cell)).toEqual(new Set(["Archivo", "IBMPlexSans"]));
    // Each letter is a glyph of four digits; one that the font lacks would be left out.
    const glyphs = (await streamsOf(await render(greek))).flatMap((content) => [...content.matchAll(/<([\da-f]+)> Tj/gi)].map(([, hex]) => hex!));
    expect(glyphs[0]).toHaveLength("Βραχίονας".length * 4);
    expect(glyphs[0]).not.toContain("0000");
  });

  test("prints a missed goal in the colour of past the goal, and only a concern in that of an error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    /** Whether a colour is used for text (rg) or lines (RG). jsPDF rounds each to hundredths or finer. */
    const uses = (content: string, hex: string, operator: "rg" | "RG") => [...content.matchAll(new RegExp(`([\\d.]+) ([\\d.]+) ([\\d.]+) ${operator}\\b`, "g"))]
      .some((match) => [1, 3, 5].every((at, index) => Math.abs(Number.parseInt(hex.slice(at, at + 2), 16) / 255 - Number(match[index + 1])) <= 0.0051));
    const contentOf = async (data: ReportData) => (await streamsOf(await renderReportPdf(data))).join("\n");
    const missed = fixtureReport();
    missed.statement = { sign: "missed", word: "No", sentence: "Safety factor 0.8, asked 2.", reasons: [] };
    missed.goals!.rows[0]![3] = "Missed";
    const content = await contentOf(missed);
    for (const name of ["rg", "RG"] as const) {
      expect(uses(content, REPORT_THEME.past, name)).toBe(true);
      expect(uses(content, REPORT_THEME.error, name)).toBe(false);
    }
    const doubted = fixtureReport();
    doubted.resultQuality.rows[0]![2] = TRUST_LABELS.concern;
    expect(uses(await contentOf(doubted), REPORT_THEME.error, "rg")).toBe(true);
  });

  test("prints the figure of the answer beside it, on the card, and without one the words have its width", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const reasons = ["The check with finer meshes was made for another setup, so it says nothing about this one."];
    const withGauge = fixtureReport();
    withGauge.statement = { ...withGauge.statement, reasons };
    const { gauge: _gauge, ...plain } = withGauge.statement;
    const print = (statement: ReportData["statement"]) => renderReportPdf({ ...fixtureReport(), statement });
    const page = (await placedText(await print(withGauge.statement)))[0]!;
    const at = (start: string) => page.find(({ text }) => text.startsWith(start))!;
    const linesOfReason = async (statement: ReportData["statement"]) => (await streamsOf(await print(statement))).join("\n").split("BT\n").find((block) => block.includes("The check with finer"))!.match(/ Tj/g)!.length;
    const caption = at("Safety factor, asked 2");
    expect(caption.x).toBeGreaterThan(at("Undecided").x + 200);
    // The words of the answer end before it, and what follows starts under it.
    expect(await linesOfReason(withGauge.statement)).toBeGreaterThan(await linesOfReason(plain));
    expect(page.filter(({ y, x }) => y < caption.y && x < caption.x).length).toBeGreaterThan(3);
    expect((await placedText(await print(plain)))[0]!.some(({ text }) => text.startsWith("Safety factor, asked 2"))).toBe(false);
  });

  test("draws a response curve with its peak and what is asked, on the page of its caption", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const pages = await placedText(await renderReportPdf({ ...fixtureReport(), charts: [responseChart] }));
    const page = pages.find((entries) => entries.some(({ text }) => text === "0.505 mm at 120 Hz"))!;
    const at = (start: string) => page.find(({ text }) => text.startsWith(start))!;
    // PDF y runs up the page: value axis, peak, frequency labels, caption.
    const heights = [at("Movement, mm, logarithmic scale"), at("0.505 mm at 120 Hz"), at("Asked: at most 0.4 mm"), at("600"), at("Figure 3. Largest movement of the part. Every load swings")].map(({ y }) => y);
    expect(heights).toEqual([...heights].sort((a, b) => b - a));
  });

  test("prints the tables of the analysis, with the state of a goal as a word", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const table = { headers: ["Shape", "Buckles at", "Asked 3", "What it means"], rows: [["Shape 1", "2.782×", "Missed", "Comes first, so it counts"], ["Shape 2", "11.05×", "–", "Only if shape 1 is held back"]], footnote: "2× means every load twice as large." };
    const pages = await placedText(await renderReportPdf({ ...fixtureReport(), analysisTables: [{ title: "Buckling shapes", table, stateColumn: 2, wide: { column: 3, share: 0.36 } }] }));
    const page = pages.find((entries) => entries.some(({ text }) => text === "Buckling shapes"))!;
    // The column of text has room for its words.
    expect(page.map(({ text }) => text)).toEqual(expect.arrayContaining(["Missed", "Comes first, so it counts", "Only if shape 1 is held back", "2× means every load twice as large."]));
  });

  test("keeps the name of the lowest point clear of the line of what is asked just under it", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const values = [40, 5, 2.779, 6, 9];
    const curve = valueCurve([0, 1, 2, 3, 4], values, { asked: 2.5, top: 11 });
    const chart: ReportChart = { title: "Lowest safety factor", curve, xLabel: "Time, s", yLabel: "Safety factor", point: { index: 2, label: "2.779 at 2 s" }, asked: "at least 2.5", caption: "" };
    const pages = await placedText(await renderReportPdf({ ...fixtureReport(), charts: [chart] }));
    const page = pages.find((entries) => entries.some(({ text }) => text === "2.779 at 2 s"))!;
    const at = (label: string) => page.find(({ text }) => text === label)!.y;
    // From the numbers beside the axis, whose text stands 1 mm under their line.
    const [none, five] = [at("0"), at("5")];
    const asked = none + (five - none) / 2 + 72 / 25.4;
    const label = at("2.779 at 2 s");
    expect(label + 8 * 0.75).toBeLessThan(asked);
    expect(label).toBeGreaterThan(none);
  });

  test("keeps a table of the analysis on one page where one can hold it", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const rowsOf = (count: number) => Array.from({ length: count }, (_, index) => [`Step ${index + 1}`, "1", "0"]);
    const pagesOf = async (count: number) => {
      const table = { headers: ["Load (%)", "Movement (mm)", "Permanent strain (%)"], rows: rowsOf(count) };
      const pages = await placedText(await renderReportPdf({ ...fixtureReport(), charts: [responseChart, responseChart], analysisTables: [{ title: "Load steps", table }] }));
      return pages.filter((entries) => entries.some(({ text }) => /^Step \d+$/.test(text))).length;
    };
    expect([await pagesOf(13), await pagesOf(30)]).toEqual([1, 1]);
    expect(await pagesOf(80)).toBeGreaterThan(1);
  });

  test("prints beside the colors what their ends stand for, and nothing where they were typed", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const cover = async (names: Pick<ReportData["figures"][number]["legend"], "minName" | "maxName">) => {
      const data = fixtureReport();
      data.figures = data.figures.map((figure) => ({ ...figure, legend: { ...figure.legend, max: "276 MPa", ...names } }));
      return (await placedText(await renderReportPdf(data)))[0]!.map(({ text }) => text);
    };
    expect(await cover({ minName: "Lowest", maxName: "Highest" })).toEqual(expect.arrayContaining(["Highest", "Lowest", "276 MPa"]));
    const limit = await cover({ maxName: "Yield strength" });
    expect(limit).toEqual(expect.arrayContaining(["Yield strength", "276 MPa"]));
    expect(limit).not.toEqual(expect.arrayContaining(["Highest"]));
    expect(limit).not.toContain("Lowest");
    const typed = await cover({});
    expect(typed).toContain("276 MPa");
    expect(typed.filter((text) => text === "Highest" || text === "Lowest")).toEqual([]);
  });

  test("answers on the first page: sentence, goal, points, picture and how it was computed, in this order", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const data = fixtureReport();
    const [page] = await placedText(await renderReportPdf(data));
    const order = ["Cantilever Fixture", "Undecided. Safety factor 1.8 away", "The check with finer meshes", "Asked", "Safety factor, at least 2", "This is the starting goal.", "Sharp inside corner: open", "Stress at a sharp inside corner", "Figure 1. Von Mises stress", "42,381 nodes"];
    const heights = order.map((start) => page!.find(({ text }) => text.startsWith(start))?.y);
    expect(heights).not.toContain(undefined);
    expect(heights).toEqual([...(heights as number[])].sort((a, b) => b - a));
    // The word of the state stands in the table, so it does not hang on its color.
    expect(page!.map(({ text }) => text)).toContain("Open");
  });

  test("says what it is in the fields of the file, and names no person", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const source = Buffer.from(await (await renderReportPdf(fixtureReport())).arrayBuffer()).toString("latin1");
    expect(source).toContain("/Title (Cantilever Fixture, Dynamic Structural)");
    expect(source).toContain("/Author (OpenFEA)");
    expect(source).toContain("/Lang (en)");
  });

  test("prints no text smaller than 8 pt, in four sizes", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const pages = await placedText(await renderReportPdf({ ...fixtureReport(), charts: [responseChart] }));
    expect([...new Set(pages.flat().map(({ size }) => size))].sort((a, b) => a - b)).toEqual([8, 9, 11, 16]);
  });

  test("starts a section where the last one ends, on four pages for a usual report", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const data = fixtureReport();
    const capture = syntheticStressCapture(160, 90);
    for (const figure of [...data.figures, data.boundaryFigure]) figure.png = capture;
    const pages = await placedText(await renderReportPdf(data));
    expect(pages.length).toBeLessThanOrEqual(4);
    // Above the footer, which starts 17 mm from the edge.
    for (const page of pages.slice(0, -1)) expect(Math.min(...page.map(({ y }) => y).filter((y) => y > 48))).toBeLessThan(842 * 0.4);
  });

  test("repeats the head of a long table on its next page and keeps its note with the last row", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    for (const count of [60, 61, 62, 63, 64]) {
      const data = fixtureReport();
      data.analysisTables = [{ title: "Natural frequencies", table: { headers: ["Shape", "Frequency (Hz)", "How it moves"], rows: Array.from({ length: count }, (_, index) => [`Shape ${index + 1}`, `${index}`, "Sways along Y"]), footnote: "The note of the table." } }];
      const pages = await placedText(await renderReportPdf(data));
      const has = (page: typeof pages[number], wanted: RegExp) => page.some(({ text }) => wanted.test(text));
      const withRows = pages.filter((page) => has(page, /^Shape \d+$/));
      expect(withRows.length).toBeGreaterThan(1);
      expect(withRows.every((page) => has(page, /^How it moves$/))).toBe(true);
      expect(has(withRows.at(-1)!, /^The note of the table\.$/)).toBe(true);
      expect(withRows.at(-1)!.filter(({ text }) => /^Shape \d+$/.test(text)).length).toBeGreaterThanOrEqual(3);
    }
  });

  test("keeps a heading and all rows of a short table on one page", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const usedPages = new Set<number>();
    for (let extra = 0; extra < 24; extra += 3) {
      const data = fixtureReport();
      data.results = Array.from({ length: 4 + extra }, (_, index) => ({ label: `Result ${index}`, value: `${index}` }));
      data.analysisTables = [{ title: "Natural frequencies", table: { headers: ["Shape", "Frequency (Hz)", "How it moves"], rows: Array.from({ length: 6 }, (_, index) => [`Shape ${index + 1}`, `${index}`, "Sways along Y"]) } }];
      const pages = await placedText(await renderReportPdf(data));
      const pageOf = (text: string) => pages.findIndex((page) => page.some((entry) => entry.text === text));
      expect(pageOf("Shape 6")).toBeGreaterThanOrEqual(0);
      usedPages.add(pageOf("Shape 6"));
      expect([pageOf("Natural frequencies"), pageOf("Shape 1")]).toEqual([pageOf("Shape 6"), pageOf("Shape 6")]);
    }
    // The table moved over the foot of a page on the way.
    expect(usedPages.size).toBeGreaterThan(1);
  });

  test("prints every picture large enough for its labels, however much stands above it", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const capture = syntheticStressCapture(700, 700);
    for (let extra = 0; extra < 24; extra += 4) {
      const data = fixtureReport();
      data.results = Array.from({ length: 4 + extra }, (_, index) => ({ label: `Result ${index}`, value: `${index}` }));
      for (const figure of [...data.figures, data.boundaryFigure]) figure.png = capture;
      const heights = (await streamsOf(await renderReportPdf(data))).flatMap((content) => [...content.matchAll(/([\d.]+) 0 0 ([\d.]+) [\d.]+ [\d.]+ cm\s+\/I\d+ Do/g)].map((match) => Number(match[2]) / 72 * 25.4));
      expect(heights).toHaveLength(3);
      // A label is 12 px of the 360 px that the canvas counts for, so 7.5 pt at this height.
      for (const height of heights) expect(height).toBeGreaterThanOrEqual(79.9);
    }
  });

  test("breaks no word of a table beside a long name of a load case", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const name = "Full load downwards with the safety margin for dynamic effects when the conveyor starts";
    const data = fixtureReport();
    data.loads = { title: "Loads", headers: ["Label", "Load", "Magnitude", "Direction", "Target", "Load case"], rows: [["L1", "Force (total over the face)", "13,488.5 lbf", "Global -Z, into the face", "Free end", name]] };
    data.meshConvergence = {
      headers: ["Load case", "Mesh", "Elements", "DOFs", "Largest movement", "Highest von Mises stress", "Stress away from the sharp corner", "Status"],
      groups: [1],
      rows: [[name, "Medium", "120,613", "20,988", "0.0009755 in", "6.757 ksi", "3.922 ksi", "Solved"]]
    };
    const texts = (await placedText(await renderReportPdf(data))).flat().map(({ text }) => text);
    const words = new Set(texts.flatMap((text) => text.split(/\s+/)));
    for (const table of [data.loads, data.meshConvergence]) {
      for (const word of [...table.headers, ...table.rows.flat()].flatMap((text) => text.split(" "))) expect(words).toContain(word);
    }
    // A value keeps its unit beside it.
    for (const value of ["13,488.5 lbf", "0.0009755 in", "6.757 ksi"]) expect(texts.map((text) => text.replace(/\s/g, " "))).toContain(value);
  });

  test("ends a page between the checks of two load cases, not inside one", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const pagesOfChecks = new Set<string>();
    for (let extra = 0; extra < 30; extra += 3) {
      const data = fixtureReport();
      data.geometry = Array.from({ length: 1 + extra }, (_, index) => ({ label: `Row ${index}`, value: `${index}` }));
      data.meshConvergence = {
        headers: ["Load case", "Mesh", "Status"],
        groups: [3, 3, 3],
        rows: ["A", "B", "C"].flatMap((name) => ["Coarse", "Medium", "Fine"].map((mesh, index) => [index ? "" : `Case ${name}`, `${mesh} ${name}`, "Solved"])),
        footnote: "What the checks say."
      };
      const pages = await placedText(await renderReportPdf(data));
      const pageOf = (text: string) => pages.findIndex((page) => page.some((entry) => entry.text === text));
      for (const name of ["A", "B", "C"]) expect([pageOf(`Coarse ${name}`), pageOf(`Medium ${name}`), pageOf(`Fine ${name}`)]).toEqual(Array(3).fill(pageOf(`Case ${name}`)));
      expect(pageOf("What the checks say.")).toBe(pageOf("Case C"));
      // Each page with a part of the table has its head once.
      for (const page of new Set(["A", "B", "C"].map((name) => pageOf(`Case ${name}`)))) expect(pages[page]!.filter(({ text }) => text === "Mesh")).toHaveLength(1);
      pagesOfChecks.add(["A", "B", "C"].map((name) => pageOf(`Case ${name}`) - pageOf("Case A")).join());
    }
    expect(pagesOfChecks.size).toBeGreaterThan(1);
  });

  test("says on page one what a named study is, and with which solver, and neither again", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const data = fixtureReport();
    data.solver = [{ label: "Analysis type", value: "Dynamic structural" }, { label: "Solver", value: "OpenFEA Core Local, version 0.2.0" }, { label: "Solved on", value: "2026-07-10 11:58" }];
    data.trustOf = "The values are those of Lift.";
    const pages = await placedText(await renderReportPdf(data));
    const texts = pages.flat().map(({ text }) => text);
    expect(pages[0]!.map(({ text }) => text)).toContain("Dynamic structural simulation report · 2026-07-10");
    expect(texts).toContain("Analysis type");
    expect(texts.filter((text) => text === "Solver" || text === "Solved on")).toEqual([]);
    const [heading, lead, head] = ["Can it be trusted?", "The values are those of Lift.", "What it means"].map((start) => pages.flatMap((page, number) => page.filter(({ text }) => text.startsWith(start)).map(({ y }) => ({ number, y })))[0]!);
    expect([lead!.number, head!.number]).toEqual([heading!.number, heading!.number]);
    expect(heading!.y > lead!.y && lead!.y > head!.y).toBe(true);
    const named = await placedText(await renderReportPdf({ ...data, studyName: "Lifting" }));
    expect(named[0]!.some(({ text }) => text.startsWith("Lifting"))).toBe(true);
  });

  test("renders an empty-data report with explicit unavailable values", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const empty = fixtureReport();
    empty.geometry = [];
    empty.geometryFiles.rows = [];
    empty.materials.rows = [];
    empty.manufacturing.rows = [];
    empty.supports.rows = [];
    empty.loads.rows = [];
    empty.mesh = [];
    empty.solver = [];
    empty.results = [];
    empty.diagnostics = [];
    empty.figures = [];
    empty.boundaryFigure.png = undefined;

    await expect(renderReportPdf(empty)).resolves.toBeInstanceOf(Blob);
  });

  test.each(["Analytical benchmark", "OpenFEA Core Local (according to a project file, not confirmed by a new run)"])("states on the first page that a result is: %s", async (provenanceLabel) => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    const firstPage = async (data: ReportData) => (await placedText(await renderReportPdf(data)))[0]!.map(({ text }) => text);
    expect(await firstPage({ ...fixtureReport(), provenanceTier: provenanceLabel === "Analytical benchmark" ? "analytical_benchmark" : "imported_file", provenanceLabel })).toContain(provenanceLabel);
    expect(await firstPage({ ...fixtureReport(), provenanceLabel: "Label of a computed result" })).not.toContain("Label of a computed result");
  });
});

describe("pictureHeight", () => {
  test("spans the width with a flat picture, and stops at the height that is left", () => {
    expect(pictureHeight(pngFixture(3000, 500), 174, 108)).toBeCloseTo(29);
    expect(pictureHeight(pngFixture(2000, 800), 174, 108)).toBeCloseTo(69.6);
    expect(pictureHeight(pngFixture(1000, 900), 174, 108)).toBe(108);
  });

  test("keeps little room for a picture that is missing", () => {
    expect(pictureHeight(undefined, 174, 108)).toBe(20);
  });
});

/** The report with its own fonts. The module keeps what it once fetched, so it is loaded anew. */
async function rendererWithFonts(): Promise<typeof renderReportPdf> {
  vi.resetModules();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const name = String(url).split("?")[0]!.split("/").pop()!;
    return new Response(readFileSync(resolve(__dirname, "fonts", name)));
  }));
  return (await import("./reportPdf")).renderReportPdf;
}

/** The readable streams of the file, among them what each page draws. */
async function streamsOf(blob: Blob): Promise<string[]> {
  const bytes = Buffer.from(await blob.arrayBuffer());
  const source = bytes.toString("latin1");
  const streams: string[] = [];
  for (const match of source.matchAll(/stream\r?\n/g)) {
    if (source.slice(match.index - 3, match.index) === "end") continue;
    const start = match.index + match[0].length;
    try {
      streams.push(inflateSync(bytes.subarray(start, source.indexOf("endstream", start))).toString("latin1"));
    } catch {
      continue;
    }
  }
  return streams;
}

/** Every string on each page with its size and its baseline position in points. */
async function placedText(blob: Blob): Promise<Array<Array<{ text: string; x: number; y: number; size: number }>>> {
  const pages: Array<Array<{ text: string; x: number; y: number; size: number }>> = [];
  for (const content of await streamsOf(blob)) {
    const placed: Array<{ text: string; x: number; y: number; size: number }> = [];
    for (const block of content.matchAll(/BT\n([\s\S]*?)\nET/g)) {
      const [, x, y] = block[1]!.match(/(-?[\d.]+) (-?[\d.]+) Td/) ?? [];
      const text = [...block[1]!.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((entry) => entry[1]!.replace(/\\(.)/g, "$1")).join(" ");
      const [, size] = block[1]!.match(/\/F\d+ ([\d.]+) Tf/) ?? [];
      if (x && y && text) placed.push({ text, x: Number(x), y: Number(y), size: Number(size) });
    }
    if (placed.length) pages.push(placed);
  }
  return pages;
}

// A cantilever-shaped band coloured along its length on a white ground, standing in for a
// real viewport capture so the QA PDF shows how the cover figure fills its frame.
function syntheticStressCapture(width: number, height: number): string {
  const ramp = [[11, 87, 208], [14, 165, 233], [34, 197, 94], [250, 204, 21], [249, 115, 22], [239, 68, 68]];
  const raw = Buffer.alloc((width * 3 + 1) * height, 255);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x += 1) {
      const t = x / width;
      const top = height * (0.38 + 0.08 * t * t);
      if (x < width * 0.08 || x > width * 0.92 || y < top || y > top + height * 0.2) continue;
      const color = ramp[Math.min(ramp.length - 1, Math.floor((1 - (x - width * 0.08) / (width * 0.84)) * ramp.length))]!;
      raw.set(color, y * (width * 3 + 1) + 1 + x * 3);
    }
  }
  const chunk = (type: string, body: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, "latin1"), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(typed));
    return Buffer.concat([length, typed, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const png = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Minimal PNG header (signature + IHDR width/height) — enough for pngDimensions.
function pngFixture(width: number, height: number): string {
  const header = Buffer.alloc(24);
  header.write("\x89PNG\r\n\x1a\n", 0, "latin1");
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "latin1");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return `data:image/png;base64,${header.toString("base64")}`;
}

function fixtureReport(): ReportData {
  const rows = [
    { label: "Result source", value: "OpenFEA Core Local (in-browser)" },
    { label: "Highest stress", value: "142 MPa" },
    { label: "Largest movement", value: "0.184 mm" }
  ];
  return {
    pageFormat: "a4",
    filename: "OpenFEA-Report_fixture_2026-07-10.pdf",
    reportDate: "2026-07-10",
    title: "Dynamic structural simulation report",
    projectName: "Cantilever Fixture",
    studyName: "Dynamic Structural",
    provenanceTier: "production_fea",
    provenanceLabel: "OpenFEA Core Local (in-browser)",
    statement: { sign: "undecided", word: "Undecided", sentence: "Safety factor 1.8 away from the sharp corner, asked 2.", reasons: ["The check with finer meshes was made for another setup."], gauge: { found: "1.8", caption: "Safety factor", asked: "asked 2", position: 1.8 / 3.8, isSettled: false } },
    goals: { headers: ["Asked", "Found", "Where", "Result"], rows: [["Safety factor, at least 2", "1.8", "Away from the sharp inside corner. Marked in figure 1", "Open"]], footnote: "This is the starting goal. The study has none of its own." },
    points: [{ title: "Sharp inside corner", state: "Open", notes: ["Stress at a sharp inside corner grows without limit with finer meshes."] }],
    computed: "42,381 nodes · 26,944 elements · quadratic tetrahedra (Tet10) · OpenFEA Core Local (in-browser), version 0.2.0 · computed on 2026-07-10 11:58",
    cases: null,
    keyResults: [
      { label: "Highest stress", value: "142 MPa" },
      { label: "Largest movement", value: "0.184 mm" },
      { label: "Lowest safety factor over time (yield, von Mises)", value: "1.8" },
      { label: "Force at the supports", value: "500 N" }
    ],
    geometry: [{ label: "Source", value: "Sample: Cantilever" }],
    geometryFiles: { headers: ["File", "Format", "Size"], rows: [["cantilever.step", "STEP", "12.0 KB"]] },
    materials: { headers: ["Material / target", "Young's modulus", "Poisson ratio", "Density", "Yield strength"], rows: [["Aluminum 6061 / Body", "68,900 MPa", "0.33", "2,700 kg/m^3", "276 MPa"]] },
    manufacturing: { headers: ["Material / target", "Process", "Process settings"], rows: [["Aluminum 6061 / Body", "CNC machining", "Solid stock · Isotropic"]] },
    supports: { title: "Supports", headers: ["Label", "Support", "Target"], rows: [["FS 1", "Fixed support (X, Y, Z)", "Fixed end"]] },
    loads: { title: "Loads", headers: ["Label", "Load", "Magnitude", "Direction", "Target"], rows: [["L1", "Force (total over the face)", "500 N", "Global -Z", "Free end"]] },
    boundaryFigure: {
      title: "Supports and loads on the part",
      png: ONE_PIXEL_PNG,
      unavailableLabel: "The 3D view did not provide this image.",
      caption: "Undeformed part. Labels match the Supports and Loads tables. Arrows show the direction of each load."
    },
    mesh: [{ label: "Nodes", value: "42,381" }, { label: "Elements", value: "26,944" }, { label: "Element type", value: "Tet10" }],
    meshConvergence: null,
    meshQuality: [
      { label: "Scaled Jacobian: worst, worst 5%, median", value: "0.214 / 0.512 / 0.803 (0 elements < 0.2)" },
      { label: "Tet10 det J ≤ 0 at a Gauss point", value: "0" },
      { label: "Elements past any limit", value: "12 of 26,944 (the limits are warning levels and do not block solving)" }
    ],
    solver: rows,
    figures: [
      { title: "Von Mises stress", png: ONE_PIXEL_PNG, unavailableLabel: "The 3D view did not provide this image.", legend: { min: "0 MPa", max: "142 MPa", colors: ["#0759d6", "#22c55e", "#ef4444"] }, caption: "Von Mises stress (MPa). Automatically selected peak von Mises stress frame (frame 17 of 21, 0.0800 s). Deformed shape, ×2,150 exaggeration (display only)." },
      { title: "Displacement", png: ONE_PIXEL_PNG, unavailableLabel: "The 3D view did not provide this image.", legend: { min: "0 mm", max: "0.184 mm", colors: ["#440154", "#21918c", "#fde725"] }, caption: "Displacement (mm). Automatically selected peak displacement magnitude frame (frame 21 of 21, 0.1000 s). Deformed shape, ×2,150 exaggeration (display only)." }
    ],
    trust: "1 to check",
    resultQuality: {
      headers: ["Check", "Value", "Status", "What it means"],
      rows: [
        ["Force balance", "Closed to less than 0.1%", "Pass", "The reactions carry the applied load."],
        ["Mesh convergence", "Not run", "Check", "One mesh cannot show how much the result depends on it. Run the mesh convergence check in the Mesh step."]
      ]
    },
    results: rows,
    resultParts: [{ title: "Load capacity", rows: [{ label: "Load multiplier to the goal", value: "1.2×, 600 N" }], note: "Every load times this just meets the goal." }],
    charts: [],
    analysisTables: [],
    diagnostics: ["Fixture diagnostic."],
    footerDisclaimer: "Development-grade analysis. Not a substitute for professional engineering review."
  };
}
