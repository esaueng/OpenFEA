import type { CoreElementPeaks } from "@openfea/core";
import type { DisplayModel, ResultField, ResultSummary, ResultVolumeMesh, ResultVolumeState, RunVariantRef, RunVariantResult, Study } from "@openfea/schema";

/**
 * Solver-backend routing, extracted from index.ts (file move only, no
 * behavior change). With the client cloud path retired every run executes
 * locally; the explicit/auto distinction still drives UI labels and the
 * solve worker's explicit-local guard. The trio is intentionally kept as
 * three functions so a future backend touches one place.
 */

export type NormalizedBrowserSolverBackend = "opencae_core_local";

export { STANDARD_GRAVITY } from "@openfea/units";
export const DEFAULT_DYNAMIC_OUTPUT_INTERVAL_SECONDS = 0.005;

export type OpenFeaCoreEligibility =
  | { ok: true }
  | { ok: false; reason: string };

export type OpenFeaCoreSolveOutcome =
  /** `solverBackend` is the Core solver named in the result provenance. */
  | { ok: true; result: BackendLocalSolveResult; solverBackend: string }
  | { ok: false; reason: string; code?: string };

/** Structural mirror of LocalSolveResult (defined in solve.ts); kept in sync by the typecheck. */
export type BackendLocalSolveResult = {
  summary: ResultSummary;
  fields: ResultField[];
  variants?: RunVariantResult[];
  variantRefs?: RunVariantRef[];
  activeVariantId?: string;
  surfaceMesh?: unknown;
  volumeMesh?: ResultVolumeMesh;
  volumeStates?: ResultVolumeState[];
  diagnostics?: unknown[];
  elementPeaks?: Record<string, CoreElementPeaks>;
  artifacts?: Record<string, unknown>;
};

export const COMPLEX_CORE_MESH_REQUIRED_REASON =
  "This geometry needs a volume mesh before it can solve, and in-browser meshing is unavailable here " +
  "(opt-out build, unsupported browser, or no meshable geometry source). Generate a mesh under Mesh, " +
  "or rebuild with in-browser meshing enabled. Results are never estimated.";
export const OPENFEA_CORE_MESH_REQUIRED_REASON = "OpenFEA Core requires a procedural or uploaded geometry source to generate a volume mesh for this study.";

export function normalizeSolverBackend(value: { solverSettings?: { backend?: unknown } } | Study | undefined): NormalizedBrowserSolverBackend {
  void value;
  return "opencae_core_local";
}

export type ResolvedSolverBackend = {
  backend: NormalizedBrowserSolverBackend;
  /** "explicit" = the user chose this backend; "auto" = per-model routing chose it. */
  source: "explicit" | "auto";
};

/**
 * Explicit user backend choice, or null when the study carries no explicit
 * choice ("auto", unset, legacy, retired "opencae_core_cloud", or unknown
 * values all mean "never chose" — the schema aliases the retired cloud
 * choice to "auto" at parse time, and this treats any straggler the same).
 */
export function explicitSolverBackend(value: { solverSettings?: { backend?: unknown } } | Study | undefined): NormalizedBrowserSolverBackend | null {
  const backend = value?.solverSettings?.backend;
  return backend === "opencae_core_local" ? backend : null;
}

/**
 * Environment capabilities that affect run eligibility and routing. The web
 * app reports whether it can mesh the study's geometry on demand (in-browser
 * wasm meshing, production default since A-M4); the dev API server cannot.
 */
export type CoreSolveCapabilities = {
  /** True when the caller can generate a real volume mesh before solving (wasm mesh worker + meshable geometry source). */
  canMeshOnDemand?: boolean;
};

/**
 * Backend that auto routing picks for this study. With the client cloud path
 * retired (B4a) every run executes locally; ineligible studies fail the run
 * honestly with openFeaCoreEligibility's actionable reason instead of being
 * routed elsewhere or estimated.
 */
export function autoSolverBackend(study: Study, displayModel?: DisplayModel, capabilities?: CoreSolveCapabilities): NormalizedBrowserSolverBackend {
  void study;
  void displayModel;
  void capabilities;
  return "opencae_core_local";
}

/**
 * Concrete backend for a run plus whether the user chose it explicitly.
 * Local either way since B4a; the explicit/auto distinction still drives UI
 * labels and the solve worker's explicit-local guard.
 */
export function resolveSolverBackend(study: Study, displayModel?: DisplayModel, capabilities?: CoreSolveCapabilities): ResolvedSolverBackend {
  const explicit = explicitSolverBackend(study);
  if (explicit) return { backend: explicit, source: "explicit" };
  return { backend: autoSolverBackend(study, displayModel, capabilities), source: "auto" };
}
