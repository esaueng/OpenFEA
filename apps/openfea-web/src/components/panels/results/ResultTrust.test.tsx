// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { TrustLine } from "../../../state/trust";
import { ResultTrust } from "./ResultTrust";

afterEach(cleanup);

test("the checks on the mesh, on finer meshes and on the element shapes lead to their tables", () => {
  const lines = (["mesh", "convergence", "shape", "residual"] as const).map((id) => ({ id, label: id, value: "1", detail: "What it means.", status: "check" }) as TrustLine);
  const onOpenSheet = vi.fn();
  render(<ResultTrust trust={{ status: "check", headline: "4 items to check", lines }} onOpenSheet={onOpenSheet} />);
  for (const button of screen.getAllByRole("button", { hidden: true })) fireEvent.click(button);
  expect(onOpenSheet.mock.calls.flat()).toEqual(["mesh_check", "mesh_check", "element_shapes"]);
});
