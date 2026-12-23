import type { Study } from "@openfea/schema";
import { expect, test } from "vitest";
import { assignedFaceTintsForStudy } from "./assignedFaceTints";

test("every face of a support or load on several faces is tinted in the viewer", () => {
  const selection = (faceId: string) => ({ id: `selection-${faceId}`, name: faceId, entityType: "face", geometryRefs: [{ bodyId: "body", entityType: "face", entityId: faceId, label: faceId }], fingerprint: faceId });
  const study = {
    namedSelections: ["a", "b", "c"].map(selection),
    constraints: [{ id: "FS 1", type: "fixed", selectionRef: "selection-a", selectionRefs: ["selection-b"], parameters: {}, status: "complete" }],
    loads: [{ id: "L1", type: "force", selectionRef: "selection-c", parameters: {}, status: "complete" }]
  } as unknown as Study;
  const tints = assignedFaceTintsForStudy(study);
  expect(tints).toEqual(expect.arrayContaining([{ faceId: "a", kind: "support" }, { faceId: "b", kind: "support" }, { faceId: "c", kind: "load" }]));
  expect(tints).toHaveLength(3);
  expect(assignedFaceTintsForStudy(null)).toEqual([]);
});
