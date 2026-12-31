// @vitest-environment happy-dom

// What the Mesh panel says about a STEP part, against what the mesher is asked for.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { DisplayModel, Study } from "@openfea/schema";
import { sampleProject } from "../../state/testSupport";
import { MeshPanel } from "./MeshPanel";
import type { RightPanelProps } from "./RightPanelProps";

vi.stubGlobal("Worker", class {});
vi.mock("../../workers/stepDisplayWorkerClient", async () => {
  const { readStepFileForDisplay } = await import("../../stepDisplayTessellation");
  return {
    readStepFileInDisplayWorker: async (content: Uint8Array) => {
      const { default: occtimportjs } = await import("occt-import-js");
      // With a page around it, it would look for its file next to the page.
      return readStepFileForDisplay(await occtimportjs({ locateFile: (path) => createRequire(import.meta.url).resolve(`occt-import-js/dist/${path}`) }), content);
    }
  };
});

afterEach(cleanup);

const box = readFileSync("libs/openfea-mesh-intake/fixtures/box-with-bore.step");

/** The panel on the box with a bore, 60x40x20 mm, once its faces are read. */
async function show({ units = "mm", meshSettings = {} }: { units?: "mm" | "m"; meshSettings?: Partial<Study["meshSettings"]> } = {}) {
  const { project, study } = await sampleProject();
  const onMeshSizingChange = vi.fn();
  const displayModel = {
    id: "display-uploaded", name: "part.step", bodyCount: 1, faces: [],
    dimensions: { x: 60, y: 40, z: 20, units },
    nativeCad: { format: "step", filename: "part.step", contentBase64: box.toString("base64") }
  } as DisplayModel;
  const props = {
    project, displayModel, selectedFace: null, onGenerateMesh: vi.fn(), onMeshSizingChange,
    study: { ...study, meshSettings: { preset: "medium", status: "not_started", ...meshSettings } }
  } as unknown as RightPanelProps;
  render(<MeshPanel {...props} />);
  await waitFor(() => expect(effect()).toContain("arget element size"), { timeout: 30_000 });
  return { onMeshSizingChange };
}

const effect = () => document.querySelector(".mesh-size-effect")?.textContent;
const size = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Element size" });
const enter = (text: string) => {
  fireEvent.change(size(), { target: { value: text } });
  fireEvent.blur(size());
};
const meshBy = (source: "wasm_openfea" | "wasm_gmsh", density: object) => ({
  status: "complete", summary: { nodes: 11_000, elements: 7_000, warnings: [], source, density }
}) as Partial<Study["meshSettings"]>;

describe("the size on a STEP part", { timeout: 60_000 }, () => {
  test("is the one of the mesher that is asked", async () => {
    await show();
    expect(effect()).toContain("target element size 3.37 mm, about ");
    expect(size().placeholder).toBe("3.37");
    cleanup();
    // Ours does not take a part in metres.
    await show({ units: "m" });
    expect(effect()).toContain("target element size 3.74 mm, about ");
    expect(size().placeholder).toBe("3.74");
  });

  test("is the one of the mesh that is there, whoever made it", async () => {
    await show({ meshSettings: meshBy("wasm_gmsh", { requestedMeshSizeMm: 3.74, actualMeshSizeMm: 3.74 }) });
    expect(effect()).toContain("target element size 3.74 mm.");
    // Another size makes another mesh, and ours is asked first for that.
    fireEvent.change(size(), { target: { value: "0.5" } });
    const ours = effect();
    cleanup();
    await show({ meshSettings: meshBy("wasm_openfea", { requestedMeshSizeMm: 3.37, actualMeshSizeMm: 3.37 }) });
    expect(effect()).toContain("target element size 3.37 mm.");
    fireEvent.change(size(), { target: { value: "0.5" } });
    expect(effect()).toBe(ours);
  });

  test("has the same limit in the field as in the request for the mesh", async () => {
    const { onMeshSizingChange } = await show();
    enter("7.485");
    expect(onMeshSizingChange).toHaveBeenLastCalledWith({ preset: "medium", targetSizeMm: 7.485 });
    enter("7.5");
    expect(screen.getByRole("alert").textContent).toBe("The largest element size on this part is 7.48 mm.");
    expect(onMeshSizingChange).toHaveBeenCalledOnce();
    cleanup();
    // A project can hold a larger one. The mesh gets the largest.
    await show({ meshSettings: { targetSizeMm: 8 } });
    expect(effect()).toContain("Target element size 7.48 mm, about ");
  });
});
