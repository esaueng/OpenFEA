export type ValidationMetric = {
  id: string;
  label: string;
  value: number;
  units: string;
  reference?: number;
  tolerancePercent?: number;
};

export type ValidationBenchmarkResult = {
  benchmarkId: ValidationBenchmarkId;
  passed: boolean;
  measuredAt: string;
  durationMs: number;
  metrics: ValidationMetric[];
  details: string[];
};

export type ValidationBenchmarkDefinition = {
  id: ValidationBenchmarkId;
  title: string;
  category: "accuracy" | "performance";
  summary: string;
  oracle: string;
  releaseBaseline: ValidationBenchmarkResult;
};

export type ValidationBenchmarkId = "cantilever-static" | "plate-with-hole" | "scale-100k";

const ACCURACY_MEASURED_AT = "2026-12-22T00:00:00.000Z";
/** The cases that our own mesher meshes. */
const MESHED_MEASURED_AT = "2027-01-01T00:00:00.000Z";

export const VALIDATION_BENCHMARKS: readonly ValidationBenchmarkDefinition[] = [
  {
    id: "cantilever-static",
    title: "Cantilever beam",
    category: "accuracy",
    summary: "Structured Tet10 block compared with Timoshenko tip deflection and with bending stress at mid-span, away from the clamped root where the stress has no finite value.",
    oracle: "Tip deflection FL³/(3EI) + FL/(κGA); bending stress F(L − x)c/I at x = L/2.",
    releaseBaseline: {
      benchmarkId: "cantilever-static",
      passed: true,
      measuredAt: ACCURACY_MEASURED_AT,
      durationMs: 1839,
      metrics: [
        { id: "tip-displacement", label: "Tip displacement", value: 0.17715, units: "mm", reference: 0.1782, tolerancePercent: 1 },
        { id: "bending-stress", label: "Bending stress at mid-span", value: 19.51, units: "MPa", reference: 19.53, tolerancePercent: 2 },
        { id: "reaction", label: "Reaction", value: 500, units: "N", reference: 500, tolerancePercent: 0.1 }
      ],
      details: [
        "Steel, 180 × 24 × 24 mm, 500 N transverse tip load, medium preset",
        "Stress is averaged across the top face at mid-span.",
        "Peak stress at the clamped root is 45.2 MPa. It rises with every refinement, so it has no reference and is not judged."
      ]
    }
  },
  {
    id: "plate-with-hole",
    title: "Plate with a central hole",
    category: "accuracy",
    summary: "In-browser meshing, Tet10 solve and stress recovery compared with the handbook stress concentration of a finite-width plate in tension.",
    oracle: "Heywood fit for the net section: Kt = 2 + (1 − d/W)³ = 2.422 for d/W = 0.25.",
    releaseBaseline: {
      benchmarkId: "plate-with-hole",
      passed: true,
      measuredAt: MESHED_MEASURED_AT,
      durationMs: 8928,
      metrics: [
        { id: "kt", label: "Net-section Kt", value: 2.446, units: "", reference: 2.422, tolerancePercent: 3 },
        { id: "reaction", label: "Reaction", value: 1000, units: "N", reference: 1000, tolerancePercent: 0.1 },
        { id: "quality", label: "Minimum SICN", value: 0.466, units: "" }
      ],
      details: [
        "4,604 nodes",
        "2,262 Tet10 elements, refined at the hole edge",
        "Kt is the hoop stress at the hole edge averaged through the thickness, which is what the plane-stress reference describes."
      ]
    }
  },
  {
    id: "scale-100k",
    title: "100k-DOF browser solve",
    category: "performance",
    summary: "A drilled STEP part meshed and solved as a 100k-class CPU scale checkpoint.",
    oracle: "Reaction equals the 500 N applied load on a mesh of at least 90,000 DOF.",
    releaseBaseline: {
      benchmarkId: "scale-100k",
      passed: true,
      measuredAt: MESHED_MEASURED_AT,
      durationMs: 12545,
      metrics: [
        { id: "dofs", label: "Degrees of freedom", value: 100503, units: "DOF" },
        { id: "reaction", label: "Reaction", value: 500, units: "N", reference: 500, tolerancePercent: 0.1 },
        { id: "solve-time", label: "Solve time", value: 12.545, units: "s" }
      ],
      details: ["33,501 Tet10 nodes", "22,504 elements", "Below the 1,000,000 DOF limit"]
    }
  }
] as const;

export function validationBenchmark(id: ValidationBenchmarkId): ValidationBenchmarkDefinition {
  const benchmark = VALIDATION_BENCHMARKS.find((candidate) => candidate.id === id);
  if (!benchmark) throw new Error(`Unknown validation benchmark ${id}.`);
  return benchmark;
}

export function metricPercentError(metric: ValidationMetric): number | null {
  if (metric.reference === undefined || Math.abs(metric.reference) <= Number.EPSILON) return null;
  return (Math.abs(metric.value - metric.reference) / Math.abs(metric.reference)) * 100;
}

/**
 * The acceptance rule a metric is judged by, shown beside its error so "Passed"
 * says how close. Null when the metric has no reference tolerance (measured only).
 */
export function metricAcceptanceLabel(metric: ValidationMetric): { text: string; within: boolean } | null {
  const errorPercent = metricPercentError(metric);
  if (errorPercent === null || metric.tolerancePercent === undefined) return null;
  const within = errorPercent <= metric.tolerancePercent;
  return { text: `Tolerance ±${metric.tolerancePercent}% · ${within ? "within" : "outside"}`, within };
}
