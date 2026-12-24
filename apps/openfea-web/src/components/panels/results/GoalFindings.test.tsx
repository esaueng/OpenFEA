// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Answer, OpenPoint } from "../../../state/answer";
import { GoalFindings } from "./GoalFindings";

afterEach(cleanup);

test("a place that cannot be accepted beside another one says why", () => {
  const show = (corner: Partial<OpenPoint>) => {
    cleanup();
    const openPoints = [{ id: "corner", note: "It is sharp.", blocks: false, ...corner }, { id: "held_edge", note: "It still rises.", blocks: true }];
    render(<GoalFindings answer={{ kind: "undecided", goal: {}, goals: [], reasons: [], next: [], openPoints } as unknown as Answer} onStepSelect={vi.fn()} />);
    return (name: string) => within(screen.getByRole("region", { name })).queryByText("A study holds one accepted place. Take the other one back to accept this one.");
  };
  const reason = show({ acceptedReason: "The real part has a fillet." });
  expect(reason("Edge of the held face")).not.toBeNull();
  expect(reason("Sharp inside corner")).toBeNull();
  expect(show({})("Edge of the held face")).toBeNull();
});
