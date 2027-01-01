// @vitest-environment happy-dom

import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { DisplayFace, DisplayModel, MeshLocalSize, Project, Study } from "@openfea/schema";
import { bracketDisplayModel } from "@openfea/samples";
import { sampleProject } from "../../state/testSupport";
import { MeshLocalSizingSection } from "./MeshLocalSizingSection";
import { MeshPanel } from "./MeshPanel";
import type { RightPanelProps } from "./RightPanelProps";
import type { StepMeshPlanState } from "./useStepMeshPlan";

afterEach(cleanup);

async function renderMeshPanel(sample: "bracket" | "cantilever", { unitSystem = "SI", meshSettings = {} }: { unitSystem?: Project["unitSystem"]; meshSettings?: Partial<Study["meshSettings"]> } = {}) {
  const { project, displayModel, study } = await sampleProject("static_stress", sample);
  const handlers = { onGenerateMesh: vi.fn(), onMeshSizingChange: vi.fn() };
  const props = {
    project: { ...project, unitSystem }, displayModel, selectedFace: null,
    study: { ...study, meshSettings: { preset: "medium", status: "not_started", ...meshSettings } },
    ...handlers
  } as unknown as RightPanelProps;
  const { rerender } = render(<MeshPanel {...props} />);
  /** The study gets another size, from a check of the answer or by an edit. */
  const resize = (targetSizeMm: number, isCheckingAnswer: boolean) => {
    const study = { ...props.study, meshSettings: { ...props.study.meshSettings, targetSizeMm } } as Study;
    rerender(<MeshPanel {...props} study={study} isCheckingAnswer={isCheckingAnswer} />);
  };
  return { ...handlers, resize };
}

const size = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Element size" });
const effect = () => document.querySelector(".mesh-size-effect")?.textContent;
const generate = () => screen.getByRole<HTMLButtonElement>("button", { name: "Generate mesh" });
const type = (text: string) => fireEvent.change(size(), { target: { value: text } });

describe("element size", () => {
  test("a preset states the size and nodes it gives on this model", async () => {
    await renderMeshPanel("cantilever");
    // The block has its own grid: 24 mm divided by three, not the bracket's 6.87 mm.
    expect(effect()).toBe("Medium is a good balance between accuracy and speed: target element size 8 mm, 2,303 nodes.");
    expect(size().placeholder).toBe("8");
    cleanup();
    await renderMeshPanel("bracket");
    expect(effect()).toMatch(/target element size 6.87 mm, about [\d,]+ nodes \(estimate\)\.$/);
  });

  test("a finished mesh shows its own counts, so the plan does not repeat them", async () => {
    await renderMeshPanel("cantilever", { meshSettings: { status: "complete", summary: { nodes: 2303, elements: 1296, warnings: [], source: "core_solver" } } });
    expect(effect()).toBe("Medium is a good balance between accuracy and speed: target element size 8 mm.");
    type("3");
    expect(effect()).toContain("34,969 nodes");
  });

  test("a mesh that Gmsh made of the bracket before keeps its size on the screen", async () => {
    await renderMeshPanel("bracket", { meshSettings: { status: "complete", summary: { nodes: 6_996, elements: 4_100, warnings: [], source: "wasm_gmsh", density: { requestedMeshSizeMm: 7.5, actualMeshSizeMm: 7.5 } } } });
    expect(effect()).toBe("Medium is a good balance between accuracy and speed: target element size 7.5 mm.");
    expect(size().placeholder).toBe("7.5");
    type("5");
    expect(effect()).toMatch(/^Target element size 5 mm, about [\d,]+ nodes \(estimate\)\./);
  });

  test("a size that is being typed stays while a check of the answer takes a finer mesh", async () => {
    const { onMeshSizingChange, resize } = await renderMeshPanel("cantilever", { meshSettings: { targetSizeMm: 10 } });
    resize(10, true);
    type("6");
    resize(4.9, true);
    expect(size().value).toBe("6");
    // The check is over, and the text is about the size it left.
    resize(4.9, false);
    expect(size().value).toBe("6");
    fireEvent.keyDown(size(), { key: "Escape" });
    expect(size().value).toBe("4.9");
    type("6");
    fireEvent.blur(size());
    expect(onMeshSizingChange.mock.calls).toEqual([[{ preset: "medium", targetSizeMm: 6 }]]);
  });

  test("a size that is being typed goes with an edit of the stored one", async () => {
    const { resize } = await renderMeshPanel("cantilever", { meshSettings: { targetSizeMm: 10 } });
    type("6");
    resize(8, false);
    expect(size().value).toBe("8");
  });

  test("a typed size is planned while typing and stored when the field is left", async () => {
    const { onMeshSizingChange } = await renderMeshPanel("cantilever");
    type("0.3 cm");
    expect(effect()).toContain("Elements up to 3 mm, 34,969 nodes.");
    expect(onMeshSizingChange).not.toHaveBeenCalled();
    fireEvent.blur(size());
    expect(onMeshSizingChange).toHaveBeenLastCalledWith({ preset: "medium", targetSizeMm: 3 });
    type("4");
    fireEvent.keyDown(size(), { key: "Enter" });
    expect(onMeshSizingChange).toHaveBeenLastCalledWith({ preset: "medium", targetSizeMm: 4 });
    type("5");
    fireEvent.keyDown(size(), { key: "Escape" });
    expect(size().value).toBe("");
    fireEvent.blur(size());
    expect(onMeshSizingChange).toHaveBeenCalledTimes(2);
  });

  test("reads the project's unit", async () => {
    const { onMeshSizingChange } = await renderMeshPanel("cantilever", { unitSystem: "US" });
    type("0.2");
    fireEvent.blur(size());
    expect(onMeshSizingChange.mock.lastCall?.[0].targetSizeMm).toBeCloseTo(5.08, 9);
  });

  test("an emptied field and a preset both go back to the preset's size", async () => {
    const { onMeshSizingChange } = await renderMeshPanel("cantilever", { meshSettings: { targetSizeMm: 3 } });
    expect(size().value).toBe("3");
    expect(screen.queryByRole("button", { pressed: true })).toBeNull();
    type("");
    expect(effect()).toContain("target element size 8 mm, 2,303 nodes.");
    expect(size().placeholder).toBe("8");
    fireEvent.blur(size());
    expect(onMeshSizingChange).toHaveBeenLastCalledWith({ preset: "medium" });
    fireEvent.click(screen.getByRole("button", { name: "Fine" }));
    expect(onMeshSizingChange).toHaveBeenLastCalledWith({ preset: "fine" });
  });

  test.each(["cantilever", "bracket"] as const)("says before meshing that a size too fine for the browser gets coarser (%s)", async (sample) => {
    await renderMeshPanel(sample);
    type("0.4 mm");
    expect(effect()).toMatch(/^0\.4 mm needs (about )?[\d,]+ nodes( \(estimate\))?, more than the [\d,]+ a browser can solve\. The mesh will be coarser: about [\d.]+ mm\.$/);
    expect(generate().disabled).toBe(false);
  });

  test.each([
    ["3 kg", "kg measures mass"],
    ["0", "Enter a size above zero."],
    ["40 mm", "The largest element size on this part is 15.3 mm."]
  ])("refuses %s and does not mesh at another size", async (text, message) => {
    const { onMeshSizingChange } = await renderMeshPanel("bracket");
    type(text);
    fireEvent.blur(size());
    expect(screen.getByRole("alert").textContent).toContain(message);
    expect(onMeshSizingChange).not.toHaveBeenCalled();
    expect(generate().disabled).toBe(true);
  });
});

describe("local sizes", () => {
  const stepModel: DisplayModel = { ...bracketDisplayModel, nativeCad: { format: "step", filename: "plate.step", contentBase64: "SVNPLTEwMzAzLTIxOw==" } };
  const rule: MeshLocalSize = { id: "local-1", faceId: "step-face-5", fingerprint: "", sizeMm: 2, label: "+X face" };
  const bore: DisplayFace = { id: "step-face-6", label: "Bore", color: "#fff", center: [0, 0, 0], normal: [1, 0, 0], stressValue: 0 };

  const plan = { registry: null, plan: { sizing: { size: 4 }, localSizing: null } } as unknown as StepMeshPlanState;

  async function renderSection() {
    const { study } = await sampleProject();
    const onChange = vi.fn();
    render(<MeshLocalSizingSection study={{ ...study, meshSettings: { ...study.meshSettings, localSizing: [rule] } }} displayModel={stepModel} selectedFace={bore} unitSystem="SI" meshPlan={plan} disabled={false} onChange={onChange} asked={false} onAskTaken={vi.fn()} />);
    return onChange;
  }

  test("one takes another unit and refuses one that is too small", async () => {
    const onChange = await renderSection();
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Local size for +X face" });
    fireEvent.change(field, { target: { value: "0.01" } });
    fireEvent.blur(field);
    expect(screen.getByRole("alert").textContent).toBe("The smallest local size is 0.05 mm.");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "1/2 in" } });
    fireEvent.blur(field);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "0.1 in" } });
    fireEvent.blur(field);
    expect(onChange.mock.lastCall?.[0]).toEqual([{ ...rule, sizeMm: expect.closeTo(2.54, 9) }]);
  });

  test("asked for from the card of a face, it is made as soon as the size to start from is known, with the cursor in it", async () => {
    const { study } = await sampleProject();
    const onAskTaken = vi.fn();
    function Section({ meshPlan }: { meshPlan: StepMeshPlanState | null }) {
      const [localSizing, setLocalSizing] = useState<MeshLocalSize[]>([]);
      const [asked, setAsked] = useState(true);
      return <MeshLocalSizingSection study={{ ...study, meshSettings: { ...study.meshSettings, localSizing } }} displayModel={stepModel} selectedFace={bore} unitSystem="SI" meshPlan={meshPlan} disabled={false} onChange={setLocalSizing} asked={asked} onAskTaken={() => { onAskTaken(); setAsked(false); }} />;
    }
    const { rerender } = render(<Section meshPlan={null} />);
    expect(onAskTaken).not.toHaveBeenCalled();
    rerender(<Section meshPlan={plan} />);
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Local size for Bore" });
    expect(document.activeElement).toBe(field);
    expect([field.value, field.selectionStart, field.selectionEnd]).toEqual(["1", 0, 1]);
    expect(onAskTaken).toHaveBeenCalledOnce();
  });

  test("the picked face gets one from the panel too, a quarter of the element size to start from", async () => {
    const onChange = await renderSection();
    fireEvent.click(screen.getByRole("button", { name: "Finer mesh on Bore" }));
    expect(onChange.mock.calls).toEqual([[[rule, expect.objectContaining({ faceId: "step-face-6", sizeMm: 1 })]]]);
  });
});
