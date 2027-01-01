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
    expect(formatBudgetCoarseningNote(coarsening, { elementOrder: 2, localFactors: [] })).toBe(
      "A mesh at 2 mm would need about 220,000 nodes, more than the 100,000 that can be solved here, so the elements were made 3.46 mm large. The elements stay quadratic."
    );
    expect(formatBudgetCoarseningNote(coarsening, { elementOrder: 1, localFactors: [1.728] })).toMatch(/3\.46 mm large\. Local sizes were increased by the same factor \(1\.73\)\.$/);
  });

  it("tells sizes apart that grew with their own body", () => {
    const coarsening = { requestedMeshSizeMm: 5, usedMeshSizeMm: 7.62, sizeFactor: 1.524, requestedNodeCount: 9_000, maxNodeCount: 5_000, perBody: true };
    const noteWith = (...localFactors: number[]) => formatBudgetCoarseningNote(coarsening, { elementOrder: 1, localFactors });
    expect(noteWith(1, 1.524)).toMatch(/so the elements were made up to 7\.62 mm large, in each body as far as it needs\. Local sizes were increased by the factor of their body \(1\.00 to 1\.52\)\.$/);
    expect(noteWith(1.524)).toMatch(/by the factor of their body \(1\.52\)\.$/);
    expect(noteWith(1)).toMatch(/Local sizes stayed as they are\.$/);
    expect(noteWith()).toMatch(/as far as it needs\.$/);
  });
});
