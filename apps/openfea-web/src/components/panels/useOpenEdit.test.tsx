// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import type { DisplayModel, MeshConnection, MeshLocalSize } from "@openfea/schema";
import { bracketDisplayModel } from "@openfea/samples";
import { afterEach, describe, expect, test, vi } from "vitest";
import { runtimeFor, sampleWorkspace } from "../../state/testSupport";
import { studyOf } from "../../state/workspaceState";
import { ContactBehavior } from "./ContactBehavior";
import { MeshLocalSizingSection } from "./MeshLocalSizingSection";
import { StoredVectorField } from "./StoredField";
import { OpenEditsContext } from "./useOpenEdit";

afterEach(cleanup);

const state = await sampleWorkspace();
const study = studyOf(state)!;

function show(form: ReactNode) {
  const { edits, store } = runtimeFor(state);
  const view = render(<OpenEditsContext value={edits}>{form}</OpenEditsContext>);
  return { edits, status: () => store.getState().messages.status, ...view };
}

const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });

describe("fields that store a number when they are left", () => {
  test("the friction of a contact is stored without leaving the field first", () => {
    const [source, target] = study.namedSelections.filter((selection) => selection.entityType === "face");
    const contact = { id: "contact", type: "contact", source: source!.id, target: target!.id, formulation: "frictionless", kinematics: "small_sliding", status: "ready", separation: true, frictionCoefficient: 0.2 } as MeshConnection;
    const onChange = vi.fn();
    const { edits, status } = show(<ContactBehavior study={study} contact={contact} onChange={onChange} />);
    const friction = screen.getByRole("spinbutton");
    expect(edits.any()).toBe(false);
    type(friction, "0.20");
    expect(edits.any()).toBe(false);
    type(friction, "-1");
    expect(edits.commit()).toBe(false);
    expect(status()).toMatch(/^Correct what is typed first\. Friction coefficient: Enter a number/);
    expect(onChange).not.toHaveBeenCalled();
    type(friction, "0.35");
    expect(edits.commit()).toBe(true);
    expect(onChange.mock.calls).toEqual([[expect.objectContaining({ frictionCoefficient: 0.35 })]]);
  });

  test("a local mesh size too, and one that cannot be used takes the focus", async () => {
    const rule: MeshLocalSize = { id: "local-1", faceId: "step-face-5", fingerprint: "", sizeMm: 2, label: "+X face" };
    const stepModel: DisplayModel = { ...bracketDisplayModel, nativeCad: { format: "step", filename: "plate.step", contentBase64: "SVNPLTEwMzAzLTIxOw==" } };
    const onChange = vi.fn();
    const { edits, status, unmount } = show(<MeshLocalSizingSection study={{ ...study, meshSettings: { ...study.meshSettings, localSizing: [rule] } }} displayModel={stepModel} selectedFace={null} unitSystem="SI" meshPlan={null} disabled={false} onChange={onChange} asked={false} onAskTaken={vi.fn()} />);
    const size = screen.getByRole("textbox", { name: "Local size for +X face" });
    type(size, "0.01");
    expect(edits.commit()).toBe(false);
    expect(status()).toContain("Local size for +X face: The smallest local size is 0.05 mm.");
    await waitFor(() => expect(document.activeElement).toBe(size));
    type(size, "1.5");
    act(() => void edits.commit());
    expect(onChange.mock.calls).toEqual([[[{ ...rule, sizeMm: 1.5 }]]]);
    expect(edits.any()).toBe(false);
    // What cannot be used stays behind when the user goes on, and is said.
    type(size, "0.01");
    const open = vi.fn();
    act(() => edits.leave(open));
    expect(open).toHaveBeenCalledOnce();
    expect(status()).toContain("What you typed was not taken. Local size for +X face: The smallest local size is 0.05 mm.");
    expect(onChange).toHaveBeenCalledTimes(1);
    type(size, "3");
    expect(edits.any()).toBe(true);
    unmount();
    expect(edits.any()).toBe(false);
  });
});

test("typed components that cannot be used take the focus to the one at fault", async () => {
  const problemOf = (value: readonly number[]) => (value.every((component) => component === 0) ? "At least one component must not be zero." : null);
  const { edits, status } = show(<StoredVectorField name="Direction" kind="ratio" value={[1, 0, 0]} unitSystem="SI" problemOf={problemOf} onStore={vi.fn()} />);
  const component = (name: string) => screen.getByRole("textbox", { name });
  type(component("Y"), "");
  act(() => void expect(edits.commit()).toBe(false));
  expect(status()).toBe("Correct what is typed first. Direction: Type X, Y and Z.");
  await waitFor(() => expect(document.activeElement).toBe(component("Y")));
  type(component("Y"), "0");
  type(component("X"), "0");
  act(() => void expect(edits.commit()).toBe(false));
  await waitFor(() => expect(document.activeElement).toBe(component("X")));
});
