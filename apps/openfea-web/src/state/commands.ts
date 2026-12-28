import { STUDY_ANALYSIS_TYPES, type Study, type StudyType } from "@openfea/schema";
import { boundaryDefinition, loadColumns, STUDY_TYPES } from "@openfea/study-core";
import { FEEDBACK_URL, GUIDE_URL } from "../links";
import { lowerFirst } from "../textCase";
import { addLoadCase, doAnswerAction, focusNext, showLoadCase } from "./answerActions";
import { caseVerdicts } from "./answerRule";
import { comparisonCommands, offeredCases, offeredPair } from "./comparison";
import { meshGaps, type Gap } from "./gaps";
import type { EntryKind, OutlineRow } from "./outline";
import { loadTableRules } from "./loadTable";
import { REPORT_CAPTURE_BUSY_TITLE, type ResultCase } from "./resultView";
import { sheetTabsFor } from "./sheetTabs";
import type { StepId } from "./steps";
import { dimensionsShown, isSolverRunning, studyOf, type WorkspaceState } from "./workspaceState";
import type { Workspace } from "./workspace";

export type CommandGroup = "Study" | "Go to" | "Add" | "View" | "Results" | "Project";

/** One thing the user can do. The command palette and the outline's menus offer the same objects. */
export interface WorkspaceCommand {
  id: string;
  label: string;
  group: CommandGroup;
  /** Other words people look for it by. */
  keywords?: string;
  shortcut?: string;
  /** Why it cannot be done now. It stays listed, so that people learn it exists. */
  unavailable?: string;
  run: () => void;
}

/** What people look for in each section, so that a word they know from their work finds the place for it. */
const SECTION_KEYWORDS: Record<StepId, string> = {
  model: "part step cad upload replace body orientation size volume mass",
  material: "density stiffness young's modulus yield strength ultimate metal steel aluminum plastic filament print custom",
  supports: "fix fixed clamp hold constraint boundary condition symmetry spring elastic convection temperature",
  loads: "force pressure weight gravity torque moment bolt preload load case combination envelope heat",
  connections: "contact tie tied bond glue weld bolt screw friction gap assembly bodies",
  mesh: "element size refine finer local sizing convergence accuracy quality nodes",
  run: "yield yielding plastic nonlinear load steps time step damping modes frequency range",
  goal: "safety factor allowable requirement limit deflection yield ultimate strength acceptance criteria target",
  results: "stress displacement safety factor probe peak report"
};

/** Beside the name and the term of an analysis, what else it is called. */
const ANALYSIS_KEYWORDS: Record<StudyType, string> = {
  static_stress: "strength linear nonlinear deflection",
  linear_buckling: "stability critical load factor column",
  modal_analysis: "natural frequency frequencies eigenvalue eigenfrequency modes resonance",
  harmonic_response: "forced vibration resonance sweep frf",
  dynamic_structural: "transient structural dynamics shock impulse time history",
  steady_state_thermal: "temperature conduction convection heat transfer steady state",
  unsupported: ""
};

const DESTRUCTIVE = ["remove", "delete"];

export function isDestructive(command: Pick<WorkspaceCommand, "id">): boolean {
  return DESTRUCTIVE.some((verb) => command.id.startsWith(`${verb}:`));
}

/** Everything that can be done now, in the order an empty search shows it. */
export function workspaceCommands(workspace: Workspace, state: WorkspaceState): WorkspaceCommand[] {
  const study = studyOf(state);
  return [
    ...(study ? studyCommands(workspace, state, study) : []),
    ...(study ? navigationCommands(workspace, state) : []),
    ...sheetTabsFor(study, state.comparison !== null).map(({ id, label, keywords }): WorkspaceCommand => ({ id: `table:${id}`, label: id === "analysis" || id === "load_steps" ? `Open the table ${label}` : `Open ${label.toLowerCase()}`, group: "Go to", keywords: `table ${keywords}`, run: () => workspace.openSheet(id) })),
    ...(study ? loadCaseCommands(workspace, study) : []),
    ...(study ? additionCommands(workspace, study) : []),
    ...(state.comparison ? comparisonCommands(workspace, state) : [...resultViewCommands(workspace, state), ...resultCommands(workspace, state)]),
    ...viewCommands(workspace, state),
    ...projectCommands(workspace, state)
  ];
}

/** What can be done to one row of the outline. */
export function rowCommands(workspace: Workspace, state: WorkspaceState, row: OutlineRow, rename: (studyId: string) => void): WorkspaceCommand[] {
  const { target } = row;
  switch (target.kind) {
    case "study": {
      const study = state.document.project?.studies.find((item) => item.id === target.studyId);
      return study ? singleStudyCommands(workspace, state, study, rename) : [];
    }
    case "support":
    case "load":
      return entryCommands(workspace, target.kind, target.entryId, row.label);
    case "step":
      return target.step === "mesh" ? [meshCommand(workspace, state)] : [];
    case "load_cases": return [];
  }
}

function studyCommands(workspace: Workspace, state: WorkspaceState, study: Study): WorkspaceCommand[] {
  const others = state.document.project?.studies.filter((item) => item.id !== study.id) ?? [];
  return [
    runCommand(workspace, state),
    checkCommand(workspace, state),
    meshCommand(workspace, state),
    ...others.map((item): WorkspaceCommand => ({ id: `open-study:${item.id}`, label: `Open study: ${item.name}`, group: "Study", keywords: `switch ${STUDY_TYPES[item.type].label} ${STUDY_TYPES[item.type].term} ${ANALYSIS_KEYWORDS[item.type]}`, run: () => workspace.documents.activateStudy(item.id) })),
    { id: "new-study", label: "New study…", group: "Study", keywords: "add analysis fea finite element", run: () => workspace.openPopover("newStudy") },
    ...STUDY_ANALYSIS_TYPES.map((type): WorkspaceCommand => ({
      id: `new-study:${type}`,
      label: `New study: ${STUDY_TYPES[type].label} (${lowerFirst(STUDY_TYPES[type].term)})`,
      group: "Study",
      keywords: `add analysis ${ANALYSIS_KEYWORDS[type]}`,
      run: () => (type === study.type ? workspace.documents.duplicateStudy(study.id) : workspace.documents.createStudyFromActive(type))
    })),
    ...singleStudyCommands(workspace, state, study)
  ];
}

const stillToDo = (gaps: readonly Gap[]) => `Still to do: ${gaps.map(({ task }) => task).join(", ")}`;

function runCommand({ runs, select }: Workspace, state: WorkspaceState): WorkspaceCommand {
  if (isSolverRunning(state)) return { id: "stop", label: "Stop simulation", group: "Study", keywords: "cancel", run: () => void runs.stop() };
  const missing = select.gaps(state);
  return {
    id: "run",
    label: "Run simulation",
    group: "Study",
    keywords: "solve calculate start",
    shortcut: "Ctrl/Cmd Enter",
    unavailable: select.canRun(state) ? undefined : missing.length ? stillToDo(missing) : "Another calculation is running",
    run: () => void runs.start()
  };
}

function checkCommand({ answerCheck, select }: Workspace, state: WorkspaceState): WorkspaceCommand {
  if (state.check) return { id: "stop-check", label: "Stop the check of this answer", group: "Study", keywords: "cancel", run: answerCheck.stop };
  const missing = select.gaps(state);
  return {
    id: "check-answer",
    label: "Check this answer",
    group: "Study",
    keywords: "verify trust converge convergence finer mesh accuracy",
    unavailable: missing.length ? stillToDo(missing) : !select.canRun(state) ? "Another calculation is running" : select.checkStep(state) ? undefined : "A finer mesh tells nothing more",
    run: () => void answerCheck.start()
  };
}

function meshCommand({ meshes, select }: Workspace, state: WorkspaceState): WorkspaceCommand {
  const busy = isSolverRunning(state) || state.mesh.active || state.mesh.convergence;
  const missing = meshGaps(select.gaps(state));
  return {
    id: "mesh",
    label: "Generate mesh",
    group: "Study",
    keywords: "elements nodes remesh",
    unavailable: busy ? "Another calculation is running" : missing.length ? stillToDo(missing) : undefined,
    run: () => void meshes.generate()
  };
}

function singleStudyCommands({ documents }: Workspace, state: WorkspaceState, study: Study, rename?: (studyId: string) => void): WorkspaceCommand[] {
  const open = study.id === state.document.activeStudyId;
  return [
    ...(rename && !open ? [{ id: `open:${study.id}`, label: "Open", group: "Study", run: () => documents.activateStudy(study.id) } as const] : []),
    ...(rename ? [{ id: `rename:${study.id}`, label: "Rename", group: "Study", shortcut: "F2", run: () => rename(study.id) } as const] : []),
    { id: `duplicate:${study.id}`, label: rename ? "Duplicate" : "Duplicate this study", group: "Study", keywords: "copy variant", run: () => documents.duplicateStudy(study.id) },
    { id: `delete:${study.id}`, label: rename ? "Delete" : "Delete this study", group: "Study", keywords: "remove", shortcut: rename ? "Delete" : undefined, run: () => documents.deleteStudy(study.id) }
  ];
}

function entryCommands(workspace: Workspace, kind: EntryKind, entryId: string, label: string): WorkspaceCommand[] {
  return [
    { id: `edit:${entryId}`, label: `Edit ${label}`, group: "Study", run: () => openRow(workspace, { target: { kind, entryId } }) },
    { id: `remove:${entryId}`, label: `Remove ${label}`, group: "Study", shortcut: "Delete", run: () => void workspace.entries.remove({ kind, id: entryId }) }
  ];
}

function navigationCommands(workspace: Workspace, state: WorkspaceState): WorkspaceCommand[] {
  return workspace.select.outline(state).flatMap((row): WorkspaceCommand[] => {
    const { target } = row;
    // The table has a command of its own.
    if (target.kind === "study" || target.kind === "load_cases") return [];
    const label = [row.label, target.kind === "step" ? undefined : row.detail].filter(Boolean).join(" ");
    return [{
      id: `go:${row.id}`,
      label: target.kind === "step" ? label : `Edit ${label}`,
      group: "Go to",
      keywords: target.kind === "step" ? [row.detail, SECTION_KEYWORDS[target.step]].filter(Boolean).join(" ") : undefined,
      unavailable: undefined,
      run() {
        openRow(workspace, row);
        focusNext(".side-panel h2");
      }
    }];
  });
}

/** Opens what an outline row stands for. */
export function openRow({ comparison, documents, selection, openSheet, showForm }: Workspace, { target }: Pick<OutlineRow, "target">): void {
  comparison.close();
  switch (target.kind) {
    case "step":
      selection.goToStep(target.step);
      return showForm();
    case "study": return documents.activateStudy(target.studyId);
    case "load_cases": return openSheet("loads_and_cases");
    case "support":
    case "load":
      selection.openEntry(target.kind, target.entryId);
      return showForm();
  }
}

/** In the order of the table and of the tabs over the part. */
function loadCaseCommands(workspace: Workspace, study: Study): WorkspaceCommand[] {
  if (!loadTableRules(study).hasColumns) return [];
  const columns = loadColumns(study);
  return [
    ...(columns.length > 1 ? columns.map(({ id, name }): WorkspaceCommand => ({ id: `case:${id}`, label: `Show load case ${name}`, group: "Go to", keywords: "combination", run: () => showLoadCase(workspace, id) })) : []),
    { id: "add-case", label: "Add load case", group: "Add", keywords: "combination envelope factor", run: () => addLoadCase(workspace) }
  ];
}

function additionCommands({ entries }: Workspace, study: Study): WorkspaceCommand[] {
  const { constraintTypes, loadTypes, terms } = STUDY_TYPES[study.type];
  return ([[constraintTypes, terms.support], [loadTypes, "load"]] as const).flatMap(([types, words]) => types.map((type): WorkspaceCommand => {
    const { noun, help } = boundaryDefinition(type);
    return { id: `add:${type}`, label: `Add ${noun}`, group: "Add", keywords: `${words} ${help}`, run: () => entries.add(type, "box") };
  }));
}

/** What the bar over the part does. Each brings the result back on the part, so that its effect is seen. */
export function resultViewCommands({ runs, select, viewer, comparison }: Pick<Workspace, "runs" | "select" | "viewer" | "comparison">, state: WorkspaceState): WorkspaceCommand[] {
  if (!select.resultFields(state).length) return [];
  const { resultMode, showDeformed, showElementEdges } = state.viewer;
  const unavailable = state.exports.capturing ? REPORT_CAPTURE_BUSY_TITLE : undefined;
  const command = ({ run, ...rest }: Omit<WorkspaceCommand, "group">): WorkspaceCommand => ({
    group: "Results",
    unavailable,
    ...rest,
    run: () => {
      viewer.setPlainView(null);
      run();
    }
  });
  const cases = select.cases(state);
  const active = cases.findIndex(({ id }) => id === select.resultData(state)?.activeVariantId);
  const caseBeside = (id: string, label: string, shortcut: string, target: ResultCase | undefined, end: string) =>
    command({ id, label, shortcut, keywords: "combination envelope", unavailable: unavailable ?? (target ? undefined : end), run: () => { if (target) void runs.showVariant(target.id); } });
  const { control } = select.colorScale(state);
  const toLimit = Boolean(control?.limit) && control?.range !== "limit";
  const scaleSettled = !toLimit && control?.range === "result" ? "The colors already span this result" : undefined;
  const fixedScale = resultMode === "safety_factor";
  const shown = select.viewMode(state) === "results";
  const quantities = select.quantities(state);
  const caseCommands = cases.length ? [
    caseBeside("previous-case", "Previous load case", ",", cases[active - 1], "This is the first load case"),
    caseBeside("next-case", "Next load case", ".", cases[active + 1], "This is the last load case")
  ] : [];
  // A part that gives way has a result, but no colors that mean anything.
  if (!quantities.length) return caseCommands;
  const judged = caseVerdicts(select.answer(state));
  const offered = offeredPair(state, judged);
  const otherCase = offeredCases(state, judged);
  return [
    ...quantities.map((quantity) => {
      const { id, label, shortcut } = quantity;
      return command({ id: `show:${id}`, label: `Show ${label.charAt(0).toLowerCase()}${label.slice(1)}`, keywords: "plot contour field", shortcut, run: () => viewer.showQuantity(quantity) });
    }),
    ...caseCommands,
    { id: "compare", label: "otherName" in offered ? `Compare with ${offered.otherName}` : "Compare two runs or load cases", group: "Results", keywords: "difference side by side earlier before", shortcut: "C", unavailable: "unavailable" in offered ? offered.unavailable : undefined, run: () => comparison.open() },
    ...(otherCase && "otherName" in offered && offered.right.runId !== offered.left.runId ? [{ id: "compare-cases", label: `Compare with ${otherCase.otherName}`, group: "Results", keywords: "load case difference side by side", run: () => comparison.open(otherCase) } as const] : []),
    ...(select.bentShape(state) === "available" && !select.showsModes(state) ? [command({ id: "deformed", label: showDeformed ? "Hide the bent shape" : "Show the bent shape", keywords: "deformed deformation displacement", shortcut: "B", run: viewer.toggleDeformed })] : []),
    command({ id: "result-mesh", label: showElementEdges ? "Hide the mesh on the result" : "Show the mesh on the result", keywords: "element edges wireframe", shortcut: "E", run: viewer.toggleElementEdges }),
    ...(fixedScale && scaleSettled ? [] : [command({ id: "scale-end", label: toLimit ? `Color up to the ${control!.limit!.name.toLowerCase()}` : fixedScale ? "Use the fixed scale" : "Color the range of this result", keywords: "scale legend strength yield goal limit", shortcut: "R", unavailable: unavailable ?? scaleSettled, run: () => viewer.setScaleEnd(toLimit ? "limit" : "result") })]),
    command({ id: "plain-part", label: shown ? "Show the part without its result" : "Show the result", keywords: "hide plain", run: () => viewer.setPlainView(shown ? "model" : null) })
  ];
}

function resultCommands(workspace: Workspace, state: WorkspaceState): WorkspaceCommand[] {
  const { exports, playback, select, selection, showForm } = workspace;
  if (!select.resultData(state)) return [];
  const show = (act: () => void) => () => {
    // How far it is, and what goes wrong with it, stands there.
    selection.goToStep("results");
    showForm();
    act();
  };
  const outdated = select.resultsOutdatedBy(state) ? "The results are outdated. Run the simulation again" : undefined;
  return [
    ...(select.positions(state) ? [{ id: "play", label: state.playback.playing ? "Pause animation" : "Play animation", group: "Results", run: playback.toggle } as const] : []),
    { id: "report", label: "Download report (PDF)", group: "Results", keywords: "export document", unavailable: outdated, run: () => doAnswerAction(workspace, { id: "report" }) },
    { id: "export-png", label: "Export picture (PNG)", group: "Results", keywords: "image screenshot", run: show(() => void exports.exportPng()) },
    { id: "export-csv", label: "Export values (CSV)", group: "Results", keywords: "data table spreadsheet excel", run: show(() => void exports.exportData("csv")) }
  ];
}

function viewCommands({ select, viewer, toggleSection }: Workspace, state: WorkspaceState): WorkspaceCommand[] {
  const { projectionMode, sectionPlane } = state.viewer;
  const meshShown = select.viewMode(state) === "mesh";
  return [
    { id: "fit", label: "Fit the part in the view", group: "View", keywords: "home reset zoom isometric", shortcut: "H", run: viewer.fitDefaultView },
    ...(["x", "y", "z"] as const).map((axis): WorkspaceCommand => ({ id: `view:${axis}`, label: `Look along ${axis.toUpperCase()}`, group: "View", keywords: "front side top camera", run: () => viewer.viewAlong(axis) })),
    { id: "projection", label: projectionMode === "perspective" ? "Use parallel projection" : "Use perspective", group: "View", keywords: "orthographic camera", run: () => viewer.setViewer({ projectionMode: projectionMode === "perspective" ? "orthographic" : "perspective" }) },
    // Both parts of a comparison are whole and in colour.
    ...(state.comparison ? [] : [{ id: "section", label: sectionPlane.enabled ? "Remove the section cut" : "Cut the part open", group: "View", keywords: "section plane inside clip", run: toggleSection },
    { id: "mesh-view", label: meshShown ? "Hide the mesh" : "Show the mesh", group: "View", keywords: "elements wireframe", run: () => viewer.setPlainView(meshShown ? null : "mesh") },
    { id: "dimensions", label: dimensionsShown(state) ? "Hide dimensions" : "Show dimensions", group: "View", keywords: "size measure", run: viewer.toggleDimensions }] satisfies WorkspaceCommand[])
  ];
}

function projectCommands(workspace: Workspace, state: WorkspaceState): WorkspaceCommand[] {
  const { documents, projects, select, openPopover, setTheme } = workspace;
  const undo = state.document.undo.at(-1)?.label;
  const redo = state.document.redo.at(-1)?.label;
  const unitSystem = select.unitSystem(state);
  const light = state.preferences.themeMode === "light";
  return [
    { id: "undo", label: undo ? `Undo: ${undo}` : "Undo", group: "Project", shortcut: "Ctrl/Cmd Z", unavailable: select.canUndo(state) ? undefined : "Nothing to undo", run: documents.undo },
    { id: "redo", label: redo ? `Redo: ${redo}` : "Redo", group: "Project", shortcut: "Shift Ctrl/Cmd Z", unavailable: select.canRedo(state) ? undefined : "Nothing to redo", run: documents.redo },
    { id: "save", label: "Save to file", group: "Project", keywords: "download export project", shortcut: "Ctrl/Cmd S", run: () => void projects.saveToFile() },
    { id: "start", label: "Start or open another project", group: "Project", keywords: "new home recent file sample", run: projects.showStart },
    { id: "units", label: unitSystem === "SI" ? "Switch to imperial units" : "Switch to metric units", group: "Project", keywords: "inch mm psi MPa", run: () => documents.setUnitSystem(unitSystem === "SI" ? "US" : "SI") },
    { id: "theme", label: light ? "Use the dark theme" : "Use the light theme", group: "Project", keywords: "appearance color", run: () => setTheme(light ? "dark" : "light") },
    { id: "gallery", label: "Compare the solver with known answers", group: "Project", keywords: "validation gallery benchmark verify accuracy", run: () => openPopover("gallery") },
    { id: "shortcuts", label: "Keyboard shortcuts", group: "Project", keywords: "keys help", run: () => openPopover("shortcuts") },
    { id: "guide", label: "Read the user guide", group: "Project", keywords: "help documentation manual tips", run: () => openPage(GUIDE_URL) },
    { id: "feedback", label: "Send feedback", group: "Project", keywords: "bug report contact", run: () => openPage(FEEDBACK_URL) }
  ];
}

const openPage = (url: string) => void window.open(url, "_blank", "noreferrer");

/** The commands whose words contain every word typed. A match in the label comes before one in the keywords. */
export function searchCommands(commands: readonly WorkspaceCommand[], query: string): WorkspaceCommand[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...commands];
  const rank = (command: WorkspaceCommand): number | null => {
    const label = command.label.toLowerCase();
    const text = `${label} ${command.group} ${command.keywords ?? ""}`.toLowerCase();
    if (!words.every((word) => text.includes(word))) return null;
    if (label.startsWith(words[0]!)) return 0;
    if (words.every((word) => label.split(/[^\p{L}\p{N}]+/u).some((part) => part.startsWith(word)))) return 1;
    return words.every((word) => label.includes(word)) ? 2 : 3;
  };
  return commands
    .map((command) => ({ command, rank: rank(command) }))
    .filter((item): item is { command: WorkspaceCommand; rank: number } => item.rank !== null)
    .sort((left, right) => left.rank - right.rank)
    .map(({ command }) => command);
}
