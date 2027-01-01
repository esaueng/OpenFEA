import type { AnalysisMesh, MeshQuality, Study } from "@openfea/schema";

/**
 * Preset mesh-size estimates for geometry that cannot be volume-meshed
 * (opt-out builds, preview-only STL/OBJ). Extracted from lib/api.ts so the
 * estimate path is visible as its own quarantined module: callers must pass
 * allowEstimateFallback explicitly, and production STEP meshing never lands
 * here (generateMesh throws for STEP instead of falling back).
 */

export const MESH_PRESET_ESTIMATE_WARNING = "The counts of nodes and elements are estimates for this preset, not a mesh. A run reports the real ones.";

export function meshSummaryForPreset(preset: MeshQuality, analysisMesh?: AnalysisMesh) {
  const sampleCount = analysisMesh?.samples.length;
  const summaryByPreset: Record<MeshQuality, NonNullable<Study["meshSettings"]["summary"]>> = {
    coarse: { nodes: 12840, elements: 7320, warnings: [MESH_PRESET_ESTIMATE_WARNING], analysisSampleCount: sampleCount ?? 1200, quality: "coarse" as const, source: "preset_estimate" },
    medium: { nodes: 42381, elements: 26944, warnings: [MESH_PRESET_ESTIMATE_WARNING, "Medium preset chosen."], analysisSampleCount: sampleCount ?? 4800, quality: "medium" as const, source: "preset_estimate" },
    fine: { nodes: 88420, elements: 57102, warnings: [MESH_PRESET_ESTIMATE_WARNING, "Fine preset chosen."], analysisSampleCount: sampleCount ?? 19200, quality: "fine" as const, source: "preset_estimate" },
    ultra: { nodes: 182400, elements: 119808, warnings: [MESH_PRESET_ESTIMATE_WARNING, "Ultra preset chosen."], analysisSampleCount: sampleCount ?? 45000, quality: "ultra" as const, source: "preset_estimate" }
  };
  return summaryByPreset[preset];
}
