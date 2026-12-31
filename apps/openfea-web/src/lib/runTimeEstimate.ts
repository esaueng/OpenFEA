import type { DisplayModel, DynamicSolverSettings, Study } from "@openfea/schema";
import { estimateFactorCost, prefersMultigrid, structuralDofBudget, type PartShape } from "@openfea/solve-pipeline/limits";
import { isNonlinearStudy, loadColumns, outputIntervalFor } from "@openfea/study-core";

import { studyHasGeneratedMesh } from "../runReadiness";
import { solveThreadCount } from "./solveThreads";

/**
 * Pre-run solve-time estimate.
 *
 * APPROXIMATION. The solver first factors the stiffness matrix, then solves
 * once per time step or mode vector, and recovers stresses once per result.
 * What the factorization costs follows from the unknowns and the shape of the
 * part (`estimateFactorCost`, within a factor of about two). A large static or
 * heat study is solved by multigrid instead, whose work goes with the number of
 * unknowns. The speeds below are PROVISIONAL and lie between two machines that
 * are two to five times apart, a shared 4-core Xeon and an Apple M5
 * (docs/validation/solve-ladder.md). Meshing is not included.
 */

export type EstimateAnalysis = "static" | "modal" | "dynamic" | "thermal";
export type EstimateElementOrder = "Tet4" | "Tet10";

const FACTOR_OPERATIONS_PER_THREAD_SECOND = 8e9;
/** A solve reads the factor twice, and memory sets its speed. */
const FACTOR_BYTES_READ_PER_SECOND = 4e9;
/** Of one thread, for about 20 iterations. Thin plates and joined parts take up to four times as many. */
const MULTIGRID_SETUP_SECONDS_PER_DOF = 6e-6;
const MULTIGRID_SOLVE_SECONDS_PER_DOF = 9e-6;
const START_SECONDS = 1;
const PREPARE_SECONDS_PER_DOF = 5e-6;
const RECOVER_SECONDS_PER_DOF = 1e-5;

/** Range around the central value, for the error of the cost estimate and the speed of the device. */
const LOW_FACTOR = 0.4;
const HIGH_FACTOR = 2.5;
/** Range when `uncertainties` lists something the estimate cannot account for. */
const UNCERTAIN_LOW_FACTOR = 0.25;
const UNCERTAIN_HIGH_FACTOR = 5;

/** Bounding-box aspect ratio at or above which a part counts as slender or thin. */
export const SLENDER_ASPECT_RATIO_THRESHOLD = 20;
/** Runs expected to take longer than this earn a warning. */
export const LONG_RUN_WARNING_SECONDS = 120;

/** The shape that costs the most, for a part whose size is unknown. */
export const CUBE: PartShape = { volume: 1, surfaceArea: 6, diagonal: Math.sqrt(3) };

export interface SolveTimeInput {
  analysis: EstimateAnalysis;
  /** Mesh node count from a generated mesh. */
  nodes: number;
  part: PartShape | null;
  /** Threads the solver may use. */
  threads: number;
  /** Static: enabled load cases, which share one factorization. */
  loadCaseCount?: number;
  /** Modal: requested modes; undefined when the frequency range decides. */
  modeCount?: number;
  /** Dynamic: time steps, and how many of them are saved with stresses. */
  timeSteps?: number;
  frames?: number;
}

export interface SolveTimeEstimate {
  analysis: EstimateAnalysis;
  /** Unknowns: 3 per node, 1 per node for thermal. */
  dofs: number;
  threads: number;
  centralSeconds: number;
  lowSeconds: number;
  highSeconds: number;
  /** What the estimate cannot account for; the range is wider when there is any. */
  uncertainties: string[];
}

/** Longest over shortest bounding-box extent. HEURISTIC proxy for slenderness; null when unknown. */
export function boundingBoxAspectRatio(dimensions: DisplayModel["dimensions"] | undefined): number | null {
  if (!dimensions) return null;
  const extents = [dimensions.x, dimensions.y, dimensions.z];
  if (!extents.every(isPositive)) return null;
  return Math.max(...extents) / Math.min(...extents);
}

export function isSlenderAspectRatio(aspectRatio: number | null): boolean {
  return aspectRatio !== null && aspectRatio >= SLENDER_ASPECT_RATIO_THRESHOLD;
}

export function estimateSolveTime(input: SolveTimeInput): SolveTimeEstimate | null {
  const { analysis, nodes, threads } = input;
  if (!Number.isFinite(nodes) || nodes <= 0) return null;
  const thermal = analysis === "thermal";
  const dofs = Math.round(nodes * (thermal ? 1 : 3));
  const { solves, results } = workOf(input);
  const centralSeconds = START_SECONDS
    + PREPARE_SECONDS_PER_DOF * dofs
    + (usesMultigrid(input) ? multigridSeconds(dofs, solves, threads) : factorSeconds(input, solves))
    + results * RECOVER_SECONDS_PER_DOF * dofs;
  const uncertainties = uncertaintiesOf(input);
  return {
    analysis,
    dofs,
    threads,
    centralSeconds,
    lowSeconds: centralSeconds * (uncertainties.length ? UNCERTAIN_LOW_FACTOR : LOW_FACTOR),
    highSeconds: centralSeconds * (uncertainties.length ? UNCERTAIN_HIGH_FACTOR : HIGH_FACTOR),
    uncertainties
  };
}

/** Only these studies can; the others need the factorization itself. */
function usesMultigrid(input: SolveTimeInput): boolean {
  switch (input.analysis) {
    case "static":
      return prefersMultigrid(3 * input.nodes, workOf(input).solves);
    case "thermal":
      return prefersMultigrid(input.nodes, 1);
    default:
      return false;
  }
}

function multigridSeconds(dofs: number, solves: number, threads: number): number {
  return (MULTIGRID_SETUP_SECONDS_PER_DOF + solves * MULTIGRID_SOLVE_SECONDS_PER_DOF) * dofs / threads;
}

function factorSeconds({ analysis, nodes, part, threads }: SolveTimeInput, solves: number): number {
  const { factorBytes, factorFlops } = estimateFactorCost(3 * nodes, part ?? CUBE);
  // With one unknown per node instead of three, every block of the factor is a third as wide and as high.
  const [bytes, flops] = analysis === "thermal" ? [factorBytes / 9, factorFlops / 27] : [factorBytes, factorFlops];
  return flops / (FACTOR_OPERATIONS_PER_THREAD_SECOND * threads) + solves * 2 * bytes / FACTOR_BYTES_READ_PER_SECOND;
}

/** Solves with the finished factor, and results whose stresses are recovered. */
function workOf({ analysis, loadCaseCount = 1, modeCount = 6, timeSteps = 1, frames = 1 }: SolveTimeInput): { solves: number; results: number } {
  switch (analysis) {
    case "modal":
      // The eigenvalue solver needed 32 to 35 vectors for 3 modes, 165 to 247 for 20.
      return { solves: 10 + 10 * modeCount, results: 1 };
    case "dynamic":
      return { solves: timeSteps, results: frames };
    default:
      return { solves: loadCaseCount, results: loadCaseCount };
  }
}

function uncertaintiesOf(input: SolveTimeInput): string[] {
  const { analysis, nodes, part, modeCount } = input;
  const uncertainties: string[] = [];
  if (analysis === "thermal") uncertainties.push("Heat runs have not been timed. The estimate comes from stress runs.");
  if (analysis === "modal" && modeCount === undefined) uncertainties.push("The number of shapes depends on the frequency range.");
  if (usesMultigrid(input)) return uncertainties;
  if (!part) uncertainties.push("The size of the part is unknown, so its shape is not accounted for.");
  if (analysis !== "thermal" && 3 * nodes > structuralDofBudget(part ?? CUBE, "factorization")) {
    uncertainties.push("The run may need more memory than the browser has. The run is then refused, or another solver takes over.");
  }
  return uncertainties;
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

function workOfStudy(study: Study): Pick<SolveTimeInput, "loadCaseCount" | "modeCount" | "timeSteps" | "frames"> {
  switch (study.type) {
    case "static_stress":
      return { loadCaseCount: enabledLoadCaseCount(study) };
    case "modal_analysis":
    case "linear_buckling":
      return { modeCount: study.solverSettings.modeCount };
    case "dynamic_structural":
      return transientWork(study.solverSettings, enabledLoadCaseCount(study));
    default:
      return {};
  }
}

function transientWork({ startTime, endTime, timeStep, outputInterval }: DynamicSolverSettings, loadCases: number) {
  const duration = endTime - startTime;
  const count = (interval: number) => loadCases * Math.ceil(duration / interval - 1e-9);
  return { timeSteps: count(timeStep), frames: count(outputIntervalFor(timeStep, outputInterval)) };
}

function enabledLoadCaseCount(study: Extract<Study, { type: "static_stress" | "dynamic_structural" }>): number {
  return loadColumns(study).filter(({ enabled }) => enabled).length || 1;
}

/** The shape recorded when the part was meshed; otherwise its bounding box, which overstates the cost of a hollow part. */
function partShapeForStudy(study: Study, dimensions: DisplayModel["dimensions"] | undefined): PartShape | null {
  const recorded = study.meshSettings.summary?.density?.part as Partial<PartShape> | undefined;
  if (recorded && [recorded.volume, recorded.surfaceArea, recorded.diagonal].every(isPositive)) return recorded as PartShape;
  if (!dimensions || ![dimensions.x, dimensions.y, dimensions.z].every(isPositive)) return null;
  const { x, y, z } = dimensions;
  return { volume: x * y * z, surfaceArea: 2 * (x * y + y * z + x * z), diagonal: Math.hypot(x, y, z) };
}

function isPositive(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * The estimate for a study as it stands. Null until a real mesh exists: preset
 * node counts are planning placeholders, and a time estimate built on them
 * would add false precision to a guess. Null for a nonlinear study too: how
 * many solves its steps take depends on what yields and opens.
 */
export function solveTimeEstimateForStudy(study: Study, displayModel: Pick<DisplayModel, "dimensions"> | null | undefined): SolveTimeEstimate | null {
  if (!studyHasGeneratedMesh(study) || isNonlinearStudy(study)) return null;
  const nodes = study.meshSettings.summary?.nodes;
  const analysis = estimateAnalysisForStudy(study);
  if (typeof nodes !== "number" || !analysis) return null;
  return estimateSolveTime({
    analysis,
    nodes,
    part: partShapeForStudy(study, displayModel?.dimensions),
    threads: solveThreadCount(),
    ...workOfStudy(study)
  });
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
