import type { DisplayModel, DynamicSolverSettings, Study } from "@openfea/schema";
import { isNonlinearStudy, TRANSIENT_LIMITS } from "@openfea/study-core";

import { studyHasGeneratedMesh } from "../runReadiness";

/**
 * Pre-run solve-time estimate.
 *
 * APPROXIMATION. A planning range fitted to the solve ladder of 2026-12-22 in
 * docs/validation/solve-ladder.md (direct solver, Chromium, three threads), not
 * a measurement of this device. Meshing and saving the results are not included.
 *
 *   seconds = c * (unknowns / 30k) ^ 1.5 * work
 *
 * `c` comes from the compact block, the slowest shape for a direct solver: the
 * 50:1 bar of the same size took 0.2 to 0.8 times as long, which the low end of
 * the range covers. `work` scales the ladder's workload to the study's.
 */

/** One measured ladder row: the whole solver call, from assembly to recovered stresses. */
interface LadderRow {
  /** Case id as it appears in the solve-ladder table. */
  case: string;
  dofs: number;
  seconds: number;
}

type BenchmarkedAnalysis = "static" | "modal" | "dynamic";
export type EstimateAnalysis = BenchmarkedAnalysis | "thermal";
export type EstimateElementOrder = "Tet4" | "Tet10";

/** Every row of the ladder table. Element order moved the times less than their scatter, so the fit pools both. */
export const SOLVE_LADDER_ROWS: Record<BenchmarkedAnalysis, Record<"block" | "slender", readonly LadderRow[]>> = {
  static: {
    block: [
      { case: "block-tet4-30k-static", dofs: 29_478, seconds: 2.4 },
      { case: "block-tet10-30k-static", dofs: 28_611, seconds: 5.0 },
      { case: "block-tet4-75k-static", dofs: 74_589, seconds: 8.2 },
      { case: "block-tet10-75k-static", dofs: 74_589, seconds: 11.7 },
      { case: "block-tet4-150k-static", dofs: 148_857, seconds: 30.0 },
      { case: "block-tet10-150k-static", dofs: 148_857, seconds: 38.8 }
    ],
    slender: [
      { case: "slender-tet4-30k-static", dofs: 29_916, seconds: 1.2 },
      { case: "slender-tet10-30k-static", dofs: 29_841, seconds: 1.1 },
      { case: "slender-tet4-75k-static", dofs: 74_880, seconds: 4.6 },
      { case: "slender-tet10-75k-static", dofs: 74_601, seconds: 6.2 },
      { case: "slender-tet4-150k-static", dofs: 150_000, seconds: 9.8 },
      { case: "slender-tet10-150k-static", dofs: 149_919, seconds: 8.8 }
    ]
  },
  modal: {
    block: [
      { case: "block-tet4-30k-modal", dofs: 29_478, seconds: 3.8 },
      { case: "block-tet10-30k-modal", dofs: 28_611, seconds: 2.8 }
    ],
    slender: [
      { case: "slender-tet4-30k-modal", dofs: 29_916, seconds: 1.2 },
      { case: "slender-tet10-30k-modal", dofs: 29_841, seconds: 2.2 }
    ]
  },
  dynamic: {
    block: [
      { case: "block-tet4-30k-dynamic", dofs: 29_478, seconds: 5.7 },
      { case: "block-tet10-30k-dynamic", dofs: 28_611, seconds: 5.6 }
    ],
    slender: [
      { case: "slender-tet4-30k-dynamic", dofs: 29_916, seconds: 3.2 },
      { case: "slender-tet10-30k-dynamic", dofs: 29_841, seconds: 4.0 }
    ]
  }
};

/** What the ladder's cases asked of the solver. */
export const LADDER_WORK = { loadCases: 1, modes: 3, timeSteps: 20, storedFrames: 5 } as const;
export const LADDER_REFERENCE_DOFS = 30_000;
export const LADDER_DOF_EXPONENT = 1.5;
/** Sizes the ladder covers. Modal and dynamic runs were measured in the browser at the lowest only, and in Node up to 75k. */
export const LADDER_MIN_DOFS = 28_000;
export const LADDER_MAX_DOFS: Record<BenchmarkedAnalysis, number> = { static: 150_000, modal: 75_000, dynamic: 75_000 };

/** Slender parts at the low end, a device half as fast as the ladder's at the high end. */
export const ESTIMATE_RANGE = { low: 0.2, high: 2 } as const;
/** Wider spread when any input lies outside what the ladder measured. */
export const EXTRAPOLATED_RANGE = { low: 0.2, high: 4 } as const;

/** Bounding-box aspect ratio at or above which a part is treated as slender or thin. */
export const SLENDER_ASPECT_RATIO_THRESHOLD = 20;
/** Runs expected to take longer than this earn a warning. */
export const LONG_RUN_WARNING_SECONDS = 120;

/** Mean time of the compact rows, scaled to the reference size. */
function referenceSeconds(rows: readonly LadderRow[]): number {
  return rows.reduce((sum, row) => sum + row.seconds / (row.dofs / LADDER_REFERENCE_DOFS) ** LADDER_DOF_EXPONENT, 0) / rows.length;
}

const REFERENCE_SECONDS: Record<BenchmarkedAnalysis, number> = {
  static: referenceSeconds(SOLVE_LADDER_ROWS.static.block),
  modal: referenceSeconds(SOLVE_LADDER_ROWS.modal.block),
  dynamic: referenceSeconds(SOLVE_LADDER_ROWS.dynamic.block)
};

export interface SolveTimeInput {
  analysis: EstimateAnalysis;
  /** Mesh node count from a generated mesh. */
  nodes: number;
  loadCaseCount?: number;
  /** Null when the study does not say how many modes it needs. */
  modeCount?: number | null;
  timeSteps?: number;
  storedFrames?: number;
}

export interface SolveTimeEstimate {
  analysis: EstimateAnalysis;
  /** 3 per node structural, 1 per node thermal. */
  dofs: number;
  centralSeconds: number;
  lowSeconds: number;
  highSeconds: number;
  /** Which inputs lie outside the measured ladder; any of them widens the range. */
  extrapolationReasons: string[];
}

/** Workload relative to the ladder's. One factorization serves every load case, mode and time step. */
function relativeWork({ analysis, loadCaseCount, modeCount, timeSteps, storedFrames }: SolveTimeInput): number {
  switch (analysis) {
    case "static":
    case "thermal":
      return 0.75 + 0.25 * (loadCaseCount ?? LADDER_WORK.loadCases) / LADDER_WORK.loadCases;
    case "modal":
      return 0.85 + 0.15 * (modeCount ?? LADDER_WORK.modes) / LADDER_WORK.modes;
    case "dynamic":
      return 0.7 + 0.16 * (timeSteps ?? LADDER_WORK.timeSteps) / LADDER_WORK.timeSteps + 0.14 * (storedFrames ?? LADDER_WORK.storedFrames) / LADDER_WORK.storedFrames;
  }
}

export function estimateSolveTime(input: SolveTimeInput): SolveTimeEstimate | null {
  if (!Number.isFinite(input.nodes) || input.nodes <= 0) return null;
  const { analysis } = input;
  const benchmark = analysis === "thermal" ? "static" : analysis;
  const dofs = Math.round(input.nodes * (analysis === "thermal" ? 1 : 3));
  const largest = LADDER_MAX_DOFS[benchmark];
  const extrapolationReasons = [
    ...(analysis === "thermal" ? ["Thermal solves were not benchmarked, so this uses static ones with as many unknowns."] : []),
    ...(input.modeCount === null ? ["The number of modes the sweep needs is not known in advance."] : []),
    ...(dofs < LADDER_MIN_DOFS || dofs > largest ? [`The model is outside the benchmarked sizes, about 30,000 to ${largest.toLocaleString("en-US")} unknowns.`] : [])
  ];
  const range = extrapolationReasons.length ? EXTRAPOLATED_RANGE : ESTIMATE_RANGE;
  const centralSeconds = REFERENCE_SECONDS[benchmark] * (dofs / LADDER_REFERENCE_DOFS) ** LADDER_DOF_EXPONENT * relativeWork(input);
  return { analysis, dofs, centralSeconds, lowSeconds: centralSeconds * range.low, highSeconds: centralSeconds * range.high, extrapolationReasons };
}

/** Longest over shortest bounding-box extent. Proxy for slenderness; null when unknown. */
export function boundingBoxAspectRatio(dimensions: DisplayModel["dimensions"] | undefined): number | null {
  if (!dimensions) return null;
  const extents = [dimensions.x, dimensions.y, dimensions.z];
  if (!extents.every((value) => Number.isFinite(value) && value > 0)) return null;
  return Math.max(...extents) / Math.min(...extents);
}

export function isSlenderAspectRatio(aspectRatio: number | null): boolean {
  return aspectRatio !== null && aspectRatio >= SLENDER_ASPECT_RATIO_THRESHOLD;
}

const ESTIMATE_ANALYSIS: Record<Study["type"], EstimateAnalysis | null> = {
  static_stress: "static",
  // A static solve and an eigenvalue solve with the same factorization as modal.
  linear_buckling: "modal",
  modal_analysis: "modal",
  // The sweep costs little next to the modes it is built from.
  harmonic_response: "modal",
  dynamic_structural: "dynamic",
  steady_state_thermal: "thermal",
  unsupported: null
};

/** Null when no benchmark covers the study type, so no time is shown for it. */
export function estimateAnalysisForStudy(study: Pick<Study, "type">): EstimateAnalysis | null {
  return ESTIMATE_ANALYSIS[study.type];
}

/**
 * Element order the mesh carries. A generated mesh records the order it was
 * actually built with (`density.elementOrder`, which can differ from the
 * request when Tet10 would exceed the DOF ceiling); the structured block grid is
 * always Tet10. Otherwise this mirrors `requestedElementOrder` in
 * @openfea/mesh-intake (default 2), without pulling that package into the panel chunk.
 */
export function elementOrderForStudy(study: Pick<Study, "meshSettings" | "solverSettings">): EstimateElementOrder {
  const summary = study.meshSettings.summary;
  const recorded = (summary?.density as Record<string, unknown> | undefined)?.elementOrder;
  if (recorded === 1 || recorded === "1") return "Tet4";
  if (recorded === 2 || recorded === "2") return "Tet10";
  if (summary?.source === "core_solver") return "Tet10";
  const settings = study.solverSettings as Record<string, unknown> | undefined;
  const requested = settings?.elementOrder ?? settings?.meshOrder;
  return requested === 1 || requested === "1" ? "Tet4" : "Tet10";
}

/** The part of the study that sets how much the solver has to do. */
function workOf(study: Study): Pick<SolveTimeInput, "loadCaseCount" | "modeCount" | "timeSteps" | "storedFrames"> {
  switch (study.type) {
    case "static_stress": return { loadCaseCount: enabledLoadCaseCount(study) };
    case "modal_analysis":
    case "linear_buckling": return { modeCount: study.solverSettings.modeCount };
    case "harmonic_response": return { modeCount: null };
    case "dynamic_structural": return transientWork(study.solverSettings, enabledLoadCaseCount(study));
    default: return {};
  }
}

function transientWork({ startTime, endTime, timeStep, outputInterval }: DynamicSolverSettings, loadCases: number) {
  const duration = endTime - startTime;
  const count = (interval: number) => loadCases * Math.ceil(duration / interval - 1e-9);
  return { timeSteps: count(timeStep), storedFrames: count(Math.max(outputInterval, timeStep, TRANSIENT_LIMITS.minOutputIntervalSeconds)) };
}

function enabledLoadCaseCount(study: Extract<Study, { type: "static_stress" | "dynamic_structural" }>): number {
  return study.loadCases?.filter((loadCase) => loadCase.enabled !== false).length || 1;
}

/**
 * The estimate for a study as it stands. Null until a real mesh exists: preset
 * node counts are planning placeholders, and a time estimate built on them
 * would add false precision to a guess. Null for a nonlinear study too: how
 * many solves its steps take depends on what yields and opens.
 */
export function solveTimeEstimateForStudy(study: Study): SolveTimeEstimate | null {
  if (!studyHasGeneratedMesh(study) || isNonlinearStudy(study)) return null;
  const nodes = study.meshSettings.summary?.nodes;
  const analysis = estimateAnalysisForStudy(study);
  return analysis && typeof nodes === "number" ? estimateSolveTime({ analysis, nodes, ...workOf(study) }) : null;
}

function formatDurationPart(seconds: number): { value: number; unit: "s" | "min" | "h" } {
  if (seconds < 60) return { value: Math.max(5, Math.round(seconds / 5) * 5), unit: "s" };
  if (seconds < 90 * 60) return { value: Math.max(1, Math.round(seconds / 60)), unit: "min" };
  return { value: Math.round((seconds / 3600) * 2) / 2, unit: "h" };
}

/** Short enough at worst that the range says nothing useful. */
export function isShortRun({ highSeconds }: Pick<SolveTimeEstimate, "highSeconds">): boolean {
  return highSeconds < 10;
}

/**
 * Coarse range text, e.g. "about 2–7 min" or "about 30 s – 2 min". Values are
 * rounded (5 s, whole minutes, half hours) so the copy does not imply precision
 * the fit does not have.
 */
export function formatSolveTimeRange(estimate: Pick<SolveTimeEstimate, "lowSeconds" | "highSeconds">): string {
  if (isShortRun(estimate)) return "under 10 s";
  const low = formatDurationPart(estimate.lowSeconds);
  const high = formatDurationPart(estimate.highSeconds);
  if (low.unit === high.unit) {
    return low.value === high.value ? `about ${low.value} ${low.unit}` : `about ${low.value}–${high.value} ${high.unit}`;
  }
  return `about ${low.value} ${low.unit} – ${high.value} ${high.unit}`;
}
