// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { DisplayModel, MeshConnection, Project, Study, SupportedStudyType } from "@openfea/schema";
import { STUDY_ANALYSIS_TYPES } from "@openfea/schema";
import { SOLVER_SETTINGS } from "@openfea/study-core";
import { deriveStudyForType } from "../../../state/studyCommands";
import { sampleProject } from "../../../state/testSupport";
import { SolverSettingsForm } from "./SolverSettingsForm";
import { timeStepFollowing } from "../../../resultQuality";
import type { SolverNoteProps } from "./solverNotes";

let project: Project;
let displayModel: DisplayModel;
let staticStudy: Study;

beforeAll(async () => {
  ({ project, displayModel, study: staticStudy } = await sampleProject());
});
afterEach(cleanup);

function studyOf(type: SupportedStudyType, settings: object = {}, patch: Partial<Study> = {}): Study {
  const study = type === "static_stress" ? staticStudy : deriveStudyForType(staticStudy, type, { id: type, name: type });
  return { ...study, solverSettings: { ...study.solverSettings, ...settings }, ...patch } as Study;
}

function form(study: Study, props: Partial<SolverNoteProps> = {}) {
  const callbacks = { onChange: vi.fn(), onStepSelect: vi.fn(), onOpenStudyOfType: vi.fn() };
  const { container } = render(<SolverSettingsForm study={study} project={project} displayModel={displayModel} {...callbacks} {...props} />);
  return { ...callbacks, text: () => container.textContent ?? "" };
}

function contact(patch: Partial<MeshConnection> = {}): MeshConnection {
  const [source, target] = staticStudy.namedSelections.filter((selection) => selection.entityType === "face");
  return { id: "contact", type: "contact", source: source!.id, target: target!.id, formulation: "frictionless", kinematics: "small_sliding", status: "ready", ...patch } as MeshConnection;
}

const ROLE = { number: "spinbutton", choice: "combobox", switch: "checkbox" } as const;

describe("settings per analysis type", () => {
  test.each(STUDY_ANALYSIS_TYPES)("%s: every setting that applies has a labelled control", (type) => {
    const study = studyOf(type, type === "static_stress" ? { yielding: true } : {});
    form(study);
    for (const { kind, label } of SOLVER_SETTINGS[type].settings) expect(screen.getByRole(ROLE[kind], { name: new RegExp(`^${label}`) })).toBeTruthy();
    expect(screen.queryAllByRole("spinbutton")).toHaveLength(SOLVER_SETTINGS[type].settings.filter(({ kind }) => kind === "number").length);
  });

  test("a thermal study has nothing to set", () => {
    form(studyOf("steady_state_thermal"));
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  test("a mode count above the limit is refused and the stored one named", () => {
    const { onChange } = form(studyOf("modal_analysis", { modeCount: 6 }));
    const modes = screen.getByRole<HTMLInputElement>("spinbutton");
    fireEvent.change(modes, { target: { value: "31" } });
    fireEvent.blur(modes);
    expect(screen.getByRole("alert").textContent).toBe("Enter a whole number from 1 to 30. Or press Esc to go back to 6.");
    fireEvent.change(modes, { target: { value: "30" } });
    fireEvent.blur(modes);
    expect(onChange.mock.calls).toEqual([[{ modeCount: 30 }]]);
  });

  test("buckling says what the load factor means and what it assumes", () => {
    const { text } = form(studyOf("linear_buckling"));
    expect(text()).toContain("how many times larger every load would have to be, all at the same time,");
    expect(text()).toContain("perfectly shaped and stays elastic");
  });

  test("a load factor counts a temperature from the stress-free one", () => {
    const heat = { ...staticStudy.loads[0]!, id: "heat", type: "temperature", parameters: { value: 80, referenceTemperature: 20, units: "°C" } } as Study["loads"][number];
    expect(form(studyOf("linear_buckling", {}, { loads: [heat] })).text()).toContain("larger every load (for a temperature, its difference from the stress-free temperature) would have to be");
  });

  test("the load profile says what the load does", () => {
    const { onChange, text } = form(studyOf("dynamic_structural", { loadProfile: "sinusoidal" }));
    expect(text()).toContain("The load rises and falls once");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "step" } });
    expect(onChange).toHaveBeenCalledWith({ loadProfile: "step" });
  });
});

describe("frequency response", () => {
  const sweep = { minimumFrequency: 100, maximumFrequency: 1000 };

  test("keeps the lowest frequency below the highest", () => {
    const { onChange } = form(studyOf("harmonic_response", sweep));
    const lowest = screen.getByRole("spinbutton", { name: "Lowest frequency (Hz)" });
    fireEvent.change(lowest, { target: { value: "1000" } });
    fireEvent.blur(lowest);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Enter a number of at least 0 and below 1000 Hz. It must stay below the highest frequency. Or press Esc to go back to 100 Hz.");
  });

  test("names the natural frequencies the sweep covers, and that there may be more above them", () => {
    const { text } = form(studyOf("harmonic_response", sweep), { naturalFrequencies: { hz: [80, 240, 610], studyName: "Modal" } });
    expect(text()).toContain("The range covers 2 natural frequencies of the part: 240 Hz and 610 Hz, from “Modal”.");
    expect(text()).toContain("lists none above 610 Hz");
  });

  test("says when the sweep misses them all, and which is nearest", () => {
    const { text } = form(studyOf("harmonic_response", sweep), { naturalFrequencies: { hz: [80, 1500], studyName: "Modal" } });
    expect(text()).toContain("The range covers none of the natural frequencies found in “Modal”. The nearest is 80 Hz.");
  });

  test("offers a modal study while they are unknown", () => {
    const { onOpenStudyOfType } = form(studyOf("harmonic_response", sweep));
    fireEvent.click(screen.getByRole("button", { name: "Add a vibration study" }));
    expect(onOpenStudyOfType).toHaveBeenCalledWith("modal_analysis");
  });
});

describe("time step", () => {
  test("a step that follows the lowest natural frequency is a twentieth of its period, rounded down", () => {
    expect(timeStepFollowing(100)).toBe(0.0005);
    expect(timeStepFollowing(48)).toBe(0.001);
    for (const hz of [3.7, 48, 240, 333, 999]) {
      expect(1 / (hz * timeStepFollowing(hz))).toBeGreaterThanOrEqual(20);
      expect(1 / (hz * timeStepFollowing(hz))).toBeLessThan(22.3);
    }
  });

  test("suggests a shorter step when the stored one misses the lowest natural frequency", () => {
    const { onChange, text } = form(studyOf("dynamic_structural", { endTime: 0.1, timeStep: 0.005 }), { naturalFrequencies: { hz: [100], studyName: "Modal" } });
    expect(text()).toContain("too long to follow the lowest natural frequency of the part, 100 Hz (from “Modal”)");
    fireEvent.click(screen.getByRole("button", { name: "Use 0.0005 s" }));
    expect(onChange).toHaveBeenCalledWith({ timeStep: 0.0005 });
  });

  test("offers no step the run could not take", () => {
    const { text } = form(studyOf("dynamic_structural", { endTime: 10, timeStep: 0.005, loadProfile: "step" }), { naturalFrequencies: { hz: [400], studyName: "Modal" } });
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
    expect(text()).toContain("The shortest step this run allows is 0.0005 s. A run can take at most 20,000 time steps. A shorter run allows shorter steps.");
  });

  test("warns only where vibration is missed, not where the load is spread over many periods", () => {
    const at = (loadProfile: string) => {
      form(studyOf("dynamic_structural", { endTime: 0.1, timeStep: 0.005, loadProfile }), { naturalFrequencies: { hz: [400], studyName: "Modal" } });
      const note = screen.getByText(/too long to follow/).closest("p")!;
      const shown = { warns: note.classList.contains("panel-warning"), text: note.parentElement!.textContent! };
      cleanup();
      return shown;
    };
    expect(at("step").warns).toBe(true);
    expect(at("ramp").warns).toBe(false);
    expect(at("ramp").text).toContain("almost as it would a static load");
  });

  test("says that playback jumps when few frames are stored during a vibration, and that peaks are kept", () => {
    const { text } = form(studyOf("dynamic_structural", { endTime: 0.1, timeStep: 0.0005, outputInterval: 0.005 }), { naturalFrequencies: { hz: [80], studyName: "Modal" } });
    expect(text()).toContain("Fewer than 5 moments are saved during one vibration at 80 Hz, so playback jumps. The moments of largest deformation are saved as well.");
  });

  test("confirms a step that is short enough", () => {
    const { text } = form(studyOf("dynamic_structural", { timeStep: 0.0005 }), { naturalFrequencies: { hz: [100], studyName: "Modal" } });
    expect(text()).toContain("Short enough to follow the lowest natural frequency of the part, 100 Hz");
  });

  test("says in words what a step can follow while nothing is known", () => {
    const { text } = form(studyOf("dynamic_structural", { timeStep: 0.005 }));
    expect(text()).toContain("A step of 0.005 s follows vibration up to about 10 Hz.");
  });
});

describe("what makes a static study nonlinear", () => {
  test("nothing does by default, and the panel says what that means", () => {
    const { text } = form(studyOf("static_stress"));
    expect(text()).toContain("This study is linear: twice the load gives twice the result.");
    expect(screen.queryByRole("spinbutton")).toBeNull();
  });

  test("yielding is stored when switched on, and leaves no trace when switched off", () => {
    const off = form(studyOf("static_stress"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Material can yield" }));
    expect(off.onChange).toHaveBeenCalledWith({ yielding: true });
    cleanup();
    const on = form(studyOf("static_stress", { yielding: true }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Material can yield" }));
    expect(on.onChange).toHaveBeenCalledWith({ yielding: undefined });
  });

  test("yielding shows the strength the solver uses and where to change it", () => {
    const { onStepSelect, text } = form(studyOf("static_stress", { yielding: true }));
    expect(text()).toMatch(/yields at[\d.,]+ MPa/);
    fireEvent.click(screen.getByRole("button", { name: "Change the strength in Material" }));
    expect(onStepSelect).toHaveBeenCalledWith("material");
  });

  test("lists yielding and each contact that opens, and that cases cannot be added up", () => {
    form(studyOf("static_stress", { yielding: true }, { contacts: [contact({ separation: true, frictionCoefficient: 0.2 }), contact({ id: "closed" })] }));
    const why = within(screen.getByRole("region", { name: "Why this study is nonlinear" }));
    const reasons = why.getAllByRole("listitem").map((item) => item.textContent);
    expect(reasons).toHaveLength(2);
    expect(reasons[0]).toBe("the material can yield");
    expect(reasons[1]).toMatch(/^the contact between .+ and .+ can open, with friction 0\.2$/);
    expect(why.getByText(/takes longer/).textContent).toContain("results cannot be added or scaled afterwards");
  });

  test("a closed contact is pointed to where it can be opened", () => {
    const { onStepSelect, text } = form(studyOf("static_stress", {}, { contacts: [contact()] }));
    expect(text()).toContain("Its contacts stay closed, even where the parts would lift off.");
    fireEvent.click(screen.getByRole("button", { name: "Let a contact open in Connections" }));
    expect(onStepSelect).toHaveBeenCalledWith("connections");
  });
});
