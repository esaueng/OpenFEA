import { describe, expect, test } from "vitest";
import type { DynamicSolverSettings, Project, ResultSummary, Study } from "@openfea/schema";
import { knownNaturalFrequencies } from "./naturalFrequencies";
import type { ResultSessions } from "./resultSession";
import { runInputsSignature } from "./runInputs";
import { deriveStudyForType } from "./studyCommands";
import { sampleProject, staticResults } from "./testSupport";

async function solvedModalStudy() {
  const { project, displayModel, study } = await sampleProject("dynamic_structural");
  const modal = deriveStudyForType(study, "modal_analysis", { id: "modal", name: "Vibration" });
  const withStudies = (...studies: Study[]): Project => ({ ...project, studies });
  const session = (solved: Study, summary: unknown) => ({
    runId: "run", elapsedMs: 1, outdatedBy: null, outdatedSequence: 0, comparedSignature: "",
    inputsSignature: runInputsSignature(withStudies(study, modal), solved, displayModel),
    data: { summary: summary as ResultSummary }
  }) as unknown as ResultSessions[string];
  const modes = { analysisType: "modal_analysis", modes: [{ frequencyHz: 610 }, { frequencyHz: 240 }] };
  const known = (current: Study, sessions: ResultSessions) => knownNaturalFrequencies(sessions, withStudies(current, modal), current, displayModel);
  return { study, modal, session, modes, known };
}

describe("natural frequencies known from another study", () => {
  test("are taken from a modal study of the same part, lowest first", async () => {
    const { study, modal, session, modes, known } = await solvedModalStudy();
    expect(known(study, { modal: session(modal, modes) })).toEqual({ hz: [240, 610], studyName: "Vibration" });
    expect(known(study, {})).toBeNull();
  });

  test("still count after loads, mesh or solver settings change, which do not move them", async () => {
    const { study, modal, session, modes, known } = await solvedModalStudy();
    const sessions = { modal: session(modal, modes) };
    const settings = study.solverSettings as DynamicSolverSettings;
    expect(known({ ...study, loads: [] } as Study, sessions)?.hz).toEqual([240, 610]);
    expect(known({ ...study, solverSettings: { ...settings, timeStep: 0.001 } } as Study, sessions)?.hz).toEqual([240, 610]);
    expect(known({ ...study, meshSettings: { ...study.meshSettings, preset: "fine" } } as Study, sessions)?.hz).toEqual([240, 610]);
  });

  test("no longer count once the supports or the material differ", async () => {
    const { study, modal, session, modes, known } = await solvedModalStudy();
    const sessions = { modal: session(modal, modes) };
    expect(known({ ...study, constraints: [] } as Study, sessions)).toBeNull();
    expect(known({ ...study, materialAssignments: study.materialAssignments.map((assignment) => ({ ...assignment, materialId: "mat-steel" })) } as Study, sessions)).toBeNull();
  });

  test("come from the study that found the most of them", async () => {
    const { study, modal, session, modes, known } = await solvedModalStudy();
    const own = { ...staticResults("run").summary, solveRecord: { fundamentalFrequencyHz: 241 } };
    expect(known(study, { [study.id]: session(study, own) })).toEqual({ hz: [241], studyName: study.name });
    expect(known(study, { [study.id]: session(study, own), modal: session(modal, modes) })?.studyName).toBe("Vibration");
  });
});
