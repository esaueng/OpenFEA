import { Buffer } from "node:buffer";
import { Window } from "happy-dom";
import { describe, expect, test } from "vitest";
import { bracketDemoProject, bracketDisplayModel } from "@openfea/samples";
import type { ResultField, StructuralResultSummary, Study } from "@openfea/schema";
import { buildReportData } from "./report/reportData";
import { buildResultViewerHtml, resultViewerPayloadFromHtml, suggestedResultHtmlFilename } from "./resultViewerHtml";
import { askRun, setupOf, summaryOf } from "./state/analysisAnswers.testSupport";
import { answerFor, type Answer } from "./state/answer";
import { resultStatement } from "./state/answerStrip";
import { resultRampFloatStops, SAFETY_FACTOR_SCALE_MAX, safetyFactorColor, STRESS_RAMP, stressRampFloatStops } from "./resultColorScale";

const summary: StructuralResultSummary = {
  maxStress: 142,
  maxStressUnits: "MPa",
  maxDisplacement: 0.184,
  maxDisplacementUnits: "mm",
  safetyFactor: 1.8,
  reactionForce: 500,
  reactionForceUnits: "N"
};

const fields: ResultField[] = [
  { id: "stress", runId: "run", type: "stress", location: "node", values: [0, 71, 142], min: 0, max: 142, units: "MPa" },
  {
    id: "displacement",
    runId: "run",
    type: "displacement",
    location: "node",
    values: [0, 0.1, 0.184],
    vectors: [[0, 0, 0], [0, 0.1, 0], [0, 0.184, 0]],
    min: 0,
    max: 0.184,
    units: "mm"
  }
];

const answer = answerFor({ project: bracketDemoProject, study: bracketDemoProject.studies[0]!, displayModel: bracketDisplayModel, result: { summary, variants: [], outdatedBy: null } });

/** What the strip says of the same result. */
const said = (judged: Answer | null) => resultStatement({ answer: judged });

const surfaceMesh = { id: "surface", nodes: [[0, 0, 0], [1, 0, 0], [0, 1, 0]] as Array<[number, number, number]>, triangles: [[0, 1, 2]] as Array<[number, number, number]>, coordinateSpace: "model-mm" };

function viewerHtml(overrides: Partial<Parameters<typeof buildResultViewerHtml>[0]> = {}): string {
  const project = overrides.project ?? bracketDemoProject;
  const study = overrides.study ?? project.studies[0]!;
  const unitSystem = overrides.unitSystem ?? "SI";
  return buildResultViewerHtml({
    project,
    study,
    displayModel: bracketDisplayModel,
    summary,
    fields,
    surfaceMesh,
    unitSystem,
    statement: buildReportData({ project, study, displayModel: bracketDisplayModel, answer, statement: said(answer), resultSummary: summary, resultFields: fields, solverMeshSummary: null, runTiming: null, unitSystem, captures: {}, generatedAt: new Date("2026-07-14T12:00:00.000Z") }),
    exportedAt: "2026-07-14T12:00:00.000Z",
    ...overrides
  });
}

describe("self-contained result viewer", () => {
  test("says which figures of a load over time count the edge of the support", () => {
    const asked = { run: "dynamic5", goal: { safetyFactor: 12 } } as const;
    const { project, study, displayModel } = setupOf(asked);
    const own = summaryOf("dynamic5") as StructuralResultSummary;
    const judged = askRun(asked);
    const statement = buildReportData({ project, study, displayModel, answer: judged, statement: resultStatement({ answer: judged }), resultSummary: own, resultFields: [], solverMeshSummary: null, runTiming: null, unitSystem: "SI", captures: {}, generatedAt: new Date("2026-07-14T12:00:00.000Z") });
    const { headline, verdict } = resultViewerPayloadFromHtml(viewerHtml({ statement, summary: own }))!.statement;
    expect(verdict.title).toContain("Safety factor 10.33 away from the edge of the support");
    expect(headline.filter(({ label }) => label.endsWith(", whole part")).map(({ value }) => value)).toEqual(["8.106 MPa", "8.018"]);
  });

  test("reads historical result HTML while emitting OpenFEA branding", () => {
    const html = viewerHtml();
    expect(html).toContain("OpenFEA result viewer");
    const payload = resultViewerPayloadFromHtml(html)!;
    expect(payload.format).toBe("openfea-result-viewer");
    const legacyPayload = { ...payload, format: "opencae-result-viewer" as const };
    const encodedLegacyPayload = Buffer.from(JSON.stringify(legacyPayload)).toString("base64");
    const legacyHtml = html.replace(/<script id="openfea-result-data" type="application\/octet-stream">[A-Za-z0-9+/=]+<\/script>/,
      `<script id="opencae-result-data" type="application/octet-stream">${encodedLegacyPayload}</script>`);
    expect(resultViewerPayloadFromHtml(legacyHtml)).toEqual(legacyPayload);
  });

  test("embeds geometry and results without external dependencies", () => {
    const project = { ...bracketDemoProject, name: "Bracket </script><script>alert(1)</script>" };
    const html = viewerHtml({ project });

    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("Works offline");
    expect(html).not.toContain("https://");
    expect(html).not.toContain(project.name);
    expect(resultViewerPayloadFromHtml(html)).toMatchObject({
      format: "openfea-result-viewer",
      version: 1,
      project: { name: project.name },
      surfaceMesh: { id: "surface", triangles: [[0, 1, 2]] }
    });
  });

  test("creates a filesystem-safe filename", () => {
    expect(suggestedResultHtmlFilename("  Payload Bracket #4  ")).toBe("payload-bracket-4-results.html");
  });

  test("rejects unit markup before generating the offline viewer", () => {
    expect(() => viewerHtml({ summary: { ...summary, maxStressUnits: "</strong><svg onload=alert(1)>" } })).toThrow("unsafe HTML characters");
  });

  test("renders metrics through text-only DOM, with no innerHTML sink", () => {
    // The export-time unit check above fails closed, but the generated viewer
    // is a standalone file a recipient could edit. Metric values and units
    // must be written with textContent so no payload string can become markup.
    const html = viewerHtml();

    expect(html).not.toContain("innerHTML");
    expect(html).toContain("metrics.replaceChildren(");
    expect(html).toContain("st.textContent=v;");
  });

  test("states the answer of a static study in the words of the app and the report", () => {
    const { word, sentence } = answer!;
    const { verdict } = resultViewerPayloadFromHtml(viewerHtml())!.statement;
    expect(verdict.title).toBe(`${word}. ${sentence}`);
    expect(verdict.status).toBe(said(answer).sign);
  });

  test("names the load case its figures belong to", () => {
    const [study] = bracketDemoProject.studies;
    const cases = { ...study!, loadCases: [{ id: "down", name: "Down", enabled: true, loadIds: [] }, { id: "side", name: "Side", enabled: true, loadIds: [] }] } as Study;
    const statement = buildReportData({ project: bracketDemoProject, study: cases, displayModel: bracketDisplayModel, answer, statement: said(answer), resultSummary: summary, resultFields: fields, variant: { id: "case:down", name: "Down", kind: "case", caseId: "down" }, solverMeshSummary: null, runTiming: null, unitSystem: "SI", captures: {}, generatedAt: new Date() });
    const html = viewerHtml({ statement });
    expect(resultViewerPayloadFromHtml(html)!.statement.headlineOf).toBe("Figures of Down");
    expect(resultViewerPayloadFromHtml(viewerHtml())!.statement.headlineOf).toBeUndefined();
    expect(html).toContain("document.getElementById('metricsOf').textContent=said.headlineOf");
  });

  test("states the same labels, verdict and checks as the report", () => {
    const dynamic = { ...summary, transient: { analysisType: "dynamic_structural" as const, integrationMethod: "newmark_average_acceleration" as const, startTime: 0, endTime: 0.1, timeStep: 0.005, outputInterval: 0.005, dampingRatio: 0.02, frameCount: 21, peakDisplacementTimeSeconds: 0.1, peakDisplacement: 0.184 } };
    const statement = buildReportData({ project: bracketDemoProject, study: bracketDemoProject.studies[0]!, displayModel: bracketDisplayModel, answer: null, statement: said(null), resultSummary: dynamic, resultFields: fields, solverMeshSummary: null, runTiming: null, unitSystem: "SI", captures: {}, generatedAt: new Date() });
    const payload = resultViewerPayloadFromHtml(viewerHtml({ summary: dynamic, statement }))!;
    expect(payload.statement.headline.map(({ label }) => label)).toEqual(["Highest stress over time", "Largest movement over time", "Time of the largest movement", expect.stringMatching(/^Lowest safety factor over time/), "Force at the supports at the end"]);
    const { sentence } = said(null);
    expect(payload.statement.verdict).toEqual({ title: sentence, message: statement.statement.reasons.join(" ") });
    expect(payload.statement.quality).toHaveLength(statement.resultQuality.rows.length);
  });

  test("draws the deformed shape at the exaggeration it names, in either unit system", () => {
    // Solver surfaces are in metres and displacements in millimetres. "1.0x" used to add
    // the millimetres to the metres, a thousand times what it said.
    const bar = { ...surfaceMesh, nodes: [[0, 0, 0], [0.18, 0, 0], [0.18, 0.024, 0]] as Array<[number, number, number]>, coordinateSpace: "solver" };
    const onSurface = fields.map((field) => ({ ...field, surfaceMeshRef: "surface" }));
    const drawnTip = (unitSystem: "SI" | "US") => {
      const { deformation, fields: shown } = resultViewerPayloadFromHtml(viewerHtml({ surfaceMesh: bar, fields: onSurface, unitSystem }))!;
      if (deformation?.kind !== "displacement") throw new Error("Expected a displacement shape.");
      const tip = shown.find((field) => field.type === "displacement")!.vectors![2]![1];
      return { exaggeration: deformation.factor, metres: tip * deformation.factor * deformation.meshUnitsPerFieldUnit };
    };
    for (const unitSystem of ["SI", "US"] as const) {
      const { exaggeration, metres } = drawnTip(unitSystem);
      expect(metres / 0.000184).toBeCloseTo(exaggeration, 6);
      // Visible, and still recognisable as the part.
      expect(metres).toBeGreaterThan(0.18 * 0.02);
      expect(metres).toBeLessThan(0.18 * 0.25);
    }
  });

  test("gives a mode shape no physical size, and hides the control when nothing moves", () => {
    const shape: ResultField = { ...fields[1]!, id: "mode-1", type: "mode_shape", units: "normalized", modeIndex: 1, surfaceMeshRef: "surface" };
    expect(resultViewerPayloadFromHtml(viewerHtml({ fields: [shape] }))!.deformation).toEqual({ kind: "mode_shape", shareOfPart: 0.1 });
    expect(resultViewerPayloadFromHtml(viewerHtml({ fields: [fields[0]!] }))!.deformation).toBeNull();
    // It is chosen among shapes, not among moments.
    expect(viewerHtml()).toContain('<label id="frameLabel">Moment<');
    expect(viewerHtml({ summary: summaryOf("modal"), fields: [shape] })).toContain('<label id="frameLabel">Shape<');
  });

  test("names every field, and shows it in the units of the headline values", () => {
    const html = viewerHtml({ unitSystem: "US" });
    const payload = resultViewerPayloadFromHtml(html)!;
    expect(payload.fields[0]!.units).toBe("ksi");
    expect(payload.statement.headline[0]!.value).toMatch(/ksi$/);
    expect(html).toContain('"stress:principal_max":"Largest principal stress σ₁, averaged at the nodes"');
  });

  test("emits the shared stress ramp rather than its own copy of the stops", () => {
    // The ramp used to be hand-copied into four places in three formats: hex here and in
    // the report theme, normalized float triples in this generated viewer, and CSS custom
    // properties. A change to any one of them would have split what a colour means between
    // the screen, the PDF and the exported viewer.
    const stops = stressRampFloatStops();
    expect(stops).toHaveLength(STRESS_RAMP.length);
    // #0759d6 -> 7/255, 89/255, 214/255
    expect(stops[0]).toEqual([0.027, 0.349, 0.839]);
    expect(stops[stops.length - 1]).toEqual([0.937, 0.267, 0.267]);

    const html = viewerHtml();
    expect(html).toContain(JSON.stringify(stops));
    // The interpolation actually ran: no literal expression survives into the output.
    expect(html).not.toContain("stressRampFloatStops()");
    expect(html).not.toContain("resultRampFloatStops(");
  });

  test("colours safety factor on the workspace's fixed absolute scale, not the stress ramp", () => {
    // Every field used to be drawn with the stress ramp relative to its own range, so a
    // high (safe) factor of safety rendered red in the exported viewer.
    const html = viewerHtml();
    const script = html.match(/const SF_BANDS=[\s\S]*?function sf\(v\)\{[\s\S]*?\}(?=function rampStops)/)?.[0];
    expect(script).toBeTruthy();
    const sf = new Function(`${script}; return sf;`)() as (value: number) => number[];
    const channels = (hex: string) => [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
    // Same colour as the workspace (to within the 3-decimal float rounding) for a
    // yielding, a cautionary and a very safe factor.
    for (const value of [0.5, 1.5, 158]) {
      const exported = sf(value).map((channel) => channel * 255);
      channels(safetyFactorColor(value)).forEach((channel, index) => {
        expect(Math.abs(exported[index]! - channel), `SF ${value} channel ${index}`).toBeLessThanOrEqual(1);
      });
    }
    expect(html).toContain("isSf?sf(at*SF_MAX):ramp(at,f.type)");
    // Other fields keep their own ramp, and the legend bar follows the field.
    expect(html).toContain(JSON.stringify(resultRampFloatStops("displacement")));
    expect(html).toContain("getElementById('legendBar').style.background=isSf?SF_GRADIENT");
  });

  test("looks a colour up at each pixel, so between nodes it shows what the workspace shows", () => {
    // Mixing the colours of the nodes drew a purple halfway between blue and red, which no
    // legend has, and hid where a safety factor falls below 1.
    const html = viewerHtml();
    const source = html.match(/^function contourShare\(f,v\)\{.*\}$/m)?.[0];
    expect(source).toBeTruthy();
    const share = new Function(`${source}; return contourShare;`)() as (field: Pick<ResultField, "type" | "min" | "max">, value: number | null) => number;
    const safety = { type: "safety_factor" as const, min: 0.5, max: 10_000 };
    expect(1 / ((share(safety, 0.5) + share(safety, 2)) / 2)).toBeCloseTo(0.8, 12);
    expect(1 / ((share(safety, 0.5) + share(safety, 10_000)) / 2)).toBeCloseTo(1, 3);
    // JSON has no NaN: a missing value stays at the unsafe end of the scale.
    expect(share(safety, null)).toBe(1e6);
    expect((share({ type: "stress", min: 10, max: 30 }, 10) + share({ type: "stress", min: 10, max: 30 }, 30)) / 2).toBe(0.5);
    expect(html).toContain(`uReciprocal>0.5?1.0/(max(vShare,1e-6)*${SAFETY_FACTOR_SCALE_MAX.toFixed(1)}):vShare`);
    expect(html).not.toContain("vColor");
    // WebGL repeats a texture unless told otherwise, which drew every factor from 3 up in the red of 0.
    expect(html).toContain("gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);");
  });

  test("defines its colours before it draws, whichever field comes first", () => {
    const html = viewerHtml();
    expect(html.indexOf("SF_GRADIENT=")).toBeLessThan(html.indexOf("window.onresize=draw;update();"));
  });

  test("shows the error box only with an error, so the part can be rotated and zoomed", () => {
    // The box lies over the picture. Its own display rule kept it there while it was hidden.
    const html = viewerHtml();
    const window = new Window();
    window.document.head.innerHTML = html.match(/<style>.*?<\/style>/s)![0];
    window.document.body.innerHTML = html.match(/<main>.*?<\/main>/s)![0];
    const error = window.document.getElementById("error")!;
    const display = () => window.getComputedStyle(error).display;
    expect(display()).toBe("none");
    error.removeAttribute("hidden");
    expect(display()).toBe("grid");
  });
});