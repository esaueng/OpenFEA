// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { MeshConnection, Study } from "@openfea/schema";
import { sampleProject } from "../../state/testSupport";
import { ContactBehavior } from "./ContactBehavior";

let study: Study;
beforeAll(async () => { ({ study } = await sampleProject()); });
afterEach(cleanup);

function show(patch: Partial<MeshConnection> = {}, type: Study["type"] = "static_stress") {
  const [source, target] = study.namedSelections.filter((selection) => selection.entityType === "face");
  const contact = { id: "contact", type: "contact", source: source!.id, target: target!.id, formulation: "frictionless", kinematics: "small_sliding", status: "ready", ...patch } as MeshConnection;
  const onChange = vi.fn();
  render(<ContactBehavior study={{ ...study, type } as Study} contact={contact} onChange={onChange} />);
  return { onChange, open: screen.queryByRole<HTMLInputElement>("checkbox"), friction: screen.queryByRole<HTMLInputElement>("spinbutton") };
}

describe("how a contact behaves", () => {
  test("it opens only when asked to, and friction is offered only then", () => {
    const { onChange, open, friction } = show();
    expect(open!.checked).toBe(false);
    expect(open!.getAttribute("aria-label")).toMatch(/^Contact between .+ and .+ can open$/);
    expect(friction).toBeNull();
    fireEvent.click(open!);
    expect(onChange.mock.calls[0]![0]).toMatchObject({ separation: true });
  });

  test("friction is stored with the contact, and zero is stored as no friction", () => {
    const { onChange, friction } = show({ separation: true, frictionCoefficient: 0.2 });
    expect(friction!.value).toBe("0.2");
    for (const value of ["0.35", "0"]) {
      fireEvent.change(friction!, { target: { value } });
      fireEvent.blur(friction!);
    }
    expect(onChange.mock.calls.map(([contact]) => contact.frictionCoefficient)).toEqual([0.35, undefined]);
    expect(onChange.mock.calls[1]![0]).not.toHaveProperty("frictionCoefficient");
  });

  test("closing it again drops the friction it no longer uses", () => {
    const { onChange, open } = show({ separation: true, frictionCoefficient: 0.2 });
    fireEvent.click(open!);
    expect(onChange.mock.calls[0]![0]).not.toHaveProperty("separation");
    expect(onChange.mock.calls[0]![0]).not.toHaveProperty("frictionCoefficient");
  });

  test("other analyses offer nothing for a closed contact, and only closing for an open one", () => {
    expect(show({}, "modal_analysis").open).toBeNull();
    cleanup();
    const { open, friction } = show({ separation: true, frictionCoefficient: 0.2 }, "modal_analysis");
    expect(open!.checked).toBe(true);
    expect(friction).toBeNull();
    expect(screen.getByText(/Only a static stress study can follow a contact that opens/)).toBeTruthy();
  });
});
