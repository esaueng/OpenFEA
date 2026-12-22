import { describe, expect, test } from "vitest";
import { classifyResultProvenance, type ResultProvenance } from "@openfea/schema";
import { resultTierChip } from "./resultProvenance";

const units = "mm-N-s-MPa" as const;

describe("resultTierChip", () => {
  test("maps each provenance tier to its own label without merging tiers", () => {
    const cases: Array<[ResultProvenance, string, string]> = [
      [{ kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", runnerVersion: "browser-0.2.0", meshSource: "actual_volume_mesh", resultSource: "computed", units } as ResultProvenance, "production_fea", "Computed FEA"],
      [{ kind: "local_estimate", solver: "opencae-core-preview-sdof", solverVersion: "0.1.0", meshSource: "structured_block_proxy", resultSource: "computed_preview", units } as ResultProvenance, "core_preview", "Preview (coarse proxy)"],
      [{ kind: "local_estimate", solver: "opencae-local-heuristic", solverVersion: "0.1.0", meshSource: "actual_volume_mesh", resultSource: "computed", units } as ResultProvenance, "local_estimate", "Estimate, not FEA"],
      [{ kind: "analytical_benchmark", solver: "analytical", solverVersion: "0.1.0", meshSource: "actual_volume_mesh", resultSource: "computed", units } as ResultProvenance, "analytical_benchmark", "Analytical benchmark"],
      [{ kind: "opencae_core_fea", solver: ["cloudflare-fea", "calculix"].join("-"), solverVersion: "0.1.0", meshSource: "actual_volume_mesh", resultSource: "computed", units } as ResultProvenance, "imported_legacy", "Legacy result"]
    ];
    for (const [provenance, tier, label] of cases) {
      expect(classifyResultProvenance(provenance)).toBe(tier);
      expect(resultTierChip(provenance).label).toBe(label);
    }
    expect(resultTierChip(undefined)).toMatchObject({ label: "Unverified source", tone: "unknown" });
  });

  test("results from a project file say what the file claims and how to confirm it", () => {
    const claimed = resultTierChip({ kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", meshSource: "actual_volume_mesh", resultSource: "computed", units, importedFromFile: true });
    expect(claimed).toEqual({ label: "From project file", tone: "unknown", description: "These results came with a project file, which says that the finite-element solver computed them. Run the study again to confirm them." });
    const unrecorded = resultTierChip({ kind: "local_estimate", solver: "imported-project", meshSource: "unknown", resultSource: "generated", units });
    expect(unrecorded).toEqual({ label: "From project file", tone: "unknown", description: "These results came with a project file, and how they were computed is not recorded. Run the study again to confirm them." });
  });

  test("only production FEA reads as computed", () => {
    expect(resultTierChip({ kind: "local_estimate", solver: "opencae-local-heuristic", solverVersion: "0.1.0", meshSource: "actual_volume_mesh", resultSource: "computed", units } as ResultProvenance).tone).toBe("approximation");
    expect(resultTierChip({ kind: "opencae_core_fea", solver: "opencae-core-sparse-tet", runnerVersion: "browser-0.2.0", meshSource: "actual_volume_mesh", resultSource: "computed", units } as ResultProvenance).tone).toBe("computed");
  });

  test("a block solved with real elements is computed FEA for every analysis", () => {
    for (const solver of ["opencae-core-sparse-tet", "opencae-core-mdof-tet", "opencae-core-modal-tet", "opencae-core-steady-thermal"]) {
      const chip = resultTierChip({ kind: "opencae_core_fea", solver, meshSource: "structured_block_core", resultSource: "computed", units } as ResultProvenance);
      expect(chip).toMatchObject({ label: "Computed FEA", tone: "computed" });
      expect(chip.description).toContain("structured tetrahedral mesh");
    }
  });

  test("a preview solver or a proxy mesh never reads as computed", () => {
    for (const provenance of [
      { solver: "opencae-core-preview-tet4", meshSource: "structured_block_core", resultSource: "computed" },
      { solver: "opencae-core-sparse-tet", meshSource: "structured_block_proxy", resultSource: "computed" },
      { solver: "opencae-core-sparse-tet", meshSource: "display_bounds_proxy", resultSource: "computed" },
      { solver: "opencae-core-sparse-tet", meshSource: "structured_block_core", resultSource: "computed_preview" }
    ]) {
      expect(resultTierChip({ kind: "opencae_core_fea", units, ...provenance } as ResultProvenance).tone).toBe("approximation");
    }
  });
});
