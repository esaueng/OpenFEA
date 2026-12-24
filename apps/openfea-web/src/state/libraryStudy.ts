import { classifyResultProvenance, isSupportedStudyType } from "@openfea/schema";
import type { LibraryStudy } from "../lib/projectLibrary";
import type { AnswerKind } from "./answer";
import type { StudyAnswer } from "./answerRule";
import { studyOf, type WorkspaceState } from "./workspaceState";

type LibraryAnswer = NonNullable<LibraryStudy["answer"]>;

const TONES: Record<AnswerKind, LibraryAnswer["tone"]> = { not_run: "plain", outdated: "plain", about: "plain", figures: "plain", yes: "good", probably: "plain", undecided: "caution", no: "bad" };

/** What the list of projects says about the open study. `answer` is what the workspace says of it. */
export function libraryStudyOf(state: WorkspaceState, answerOf: (state: WorkspaceState) => StudyAnswer | null): LibraryStudy | undefined {
  const { project, displayModel } = state.document;
  const study = studyOf(state);
  if (!project || !displayModel || !study || !isSupportedStudyType(study.type)) return undefined;
  const session = state.results[study.id];
  const { type } = study;
  const about = (answer?: LibraryAnswer): LibraryStudy => ({ type, answer });
  if (!session) return about({ word: "Not run yet", tone: "plain" });
  if (session.outdatedBy) return about({ word: "Outdated", sentence: session.outdatedBy, tone: "plain" });
  if (!session.data) return about();
  try {
    const said = answerOf(state);
    if (!said) return about();
    const { kind, word, sentence } = said;
    const answer: LibraryAnswer = { word: word || "Values", sentence, tone: TONES[kind] };
    return about(classifyResultProvenance(session.data.summary.provenance) === "imported_file" ? { ...answer, sentence: [answer.sentence, "From project file, not run here."].filter(Boolean).join(" ") } : answer);
  } catch {
    // Stored results are not checked when they are read, and the project has to be saved all the same.
    return about();
  }
}
