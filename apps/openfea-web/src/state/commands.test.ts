import { describe, expect, test, vi } from "vitest";
import { rowCommands, searchCommands, workspaceCommands, type WorkspaceCommand } from "./commands";
import { activeStudyOf, sampleProject, staticResults, withGeneratedMesh } from "./testSupport";
import { createWorkspace } from "./workspace";
import { resultSessionReducer } from "./resultSession";
import { openDocument } from "./projectDocument";

async function opened() {
  const { project, displayModel } = await sampleProject();
  const workspace = createWorkspace();
  workspace.store.update((state) => ({ ...state, document: openDocument(project, displayModel), navigation: { homeRequested: false, activeStep: "model", openEntry: null } }));
  const { store } = workspace;
  const commands = () => workspaceCommands(workspace, store.getState());
  const command = (id: string) => commands().find((item) => item.id === id)!;
  return { workspace, store, commands, command, study: () => activeStudyOf(workspace) };
}

const found = (commands: readonly WorkspaceCommand[], query: string) => searchCommands(commands, query).map((command) => command.id);

describe("the command list", () => {
  test("has one entry per action, each with a name of its own", async () => {
    const { commands } = await opened();
    const all = commands();
    expect(new Set(all.map((command) => command.id)).size).toBe(all.length);
    expect(new Set(all.map((command) => command.label)).size).toBe(all.length);
    expect(all[0]!.id).toBe("run");
  });

  test("keeps an action that cannot be done now, with the reason", async () => {
    const { command, workspace, study } = await opened();
    expect(command("run").unavailable).toBeUndefined();
    workspace.entries.remove({ kind: "load", id: study().loads[0]!.id });
    expect(command("run").unavailable).toMatch(/^Still to do: .*load/i);
    expect(command("redo").unavailable).toBe("Nothing to redo");
    expect(command("undo")).toMatchObject({ label: "Undo: Remove load", unavailable: undefined });
  });

  test("offers the check of the answer where it can do something, and its stop meanwhile", async () => {
    const { commands, command, workspace, store, study } = await opened();
    expect(commands()[1]!.id).toBe("check-answer");
    // It starts with the run.
    expect(command("check-answer").unavailable).toBeUndefined();
    store.update((state) => ({ ...state, check: { studyId: study().id, number: 1, step: { id: "solve" } } }));
    expect(command("check-answer")).toBeUndefined();
    expect([command("run").unavailable, command("stop-check").unavailable]).toEqual(["Another calculation is running", undefined]);
    command("stop-check").run();
    expect(store.getState().check).toBeNull();
    workspace.entries.remove({ kind: "load", id: study().loads[0]!.id });
    expect(command("check-answer").unavailable).toMatch(/^Still to do: .*load/i);
  });

  test("a word people know from their work leads to the section it belongs to", async () => {
    const { commands } = await opened();
    for (const [word, id] of [["bolt", "loads"], ["convergence", "mesh"], ["yield", "material"], ["yield", "run"], ["damping", "run"], ["clamp", "supports"], ["density", "material"]]) {
      expect(found(commands(), word!).some((command) => command.startsWith("go:") && command.endsWith(id!)), word).toBe(true);
    }
  });

  test("opens each table of the sheet, by what it is about too", async () => {
    const { commands, command, store } = await opened();
    for (const [word, tab] of [["combination", "loads_and_cases"], ["convergence", "mesh_check"], ["history", "runs"], ["jacobian", "element_shapes"], ["errors", "log"]]) {
      expect(found(commands(), word!), word).toContain(`table:${tab}`);
    }
    command("table:runs").run();
    expect(store.getState().sheet.tab).toBe("runs");
  });

  test("a study that yields has a table of its load steps, beside the one of its contacts", async () => {
    const { commands, store, study } = await opened();
    const ownTables = () => found(commands(), "table").filter((id) => /^table:(analysis|load_steps)$/.test(id)).map((id) => commands().find((command) => command.id === id)!.label);
    const change = (patch: object) => store.update((state) => ({ ...state, document: { ...state.document, project: { ...state.document.project!, studies: [{ ...study(), ...patch }] } } }) as typeof state);
    expect(ownTables()).toEqual([]);
    change({ solverSettings: { ...study().solverSettings, yielding: true } });
    expect(ownTables()).toEqual(["Open the table Load steps"]);
    change({ contacts: [{ id: "contact-1", type: "contact", separation: true, source: study().namedSelections[0]!.id, target: study().namedSelections[1]!.id }] });
    expect(ownTables()).toEqual(["Open the table Contacts", "Open the table Load steps"]);
  });

  test("names the load cases like the table once there are several, and adds one", async () => {
    const { workspace, commands, command, store } = await opened();
    const cases = () => commands().filter(({ id }) => id.startsWith("case:")).map(({ label }) => label);
    expect(cases()).toEqual([]);
    command("add-case").run();
    workspace.documents.loadTable.rename(workspace.select.shownCase(store.getState())!.id, "Wind");
    expect(store.getState().sheet.tab).toBe("loads_and_cases");
    expect(cases()).toEqual(["Show load case Default", "Show load case Wind"]);
    commands().find(({ label }) => label === "Show load case Default")!.run();
    expect(workspace.select.shownCase(store.getState())?.name).toBe("Default");
    workspace.documents.createStudyFromActive("modal_analysis");
    expect(command("add-case")).toBeUndefined();
  });

  test("adding a load opens the Loads section, which offers that type first for the next picked face", async () => {
    const { command, store, study } = await opened();
    const { loads } = study();
    command("add:pressure").run();
    expect(store.getState().navigation).toMatchObject({ activeStep: "loads", openEntry: null });
    expect(store.getState().drafts.nextType).toBe("pressure");
    expect(store.getState().messages.status).toBe("Click the face the pressure acts on.");
    expect(study().loads).toBe(loads);
  });

  test("adding a load to picked faces makes it and opens its form, without a number", async () => {
    const { command, store, study, workspace } = await opened();
    workspace.selection.pickFace(store.getState().document.displayModel!.faces[1]!);
    command("add:pressure").run();
    const load = study().loads.at(-1)!;
    expect(load).toMatchObject({ type: "pressure", parameters: { label: "L2" } });
    expect(load.parameters).not.toHaveProperty("value");
    expect(store.getState().navigation.openEntry).toEqual({ kind: "load", id: load.id });
  });

  test("offers only what the analysis can use", async () => {
    const { commands, workspace } = await opened();
    workspace.documents.createStudyFromActive("modal_analysis");
    expect(commands().map(({ id }) => id).filter((id) => id.startsWith("add:"))).toEqual(["add:fixed", "add:symmetry", "add:elastic_support"]);
    expect(commands().some((command) => command.id.startsWith("open-study:"))).toBe(true);
  });

  test("shows result measures once there are results, in the section that is open", async () => {
    const { commands, command, store, study } = await opened();
    expect(commands().some((item) => item.group === "Results")).toBe(false);
    store.update((state) => ({ ...state, results: resultSessionReducer({}, { type: "completed", studyId: study().id, runId: "run-1", bundle: staticResults("run-1"), inputsSignature: "a", currentSignature: "a", elapsedMs: 1 }) }));
    command("show:displacement").run();
    expect(store.getState()).toMatchObject({ navigation: { activeStep: "model" }, viewer: { resultMode: "displacement" } });
    expect(command("show:stress:von_mises")).toMatchObject({ label: "Show stress, von Mises", shortcut: "1" });
    expect(command("scale-end").unavailable).toBe("The colors already span this result");
    expect(command("report").unavailable).toBeUndefined();
  });

  test("a result command shows the result again, so its effect is seen", async () => {
    const { command, store, study, workspace } = await opened();
    store.update((state) => ({ ...state, results: resultSessionReducer({}, { type: "completed", studyId: study().id, runId: "run-1", bundle: staticResults("run-1"), inputsSignature: "a", currentSignature: "a", elapsedMs: 1 }) }));
    workspace.selection.goToStep("results");
    for (const id of ["deformed", "result-mesh", "show:displacement"]) {
      command("plain-part").run();
      expect(workspace.select.viewMode(store.getState())).toBe("model");
      command(id).run();
      expect(workspace.select.viewMode(store.getState()), id).toBe("results");
    }
    expect(store.getState().viewer).toMatchObject({ showDeformed: true, showElementEdges: true, resultMode: "displacement" });
  });

  test("offers the way back to the fixed scale of the safety factor only from typed ends", async () => {
    const { commands, command, store, study, workspace } = await opened();
    store.update((state) => ({ ...state, results: resultSessionReducer({}, { type: "completed", studyId: study().id, runId: "run-1", bundle: staticResults("run-1"), inputsSignature: "a", currentSignature: "a", elapsedMs: 1 }) }));
    command("show:safety_factor").run();
    expect(commands().some(({ id }) => id === "scale-end")).toBe(false);
    workspace.viewer.setColorScale({ rangeMode: "manual", bands: "continuous", manualMin: 0, manualMax: 3 });
    expect(command("scale-end").label).toBe("Use the fixed scale");
    command("scale-end").run();
    expect(commands().some(({ id }) => id === "scale-end")).toBe(false);
  });
});

describe("searching", () => {
  test("matches words in any order and puts names before keywords", async () => {
    const { commands } = await opened();
    const all = commands();
    expect(found(all, "")).toHaveLength(all.length);
    expect(found(all, "mesh")[0]).toBe("go:step:mesh");
    expect(found(all, "mesh generate")).toContain("mesh");
    expect(found(all, "pressure")[0]).toBe("add:pressure");
    expect(found(all, "inside")).toEqual(["section"]);
    expect(found(all, "zzz")).toEqual([]);
  });

  test.each([
    ["vibration", "modal_analysis"], ["modal analysis", "modal_analysis"], ["natural frequency", "modal_analysis"], ["eigenvalue", "modal_analysis"],
    ["linear buckling", "linear_buckling"], ["harmonic", "harmonic_response"], ["transient", "dynamic_structural"], ["dynamic", "dynamic_structural"],
    ["thermal", "steady_state_thermal"], ["steady-state", "steady_state_thermal"], ["static", "static_stress"]
  ])("finds the analysis for %s and adds it", async (term, type) => {
    const { workspace, store, commands } = await opened();
    expect(found(commands(), term)).toContain(`new-study:${type}`);
    commands().find(({ id }) => id === `new-study:${type}`)!.run();
    expect(workspace.select.study(store.getState())!.type).toBe(type);
    expect(store.getState().document.project!.studies).toHaveLength(2);
  });

  test("finds a study by what its analysis is called elsewhere", async () => {
    const { workspace, store, commands } = await opened();
    const first = store.getState().document.project!.studies[0]!.id;
    workspace.documents.createStudyFromActive("modal_analysis");
    const vibration = store.getState().document.project!.studies.at(-1)!.id;
    workspace.documents.activateStudy(first);
    expect(found(commands(), "modal")).toContain(`open-study:${vibration}`);
  });
});

describe("the menu of an outline row", () => {
  test("edits and removes an entry", async () => {
    const { workspace, store, study } = await opened();
    const row = workspace.select.outline(store.getState()).find((item) => item.target.kind === "load")!;
    const menu = rowCommands(workspace, store.getState(), row, vi.fn());
    expect(menu.map((item) => item.label)).toEqual(["Edit L1", "Remove L1"]);
    menu[1]!.run();
    expect(study().loads).toEqual([]);
  });

  test("renames, duplicates and deletes a study, and opens one that is not open", async () => {
    const { workspace, store } = await opened();
    const rename = vi.fn();
    const menuOf = (name: string) => rowCommands(workspace, store.getState(), workspace.select.outline(store.getState()).find((item) => item.label === name)!, rename);
    menuOf("Static stress").find((item) => item.label === "Duplicate")!.run();
    expect(menuOf("Static stress copy").map((item) => item.label)).toEqual(["Rename", "Duplicate", "Delete"]);
    expect(menuOf("Static stress")[0]!.label).toBe("Open");
    menuOf("Static stress").find((item) => item.label === "Rename")!.run();
    expect(rename).toHaveBeenCalledOnce();
    menuOf("Static stress copy").at(-1)!.run();
    expect(store.getState().document.project!.studies).toHaveLength(1);
  });

  test("a section has a menu only when something can be done to it", async () => {
    const { workspace, store } = await opened();
    const menuOf = (id: string) => rowCommands(workspace, store.getState(), workspace.select.outline(store.getState()).find((item) => item.id === id)!, vi.fn());
    expect(menuOf("step:mesh").map((item) => item.label)).toEqual(["Generate mesh"]);
    expect(menuOf("step:material")).toEqual([]);
    expect(withGeneratedMesh(activeStudyOf(workspace)).meshSettings.status).toBe("complete");
  });
});
