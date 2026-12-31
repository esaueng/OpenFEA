import { LOAD_DIAGNOSTIC_IDS } from "@openfea/core-adapter";
import { SIGNIFICANT_RELATIVE_RESIDUAL, classifyResultProvenance, isBucklingResultSummary, isModalResultSummary, isModeShapeResultSummary, isStructuralResultSummary, isThermalResultSummary } from "@openfea/schema";
import type { DisplayModel, FrequencyResponseSummary, ModalMassParticipation, NonlinearSummary, ResultSummary, SolveRecord, StructuralResultSummary, Study } from "@openfea/schema";
import { drivenByImposedMotion } from "@openfea/study-core";
import { formatPercent } from "./meshConvergenceAnalysis";
import { MODAL_DIRECTIONS, cumulativeParticipation, massShareText } from "./modalMassParticipation";
import { INVALID_REACTION_WARNING, hasInvalidReactionForce, hasUnavailableReactionDiagnostic, resultTierChip } from "./resultProvenance";
import { joinWords } from "./textCase";
import { formatResultMetric, lengthForUnits, type UnitSystem } from "./unitDisplay";

export type QualityStatus = "pass" | "check" | "concern";

export interface QualityLine {
  id: "source" | "record" | "mesh" | "shape" | "equilibrium" | "residual" | "displacement_size" | "stress_jump" | "energy_error" | "convergence" | "peak_location" | "time_step" | "modes" | "effective_mass" | "load_applied" | "load_carried" | "contact" | "contact_settled" | "peak_in_sweep" | "partly_solved" | "solver_fault" | "solver_memory" | "reaction" | "yield";
  label: string;
  value: string;
  status: QualityStatus;
  /** What the value means and, when it is not a pass, what to do about it. */
  detail: string;
}

export interface ResultQuality {
  status: QualityStatus;
  headline: string;
  lines: QualityLine[];
}

export interface ResultQualityInput {
  summary: ResultSummary;
  study: Study;
  displayModel: Pick<DisplayModel, "coreCloudGeometry" | "dimensions"> | null | undefined;
  unitSystem: UnitSystem;
  /** What finer meshes say of a static study, and how far its stress is from yield. Only its answer knows both. */
  meshes?: QualityLine;
  yields?: QualityLine;
}

/** Upper limits for pass and check; anything above the second is a concern. */
export const LIMITS = {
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
  // Mesh and solver checks say nothing about a result that is not a solve of this part.
  if (tier !== "production_fea" && tier !== "imported_file") return finish([sourceLine(summary, "concern"), ...warningLines(summary, input.study)]);
  const record = summary.solveRecord;
  const lines = [
    ...(tier === "imported_file" ? [sourceLine(summary, "check")] : []),
    ...(record ? recordLines(record, summary, input.study, input.unitSystem) : [missingRecordLine()]),
    ...(isModeShapeResultSummary(summary) ? [modesLine(summary.requestedModeCount, summary.convergedModeCount)] : []),
    ...(isModalResultSummary(summary) && summary.massParticipation?.modes.length ? [effectiveMassLine(summary.massParticipation)] : []),
    ...displacementSizeLines(input),
    ...loadNoteLines(summary),
    ...warningLines(summary, input.study),
    ...(isStructuralResultSummary(summary) && summary.nonlinear ? nonlinearLines(summary.nonlinear) : []),
    ...(isStructuralResultSummary(summary) && summary.frequencyResponse ? [sweepLine(summary.frequencyResponse)] : []),
    ...(input.study.type === "static_stress" ? [input.meshes, input.yields].filter((line) => line !== undefined) : [notCompared(summary)])
  ];
  return finish(input.meshes?.status === "pass" ? lines.map(settledByMeshes) : lines);
}

export function sourceLine({ provenance }: ResultSummary, status: QualityStatus): QualityLine {
  const { label, description } = resultTierChip(provenance);
  return { id: "source", label: "Result source", value: label, status, detail: description };
}

/** What one mesh can only guess about itself is known once finer ones agree with it. */
const SHOWN_BY_MESHES: ReadonlySet<QualityLine["id"]> = new Set(["mesh", "stress_jump", "energy_error"]);

function settledByMeshes(line: QualityLine): QualityLine {
  if (line.status === "pass" || !SHOWN_BY_MESHES.has(line.id)) return line;
  return { ...line, status: "pass", detail: "On its own this would be something to check, but finer meshes agree on the stress and the movement. See Mesh check." };
}

function finish(lines: QualityLine[]): ResultQuality {
  const concerns = lines.filter((line) => line.status === "concern").length;
  const checks = lines.filter((line) => line.status === "check").length;
  const status: QualityStatus = concerns ? "concern" : checks ? "check" : "pass";
  const count = (total: number, noun: string) => `${total} ${noun}${total === 1 ? "" : "s"}`;
  const headline = status === "pass"
    ? "All checks passed"
    : [concerns ? count(concerns, "concern") : "", checks ? `${checks} to check` : ""].filter(Boolean).join(", ");
  return { status, headline, lines };
}

/** What the solve warned of, apart from what its record measures. */
function warningLines(summary: ResultSummary, study: Study): QualityLine[] {
  // Of the study itself, and of a heat study whose temperatures it uses.
  const messagesOf = (warningId: string) => (summary.diagnostics ?? []).filter(({ id }) => id === warningId).map(({ message }) => message).join(" ");
  const [fault, shortage] = [messagesOf("kernel-fault"), messagesOf("iterative-solver")];
  return [
    ...(fault ? [{ id: "solver_fault", label: "Direct solver", value: "Stopped by a fault", status: "check", detail: fault } satisfies QualityLine] : []),
    ...(shortage ? [{ id: "solver_memory", label: "Direct solver", value: "Too little memory", status: "check", detail: shortage } satisfies QualityLine] : []),
    ...(summary.diagnostics ?? []).filter(({ id }) => id === "partial-convergence").map(({ message }): QualityLine => ({ id: "partly_solved", label: "Solution found", value: "Only partly", status: "check", detail: message })),
    ...(hasInvalidReactionForce(summary, study) || hasUnavailableReactionDiagnostic(summary) ? [{ id: "reaction", label: "Force at the supports", value: "Not known", status: "check", detail: INVALID_REACTION_WARNING } satisfies QualityLine] : [])
  ];
}

function missingRecordLine(): QualityLine {
  return { id: "record", label: "Solve record", value: "Not saved", status: "check", detail: "This result was saved by an earlier version, without its mesh and solver checks. Run it again to get them." };
}

function recordLines(record: SolveRecord, summary: ResultSummary, study: Study, unitSystem: UnitSystem): QualityLine[] {
  const affected = meshAffects(summary);
  const lines: QualityLine[] = [meshLine(record.mesh, affected)];
  if (record.mesh.flaggedElements !== undefined) lines.push(shapeLine(record.mesh.flaggedElements, record.mesh.elements, affected));
  if (record.equations.equilibriumError !== undefined) lines.push(equilibriumLine(record.equations.equilibriumError, isThermalResultSummary(summary)));
  if (record.equations.residual !== undefined) lines.push(residualLine(record.equations.residual, record.equations.residualKind));
  if (isStructuralResultSummary(summary)) {
    if (summary.transient) {
      const profile = summary.transient.loadProfile ?? summary.provenance?.loadProfile ?? (study.type === "dynamic_structural" ? study.solverSettings.loadProfile : undefined);
      const timeStep = timeStepLine(summary.transient, record.fundamentalFrequencyHz, profile);
      if (timeStep) lines.push(timeStep);
    }
    if (record.stress) {
      lines.push(...stressLines(record.stress));
      // The answer of a static study says where its stress has no settled value.
      if (record.stress.peakSite && study.type !== "static_stress") lines.push(peakLocationLine(record.stress, unitSystem));
    }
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
    quadraticElements: "Quadratic elements follow the shapes of a bending part well.",
    quantity: "stiffness"
  };
  if (isBucklingResultSummary(summary)) return {
    linearElements: "Linear elements are too stiff in bending, so buckling factors read high on a coarse mesh, which is unsafe.",
    quadraticElements: "Quadratic elements follow the bending of a buckling part well.",
    quantity: "stiffness"
  };
  if (isThermalResultSummary(summary)) return {
    linearElements: "Linear elements hold one heat flux value each, so the largest heat flux reads low on a coarse mesh.",
    quadraticElements: "Quadratic elements follow temperature and heat flux gradients well.",
    quantity: "heat flux"
  };
  return {
    linearElements: "Linear elements are too stiff in bending: movement and stress read low on a coarse mesh.",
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
      return { id: "mesh", label: "Elements", value, status: "check", detail: `${affected.linearElements} Refine the mesh and compare.` };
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
      : `Long or flat elements read ${affected.quantity} badly. Look where they are, and refine if any sit where the result matters.`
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
      ? thermal ? "Heat in equals heat out." : "The supports push back exactly as hard as the loads push (their reaction force)."
      : thermal
        ? "Heat in and out differ. Check the temperatures and heat loads and run again."
        : "The supports do not push back as hard as the loads push. Check that the part is fully held and run again."
  };
}

function residualLine(residual: number, kind: SolveRecord["equations"]["residualKind"]): QualityLine {
  const status = grade(residual, LIMITS.residual);
  const name = kind === "backward_error" ? "backward error" : "solver residual";
  return {
    id: "residual",
    label: kind === "backward_error" ? "Error of the equations" : "Error left in the equations",
    value: residual === 0 ? "0" : residual.toExponential(1),
    status,
    detail: status === "pass"
      ? `The equations are solved far more exactly than the mesh can follow the part (${name}).`
      : `The equations are not fully solved (${name}), so every value carries extra error. Look for thin or hardly held places, improve the mesh and run again.`
  };
}

/** The longest step that follows a vibration at this frequency, rounded down to two digits. */
export function timeStepFollowing(frequencyHz: number): number {
  const longest = 1 / (frequencyHz * STEPS_PER_PERIOD.pass);
  const digit = 10 ** (Math.floor(Math.log10(longest)) - 1);
  return Number((Math.floor(longest / digit + 1e-9) * digit).toPrecision(2));
}

/** A load spread over this many periods of the first mode overshoots its static response by at most 1/(10π), about 3%. */
export const SLOW_LOAD_PERIODS = 10;

function timeStepLine(transient: NonNullable<StructuralResultSummary["transient"]>, frequencyHz: number | undefined, loadProfile: string | undefined): QualityLine | null {
  if (frequencyHz === undefined) return null;
  const period = 1 / frequencyHz;
  const steps = period / transient.timeStep;
  const line = {
    id: "time_step" as const,
    label: "Time steps in one vibration",
    value: steps >= 10 ? steps.toFixed(0) : Number(steps.toPrecision(2)).toString()
  };
  const frequency = formatResultMetric(frequencyHz, "Hz");
  if (steps >= STEPS_PER_PERIOD.pass) {
    return { ...line, status: "pass", detail: `The step follows the lowest natural frequency (${frequency}). The moments of largest deformation are saved even when they fall between two output times.` };
  }
  const needed = formatResultMetric(timeStepFollowing(frequencyHz), "s");
  const periodsUnderLoad = (transient.endTime - transient.startTime) / period;
  // Every profile but the step spreads its load over the whole run.
  if (loadProfile !== undefined && loadProfile !== "step" && periodsUnderLoad >= SLOW_LOAD_PERIODS) {
    return {
      ...line,
      status: "check",
      detail: `The step is too long to follow the lowest natural frequency (${frequency}). The load is spread over ${Math.round(periodsUnderLoad).toLocaleString()} of its periods, so the part follows it almost as it would a static load and little vibration is missed. For a sudden load or impact use ${needed} or less.`
    };
  }
  return {
    ...line,
    status: steps >= STEPS_PER_PERIOD.check ? "check" : "concern",
    detail: `The lowest natural frequency is ${frequency}. Steps longer than ${needed}, a twentieth of one vibration, do not follow the vibration, so the highest stress and movement can be wrong. Use a step of ${needed} or less.`
  };
}

function stressJump({ nodalAverageAtPeak, elementPeak }: NonNullable<SolveRecord["stress"]>): number | undefined {
  return nodalAverageAtPeak === undefined || !(elementPeak > 0) ? undefined : Math.abs(elementPeak - nodalAverageAtPeak) / elementPeak;
}

function stressLines(stress: NonNullable<SolveRecord["stress"]>): QualityLine[] {
  const lines: QualityLine[] = [];
  const jump = stressJump(stress);
  if (jump !== undefined) {
    const settles = stress.peakSite === undefined || stress.peakSite === "elsewhere";
    const measured = grade(jump, LIMITS.stressJump);
    // Where stress has no finite value, the place is what is wrong, not the mesh.
    const status = settles || measured === "pass" ? measured : "check";
    lines.push({
      id: "stress_jump",
      label: "Stress jump at the highest stress",
      value: formatPercent(jump),
      status,
      detail: status === "pass"
        ? "Neighbouring elements agree on the highest stress."
        : settles
          ? "Neighbouring elements disagree on the highest stress, so the mesh is too coarse there to pin it down. Use a finer mesh around it."
          : "Neighbouring elements disagree on the highest stress. A finer mesh does not settle that here, because it sits at a sharp corner or at the edge of a support, where stress grows without limit."
    });
  }
  if (stress.energyNormError !== undefined) {
    const status = grade(stress.energyNormError, LIMITS.energyNormError);
    lines.push({
      id: "energy_error",
      label: "Estimated mesh error",
      value: formatPercent(stress.energyNormError),
      status,
      detail: status === "pass" ? "The mesh follows the stress in the whole part (error in the energy norm)." : "The mesh misses part of the stress (error in the energy norm). Use a finer mesh."
    });
  }
  return lines;
}

function peakLocationLine(stress: NonNullable<SolveRecord["stress"]>, unitSystem: UnitSystem): QualityLine {
  const distance = stress.distanceToSupportMm === undefined ? null : lengthForUnits(stress.distanceToSupportMm, "mm", unitSystem);
  const label = "Place of the highest stress";
  const status = grade(stressJump(stress) ?? 0, LIMITS.stressJump) === "concern" ? "concern" : "check";
  switch (stress.peakSite) {
    case "support_edge":
      return { id: "peak_location", label, value: "Edge of a support", status, detail: "A rigid support makes the stress at its edge grow without limit as the mesh is refined. Judge the part by the stress a few elements away, or give the support its real stiffness." };
    case "inside_corner":
      return { id: "peak_location", label, value: "Sharp inside corner", status, detail: "Stress at a perfectly sharp inside corner grows without limit as the mesh is refined. Add the real fillet to the part, or judge the part by the stress a few elements away." };
    default:
      return { id: "peak_location", label, value: distance ? `${formatResultMetric(distance.value, distance.units)} from the nearest support` : "Away from sharp corners", status: "pass", detail: "Not at a support edge or a sharp inside corner, so it can settle as the mesh is refined." };
  }
}

/** Whether the part may travel as a whole, which its movement then counts too. */
export function movesAsWhole(study: Study): boolean {
  return drivenByImposedMotion(study) || (study.type === "dynamic_structural" && study.solverSettings.allowFreeMotion === true);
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
  return [{
    id: "displacement_size",
    label: "Movement against part size",
    value: `${share > 0 && share < 0.001 ? "Under 0.1%" : formatPercent(share)} of the longest side`,
    status,
    detail: {
      pass: "Small enough for equations written for the shape before it bends. A thin sheet held along its edges is the exception: it stiffens once it moves by about half its thickness.",
      check: "The part moves far enough to change how it carries its load, which this solve leaves out. Take stress and movement as approximate.",
      concern: "The part moves too far for equations written for the shape before it bends, so the result does not show where it ends up. Check the size and unit of the loads, the material and the supports."
    }[status] + (movesAsWhole(study) && status !== "pass" ? " Movement of the part as a whole counts here too, but does no harm to the result unless the part turns." : "")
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
    label: "Shapes found",
    value: `${converged} of ${requested}`,
    status: converged >= requested ? "pass" : "concern",
    detail: converged >= requested ? "Every shape that was asked for was found." : "Some of the shapes that were asked for were not found. Ask for fewer shapes or improve the mesh."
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

/** Where to put contact forces right that did not settle. The solver says what it takes. */
export const contactStep = ({ detail }: QualityLine) => (detail.includes("finer mesh") ? "mesh" : "connections");

/** Share of the swept range within which a peak counts as sitting on its edge. */
const SWEEP_EDGE_SHARE = 0.01;

/** A peak at the edge of the sweep means the true one may lie outside it. */
function sweepLine({ peakFrequencyHz, minimumHz, maximumHz, modeFrequenciesHz }: FrequencyResponseSummary): QualityLine {
  const margin = SWEEP_EDGE_SHARE * (maximumHz - minimumHz);
  const value = formatResultMetric(peakFrequencyHz, "Hz");
  const base = { id: "peak_in_sweep" as const, label: "Largest response at", value };
  if (peakFrequencyHz >= maximumHz - margin) return { ...base, status: "check", detail: "The response is still growing at the end of the range. Raise the highest frequency to see where it peaks." };
  if (minimumHz > 0 && peakFrequencyHz <= minimumHz + margin) return { ...base, status: "check", detail: "The response is largest where the range starts. Lower the lowest frequency to see where it peaks." };
  return { ...base, status: "pass", detail: modeFrequenciesHz.length ? "The peak lies inside the range, and there is a point at every natural frequency in it." : "The peak lies inside the range." };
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
    value: MODAL_DIRECTIONS.map((direction, index) => `${direction} ${massShareText(captured[index]!)}`).join(", "),
    status: low.length ? "check" : "pass",
    detail: low.length
      ? `Below 90% of the mass free to move in ${joinWords(low)}. A response to base motion or loads in ${low.length === 1 ? "that direction" : "those directions"} needs more shapes.`
      : "At least 90% of the mass free to move in every direction, enough to represent the response to base motion."
  };
}

function notCompared(summary: ResultSummary): QualityLine {
  const consequence = isModalResultSummary(summary)
    ? "Frequencies change with the mesh, usually falling as it is refined. Solve again with a finer mesh and compare before relying on them."
    : isBucklingResultSummary(summary)
      ? "Buckling factors change with the mesh, usually falling as it is refined. Solve again with a finer mesh and compare before relying on them."
      : `${isThermalResultSummary(summary) ? "Largest heat flux" : "Highest stress"} changes with the mesh. Solve again with a finer mesh and compare before relying on it.`;
  return { id: "convergence", label: "Mesh check", value: "Not checked", status: "check", detail: consequence };
}

function grade(value: number, [pass, check]: readonly [number, number]): QualityStatus {
  return value <= pass ? "pass" : value <= check ? "check" : "concern";
}
