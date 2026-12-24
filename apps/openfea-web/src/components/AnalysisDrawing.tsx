import type { SupportedStudyType } from "@openfea/schema";

/** The part in lines, what acts on it in the colour of a load. */
const DRAWINGS: Record<SupportedStudyType, { part: string; load?: string; dashed?: string }> = {
  static_stress: { part: "M6 4v20M2 6l4 4M2 12l4 4M2 18l4 4M6 11h38v5H6z", load: "M42 1v7M39 5l3 3.5L45 5" },
  linear_buckling: { part: "M26 25c-9-7-9-13 0-21M20 25h12", load: "M26 0v3", dashed: "M26 25V4" },
  modal_analysis: { part: "M4 14c6-14 10-14 15 0s9 14 14 0 9-14 15 0", dashed: "M4 14h44" },
  harmonic_response: { part: "M5 3v21h42M6 22c10-1 14-2 17-17 3 15 8 15 24 16" },
  dynamic_structural: { part: "M5 3v21h42M6 20h9V8h8c3 20 5 4 8 11s5-1 15 0" },
  steady_state_thermal: { part: "M18 24h28v-7H18zM25 17v7M32 17v7M39 17v7", load: "M6 25c-4-3 3-5 0-9s3-5 0-9M12 25c-4-3 3-5 0-9s3-5 0-9" }
};

export function AnalysisDrawing({ type }: { type: SupportedStudyType }) {
  const { part, load, dashed } = DRAWINGS[type];
  return (
    <svg className="analysis-drawing" viewBox="0 0 52 28" width={52} height={28} aria-hidden="true">
      <path d={part} />
      {load ? <path className="load" d={load} /> : null}
      {dashed ? <path strokeDasharray="2 3" d={dashed} /> : null}
    </svg>
  );
}
