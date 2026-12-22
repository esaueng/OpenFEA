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
    expect(status()).toMatch(/^Correct the open edit first\. Friction coefficient: Enter a number/);
    expect(onChange).not.toHaveBeenCalled();
    type(friction, "0.35");
    expect(edits.commit()).toBe(true);
    expect(onChange.mock.calls).toEqual([[expect.objectContaining({ frictionCoefficient: 0.35 })]]);
  });

  test("a local mesh size too, and one that cannot be used takes the focus", async () => {
    const rule: MeshLocalSize = { id: "local-1", faceId: "step-face-5", fingerprint: "", sizeMm: 2, label: "+X face" };
    const stepModel: DisplayModel = { ...bracketDisplayModel, nativeCad: { format: "step", filename: "plate.step", contentBase64: "SVNPLTEwMzAzLTIxOw==" } };
    const onChange = vi.fn();
    const { edits, status, unmount } = show(<MeshLocalSizingSection study={{ ...study, meshSettings: { ...study.meshSettings, localSizing: [rule] } }} displayModel={stepModel} selectedFace={null} unitSystem="SI" meshPlan={null} disabled={false} onChange={onChange} />);
    const size = screen.getByRole("textbox", { name: "Local size for +X face" });
    type(size, "0.01");
    expect(edits.commit()).toBe(false);
    expect(status()).toContain("Local size for +X face: The smallest local size is 0.05 mm.");
    await waitFor(() => expect(document.activeElement).toBe(size));
    type(size, "1.5");
    act(() => void edits.commit());
    expect(onChange.mock.calls).toEqual([[[{ ...rule, sizeMm: 1.5 }]]]);
    expect(edits.any()).toBe(false);
    // A size that is still to be added is no part of the study, but its form is in use.
    type(screen.getByRole("textbox", { name: "Local size" }), "3");
    expect(edits.any()).toBe(true);
    expect(edits.commit()).toBe(true);
    expect(edits.newEntry()).toEqual({ noun: "local mesh size", button: "Add to selected face" });
    expect(edits.finishStep()).toBe(true);
    expect(status()).toBe("The new local mesh size was not added. To include it, go back and press Add to selected face.");
    expect(onChange).toHaveBeenCalledTimes(1);
    unmount();
    expect(edits.any()).toBe(false);
  });
});
