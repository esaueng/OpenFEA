import type { Study } from "@openfea/schema";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { answerButtons, doAnswerAction, showPlace, type AnswerButtonContext, type StripAction } from "./answerActions";
import { resultSessionReducer } from "./resultSession";
import { activeStudyOf, computedResults, dynamicResults, fakeSolver, sampleProject, sampleWorkspace, sessionFor, settled } from "./testSupport";
import { createWorkspace, type Workspace } from "./workspace";
import { patchSlice } from "./workspaceState";

const { study } = await sampleProject();

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => { callback(); return 0; });
  vi.stubGlobal("document", { querySelector: () => null });
  return () => vi.unstubAllGlobals();
});

const labels = (actions: StripAction[], patch: Partial<AnswerButtonContext> = {}) =>
  answerButtons(actions, { study, activeStep: "results", canRun: true, unitSystem: "SI", report: { busy: false, disabled: false }, ...patch }).map(({ label, disabled }) => (disabled ? `(${label})` : label));

describe("the buttons of an answer", () => {
  test("say what they do, and leave out what can not start", () => {
    const actions: StripAction[] = [{ id: "run" }, { id: "check_finer_meshes", caseId: "down" }, { id: "accept", point: "corner" }, { id: "report" }];
    expect(labels(actions)).toEqual(["Run simulation", "Check with finer meshes", "Accept…", "Download report"]);
    expect(labels(actions, { canRun: false, report: { busy: true, disabled: false } })).toEqual(["Accept…", "(Generating…)"]);
  });

  test("leave out what leads to where the user already is", () => {
    const actions: StripAction[] = [{ id: "go_to", step: "loads" }, { id: "use_part_with_fillets" }];
    expect(labels(actions)).toEqual(["Go to Loads", "Use a part with fillets"]);
    expect(labels(actions, { activeStep: "loads" })).toEqual(["Use a part with fillets"]);
    expect(labels(actions, { activeStep: "model" })).toEqual(["Go to Loads"]);
  });

  test("name the finer mesh they run, and lead to the mesh where there is none or no run", () => {
    const sized = (patch: object) => ({ ...study, meshSettings: { ...study.meshSettings, ...patch } }) as Study;
    expect(labels([{ id: "use_finer_mesh" }])).toEqual(["Run with the fine mesh"]);
    expect(labels([{ id: "use_finer_mesh" }], { study: sized({ targetSizeMm: 8 }) })[0]).toMatch(/^Run with \d.* mm elements$/);
    expect(labels([{ id: "use_finer_mesh" }], { study: sized({ preset: "ultra" }) })).toEqual(["Refine the mesh"]);
    expect(labels([{ id: "use_finer_mesh" }], { canRun: false })).toEqual(["Refine the mesh"]);
    // The check has solved the fine mesh already.
    expect(labels([{ id: "use_finer_mesh", beyondCheck: true }])).toEqual(["Run with the ultra mesh"]);
    expect(labels([{ id: "use_finer_mesh" }], { canRun: false, activeStep: "mesh" })).toEqual([]);
  });
});

describe("a load or support that lacks something", () => {
  const number = { id: "open_entry", entry: { kind: "load", id: study.loads[0]!.id }, lacksFace: false } as const;

  test("is opened by its name, and not offered while it is open", () => {
    expect(labels([number])).toEqual(["Open L1"]);
    expect(labels([number], { openEntry: number.entry })).toEqual([]);
  });

  test("gets the cursor in its number at the arrow, also from the list while it is open already", async () => {
    const workspace = createWorkspace({ services: fakeSolver().services });
    const ready = await sampleWorkspace();
    workspace.store.update(() => ready);
    doAnswerAction(workspace, number);
    expect(workspace.store.getState()).toMatchObject({ navigation: { activeStep: "loads", openEntry: number.entry }, drafts: { cursor: "box" }, settings: { showsForm: false } });
    workspace.viewer.setDraft({ cursor: null });
    doAnswerAction(workspace, number);
    expect(workspace.store.getState().drafts.cursor).toBe("box");
  });

  test("gets the cursor in its form where that is under the part", async () => {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
    const workspace = createWorkspace({ services: fakeSolver().services });
    const ready = await sampleWorkspace();
    workspace.store.update(() => ready);
    doAnswerAction(workspace, number);
    expect(workspace.store.getState().drafts.cursor).toBe("form");
  });
});

describe("the report", () => {
  test("is made from the results, wherever it is asked for", async () => {
    const workspace = createWorkspace({ services: fakeSolver().services });
    const ready = await sampleWorkspace("static_stress", { navigation: { activeStep: "goal" } });
    workspace.store.update(() => ready);
    const generateReport = vi.spyOn(workspace.exports, "generateReport").mockResolvedValue(undefined);
    doAnswerAction(workspace, { id: "report" });
    expect(workspace.store.getState().navigation.activeStep).toBe("results");
    expect(generateReport).toHaveBeenCalledOnce();
    // Its pictures are taken, so the section that was open comes back.
    await settled();
    expect(workspace.store.getState().navigation.activeStep).toBe("goal");
    // So does the form of a load or support.
    const openEntry = { kind: "load", id: study.loads[0]!.id } as const;
    workspace.selection.openEntry(openEntry.kind, openEntry.id);
    doAnswerAction(workspace, { id: "report" });
    expect(workspace.store.getState().navigation).toMatchObject({ activeStep: "results", openEntry: null });
    await settled();
    expect(workspace.store.getState().navigation).toMatchObject({ activeStep: "loads", openEntry });
  });

  test("stays in the results with what went wrong", async () => {
    const workspace = createWorkspace({ services: fakeSolver().services });
    const ready = await sampleWorkspace("static_stress", { navigation: { activeStep: "goal" } });
    workspace.store.update(() => ready);
    // There is no result yet.
    doAnswerAction(workspace, { id: "report" });
    await settled();
    expect(workspace.store.getState().exports.report.error).not.toBeNull();
    expect(workspace.store.getState().navigation.activeStep).toBe("results");
  });
});

describe("a section to open", () => {
  test("takes the keyboard to its heading, for the button that opened it is gone", async () => {
    const workspace = createWorkspace({ services: fakeSolver().services });
    const ready = await sampleWorkspace();
    workspace.store.update(() => ready);
    const focus = vi.fn();
    vi.stubGlobal("document", { querySelector: (selector: string) => (selector === ".side-panel h2" ? { focus } : null) });
    for (const action of [{ id: "go_to", step: "loads" }, { id: "use_part_with_fillets" }] as const) doAnswerAction(workspace, action);
    expect(workspace.store.getState().navigation.activeStep).toBe("model");
    expect(focus).toHaveBeenCalledTimes(2);
  });
});

describe("a form in the panel while a table is open", () => {
  test("is reached, for in one column the table stands in its place", async () => {
    const workspace = createWorkspace({ services: fakeSolver().services });
    const ready = await sampleWorkspace("static_stress", { navigation: { activeStep: "results" } });
    workspace.store.update(() => ready);
    let isOneColumn = false;
    vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: isOneColumn && query === "(max-width: 980px)" }) });
    const form = Object.assign(new (class HTMLDetailsElement {})(), { open: false, querySelector: () => null });
    vi.stubGlobal("HTMLDetailsElement", form.constructor);
    vi.stubGlobal("document", { querySelector: () => null, getElementById: () => form });
    workspace.openSheet("mesh_check");
    doAnswerAction(workspace, { id: "accept", point: "corner" });
    expect(form.open).toBe(true);
    expect(workspace.store.getState().sheet.tab).toBe("mesh_check");
    isOneColumn = true;
    doAnswerAction(workspace, { id: "accept", point: "corner" });
    expect(workspace.store.getState().sheet.tab).toBeNull();
  });
});

describe("over a text that cannot be used", () => {
  test.each([{ id: "run" }, { id: "check_finer_meshes", caseId: "down" }, { id: "use_finer_mesh" }, { id: "accept", point: "corner" }, { id: "use_part_with_fillets" }] as const)("$id does not start, and the user is at the field", async (action) => {
    const solver = fakeSolver();
    const workspace = createWorkspace({ services: solver.services });
    const ready = await sampleWorkspace("static_stress", { navigation: { activeStep: "results" } });
    workspace.store.update(() => ready);
    const showProblem = vi.fn();
    workspace.edits.register({ commit: vi.fn(), problem: "Distance: Type a distance of 0 or more.", showProblem, inSheet: true });
    const before = workspace.store.getState();
    doAnswerAction(workspace, action);
    await settled();
    expect(showProblem).toHaveBeenCalledOnce();
    expect(solver.calls).toHaveLength(0);
    const { document, navigation, messages } = workspace.store.getState();
    expect({ document, navigation }).toEqual({ document: before.document, navigation: before.navigation });
    expect(messages.status).toBe("Correct what is typed first. Distance: Type a distance of 0 or more.");
  });
});

describe("the place of a goal", () => {
  test("is shown in its load case, as stress, with one pin", async () => {
    const workspace = createWorkspace({ services: fakeSolver().services });
    const ready = await sampleWorkspace();
    const variants = ["down", "side"].map((id) => ({ ...computedResults("run"), id, name: id, kind: "case" as const }));
    const bundle = { ...computedResults("run"), variants, variantRefs: variants.map(({ id, name, kind }) => ({ id, name, kind })), activeVariantId: "down" };
    workspace.store.update(() => ({ ...ready, results: resultSessionReducer(ready.results, { type: "completed", studyId: study.id, runId: "run", bundle, inputsSignature: "s", currentSignature: "s", elapsedMs: null }) }));
    workspace.viewer.setPlainView("model");
    workspace.viewer.setViewer({ resultMode: "displacement" });
    for (let press = 0; press < 2; press += 1) await showPlace(workspace, { variantId: "side", pointMm: [250, 250, 5] });
    expect(sessionFor(workspace)!.data!.activeVariantId).toBe("side");
    const { resultMode, stressComponent, probes } = workspace.store.getState().viewer;
    expect({ viewMode: workspace.select.viewMode(workspace.store.getState()), resultMode, stressComponent }).toEqual({ viewMode: "results", resultMode: "stress", stressComponent: "von_mises" });
    expect(workspace.store.getState().messages.status).toMatch(/^Pinned with the judged value\./);
    // The surface is in metres.
    expect(probes.map(({ anchor }) => anchor)).toEqual([{ kind: "surface", surfaceMeshId: "surface", triangle: [0, 1, 2], barycentric: [0.5, 0.25, 0.25] }]);
  });

  test("of a load over time is shown at the moment of the highest stress", async () => {
    const opened = await sampleWorkspace("dynamic_structural", { navigation: { activeStep: "results" } });
    const workspace = createWorkspace();
    const { id } = opened.document.project!.studies[0]!;
    workspace.store.update(() => ({ ...opened, results: resultSessionReducer({}, { type: "completed", studyId: id, runId: "run-1", bundle: dynamicResults("run-1"), inputsSignature: "s", currentSignature: "s", elapsedMs: 1 }) }));
    workspace.playback.showFrame(1);
    await showPlace(workspace, { pointMm: [250, 250, 5] });
    expect(workspace.store.getState()).toMatchObject({ playback: { frameIndex: 3, playing: false }, viewer: { resultMode: "stress" } });
    // A place with a moment of its own is shown at the nearest saved one, and as what it is a place of.
    await showPlace(workspace, { pointMm: [250, 250, 5], timeSeconds: 0.011, quantity: { resultMode: "displacement" } });
    expect(workspace.store.getState()).toMatchObject({ playback: { frameIndex: 2 }, viewer: { resultMode: "displacement" }, messages: { status: "Pinned where it is highest. The colors there are averaged and can show less. The colors are those at 0.01 s, the saved moment nearest to 0.011 s." } });
    // A place away from the corners is not where the stress is highest.
    await showPlace(workspace, { region: "rest", pointMm: [250, 250, 5], timeSeconds: 0.01 });
    expect(workspace.store.getState().messages.status).toBe("Pinned where the stress away from sharp corners and the edges of supports is highest. The colors there are averaged and can show less.");
    await showPlace(workspace, { region: "rest", pointMm: [250, 250, 5], timeSeconds: 0.01, quantity: { resultMode: "plastic_strain" } });
    expect(workspace.store.getState().messages.status).toMatch(/^Pinned where the permanent strain away from sharp corners/);
  });
});

describe("what the answer of another analysis offers", () => {
  const ofModal = async () => {
    const solver = fakeSolver();
    const workspace = createWorkspace({ services: solver.services });
    const ready = await sampleWorkspace("modal_analysis", { navigation: { activeStep: "results" } });
    workspace.store.update(() => ready);
    return { workspace, solver };
  };
  /** The panel, with one field that answers to a selector. */
  const fieldAt = (wanted: string) => {
    const input = { focus: vi.fn(), select: vi.fn() };
    vi.stubGlobal("document", { querySelector: (selector: string) => (selector === wanted ? input : null) });
    return input;
  };

  test("a run with other settings is stored as one step, and solved", async () => {
    const { workspace, solver } = await ofModal();
    const before = activeStudyOf(workspace).solverSettings;
    doAnswerAction(workspace, { id: "run_with_settings", settings: { modeCount: 9 }, label: "Find 9 shapes" });
    await settled();
    expect(activeStudyOf(workspace).solverSettings).toEqual({ ...before, modeCount: 9 });
    expect(solver.calls).toHaveLength(1);
    await workspace.runs.stop();
    workspace.documents.undo();
    expect(activeStudyOf(workspace).solverSettings).toEqual(before);
  });

  test("a run on a named mesh is stored and solved", async () => {
    const { workspace, solver } = await ofModal();
    doAnswerAction(workspace, { id: "run_on_mesh", preset: "ultra" });
    await settled();
    expect(activeStudyOf(workspace).meshSettings.preset).toBe("ultra");
    expect(solver.calls).toHaveLength(1);
  });

  test("a setting, a goal and the goal for the movement open with the cursor in their field", async () => {
    const { workspace } = await ofModal();
    const setting = fieldAt('.side-panel input[name="modeCount"]');
    doAnswerAction(workspace, { id: "edit_setting", key: "modeCount" });
    expect(workspace.store.getState().navigation.activeStep).toBe("run");
    expect(setting.select).toHaveBeenCalledOnce();
    const goal = fieldAt(".side-panel [data-goal] input");
    doAnswerAction(workspace, { id: "set_goal" });
    expect(workspace.store.getState().navigation.activeStep).toBe("goal");
    expect(goal.focus).toHaveBeenCalledOnce();
    const movement = fieldAt('.side-panel [data-goal="maxDisplacementMm"] input');
    doAnswerAction(workspace, { id: "judge_by_movement" });
    expect(movement.focus).toHaveBeenCalledOnce();
  });

  test("a support opens its form", async () => {
    const { workspace } = await ofModal();
    const [support] = activeStudyOf(workspace).constraints;
    doAnswerAction(workspace, { id: "edit_support", entryId: support!.id });
    expect(workspace.store.getState().navigation).toMatchObject({ activeStep: "supports", openEntry: { kind: "support", id: support!.id } });
  });

  test("none of them starts or changes anything over a text that cannot be used", async () => {
    const { workspace, solver } = await ofModal();
    workspace.edits.register({ commit: vi.fn(), problem: "The force is not a number." });
    const before = workspace.store.getState().document;
    doAnswerAction(workspace, { id: "run_with_settings", settings: { modeCount: 9 } });
    doAnswerAction(workspace, { id: "run_on_mesh", preset: "ultra" });
    await settled();
    expect(workspace.store.getState().document).toBe(before);
    expect(solver.calls).toHaveLength(0);
  });
});

test("the pin of a figure says that figure while the part shows it, and what the surface shows else", async () => {
  const workspace = createWorkspace({ services: fakeSolver().services });
  const ready = await sampleWorkspace();
  const cases = [{ id: "down", name: "Down", enabled: true, loadIds: ready.document.project!.studies[0]!.loads.map(({ id }) => id) }, { id: "side", name: "Side", enabled: true, loadIds: [] }];
  const bundle = computedResults("run");
  const variants = ["down", "side"].map((id, index) => ({
    ...bundle, id: `case:${id}`, name: id, kind: "case" as const, caseId: id,
    summary: { ...bundle.summary, solveRecord: { version: 1, mesh: { elementType: "Tet10", nodes: 9, elements: 9, totalDofs: 27, freeDofs: 20 }, equations: { residual: 0, residualKind: "relative_residual", equilibriumError: 0 }, stress: { elementPeak: 60, regions: { rest: { stress: 60 + 9 * index, safetyFactor: 276 / (60 + 9 * index), pointMm: [250, 250, 5] } } } } }
  }));
  const project = { ...ready.document.project!, studies: ready.document.project!.studies.map((item) => ({ ...item, loadCases: cases })) } as never;
  workspace.store.update(() => ({ ...ready, document: { ...ready.document, project } }));
  const { study } = { study: activeStudyOf(workspace) };
  workspace.store.update((state) => ({ ...state, results: resultSessionReducer({}, { type: "completed", studyId: study.id, runId: "run", bundle: { ...bundle, variants, variantRefs: variants.map(({ id, name, kind, caseId }) => ({ id, name, kind, caseId })), activeVariantId: "case:down" } as never, inputsSignature: "s", currentSignature: "s", elapsedMs: null }) }));
  const { figures } = workspace.select.caseResults(workspace.store.getState())!.rows.find(({ id }) => id === "stress")!;
  const judged = () => workspace.select.pins(workspace.store.getState()).map((pin) => pin.judged);
  await showPlace(workspace, figures.get("side")!.place!);
  expect(judged()).toEqual(["Judged 69 MPa"]);
  workspace.viewer.setViewer({ resultMode: "safety_factor" });
  expect(judged()).toEqual(["Safety factor 4"]);
  workspace.viewer.setViewer({ resultMode: "displacement" });
  expect(judged()).toEqual([undefined]);
});

describe("a finer mesh as the next step", () => {
  let workspace: Workspace;
  let solver: ReturnType<typeof fakeSolver>;
  beforeEach(async () => {
    solver = fakeSolver();
    workspace = createWorkspace({ services: solver.services });
    const ready = await sampleWorkspace();
    workspace.store.update(() => ready);
  });

  test("is stored and solved", async () => {
    doAnswerAction(workspace, { id: "use_finer_mesh" });
    await settled();
    expect(activeStudyOf(workspace).meshSettings.preset).toBe("fine");
    expect(solver.calls).toHaveLength(1);
  });

  test("goes past the finest mesh of a check that did not settle", async () => {
    doAnswerAction(workspace, { id: "use_finer_mesh", beyondCheck: true });
    await settled();
    expect(activeStudyOf(workspace).meshSettings.preset).toBe("ultra");
    expect(solver.calls).toHaveLength(1);
  });

  test("changes nothing while a field shows what cannot be used", async () => {
    workspace.edits.register({ commit: vi.fn(), problem: "The force is not a number." });
    const before = workspace.store.getState().document;
    doAnswerAction(workspace, { id: "use_finer_mesh" });
    await settled();
    expect(workspace.store.getState().document).toBe(before);
    expect(workspace.store.getState().messages.status).toBe("Correct what is typed first. The force is not a number.");
    expect(solver.calls).toHaveLength(0);
  });

  test("changes nothing while a run cannot start, and opens the mesh", async () => {
    workspace.store.update((state) => patchSlice(state, "mesh", { convergence: { studyId: activeStudyOf(workspace).id, caseId: "case-default", progress: "Solving." } }));
    const before = workspace.store.getState().document;
    doAnswerAction(workspace, { id: "use_finer_mesh" });
    await settled();
    expect(workspace.store.getState().document).toBe(before);
    expect(workspace.store.getState().navigation.activeStep).toBe("mesh");
    expect(solver.calls).toHaveLength(0);
  });
});
