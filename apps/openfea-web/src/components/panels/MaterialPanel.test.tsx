// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ModelBody } from "../../modelBodies";
import { runtimeFor, sampleWorkspace } from "../../state/testSupport";
import { studyOf } from "../../state/workspaceState";
import { MaterialPanel } from "./MaterialPanel";
import type { RightPanelProps } from "./RightPanelProps";
import { OpenEditsContext } from "./useOpenEdit";

afterEach(cleanup);

const state = await sampleWorkspace();
const study = studyOf(state)!;
const bodies: ModelBody[] = ["a", "b"].map((id, meshIndex) => ({ id, label: `Body ${id.toUpperCase()}`, meshIndex, faceIds: new Set<string>() }));

function show(patch: Partial<RightPanelProps> = {}) {
  const onAssignMaterial = vi.fn();
  const { edits } = runtimeFor(state);
  const panel = (more: Partial<RightPanelProps> = {}) => (
    <OpenEditsContext value={edits}>
      <MaterialPanel {...({ project: state.document.project, displayModel: state.document.displayModel, study, onAssignMaterial, ...patch, ...more } as RightPanelProps)} />
    </OpenEditsContext>
  );
  const view = render(panel());
  return { onAssignMaterial, edits, update: (more: Partial<RightPanelProps>) => view.rerender(panel(more)) };
}

describe("a material that is not assigned yet", () => {
  test("is stored on leaving only when something was chosen", () => {
    const { edits, onAssignMaterial } = show({ study: { ...study, materialAssignments: [] } });
    expect(edits.any()).toBe(false);
    expect(edits.commit()).toBe(true);
    expect(onAssignMaterial).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: /^CNC/ }));
    edits.commit();
    expect(onAssignMaterial).toHaveBeenCalledOnce();
  });

  test.each(["in the list", "in the model"])("is stored for its own body when another one is picked %s", (where) => {
    const { edits, onAssignMaterial, update } = show({ modelBodies: bodies });
    fireEvent.click(screen.getByRole("button", { name: /^Change base material/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Steel/ }));
    fireEvent.click(screen.getByRole("button", { name: "Select material" }));
    if (where === "in the list") fireEvent.click(screen.getByRole("button", { name: /^Edit Body B/ }));
    else update({ selectedBodyId: "b" });
    expect(onAssignMaterial.mock.calls).toEqual([["mat-steel", expect.anything(), { bodyId: "a" }]]);
    expect(screen.getByRole("button", { name: /^Edit Body B/ }).getAttribute("aria-pressed")).toBe("true");
    // The choice was for the first body and is not offered for the second.
    expect(edits.any()).toBe(false);
    expect(screen.queryByRole("button", { name: /^Apply/ })).toBeNull();
  });
});
