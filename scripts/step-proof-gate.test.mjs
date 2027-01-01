import { describe, expect, test } from "vitest";
import { stepProofFaults } from "./step-proof-gate.mjs";

const support = { role: "fixed_support", mode: "byFace", matchedFacetCount: 60, facetFaceIds: ["step-face-0"], areaMm2: 800 };
const load = { role: "load_surface", mode: "byFace", matchedFacetCount: 180, facetFaceIds: ["step-face-2"], areaMm2: 2_292 };
const proof = { mesher: "openfea", mappings: [support, load], solve: { ok: true, reactionForce: 500, appliedForce: 500, reactionMatchesApplied: true } };

describe("the gate of the STEP proof", () => {
  test("passes a mesh by our mesher, solved with the support and the load on their faces", () => {
    expect(stepProofFaults(proof)).toEqual([]);
  });

  test("fails when a support or a load was placed in another way than by its face", () => {
    const bySelection = (mapping) => ({ ...mapping, mode: "bySelection" });
    expect(stepProofFaults({ ...proof, mappings: [bySelection(support), bySelection(load)] })).toEqual([
      "fixed_support: mapped bySelection, not byFace",
      "load_surface: mapped bySelection, not byFace"
    ]);
    expect(stepProofFaults({ ...proof, mappings: [support, bySelection(load)] })).toHaveLength(1);
  });

  test.each([
    ["another face", [support, { ...load, facetFaceIds: ["step-face-3"] }], "load_surface: acts on step-face-3, not on step-face-2"],
    ["a second face", [{ ...support, facetFaceIds: ["step-face-0", "step-face-1"] }, load], "fixed_support: acts on step-face-0, step-face-1, not on step-face-0"],
    ["no face", [{ ...support, facetFaceIds: [] }, load], "fixed_support: acts on no face, not on step-face-0"],
    ["a part of its face", [support, { ...load, areaMm2: 1_100 }], "load_surface: acts on 1100 mm², not on 2286.9 mm²"],
    ["an unknown area", [support, { ...load, areaMm2: null }], "load_surface: acts on null mm², not on 2286.9 mm²"],
    ["nothing at all", [support], "load_surface: mapped 0 times"]
  ])("fails when one acts on %s", (_, mappings, fault) => {
    expect(stepProofFaults({ ...proof, mappings })).toEqual([fault]);
  });

  test("fails without the evidence, by another mesher and without a matching reaction", () => {
    expect(stepProofFaults({ ...proof, mappings: undefined })).toHaveLength(2);
    expect(stepProofFaults({ ...proof, mesher: "gmsh" })).toEqual(["the mesh is by gmsh, not by our own mesher"]);
    expect(stepProofFaults({ ...proof, solve: { ok: false, reason: "singular" } })).toEqual(["no solution: singular"]);
    for (const reactionMatchesApplied of [false, undefined]) {
      expect(stepProofFaults({ ...proof, solve: { ...proof.solve, reactionForce: 480, reactionMatchesApplied } })).toEqual(["the reaction is 480 N for 500 N"]);
    }
  });
});
