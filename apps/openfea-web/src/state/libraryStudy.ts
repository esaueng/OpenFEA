import { classifyResultProvenance, isBucklingResultSummary, isSupportedStudyType } from "@openfea/schema";
import type { ResultSummary } from "@openfea/schema";
import type { LibraryStudy } from "../lib/projectLibrary";
import { assessBuckling } from "../resultAssessment";
import { resultTierChip } from "../resultProvenance";
import { answerFor, type AnswerKind } from "./answer";
import { studyOf, type WorkspaceState } from "./workspaceState";

type LibraryAnswer = NonNullable<LibraryStudy["answer"]>;

const TONES: Record<AnswerKind, LibraryAnswer["tone"]> = { not_run: "plain", outdated: "plain", about: "plain", figures: "plain", yes: "good", probably: "plain", undecided: "caution", no: "bad" };

/** What the list of projects says about the open study. */
export function libraryStudyOf(state: WorkspaceState): LibraryStudy | undefined {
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
    const { summary } = session.data;
    const goal = answerFor({ project, study, displayModel, result: { ...session.data, outdatedBy: null } });
    const answer: LibraryAnswer = goal ? { word: goal.word, sentence: goal.sentence, tone: TONES[goal.kind] } : answerWithoutGoal(summary);
    return about(classifyResultProvenance(summary.provenance) === "imported_file" ? { ...answer, sentence: [answer.sentence, "From project file, not run here."].filter(Boolean).join(" ") } : answer);
  } catch {
    // Stored results are not checked when they are read, and the project has to be saved all the same.
    return about();
  }
}

/** An analysis that asks no goal of the part is solved, and only buckling can say that the part fails. */
function answerWithoutGoal(summary: ResultSummary): LibraryAnswer {
  const tier = classifyResultProvenance(summary.provenance);
  if (tier !== "production_fea" && tier !== "imported_file") return { word: resultTierChip(summary.provenance).label, tone: "plain" };
  if (!isBucklingResultSummary(summary)) return { word: "Solved", tone: "plain" };
  const { status, title, message } = assessBuckling(summary);
  // A margin still depends on the checks in the results, so only its lack is a word here.
  return status === "pass"
    ? { word: "Solved", sentence: message, tone: "plain" }
    : { word: title, sentence: message, tone: status === "fail" ? "bad" : "caution" };
}
