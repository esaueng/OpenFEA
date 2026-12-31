// @vitest-environment happy-dom
// The table of each analysis, over the results of real runs, beside the bar and the play row that show the same.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ResultField, ResultSummary, Study } from "@openfea/schema";
import { nonlinearDetails, nonlinearSummary } from "../../newAnalysisFixtures";
import type { LocalResultBundle } from "../../projectFile";
import { createRunRecord, withRunRecord } from "../../runHistory";
import { analysisAnswerFor, type AnalysisAnswer } from "../../state/analysisAnswers";
import { recordOf, setupOf, summaryOf, type AskedRun, type Changeable } from "../../state/analysisAnswers.testSupport";
import { openDocument } from "../../state/projectDocument";
import { resultSessionReducer } from "../../state/resultSession";
import { runInputsSignature } from "../../state/runInputs";
import { computedResults, dynamicResults } from "../../state/testSupport";
import { createWorkspace, WorkspaceContext } from "../../state/workspace";
import { patchSlice, type SheetTab, type WorkspaceState } from "../../state/workspaceState";
import { PlayRow } from "../workspace/PlayRow";
import { ResultBar } from "../workspace/ResultBar";
import { SheetRow, TableSheet } from "../workspace/TableSheet";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** What a busy machine takes to load a table. */
const LOADED_ON_DEMAND = { timeout: 15_000 };

type Shown = AskedRun & { fields?: ResultField[]; summary?: ResultSummary; tab?: SheetTab; isOutdated?: boolean; isCompared?: boolean };

/** A study whose last run is this one, with its sheet open. */
async function show({ fields = [], tab = "analysis", isOutdated = false, isCompared = false, ...asked }: Shown) {
  const { project: empty, study, displayModel } = setupOf(asked);
  const summary = asked.summary ?? summaryOf(asked.run, asked.change);
  const bundle: LocalResultBundle = { ...computedResults("run-now"), summary, fields };
  const before = asked.other ? withRunRecord(empty, recordOf(asked.other, { project: empty, study: { ...study, meshSettings: { ...study.meshSettings, preset: "coarse" } } as Study, displayModel })) : empty;
  const record = createRunRecord({ runId: "run-now", project: before, study, displayModel, bundle });
  const project = record ? withRunRecord(before, record) : before;
  const workspace = createWorkspace();
  const { store } = workspace;
  const signature = runInputsSignature(project, study, displayModel);
  store.update((state): WorkspaceState => ({
    ...state,
    document: openDocument(project, displayModel),
    navigation: { homeRequested: false, activeStep: "results", openEntry: null },
    answerRule: { judge: analysisAnswerFor, failed: false },
    sheet: { ...state.sheet, tab },
    comparison: isCompared ? { left: { studyId: study.id, runId: "run-now" }, right: { studyId: study.id, runId: "run-now" } } as NonNullable<WorkspaceState["comparison"]> : null,
    results: resultSessionReducer({}, { type: "completed", studyId: study.id, runId: "run-now", bundle, inputsSignature: isOutdated ? "before the change" : signature, currentSignature: signature, elapsedMs: 1 })
  }));
  store.update((state) => patchSlice(state, "viewer", { resultMode: fields[0]?.type ?? "stress", modeIndex: 1 }));
  render(<WorkspaceContext value={workspace}>{isCompared ? null : <><ResultBar /><PlayRow /></>}<TableSheet study={study} /></WorkspaceContext>);
  await waitFor(() => expect(document.querySelector(".sheet-body")!.textContent).not.toBe(""), LOADED_ON_DEMAND);
  return { ...workspace, state: () => store.getState() };
}

const table = (name: string) => screen.getByRole<HTMLTableElement>("table", { name });
/** The text of each row, its cells apart. */
const rowsOf = (name: string) => [...table(name).rows].map((row) => [...row.cells].map(({ textContent }) => textContent).join(" | "));
const row = (name: string) => within(screen.getByRole("region")).getByRole<HTMLButtonElement>("button", { name });
const shownRow = () => screen.getByRole("region").querySelector('table [aria-pressed="true"]')?.textContent;
const curve = () => within(screen.getByRole("region")).getByRole("slider");
const reading = () => curve().getAttribute("aria-valuetext");

/** As the solvers write them: the number of the shape is all that a field knows of it. */
const shapeFields = (count: number) => Array.from({ length: count }, (_, index) => ({ ...computedResults("run-now").fields[0]!, id: `shape-${index + 1}`, type: "mode_shape", component: undefined, modeIndex: index + 1, values: [0, 0.5, 1], min: 0, max: 1, units: "", vectors: [[0, 0, 0], [0, 0.5, 0], [0, 1, 0]] }) as unknown as ResultField);

describe("buckling shapes", () => {
  test("stand in the order of the load, with where the material yields, what the load is then and what is asked", async () => {
    await show({ run: "buckling5", goal: { minLoadFactor: 3 }, fields: shapeFields(3), change: (summary) => { summary.reference.yieldLoadFactor = 20; } });
    expect(rowsOf("Buckling shapes")).toEqual([
      "Shape | Buckles at | Asked 3 | L1 is then | What it means",
      expect.stringMatching(/^Shape 1 \| 2\.778× \| Missed \| 11,110 N \| Comes first, so it counts$/),
      expect.stringMatching(/^Shape 2 \| 11\.\d+× \| – \| 44,\d+ N \| Only if shape 1 is held back$/),
      "Material yields | 20× | – | 80,000 N | Factors past this do not hold",
      expect.stringMatching(/^Shape 3 \| 24\.\d+× \| – \| .* \| After the material yields$/)
    ]);
  });

  test("are judged as the answer above the part, where the load is reached and where the material yields before", async () => {
    const judged = async (patch: Partial<Shown>) => {
      const { state, select } = await show({ run: "buckling5", fields: shapeFields(3), ...patch });
      const rows = rowsOf("Buckling shapes").slice(1).map((text) => text.split(" | ")).map((cells) => `${cells[0]}: ${cells[2]}`);
      const { word } = select.strip(state())!;
      cleanup();
      return [word, ...rows.slice(0, 2)];
    };
    expect(await judged({ goal: { minLoadFactor: 2.77 } })).toEqual(["Undecided", "Shape 1: Open", "Shape 2: –"]);
    expect(await judged({ goal: { minLoadFactor: 2 }, change: (summary) => { summary.reference.yieldLoadFactor = 1.5; } })).toEqual(["Undecided", "Material yields: –", "Shape 1: Open"]);
  });

  test("say so where the first comes before the whole load", async () => {
    await show({ run: "buckling5", fields: shapeFields(3), change: (summary) => { summary.modes[0].loadFactor = 0.8; } });
    expect(rowsOf("Buckling shapes")[1]).toMatch(/ \| Missed \| .* \| Buckles under this load$/);
  });

  test("mark none while two results are compared, and say whose they are", async () => {
    await show({ run: "buckling5", fields: shapeFields(3), isCompared: true });
    expect(shownRow()).toBeUndefined();
    expect(screen.getByRole("region").textContent).toContain("These are the figures of Run 1. Choosing a row closes the comparison.");
  });

  test("a row, the bar and the part show one shape, and the arrows go on from it", async () => {
    const { state } = await show({ run: "buckling5", fields: shapeFields(3) });
    const inBar = () => document.querySelector('.shown-bar [aria-label^="Shape"]')?.getAttribute("aria-label");
    expect([shownRow(), inBar()]).toEqual(["Shape 1", expect.stringMatching(/^Shape 1,/)]);
    row("Shape 2").focus();
    fireEvent.click(row("Shape 2"));
    expect([state().viewer.modeIndex, shownRow(), inBar()]).toEqual([2, "Shape 2", expect.stringMatching(/^Shape 2,/)]);
    fireEvent.keyDown(row("Shape 2"), { key: "ArrowDown" });
    expect([state().viewer.modeIndex, document.activeElement?.textContent]).toEqual([3, "Shape 3"]);
    fireEvent.click(document.querySelector('.shown-bar [aria-label^="Shape"]')!);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Shape 1/ }));
    expect(shownRow()).toBe("Shape 1");
    expect([...table("Buckling shapes").querySelectorAll("button")].map(({ tabIndex }) => tabIndex)).toEqual([0, -1, -1]);
  });

  test("of a run before a change hold nothing against the load and the goal of now", async () => {
    await show({ run: "buckling5", fields: shapeFields(3), isOutdated: true });
    expect(rowsOf("Buckling shapes")[0]).toBe("Shape | Buckles at | What it means");
    expect(screen.getByRole("region").textContent).toContain("These are the figures of the run before the change.");
  });
});

describe("natural frequencies", () => {
  test("say how far they lie from the band and what share of the mass free to move they move", async () => {
    await show({ run: "modal5", goal: { clearBandHz: [45, 65] }, fields: shapeFields(6) });
    const [head, first, second, ...others] = rowsOf("Natural frequencies");
    expect(head).toBe("Shape | FrequencyHz | Distance to the range to keep freeHz | How it moves | Mass along X | Mass along Y | Mass along Z");
    expect(first).toMatch(/^Shape 1 \| 30\.92 \| 14\.1 \| Sways along [XYZ]/);
    expect(second).toMatch(/^Shape 2 \| 61\.47 \| Inside \|/);
    expect(others.at(-1)).toMatch(/^Together \|.*Of 0\.1905 kg free to move \| 86% \| 80% \| <0\.1%$/);
    expect(screen.getByRole("img", { name: /Keep free: 45 to 65 Hz/ })).toBeTruthy();
  });

  test("of a run before a change are not held against the band of now", async () => {
    await show({ run: "modal5", goal: { clearBandHz: [45, 65] }, fields: shapeFields(6), isOutdated: true });
    expect(rowsOf("Natural frequencies")[0]).not.toContain("Distance to the range to keep free");
    expect(screen.queryByRole("img", { name: /Keep free/ })).toBeNull();
  });

  test("mark none while two results are compared", async () => {
    await show({ run: "modal5", fields: shapeFields(6), isCompared: true });
    expect(shownRow()).toBeUndefined();
  });

  test("say when the mass is that of a simpler model", async () => {
    await show({ run: "modal5", fields: shapeFields(6), change: (summary) => { summary.massParticipation.computedOnProjectedModel = true; } });
    expect(screen.getByRole("region").textContent).toContain("simplified mesh with linear elements (Tet4)");
  });

  test("without a record of the mass have only what is known", async () => {
    await show({ run: "modal5", fields: shapeFields(6), change: (summary) => { delete summary.massParticipation; } });
    expect(rowsOf("Natural frequencies").slice(0, 2)).toEqual(["Shape | FrequencyHz", "Shape 1 | 30.92"]);
  });
});

describe("frequencies", () => {
  test("start at the peak, read any other by key, and go back to it when they are left", async () => {
    await show({ run: "harmonicFine", goal: { maxDisplacementMm: 1 } });
    expect(reading()).toMatch(/^Highest 1\.24\d* mm at 600\.\d Hz$/);
    expect(curve().textContent).toContain("Asked: at most 1 mm");
    fireEvent.keyDown(curve(), { key: "End" });
    expect(reading()).toMatch(/ at 4,500 Hz$/);
    expect(screen.getByRole("figure").textContent).toContain(reading());
    fireEvent.keyDown(curve(), { key: "ArrowLeft" });
    expect(reading()).toMatch(/^Highest/);
    fireEvent.keyDown(curve(), { key: "Home" });
    expect(reading()).toMatch(/ at 0 Hz$/);
    fireEvent.blur(curve());
    expect(reading()).toMatch(/^Highest/);
    expect(rowsOf("Movement at the natural frequencies")).toEqual(expect.arrayContaining([expect.stringMatching(/^60\d[\d.]* \| 1\.2\d*$/), expect.stringMatching(/\| Outside the range$/)]));
  });

  test("have what is asked in the units of the project, and not of a run before a change", async () => {
    await show({ run: "harmonicFine", goal: { maxDisplacementMm: 1 }, project: (project) => ({ ...project, unitSystem: "US" }) });
    expect(curve().textContent).toContain("Asked: at most 0.03937 in");
    // The line lies where the scale in inches has it, a little under the peak of 1.24 mm.
    const [line, peak] = [curve().querySelector(".curve-asked line")!.getAttribute("y1"), curve().querySelector(".curve-lines circle")!.getAttribute("cy")].map(Number) as [number, number];
    expect(line).toBeGreaterThan(peak);
    expect(line - peak).toBeLessThan(5);
    cleanup();
    await show({ run: "harmonicFine", goal: { maxDisplacementMm: 1 }, fields: computedResults("run-now").fields, isOutdated: true });
    expect(screen.getByRole("figure").textContent).not.toContain("Asked");
  });

  test("are read under the pointer, which starts at the axis and not at the edge of the drawing", async () => {
    await show({ run: "harmonicFine" });
    const drawing = curve();
    const width = Number(drawing.getAttribute("width"));
    const left = Number(drawing.querySelector(".curve-axes line")!.getAttribute("x1"));
    const right = Number(drawing.querySelector(".curve-axes line")!.getAttribute("x2"));
    // Drawn at half its size, from 100 px on.
    vi.spyOn(drawing, "getBoundingClientRect").mockReturnValue({ left: 100, width: width / 2 } as DOMRect);
    const pointAt = (place: number) => {
      fireEvent.pointerMove(drawing, { clientX: 100 + place / 2 });
      return reading();
    };
    // The solved ones are 0, 600.8 and 4,500 Hz.
    expect(pointAt(left + 0.06 * (right - left))).toMatch(/ at 0 Hz$/);
    expect(pointAt(left + 0.07 * (right - left))).toMatch(/ at 600\.8 Hz$/);
    expect(pointAt(left + 0.56 * (right - left))).toMatch(/ at 600\.8 Hz$/);
    expect(pointAt(left + 0.57 * (right - left))).toMatch(/ at 4,500 Hz$/);
  });

  test("go back to the peak when a new sweep has fewer points than the one being read", async () => {
    // The chart read a point that was no longer there, and the whole app stopped.
    const { store } = await show({ run: "harmonicFine" });
    fireEvent.keyDown(curve(), { key: "End" });
    act(() => store.update((state) => {
      const [id, session] = Object.entries(state.results)[0]!;
      const summary = structuredClone(session.data!.summary) as ReturnType<typeof JSON.parse>;
      for (const list of ["frequenciesHz", "displacementAmplitudes"]) summary.frequencyResponse[list].pop();
      return { ...state, results: { ...state.results, [id]: { ...session, data: { ...session.data!, summary } } } };
    }));
    expect(reading()).toMatch(/^Highest/);
  });
});

/** Four saved moments. The solver counts them in twos, and nothing is loaded at the first. */
function moments(): ResultField[] {
  const field = (type: ResultField["type"], position: number, value: number, location: "node" | "element" = "node") => ({ id: `${type}-${location}-${position}`, runId: "run-now", type, location, ...(location === "node" ? { surfaceMeshRef: "surface", values: [0, value / 2, value] } : { values: [value] }), ...(type === "stress" ? { component: "von_mises" } : {}), min: 0, max: 9, units: { stress: "MPa", displacement: "mm" }[type as string] ?? "ratio", frameIndex: position * 2, timeSeconds: position * 0.004 }) as ResultField;
  return [0, 2, 9, 4].flatMap((size, position) => [field("displacement", position, size), field("stress", position, size), field("stress", position, size * 1.5, "element"), field("safety_factor", position, size ? 40 / size : 0, "element"), field("safety_factor", position, size ? 40 / size : 10_000)]);
}

describe("over time", () => {
  const overTime = (patch: Partial<Shown> = {}) => show({ run: "dynamic5", fields: moments(), summary: { ...dynamicResults("run-now").summary, provenance: computedResults("run-now").summary.provenance } as ResultSummary, goal: { maxDisplacementMm: 10, safetyFactor: 2 }, ...patch });
  const slider = () => within(screen.getByRole("toolbar", { name: "Moments of the run" })).getByRole("slider");

  test("has every saved moment as a row and a dot, and what is asked as a line", async () => {
    await overTime();
    expect(rowsOf("Saved moments")).toEqual(["Moments | Movementmm | StressMPa", "0 | 0 | 0", "0.004 | 2 | 3", "0.008 | 9 | 13.5", "0.012 | 4 | 6"]);
    expect(curve().querySelectorAll(".curve-dot")).toHaveLength(4);
    expect(curve().getAttribute("aria-label")).toBe("Largest movement");
    expect(curve().textContent).toContain("Asked: at most 10 mm");
  });

  test("row, curve, play row and part show one moment, whichever is used", async () => {
    const { state, playback } = await overTime();
    act(() => playback.showFrame(0));
    fireEvent.click(row("0.008"));
    expect([state().playback.frameIndex, reading(), slider().getAttribute("aria-valuetext")]).toEqual([4, "9 mm at 0.008 s", "0.008 s, 3 of 4"]);
    fireEvent.keyDown(curve(), { key: "ArrowRight" });
    expect([state().playback.frameIndex, shownRow(), slider().getAttribute("aria-valuetext")]).toEqual([6, "0.012", "0.012 s, 4 of 4"]);
    slider().focus();
    fireEvent.keyDown(slider(), { key: "Home" });
    expect([shownRow(), reading()]).toEqual(["0", "0 mm at 0 s"]);
    act(playback.toggle);
    fireEvent.keyDown(curve(), { key: "End" });
    expect(state().playback).toMatchObject({ playing: false, frameIndex: 6 });
  });

  test("follows the quantity on the part, and a moment without stress has no safety factor", async () => {
    const { viewer } = await overTime();
    act(() => viewer.showQuantity({ resultMode: "safety_factor" }));
    expect(rowsOf("Saved moments")).toEqual(["Moments | Safety factor | Movementmm | StressMPa", "0 | – | 0 | 0", "0.004 | 20 | 2 | 3", "0.008 | 4.444 | 9 | 13.5", "0.012 | 10 | 4 | 6"]);
    expect(curve().textContent).toContain("Asked: at least 2");
    expect(document.querySelector(".curve-lines path")!.getAttribute("d")).not.toContain("NaN");
  });

  test.each([[2, 0], [12, 1]])("a safety factor with the support edge in it says so, and where the answer counts another: asked %s", async (safetyFactor, notes) => {
    const { viewer } = await overTime({ summary: undefined, goal: { safetyFactor } });
    act(() => viewer.showQuantity({ resultMode: "safety_factor" }));
    expect(curve().getAttribute("aria-label")).toBe("Lowest safety factor, whole part");
    expect(screen.getByRole("region").textContent).toContain("The lowest value sits at the edge of the support. Away from sharp corners and the edges of supports it is 10.33");
    expect(screen.getByRole("region").textContent!.split("which is what the answer counts")).toHaveLength(1 + notes);
    act(() => viewer.showQuantity({ resultMode: "stress" }));
    expect(curve().getAttribute("aria-label")).toBe("Highest stress, von Mises, whole part");
    expect(screen.getByRole("region").textContent).toContain("it is 6.291 MPa");
  });

  test("a safety factor past the scale is left out of the line, which says so, and a pin has none where the part has none", async () => {
    const { viewer } = await overTime();
    act(() => viewer.showQuantity({ resultMode: "safety_factor" }));
    act(() => viewer.addProbe({ kind: "surface", surfaceMeshId: "surface", triangle: [0, 1, 2], barycentric: [0, 1, 0] }));
    // The scale ends at four times the lowest, 4.444.
    expect(curve().textContent).toContain("higher than 17.78 is not drawn");
    expect(curve().querySelectorAll(".curve-dot")).toHaveLength(2);
    expect(document.querySelector(".curve-lines path")!.getAttribute("d")!.match(/[ML]/g)).toEqual(["M", "L"]);
    expect(rowsOf("Saved moments")[1]).toMatch(/^0 \| – \| – \|/);
  });

  test("moments that lie close together keep names of their own, as on the curve and in the play row", async () => {
    const close = moments().map((field) => ({ ...field, timeSeconds: 0.1 + field.timeSeconds! / 8 }));
    await overTime({ fields: close });
    expect(rowsOf("Saved moments").slice(1).map((text) => text.split(" | ")[0])).toEqual(["0.1", "0.1005", "0.101", "0.1015"]);
    fireEvent.click(row("0.1005"));
    expect([reading(), slider().getAttribute("aria-valuetext")]).toEqual(["2 mm at 0.1005 s", "0.1005 s, 2 of 4"]);
  });

  test("a stress that is kept on the surface only says that it is averaged there", async () => {
    const shear = moments().filter(({ type, location }) => type === "stress" && location === "node").map((field) => ({ ...field, id: `${field.id}-shear`, component: "max_shear" }) as ResultField);
    const { viewer } = await overTime({ fields: [...moments(), ...shear] });
    act(() => viewer.showQuantity({ resultMode: "stress", stressComponent: "max_shear" }));
    expect(rowsOf("Saved moments")[0]).toBe("Moments | Stress, max shearMPa, averaged on the surface | Movementmm | StressMPa");
    expect(curve().textContent).toContain("Stress, max shear, MPa, averaged on the surface");
  });

  test("shows no dots where they would hide the line", async () => {
    const [first] = moments();
    await overTime({ fields: Array.from({ length: 300 }, (_, index) => ({ ...first!, id: `movement-${index}`, values: [0, 1, index], frameIndex: index, timeSeconds: index / 1000 })) });
    expect(curve().querySelectorAll(".curve-dot")).toHaveLength(0);
    expect(document.querySelector(".curve-lines path")).toBeTruthy();
  });

  test("a key with Alt stays with the browser", async () => {
    const { state } = await overTime();
    const before = state().playback.frameIndex;
    expect(fireEvent.keyDown(curve(), { key: "ArrowLeft", altKey: true })).toBe(true);
    expect(state().playback.frameIndex).toBe(before);
  });

  test("names the load case beside another one", async () => {
    const { store } = await overTime();
    act(() => store.update((state) => {
      const [id, session] = Object.entries(state.results)[0]!;
      return { ...state, results: { ...state.results, [id]: { ...session, data: { ...session.data!, activeVariantId: "case-2", variantRefs: [{ id: "case-1", name: "Normal" }, { id: "case-2", name: "Storm" }] } } } } as unknown as WorkspaceState;
    }));
    expect(screen.getByRole("figure").querySelector("strong")!.textContent).toBe("Largest movement for Storm");
  });

  test("a pinned point has a column, which goes with it", async () => {
    const { viewer, state } = await overTime();
    act(() => viewer.addProbe({ kind: "surface", surfaceMeshId: "surface", triangle: [0, 1, 2], barycentric: [0, 1, 0] }));
    act(() => viewer.addProbe({ kind: "surface", surfaceMeshId: "surface", triangle: [0, 1, 2], barycentric: [0, 0, 1] }));
    expect(rowsOf("Saved moments")[0]).toBe("Moments | P1mm | P2mm | Movementmm | StressMPa");
    expect(rowsOf("Saved moments")[3]).toBe("0.008 | 4.5 | 9 | 9 | 13.5");
    fireEvent.click(row("Remove P1"));
    expect(state().viewer.probes).toHaveLength(1);
    fireEvent.click(row("Clear all"));
    expect(rowsOf("Saved moments")[0]).toBe("Moments | Movementmm | StressMPa");
  });
});

describe("contacts", () => {
  const separable = (study: Study) => ({ ...study, contacts: [{ id: "contact-1", type: "contact", separation: true, primarySelectionRef: study.namedSelections[1]!.id, secondarySelectionRef: study.namedSelections[2]!.id }] }) as unknown as Study;
  const contactsOf = (patch: object = {}) => {
    // The first is the whole body.
    const [, one, other] = setupOf({ run: "yieldFine" }).study.namedSelections;
    return { ...nonlinearSummary, safetyFactor: 3, nonlinear: { ...nonlinearDetails, plasticity: undefined, contacts: [{ ...nonlinearDetails.contacts![0]!, source: one!.id, target: other!.id, ...patch }] } } as ResultSummary;
  };

  test("say what they carry and how they touch, and a row marks both sides on the part until it is chosen again", async () => {
    const { state, select } = await show({ run: "yieldFine", study: separable, summary: contactsOf({ normalForce: [0, -400, 0], frictionForce: [30, 40, 0] }), fields: computedResults("run-now").fields });
    const [head, first] = rowsOf("Contacts");
    expect(head).toBe("Contact | PushesN | SidewaysN | Touching | Highest pressureMPa, not judged | Largest gapmm | Sliding");
    expect(first).toMatch(/^.+ on .+ \| 400 \| 50 \| 25% \| 42 \| 0\.05 \| 20%$/);
    const [button] = within(table("Contacts")).getAllByRole("button");
    fireEvent.click(button!);
    expect(button!.getAttribute("aria-pressed")).toBe("true");
    expect(select.workingFaceIds(state())).toEqual(["face-base-left", "face-load-top"]);
    fireEvent.click(button!);
    expect(button!.getAttribute("aria-pressed")).toBe("false");
  });

  test("of a result that kept one force only name it so, and leave out what is not known", async () => {
    await show({ run: "yieldFine", study: separable, summary: contactsOf({ slidingFraction: undefined }), fields: computedResults("run-now").fields });
    expect(rowsOf("Contacts")[0]).toBe("Contact | ForceN | Touching | Highest pressureMPa, not judged | Largest gapmm");
    expect(rowsOf("Contacts")[1]).toMatch(/ \| 480 \| 25% \|/);
  });
});

describe("load steps", () => {
  const yielding = (study: Study) => ({ ...study, solverSettings: { ...study.solverSettings, yielding: true } }) as Study;
  /** Load, movement in mm and the largest permanent strain of each step. */
  const STEPS = [[0.5, 0.5, 0], [0.8, 0.9, 0.002], [0.9, 1.3, 0.008], [1, 2, 0.02]];
  const stepped = (steps = STEPS, more: (summary: Changeable) => void = () => undefined) => (summary: Changeable) => {
    summary.nonlinear.loadStepHistory = steps.map(([loadFraction, maxDisplacement, maxPlasticStrain]) => ({ loadFraction, maxDisplacement, maxPlasticStrain }));
    summary.nonlinear.loadFraction = steps.at(-1)![0];
    summary.nonlinear.plasticity.maxPlasticStrain = steps.at(-1)![2];
    more(summary);
  };
  /** The largest strain sits at the sharp corner, and the rest of the part has half of it. */
  const atCorner = (summary: Changeable) => {
    const [whole, half] = [1, 0.5].map((share) => STEPS.map(([, , strain]) => share * strain!));
    summary.solveRecord.plasticStrain = { corner: { strain: whole!.at(-1), pointMm: [0, 0, 0] }, rest: { strain: half!.at(-1), pointMm: [1, 0, 0] }, restSteps: half };
  };
  const steps = (patch: Partial<Shown> = {}) => show({ run: "yieldFine", study: yielding, fields: computedResults("run-now").fields, change: stepped(), ...patch });
  const region = () => screen.getByRole("region").textContent;

  test("draw the load over the movement from no load on, with the goal as a line and where it is passed in the words of the answer", async () => {
    const { select, state } = await steps({ goal: { maxDisplacementMm: 1 } });
    expect(rowsOf("Load steps")).toEqual(["Load% | Movementmm | Permanent strain%", "50 | 0.5 | 0", "80 | 0.9 | 0.2", "90 | 1.3 | 0.8", "100 | 2 | 2"]);
    expect([curve().getAttribute("aria-label"), reading()]).toEqual(["Load against the largest movement", "100% of the load: 2 mm"]);
    expect(curve().querySelectorAll(".curve-dot")).toHaveLength(5);
    const line = curve().querySelector(".curve-asked line")!;
    expect(line.getAttribute("x1")).toBe(line.getAttribute("x2"));
    expect(curve().textContent).toContain("Asked: at most 1 mm");
    const passes = "It passes 1 mm between 80% and 90% of the load.";
    expect(region()).toContain(passes);
    expect(select.strip(state())!.reason).toBe(passes);
  });

  test("are read along the curve, whose step is marked in the table, and are no buttons", async () => {
    await steps();
    const marked = () => table("Load steps").querySelector("[data-shown]")?.firstChild?.textContent;
    expect(marked()).toBe("100");
    fireEvent.keyDown(curve(), { key: "ArrowLeft" });
    expect([reading(), marked()]).toEqual(["90% of the load: 1.3 mm", "90"]);
    fireEvent.keyDown(curve(), { key: "Home" });
    expect([reading(), marked()]).toEqual(["None of the load: 0 mm", undefined]);
    fireEvent.blur(curve());
    expect(marked()).toBe("100");
    expect(within(table("Load steps")).queryAllByRole("button")).toEqual([]);
    expect(region()!.split("No other has a picture.")).toHaveLength(2);
  });

  test("follow the strain where the part shows it, and that of the rest where the answer judges it", async () => {
    const { store, select, state } = await steps({ goal: { maxPlasticStrain: 0.005 }, change: stepped(STEPS, atCorner) });
    act(() => store.update((now) => patchSlice(now, "viewer", { resultMode: "plastic_strain" })));
    expect([curve().getAttribute("aria-label"), reading()]).toEqual(["Load against the permanent strain in the rest", "100% of the load: 1%"]);
    expect(rowsOf("Load steps")[0]).toBe("Load% | Movementmm | Permanent strain% | In the rest%");
    expect(rowsOf("Load steps")[3]).toBe("90 | 1.3 | 0.8 | 0.4");
    const passes = "It passes 0.5% between 90% and 100% of the load.";
    expect(region()).toContain(passes);
    expect(select.strip(state())!.reason).toContain(passes);
    act(() => store.update((now) => patchSlice(now, "viewer", { resultMode: "displacement" })));
    expect(curve().getAttribute("aria-label")).toBe("Load against the largest movement");
  });

  test("have the goal and the movement in the units of the project, and no goal of a changed study", async () => {
    await steps({ goal: { maxDisplacementMm: 1 }, project: (project) => ({ ...project, unitSystem: "US" }) });
    expect([rowsOf("Load steps")[4], reading()]).toEqual(["100 | 0.07874 | 2", "100% of the load: 0.07874 in"]);
    expect(region()).toContain("It passes 0.03937 in between 80% and 90% of the load.");
    cleanup();
    await steps({ goal: { maxDisplacementMm: 1 }, isOutdated: true });
    expect(region()).not.toMatch(/Asked|It passes/);
  });

  test("of an estimate are not held against the goal, as in the panel", async () => {
    const estimate = (summary: Changeable) => { summary.provenance = { ...summary.provenance, kind: "local_estimate", solver: "opencae-local-heuristic" }; };
    const { select, state } = await steps({ goal: { maxDisplacementMm: 1 }, change: stepped(STEPS, estimate) });
    expect(select.answer(state())!.kind).toBe("about");
    expect(rowsOf("Load steps")).toHaveLength(5);
    expect(region()).not.toMatch(/Asked|It passes/);
    cleanup();
    await show({ run: "harmonicFine", goal: { maxDisplacementMm: 1 }, fields: computedResults("run-now").fields, change: estimate });
    expect(region()).not.toContain("Asked");
  });

  test("say over the numbers what the rest is, and with the curve where the goal is passed", async () => {
    await steps({ goal: { maxPlasticStrain: 0.005 }, change: stepped(STEPS, atCorner) });
    expect(document.querySelector(".numbers-note")!.textContent).toContain("The rest is the part away from sharp corners and the edges of supports.");
    expect(screen.getByRole("figure").querySelector(".curve-note")!.textContent).toBe("It passes 0.5% between 90% and 100% of the load.");
  });

  test("keep what a finger read until the next tap, and let go of what a mouse did", async () => {
    await steps();
    const drawing = curve();
    vi.spyOn(drawing, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: Number(drawing.getAttribute("width")) } as DOMRect);
    drawing.setPointerCapture = () => undefined;
    const read = (pointerType: string) => {
      fireEvent.pointerDown(drawing, { pointerId: 1, pointerType, clientX: 0, clientY: 0 });
      const before = reading();
      fireEvent.pointerLeave(drawing, { pointerId: 1, pointerType });
      return [before !== "100% of the load: 2 mm", reading() === before];
    };
    expect(read("touch")).toEqual([true, true]);
    fireEvent.blur(drawing);
    expect(reading()).toBe("100% of the load: 2 mm");
    expect(read("mouse")).toEqual([true, false]);
  });

  test("of a part that gives way end where they stop to be real", async () => {
    await steps({ goal: { maxDisplacementMm: 1 }, change: stepped([...STEPS.slice(0, 3), [0.95, 167, 6.1]]) });
    expect(rowsOf("Load steps").slice(1).map((text) => text.split(" | ")[0])).toEqual(["50", "80", "90"]);
    expect(region()).toContain("Gives way at 95% of the load at the latest.");
    expect(region()).not.toMatch(/167|picture/);
    // The scale still goes to the whole load.
    expect(curve().textContent).toMatch(/^020406080100/);
    cleanup();
    await steps({ change: stepped([[0.95, 167, 6.1]]) });
    expect(region()).toBe("Gives way at 95% of the load at the latest. Steps with more than 5% permanent strain are left out, because they are not real.");
  });

  test("of a run that only stopped early are all drawn", async () => {
    await steps({ change: stepped(STEPS.slice(0, 3)) });
    expect(rowsOf("Load steps")).toHaveLength(4);
    expect(region()).toContain("Solved up to 90% of the load only.");
  });

  test("past what the calculation can follow say so under the whole load", async () => {
    await steps({ change: stepped([...STEPS.slice(0, 3), [1, 2, 0.6]]) });
    expect(rowsOf("Load steps")).toHaveLength(5);
    expect(region()).toContain("It passes 5% between 90% and 100% of the load. Past that the part stretches more than this calculation can follow");
  });

  test("end where the part gave way, though the calculation went on to the whole load", async () => {
    const context = await steps({ change: stepped([...STEPS.slice(0, 2), [0.9, 1.3, 0.06], [1, 173, 9]]) });
    expect(rowsOf("Load steps").slice(1).map((text) => text.split(" | ")[0])).toEqual(["50", "80"]);
    expect(region()).toContain("Gives way at 90% of the load at the latest. Steps with more than 5%");
    expect(region()).not.toMatch(/173|picture/);
    render(<WorkspaceContext value={context}><SheetRow study={context.select.study(context.state())} /></WorkspaceContext>);
    expect(document.querySelector('[data-sheet-tab="load_steps"]')!.textContent).toBe("Load steps2 load steps");
  });

  test("of an earlier version or of an envelope say what is missing", async () => {
    const { store } = await steps({ change: undefined });
    expect(region()).toBe("This result does not say what each load step gave. Run it again.");
    act(() => store.update((state) => {
      const [id, session] = Object.entries(state.results)[0]!;
      return { ...state, results: { ...state.results, [id]: { ...session, data: { ...session.data!, activeVariantId: "all", variantRefs: [{ id: "case-1", name: "Down", kind: "case" }, { id: "all", name: "Envelope", kind: "envelope" }] } } } } as unknown as WorkspaceState;
    }));
    expect(region()).toBe("Each load case has load steps of its own. Choose one over the part to see them.");
  });

  test("stand beside the contacts of a study that has both", async () => {
    const contacts = (study: Study) => ({ ...yielding(study), contacts: [{ id: "contact-1", type: "contact", separation: true, source: study.namedSelections[1]!.id, target: study.namedSelections[2]!.id }] }) as unknown as Study;
    await steps({ study: contacts, change: stepped(STEPS, (summary) => { summary.nonlinear.contacts = nonlinearDetails.contacts; }) });
    expect(table("Contacts")).toBeTruthy();
    cleanup();
    await steps({ study: contacts, tab: "load_steps" });
    expect(table("Load steps")).toBeTruthy();
  });
});

describe("the mesh check", () => {
  test("of a vibration sets each natural frequency of two meshes side by side, in the words of the answer", async () => {
    await show({ run: "modal5", other: "modal", goal: { minFrequencyHz: 20 }, tab: "mesh_check" });
    expect(screen.getByRole("region").textContent).toMatch(/^Agrees within 0\.\d+%Runs on [\d,]+ and [\d,]+ nodes with the same setup\./);
    const [head, first] = rowsOf("The same setup on two meshes");
    expect(head).toMatch(/^Of the whole part \| Run 1[\d,]+ nodes \| Run 2[\d,]+ nodes \| Changeof Run 2$/);
    expect(first).toBe("Shape 1 | 30.97 Hz | 30.92 Hz | −0.2%");
  });

  test("of strength over time tells the figure that counts from the one with the support edge in it", async () => {
    await show({ run: "dynamic5", other: "dynamic", goal: { safetyFactor: 2 }, tab: "mesh_check" });
    expect(rowsOf("The same setup on two meshes").map((text) => text.split(" | ").slice(0, 3).join(" | "))).toEqual([
      expect.stringMatching(/^Figure \| Run 1/),
      "Highest stress | 8.155 MPa | 8.106 MPa",
      "Largest movement | 10.9 mm | 10.92 mm",
      "Safety factor, yield, whole part | 7.971 | 8.018",
      "Safety factor away from corners and support edges | 10.17 | 10.33"
    ]);
  });

  test("of heat has the figures that are kept to compare too", async () => {
    await show({ run: "heatFine", other: "heatMedium", goal: { maxTemperatureC: 100 }, tab: "mesh_check" });
    expect(rowsOf("The same setup on two meshes").map((text) => text.split(" | ")[0])).toEqual(["Of the whole part", "Highest temperature", "Lowest temperature", "Largest heat flux"]);
  });

  test.each([["yieldFine", "yieldMedium", "34%"], ["yieldMedium", "yieldFine", "51%"]] as const)("counts a change from the run that is judged, as the answer does: %s after %s", async (run, other, share) => {
    const { state, select } = await show({ run, other, goal: { maxPlasticStrain: 0.02 }, tab: "mesh_check" });
    expect((select.answer(state()) as AnalysisAnswer).checks.find(({ id }) => id === "meshes")!.value).toBe(`Changes by ${share}`);
    expect(rowsOf("The same setup on two meshes")[0]).toMatch(/Changeof Run 2$/);
    expect(rowsOf("The same setup on two meshes").find((text) => /strain/i.test(text))!.endsWith(` | +${share}`)).toBe(true);
  });

  test("of a study that was checked before a change compares its two runs, not the old check", async () => {
    const context = await show({ run: "yieldFine", other: "yieldMedium", tab: "mesh_check" });
    const [{ id: studyId }, { caseId }] = [context.select.study(context.state())!, context.select.meshCheck(context.state())!];
    act(() => context.store.update((state) => ({ ...state, document: { ...state.document, project: { ...state.document.project!, convergenceRecords: [{ id: "check-1", studyId, caseId: caseId!, createdAt: "", completedAt: "", setupFingerprint: "another setup", rungs: [], classification: "inconclusive" }] } } })));
    expect(context.select.meshCheck(context.state())!.record).toBeTruthy();
    expect(table("The same setup on two meshes")).toBeTruthy();
  });

  test("of one mesh offers the next run", async () => {
    await show({ run: "buckling5", tab: "mesh_check" });
    expect(screen.getByRole("region").textContent).toContain("Run the study again with a finer mesh. The two runs are then compared automatically.");
    expect(screen.queryByRole("table")).toBeNull();
  });
});

test("before the first run each table says what comes there", async () => {
  const { store } = await show({ run: "buckling5" });
  act(() => store.update((state) => ({ ...state, sheet: { ...state.sheet, isChosen: true }, results: {} })));
  expect(screen.getByRole("region").textContent).toBe("Run the study. What it finds stands here under buckling shapes.");
});

test("of a part that gave way shows no figures", async () => {
  await show({ run: "yield20000", study: (study) => ({ ...study, contacts: [{ id: "contact-1", type: "contact", separation: true, primarySelectionRef: study.namedSelections[1]!.id, secondarySelectionRef: study.namedSelections[2]!.id }] }) as unknown as Study });
  expect(screen.getByRole("region").textContent).toBe("The run did not carry the whole load, so there are no figures to show.");
});

test("goes to the row that another control shows", async () => {
  const { viewer } = await show({ run: "modal5", fields: shapeFields(6) });
  const box = table("Natural frequencies").parentElement!;
  vi.spyOn(box, "clientHeight", "get").mockReturnValue(100);
  // 100 px of it are seen, and each row takes 30.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const top = this.matches("tr") ? 30 * (this as HTMLTableRowElement).rowIndex - box.scrollTop : 0;
    return { top, bottom: top + 30 } as DOMRect;
  });
  act(() => viewer.selectMode(6));
  expect(box.scrollTop).toBe(110);
  act(() => viewer.selectMode(2));
  expect(box.scrollTop).toBe(60);
});
