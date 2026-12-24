import { describe, expect, it } from "vitest";
import type { CoreVolumeMeshArtifact } from "@openfea/mesh-intake";
import { actualElementOrderForArtifact, formatBudgetCoarseningNote } from "./wasmMeshing";

function artifactWithElementType(type: "Tet4" | "Tet10"): Pick<CoreVolumeMeshArtifact, "elements"> {
  return { elements: [{ type, connectivity: [] }] };
}

describe("wasm mesh presentation", () => {
  it("uses the generated artifact element type as the solver order", () => {
    expect(actualElementOrderForArtifact(artifactWithElementType("Tet4"))).toBe(1);
    expect(actualElementOrderForArtifact(artifactWithElementType("Tet10"))).toBe(2);
  });

  it("explains a mesh coarsened for the node budget", () => {
    const coarsening = { requestedMeshSizeMm: 2, usedMeshSizeMm: 3.456, sizeFactor: 1.728, requestedNodeCount: 220_000, maxNodeCount: 100_000 };
    expect(formatBudgetCoarseningNote(coarsening, { elementOrder: 2, localSizes: false })).toBe(
      "A mesh at 2 mm would need about 220,000 nodes, more than the 100,000 that can be solved here, so the elements were made 3.46 mm large. The elements stay quadratic."
    );
    expect(formatBudgetCoarseningNote(coarsening, { elementOrder: 1, localSizes: true })).toMatch(/3\.46 mm large\. Local sizes were increased by the same factor \(1\.73\)\.$/);
  });
});
