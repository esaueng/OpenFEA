import { LOAD_DIAGNOSTIC_IDS } from "@openfea/core-adapter";
import { SIGNIFICANT_RELATIVE_RESIDUAL, classifyResultProvenance, isBucklingResultSummary, isModalResultSummary, isModeShapeResultSummary, isStructuralResultSummary, isThermalResultSummary } from "@openfea/schema";
import type { DisplayModel, FailureAssessment, FrequencyResponseSummary, MeshConvergenceRecord, ModalMassParticipation, NonlinearSummary, Project, ResultSummary, RunVariantRef, SolveRecord, StructuralResultSummary, Study } from "@openfea/schema";
import { drivenByImposedMotion } from "@openfea/study-core";
import { CHECK_FROM_FILE_NOTE, convergenceRecordForCase, solvedLoadCaseId, type ConvergenceSetup } from "./meshConvergence";
import { CONVERGED_WITHIN, analyzeConvergence, convergenceHeadline, formatPercent, inconclusiveAdvice, type ConvergenceAnalysis } from "./meshConvergenceAnalysis";
import { MODAL_DIRECTIONS, cumulativeParticipation } from "./modalMassParticipation";
import { resultTierChip } from "./resultProvenance";
import { formatResultMetric, formatResultNumber, lengthForUnits, stressForUnits, type UnitSystem } from "./unitDisplay";

export type QualityStatus = "pass" | "check" | "concern";

export type QualityRemedy = "finer_mesh" | "convergence_check";

export interface QualityLine {
  id: "source" | "record" | "mesh" | "shape" | "equilibrium" | "residual" | "displacement_size" | "stress_jump" | "energy_error" | "convergence" | "peak_location" | "time_step" | "modes" | "effective_mass" | "load_applied" | "load_carried" | "contact" | "contact_settled" | "peak_in_sweep";
  label: string;
  value: string;
  status: QualityStatus;
  /** What the value means and, when it is not a pass, what to do about it. */
  detail: string;
  /** What the result card can do about an open line in one step. */
  remedy?: QualityRemedy;
}

export interface ResultQuality {
  status: QualityStatus;
  headline: string;
  lines: QualityLine[];
}

export interface ResultQualityInput {
  summary: ResultSummary;
  project: ConvergenceSetup["project"] & Pick<Project, "convergenceRecords">;
  study: Study;
  displayModel: Pick<DisplayModel, "coreCloudGeometry" | "dimensions"> | null | undefined;
  variant?: Pick<RunVariantRef, "kind" | "caseId">;
  unitSystem: UnitSystem;
}

export const QUALITY_STATUS_LABEL: Record<QualityStatus, string> = { pass: "Pass", check: "Check", concern: "Concern" };

/** Upper limits for pass and check; anything above the second is a concern. */
const LIMITS = {
  flaggedElementShare: [0, 0.05],
  equilibriumError: [1e-3, 1e-2],
  residual: [SIGNIFICANT_RELATIVE_RESIDUAL, 100 * SIGNIFICANT_RELATIVE_RESIDUAL],
  /** Unaveraged element stress over the average at the same node: 10% is a common acceptance level. */
  stressJump: [0.1, 0.25],
  energyNormError: [0.05, 0.1],
  /** Largest displacement over the longest side: past 10% the solve's small-displacement theory is commonly given up. */
  displacementSize: [0.05, 0.1]
} as const;

/** Steps per period of the first mode: 20 keeps the Newmark period error under 1%; under 5 the vibration is lost. */
export const STEPS_PER_PERIOD = { pass: 20, check: 5 } as const;

/** Usual acceptance level for a mode set (seismic and vibration codes). */
export const REQUIRED_EFFECTIVE_MASS = 0.9;

/** Judges how far a result can be trusted, line by line, from what its own solve recorded. */
export function assessResultQuality(input: ResultQualityInput): ResultQuality {
  const { summary } = input;
  const tier = classifyResultProvenance(summary.provenance);
  const sourceLine = (status: QualityStatus): QualityLine => {
    const chip = resultTierChip(summary.provenance);
    return { id: "source", label: "Result source", value: chip.label, status, detail: chip.description };
  };
  // Mesh and solver checks say nothing about a result that is not a solve of this part.
  if (tier !== "production_fea" && tier !== "imported_file") return finish([sourceLine("concern")]);
  const record = summary.solveRecord;
  return finish([
    ...(tier === "imported_file" ? [sourceLine("check")] : []),
    ...(record ? recordLines(record, summary, input.study, input.unitSystem) : [missingRecordLine()]),
    ...(isModeShapeResultSummary(summary) ? [modesLine(summary.requestedModeCount, summary.convergedModeCount)] : []),
    ...(isModalResultSummary(summary) && summary.massParticipation?.modes.length ? [effectiveMassLine(summary.massParticipation)] : []),
    ...displacementSizeLines(input),
    ...loadNoteLines(summary),
    ...(isStructuralResultSummary(summary) && summary.nonlinear ? nonlinearLines(summary.nonlinear) : []),
    ...(isStructuralResultSummary(summary) && summary.frequencyResponse ? [sweepLine(summary.frequencyResponse)] : []),
    convergenceLine(input)
  ]);
}

function finish(lines: QualityLine[]): ResultQuality {
  const concerns = lines.filter((line) => line.status === "concern").length;
  const checks = lines.filter((line) => line.status === "check").length;
  const status: QualityStatus = concerns ? "concern" : checks ? "check" : "pass";
  const count = (total: number, noun: string) => `${total} ${noun}${total === 1 ? "" : "s"}`;
  const headline = status === "pass"
    ? "All checks passed"
    : [concerns ? count(concerns, "concern") : "", checks ? `${count(checks, "item")} to check` : ""].filter(Boolean).join(", ");
  return { status, headline, lines };
}

function missingRecordLine(): QualityLine {
  return { id: "record", label: "Solve record", value: "Not saved", status: "check", detail: "This result was saved by an earlier version, without its mesh and solver checks. Run it again to get them." };
}

function recordLines(record: SolveRecord, summary: ResultSummary, study: Study, unitSystem: UnitSystem): QualityLine[] {
  const affected = meshAffects(summary);
  const lines: QualityLine[] = [meshLine(record.mesh, affected)];
  if (record.mesh.flaggedElements !== undefined) lines.push(shapeLine(record.mesh.flaggedElements, record.mesh.elements, affected));
  if (record.equations.equilibriumError !== undefined) lines.push(equilibriumLine(record.equations.equilibriumError, isThermalResultSummary(summary)));
  if (record.equations.residual !== undefined) lines.push(residualLine(record.equations.residual, record.equations.residualKind, isModeShapeResultSummary(summary)));
  if (isStructuralResultSummary(summary)) {
    if (summary.transient) {
      const profile = summary.provenance?.loadProfile ?? (study.type === "dynamic_structural" ? study.solverSettings.loadProfile : undefined);
      const timeStep = timeStepLine(summary.transient, record.fundamentalFrequencyHz, profile);
      if (timeStep) lines.push(timeStep);
    }
    if (record.stress) lines.push(...stressLines(record.stress, unitSystem));
  }
  return lines;
}

/** What the mesh limits in each analysis, for the lines every analysis shares. */
interface MeshAffects {
  linearElements: string;
  quadraticElements: string;
  quantity: string;
}

function meshAffects(summary: ResultSummary): MeshAffects {
  if (isModalResultSummary(summary)) return {
    linearElements: "Linear elements are too stiff in bending, so frequencies read high on a coarse mesh.",
    quadraticElements: "Quadratic elements follow bending mode shapes well.",
    quantity: "stiffness"
  };
  if (isBucklingResultSummary(summary)) return {
    linearElements: "Linear elements are too stiff in bending, so buckling factors read high on a coarse mesh, which is unsafe.",
    quadraticElements: "Quadratic elements follow the bending of a buckling part well.",
    quantity: "stiffness"
  };
  if (isThermalResultSummary(summary)) return {
    linearElements: "Linear elements hold one heat flux value each, so peak heat flux reads low on a coarse mesh.",
    quadraticElements: "Quadratic elements follow temperature and heat flux gradients well.",
    quantity: "heat flux"
  };
  return {
    linearElements: "Linear elements are too stiff in bending: displacement and stress read low on a coarse mesh.",
    quadraticElements: "Quadratic elements follow bending and stress gradients well.",
    quantity: "stress"
  };
}

function meshLine(mesh: SolveRecord["mesh"], affected: MeshAffects): QualityLine {
  const value = `${mesh.elements.toLocaleString()} ${elementTypeLabel(mesh.elementType)}`;
  switch (mesh.elementType) {
    case "Tet10":
      return { id: "mesh", label: "Elements", value, status: "pass", detail: affected.quadraticElements };
    case "Tet4":
      return { id: "mesh", label: "Elements", value, status: "check", detail: `${affected.linearElements} Refine the mesh and compare.`, remedy: "finer_mesh" };
    case "mixed":
      return { id: "mesh", label: "Elements", value, status: "check", detail: "Linear and quadratic elements are mixed. Read results away from where they meet." };
  }
}

export function elementTypeLabel(type: SolveRecord["mesh"]["elementType"]): string {
  switch (type) {
    case "Tet4": return "linear tetrahedra (Tet4)";
    case "Tet10": return "quadratic tetrahedra (Tet10)";
    case "mixed": return "linear and quadratic tetrahedra";
  }
}

function shapeLine(flagged: number, elements: number, affected: MeshAffects): QualityLine {
  const share = flagged / elements;
  const status = grade(share, LIMITS.flaggedElementShare);
  return {
    id: "shape",
    label: "Poorly shaped elements",
    value: flagged === 0 ? "None" : `${flagged.toLocaleString()} (${formatPercent(share)})`,
    status,
    detail: status === "pass"
      ? "Every element is inside the shape limits."
      : `Long or flat elements read ${affected.quantity} badly. Under Mesh, use Show worst elements, and refine if any sit where the result matters.`
  };
}

function equilibriumLine(error: number, thermal: boolean): QualityLine {
  const status = grade(error, LIMITS.equilibriumError);
  return {
    id: "equilibrium",
    label: thermal ? "Heat balance error" : "Force balance error",
    value: formatPercent(error),
    status,
    detail: status === "pass"
      ? thermal ? "Heat in equals heat out." : "Reactions balance the applied loads."
      : thermal
        ? "Heat in and out differ. Check the thermal boundary conditions and run again."
        : "Reactions do not balance the applied loads. Check that the part is fully supported and run again."
  };
}

function residualLine(residual: number, kind: SolveRecord["equations"]["residualKind"], modal: boolean): QualityLine {
  const status = grade(residual, LIMITS.residual);
  return {
    id: "residual",
    label: modal ? "Largest mode residual" : kind === "backward_error" ? "Solver backward error" : "Solver residual",
    value: residual === 0 ? "0" : residual.toExponential(1),
    status,
    detail: status === "pass"
      ? "The equations are solved far more exactly than the mesh can represent the part."
      : "The equations are not fully solved, so every value carries extra error. Look for thin or barely supported regions, improve the mesh and run again."
  };
}

/** A load spread over this many periods of the first mode overshoots its static response by at most 1/(10π), about 3%. */
export const SLOW_LOAD_PERIODS = 10;

function timeStepLine(transient: NonNullable<StructuralResultSummary["transient"]>, frequencyHz: number | undefined, loadProfile: string | undefined): QualityLine | null {
  if (frequencyHz === undefined) return null;
  const period = 1 / frequencyHz;
  const steps = period / transient.timeStep;
  const line = {
    id: "time_step" as const,
    label: "Time steps per first-mode period",
    value: steps >= 10 ? steps.toFixed(0) : Number(steps.toPrecision(2)).toString()
  };
  const frequency = formatResultMetric(frequencyHz, "Hz");
  if (steps >= STEPS_PER_PERIOD.pass) {
    return { ...line, status: "pass", detail: `The step follows the first mode (${frequency}). The moments of largest deformation are saved even when they fall between two output times.` };
  }
  const needed = formatDurationSeconds(period / STEPS_PER_PERIOD.pass);
  const periodsUnderLoad = (transient.endTime - transient.startTime) / period;
  // Every profile but the step spreads its load over the whole run.
  if (loadProfile !== undefined && loadProfile !== "step" && periodsUnderLoad >= SLOW_LOAD_PERIODS) {
    return {
      ...line,
      status: "check",
      detail: `The step is too long to follow the first mode (${frequency}). The load is spread over ${Math.round(periodsUnderLoad).toLocaleString()} of its periods, so the part follows it almost as it would a static load and little vibration is missed. For a sudden load or impact use ${needed} or less.`
    };
  }
  return {
    ...line,
    status: steps >= STEPS_PER_PERIOD.check ? "check" : "concern",
    detail: `The first mode is ${frequency}. Steps longer than ${needed} (a twentieth of its period) do not follow the vibration, so peak stress and displacement can be wrong. Use a step of ${needed} or less.`
  };
}

function formatDurationSeconds(seconds: number): string {
  return seconds < 0.01 ? `${formatResultNumber(seconds * 1000)} ms` : `${formatResultNumber(seconds)} s`;
}

function stressLines(stress: NonNullable<SolveRecord["stress"]>, unitSystem: UnitSystem): QualityLine[] {
  const lines: QualityLine[] = [];
  const settles = stress.peakSite === undefined || stress.peakSite === "elsewhere";
  let locationStatus: QualityStatus = "check";
  if (stress.nodalAverageAtPeak !== undefined && stress.elementPeak > 0) {
    const jump = Math.abs(stress.elementPeak - stress.nodalAverageAtPeak) / stress.elementPeak;
    const measured = grade(jump, LIMITS.stressJump);
    // Where stress has no finite value, the place is what is wrong, not the mesh.
    const status = settles || measured === "pass" ? measured : "check";
    if (measured === "concern") locationStatus = "concern";
    lines.push({
      id: "stress_jump",
      label: "Stress jump at the peak",
      value: formatPercent(jump),
      status,
      detail: status === "pass"
        ? "Neighbouring elements agree on the peak stress."
        : settles
          ? "Neighbouring elements disagree on the peak stress, so the mesh is too coarse there to pin it down. Refine around the peak."
          : "Neighbouring elements disagree on the peak stress. A finer mesh does not settle that here, because the peak sits where stress grows without limit: see Peak stress location.",
      ...(status !== "pass" && settles ? { remedy: "finer_mesh" } : {})
    });
  }
  if (stress.energyNormError !== undefined) {
    const status = grade(stress.energyNormError, LIMITS.energyNormError);
    lines.push({
      id: "energy_error",
      label: "Estimated mesh error (energy norm)",
      value: formatPercent(stress.energyNormError),
      status,
      detail: status === "pass" ? "The mesh captures the overall stress field." : "The mesh misses part of the stress field. Use a finer mesh.",
      ...(status === "pass" ? {} : { remedy: "finer_mesh" })
    });
  }
  if (stress.peakSite) lines.push(peakLocationLine(stress.peakSite, locationStatus, stress.distanceToSupportMm, unitSystem));
  return lines;
}

function peakLocationLine(site: NonNullable<NonNullable<SolveRecord["stress"]>["peakSite"]>, status: QualityStatus, distanceMm: number | undefined, unitSystem: UnitSystem): QualityLine {
  const distance = distanceMm === undefined ? null : lengthForUnits(distanceMm, "mm", unitSystem);
  const label = "Peak stress location";
  switch (site) {
    case "support_edge":
      return { id: "peak_location", label, value: "Edge of a support", status, detail: "A rigid support makes the stress at its edge grow without limit as the mesh is refined. Judge the part by the stress a few elements away, or model the real support stiffness." };
    case "inside_corner":
      return { id: "peak_location", label, value: "Sharp inside corner", status, detail: "Stress at a perfectly sharp inside corner grows without limit as the mesh is refined. Model the real fillet radius, or judge the part by the stress a few elements away." };
    case "elsewhere":
      return { id: "peak_location", label, value: distance ? `${formatResultMetric(distance.value, distance.units)} from the nearest support` : "Away from sharp corners", status: "pass", detail: "Not at a support edge or a sharp inside corner, so it can settle as the mesh is refined." };
  }
}

/** Every solve writes balance on the undeformed shape, which only holds while the part keeps close to it. */
function displacementSizeLines({ summary, displayModel, study }: ResultQualityInput): QualityLine[] {
  const dimensions = displayModel?.dimensions;
  if (!isStructuralResultSummary(summary) || !dimensions) return [];
  const longestMm = Math.max(dimensions.x, dimensions.y, dimensions.z) * (dimensions.units === "m" ? 1000 : 1);
  const { value, units } = lengthForUnits(summary.maxDisplacement, summary.maxDisplacementUnits, "SI");
  const share = (units === "m" ? value * 1000 : value) / longestMm;
  if (!Number.isFinite(share)) return [];
  const status = grade(share, LIMITS.displacementSize);
  const travels = drivenByImposedMotion(study) || (study.type === "dynamic_structural" && study.solverSettings.allowFreeMotion === true);
  return [{
    id: "displacement_size",
    label: "Displacement against part size",
    value: `${share > 0 && share < 0.001 ? "Under 0.1%" : formatPercent(share)} of the longest side`,
    status,
    detail: {
      pass: "Small enough for equations written for the undeformed shape. A thin sheet held along its edges is the exception: it stiffens once it moves by about half its thickness.",
      check: "The part moves far enough to change how it carries its load, which this solve leaves out. Take stress and displacement as approximate.",
      concern: "The part moves too far for equations written for the undeformed shape, so the result does not show where it ends up. Check the size and unit of the loads, the material and the supports."
    }[status] + (travels && status !== "pass" ? " Movement of the part as a whole counts here too, but does no harm to the result unless the part turns." : "")
  }];
}

/** What the solver assumed about a load, such as half of a symmetric part under a bearing load. */
function loadNoteLines({ diagnostics = [] }: ResultSummary): QualityLine[] {
  const notes = [...new Set(diagnostics.filter(({ id }) => LOAD_DIAGNOSTIC_IDS.has(id)).map(({ message }) => message))];
  return notes.length
    ? [{ id: "load_applied", label: "How the loads were applied", value: notes.length === 1 ? "1 note" : `${notes.length} notes`, status: "check", detail: notes.join(" ") }]
    : [];
}

function modesLine(requested: number, converged: number): QualityLine {
  return {
    id: "modes",
    label: "Modes found",
    value: `${converged} of ${requested}`,
    status: converged >= requested ? "pass" : "concern",
    detail: converged >= requested ? "Every requested mode converged." : "Some requested modes did not converge and are missing. Request fewer modes or improve the mesh."
  };
}

function nonlinearLines({ loadFraction, contacts, warning }: NonlinearSummary): QualityLine[] {
  const lines: QualityLine[] = [{
    id: "load_carried",
    label: "Load carried",
    value: formatPercent(loadFraction),
    status: loadFraction >= 1 ? "pass" : "concern",
    detail: loadFraction >= 1
      ? "The part reached balance under the full load."
      : "The part could not be brought into balance under more load than this. Results are at the share of the load that it carried, not at the full load."
  }];
  if (contacts?.length) {
    const open = contacts.filter((contact) => contact.areaInContact === 0).length;
    lines.push({
      id: "contact",
      label: "Surfaces in contact",
      value: `${contacts.length - open} of ${contacts.length} pairs`,
      status: open ? "check" : "pass",
      detail: open
        ? "A pair that never touches carries no load. Check that the faces are the ones that should meet, and the gap between them."
        : "Every contact pair carries load."
    });
  }
  // A part that gave way says so above. Under the full load, only contact leaves a warning.
  if (warning && loadFraction >= 1) lines.push({ id: "contact_settled", label: "Contact forces", value: "Approximate", status: "check", detail: warning });
  return lines;
}

/** Share of the swept range within which a peak counts as sitting on its edge. */
const SWEEP_EDGE_SHARE = 0.01;

/** A peak at the edge of the sweep means the true one may lie outside it. */
function sweepLine({ peakFrequencyHz, minimumHz, maximumHz, modeFrequenciesHz }: FrequencyResponseSummary): QualityLine {
  const margin = SWEEP_EDGE_SHARE * (maximumHz - minimumHz);
  const value = formatResultMetric(peakFrequencyHz, "Hz");
  const base = { id: "peak_in_sweep" as const, label: "Largest response at", value };
  if (peakFrequencyHz >= maximumHz - margin) return { ...base, status: "check", detail: "The response is still growing at the end of the sweep. Raise the highest frequency to see where it peaks." };
  if (minimumHz > 0 && peakFrequencyHz <= minimumHz + margin) return { ...base, status: "check", detail: "The response is largest where the sweep starts. Lower the lowest frequency to see where it peaks." };
  return { ...base, status: "pass", detail: modeFrequenciesHz.length ? "The peak lies inside the sweep, and the sweep has points at every natural frequency in it." : "The peak lies inside the sweep." };
}

/**
 * Share of the mass free to move that the modes account for. Mass lumped on
 * supported nodes never moves, so against the total mass a coarse mesh could not
 * reach the acceptance level with any number of modes.
 */
function capturedMassShare(participation: ModalMassParticipation): number[] {
  return cumulativeParticipation(participation).map((ratio, index) => {
    const free = participation.unconstrainedMass[index]!;
    return free > 0 ? ratio * participation.totalMass / free : 1;
  });
}

export function lowEffectiveMassDirections(participation: ModalMassParticipation): string[] {
  const captured = capturedMassShare(participation);
  return MODAL_DIRECTIONS.filter((_, index) => captured[index]! < REQUIRED_EFFECTIVE_MASS);
}

function effectiveMassLine(participation: ModalMassParticipation): QualityLine {
  const captured = capturedMassShare(participation);
  const low = lowEffectiveMassDirections(participation);
  return {
    id: "effective_mass",
    label: "Cumulative effective mass",
    value: MODAL_DIRECTIONS.map((direction, index) => `${direction} ${Math.floor(captured[index]! * 100 + 1e-6)}%`).join(", "),
    status: low.length ? "check" : "pass",
    detail: low.length
      ? `Below 90% of the mass free to move in ${joinWords(low)}. A response to base motion or loads in ${low.length === 1 ? "that direction" : "those directions"} needs more modes.`
      : "At least 90% of the mass free to move in every direction, enough to represent the response to base motion."
  };
}

const CONVERGENCE_LINE = { id: "convergence", label: "Mesh convergence" } as const;

function convergenceLine({ summary, project, study, displayModel, variant }: ResultQualityInput): QualityLine {
  const base = CONVERGENCE_LINE;
  if (study.type !== "static_stress" || !isStructuralResultSummary(summary)) {
    return { ...base, value: "Not checked", status: "check", detail: convergenceUnchecked(summary), remedy: "finer_mesh" };
  }
  if (variant?.kind === "combination") {
    return { ...base, value: "Not checked for this combination", status: "check", detail: "A mesh convergence check covers one load case and says nothing about a combination. Check the load cases it adds up under Mesh.", remedy: "convergence_check" };
  }
  if (variant?.kind === "envelope") {
    return { ...base, value: "Not checked for the envelope", status: "check", detail: "A mesh convergence check covers one load case and says nothing about the envelope. Check the load cases behind it under Mesh.", remedy: "convergence_check" };
  }
  const caseId = solvedLoadCaseId(study, variant);
  const found = caseId === undefined ? null : convergenceRecordForCase({ project, study, caseId, displayModel });
  if (!found) return { ...base, value: "Not checked", status: "check", detail: "One mesh cannot show its own error. Run Mesh convergence under Mesh.", remedy: "convergence_check" };
  if (!found.current) return { ...base, value: "Out of date", status: "check", detail: "The convergence check was made for another setup. Run it again under Mesh.", remedy: "convergence_check" };
  const line = ladderLine(found.record, summary);
  if (!found.record.importedFromFile) return line;
  // What a file vouches for is still to be confirmed; what it warns of stays a warning.
  return { ...line, status: line.status === "pass" ? "check" : line.status, detail: `${line.detail} ${CHECK_FROM_FILE_NOTE}`, remedy: line.remedy ?? "convergence_check" };
}

/** What a ladder that solved this setup says about the values of this run. */
function ladderLine(record: MeshConvergenceRecord, summary: StructuralResultSummary): QualityLine {
  const base = CONVERGENCE_LINE;
  const { displacement, peak_stress: stress } = analyzeConvergence(record);
  const value = convergenceHeadline(record);
  if (displacement.verdict === "inconclusive") {
    const advice = inconclusiveAdvice(record);
    return { ...base, value, status: "check", detail: advice?.message ?? "The convergence check could not judge the displacement. Its reason is under Mesh.", remedy: advice?.remedy ?? "convergence_check" };
  }
  if (displacement.verdict !== "converged") return { ...base, value, status: "concern", detail: "Displacement still changes with the mesh, so stress does too. Use a finer mesh.", remedy: "finer_mesh" };
  // The ladder judges its own fine mesh; this run's mesh may be coarser.
  const displacementGap = distanceFromConverged(displacement, lengthForUnits(summary.maxDisplacement, summary.maxDisplacementUnits, "SI").value);
  const displacementUse = displacementGap > CONVERGED_WITHIN.displacement
    ? `This run's displacement is ${formatPercent(displacementGap)} from the value finer meshes reach, so run with the fine preset before using it.`
    : "Displacement can be used.";
  switch (stress.verdict) {
    case "singular_suspected": return { ...base, value, status: "concern", detail: `Peak stress keeps rising with every refinement, so its value, and any safety factor from it, is set by the mesh. ${displacementUse}` };
    case "not_converged":
    case "inconclusive": return { ...base, value, status: "concern", detail: `${displacementUse} Peak stress still changes with the mesh. Refine around the peak.`, remedy: "finer_mesh" };
    case "converged": {
      const stressGap = distanceFromConverged(stress, stressForUnits(summary.maxStress, summary.maxStressUnits, "SI").value);
      const gaps = [
        ...(displacementGap > CONVERGED_WITHIN.displacement ? [`displacement is ${formatPercent(displacementGap)}`] : []),
        ...(stressGap > CONVERGED_WITHIN.peak_stress ? [`peak stress is ${formatPercent(stressGap)}`] : [])
      ];
      return gaps.length
        ? { ...base, value, status: "check", detail: `The part converges on a finer mesh, but this run's ${joinWords(gaps)} from that value. Run with the fine preset.`, remedy: "finer_mesh" }
        : {
          ...base, value, status: "pass",
          detail: displacement.uneven || stress.uneven
            ? `The last refinement changed displacement by ${formatPercent(displacement.lastChange ?? 0)} and peak stress by ${formatPercent(stress.lastChange ?? 0)}, which passes the check. The trend is too uneven to say how much error is left.`
            : "Displacement and peak stress no longer depend on the mesh."
        };
    }
  }
}

/** How far a run's own value is from the mesh-independent one, relative to it. */
function distanceFromConverged({ extrapolated, values }: ConvergenceAnalysis, value: number): number {
  const target = extrapolated ?? values.at(-1)!;
  return Math.abs(value - target) / Math.abs(target);
}

function convergenceUnchecked(summary: ResultSummary): string {
  if (isModalResultSummary(summary)) return "Frequencies change with the mesh, usually falling as it is refined. Solve again with a finer mesh and compare before relying on them.";
  if (isBucklingResultSummary(summary)) return "Buckling factors change with the mesh, usually falling as it is refined. Solve again with a finer mesh and compare before relying on them.";
  if (isThermalResultSummary(summary)) return "Peak heat flux changes with the mesh. Solve again with a finer mesh and compare before relying on it.";
  return "Peak stress changes with the mesh. Solve again with a finer mesh and compare before relying on it.";
}

export interface ConditionalAssessment {
  /** `conditional`: the margin is there, but only if open checks hold. */
  status: FailureAssessment["status"] | "conditional";
  title: string;
  message: string;
}

/**
 * The safety-factor statement, qualified by the result it rests on. A margin is
 * never stated outright while a check that could remove it is open; a shortfall
 * stays a shortfall, because the open checks are not a reason to dismiss it.
 */
export function conditionalAssessment(assessment: FailureAssessment, quality: ResultQuality): ConditionalAssessment {
  if (assessment.status === "unknown" || quality.status === "pass") return assessment;
  const list = openCheckNames(quality);
  const source = quality.lines.find((line) => line.id === "source");
  if (source?.status === "concern") {
    return { ...assessment, status: assessment.status === "pass" ? "warning" : assessment.status, title: "Safety factor not reliable", message: `${assessment.message} ${source.detail}` };
  }
  if (assessment.status !== "pass") {
    return { ...assessment, message: `${assessment.message} The stress behind it is not settled yet: see ${list} below.` };
  }
  return quality.status === "concern"
    ? { status: "warning", title: "Safety factor not reliable yet", message: `${assessment.message} That stress cannot be relied on until this is resolved: ${list}.` }
    : { status: "conditional", title: `${assessment.title}, if the checks below hold`, message: `${assessment.message} Still to check: ${list}.` };
}

/** The checks behind the quality status, worst first: every concern, or else every open check. */
export function openCheckNames(quality: ResultQuality): string {
  return joinWords(quality.lines.filter((line) => line.status === quality.status).map((line) => lowerFirst(line.label)));
}

function grade(value: number, [pass, check]: readonly [number, number]): QualityStatus {
  return value <= pass ? "pass" : value <= check ? "check" : "concern";
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function joinWords(words: readonly string[]): string {
  return words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}
