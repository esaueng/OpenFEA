import { isModalResultSummary, isStructuralResultSummary } from "@openfea/schema";
import type { DisplayModel, Project, ResultSummary, Study } from "@openfea/schema";
import type { ResultSessions } from "./resultSession";
import { runInputsSignature } from "./runInputs";

export interface NaturalFrequencies {
  /** Ascending. A time-dependent run finds only the first. */
  hz: readonly number[];
  /** Name of the study whose results they come from. */
  studyName: string;
}

/**
 * Natural frequencies of the part as `study` holds it, from results already in
 * memory. They depend on shape, material, supports and connections alone, so a
 * run counts whatever its loads, mesh and solver settings were.
 */
export function knownNaturalFrequencies(sessions: ResultSessions, project: Project, study: Study, displayModel: DisplayModel | null): NaturalFrequencies | null {
  const vibrates = vibrationInputs(runInputsSignature(project, study, displayModel));
  let known: NaturalFrequencies | null = null;
  for (const candidate of project.studies) {
    const session = sessions[candidate.id];
    if (!session?.data || !session.inputsSignature) continue;
    const hz = frequenciesIn(session.data.summary);
    if (hz.length > (known?.hz.length ?? 0) && vibrationInputs(session.inputsSignature) === vibrates) known = { hz, studyName: candidate.name };
  }
  return known;
}

function frequenciesIn(summary: ResultSummary): number[] {
  if (isModalResultSummary(summary)) return summary.modes.map((mode) => mode.frequencyHz).sort((a, b) => a - b);
  if (!isStructuralResultSummary(summary)) return [];
  if (summary.frequencyResponse) return [...summary.frequencyResponse.modeFrequenciesHz].sort((a, b) => a - b);
  const first = summary.solveRecord?.fundamentalFrequencyHz;
  return first ? [first] : [];
}

interface SignedInputs {
  geometry: unknown;
  displayGeometry?: unknown;
  materials: unknown[];
  contacts: Array<{ id: string }>;
  constraints: Array<{ id: string }>;
  selections: Array<{ id: string; entityType: string; faces: unknown }>;
}

/** The part of a run's inputs that decides how the part vibrates. Faces stand in for the ids that differ between studies. */
function vibrationInputs(signature: string): string {
  const { geometry, displayGeometry, materials, contacts, constraints, selections } = JSON.parse(signature) as SignedInputs;
  const places = new Map(selections.map(({ id, entityType, faces }) => [id, { entityType, faces }]));
  const placed = (entries: unknown[]) => entries
    .map((entry) => JSON.stringify(entry, (key, value: unknown) => (key === "id" ? undefined : typeof value === "string" ? places.get(value) ?? value : value)))
    .sort();
  return JSON.stringify([geometry, displayGeometry ?? null, placed(materials), placed(contacts), placed(constraints)]);
}
