import type { Study } from "@openfea/schema";
import { formatLength, type UnitSystem } from "../unitDisplay";
import type { StripAction } from "./answerActions";
import { isAnalysisAnswer, type StudyAnswer } from "./answerRule";
import { finerMeshSizing, type MeshSizing } from "./meshCommands";

/** One solve of a check: of the study as it is, of one load case on three meshes, or of the study on another mesh. */
export type CheckStep =
  | { id: "solve" }
  | { id: "compare"; caseId: string }
  | { id: "refine"; sizing: MeshSizing };

/** The presets end at the finest. A typed element size can always be made smaller, so nothing else ends a check of a stress that never settles. */
const MOST_TYPED_REFINEMENTS = 2;

/** The next solve that the answer still needs, or null where no solve of this check can change it any more. */
export function nextCheckStep(answer: StudyAnswer | null, study: Study, done: readonly CheckStep[] = []): CheckStep | null {
  const known = new Set(done.map((step) => JSON.stringify(step)));
  const isTyped = (step: CheckStep) => step.id === "refine" && step.sizing.targetSizeMm !== undefined;
  const isAtLimit = done.filter(isTyped).length >= MOST_TYPED_REFINEMENTS;
  return stepsOf(answer, study).find((step) => !known.has(JSON.stringify(step)) && !(isAtLimit && isTyped(step))) ?? null;
}

function stepsOf(answer: StudyAnswer | null, study: Study): CheckStep[] {
  // Other analyses have none before their first run.
  if (!answer) return [{ id: "solve" }];
  const first = isAnalysisAnswer(answer) ? answer.buttons[0]?.action : answer.next[0];
  if (first?.id === "run" || first?.id === "run_again") return [{ id: "solve" }];
  return meshActionsOf(answer).flatMap((action): CheckStep[] => {
    switch (action.id) {
      case "check_finer_meshes": return [{ id: "compare", caseId: action.caseId }];
      case "run_on_mesh": return [{ id: "refine", sizing: { preset: action.preset, targetSizeMm: action.targetSizeMm } }];
      case "use_finer_mesh": {
        const { preset, targetSizeMm } = study.meshSettings;
        if (isAtFinest(study)) return [];
        const compared = isAnalysisAnswer(answer) ? undefined : answer.comparedSizeMm;
        if (targetSizeMm === undefined || compared === undefined) {
          const sizing = finerMeshSizing(study.meshSettings, action.beyondCheck);
          return sizing ? [{ id: "refine", sizing }] : [];
        }
        // A mesh coarser than the finest one compared would tell nothing new.
        if (action.beyondCheck) return [{ id: "refine", sizing: finerMeshSizing({ preset, targetSizeMm: Math.min(targetSizeMm, compared) })! }];
        const finer = finerMeshSizing({ preset, targetSizeMm })!;
        return [{ id: "refine", sizing: { preset, targetSizeMm: Math.min(finer.targetSizeMm!, Number(compared.toPrecision(2))) } }];
      }
      default: return [];
    }
  });
}

/** Whether the mesher had to make the elements larger than asked, so a smaller size gives the same mesh again. The margin is for rounding. */
function isAtFinest({ meshSettings: { summary } }: Study): boolean {
  const { requestedMeshSizeMm: asked, actualMeshSizeMm: made } = summary?.density ?? {};
  return typeof asked === "number" && typeof made === "number" && made > 1.001 * asked;
}

/** The other analyses compare two runs. No mesh turns their "No", nor a solve that failed. */
function meshActionsOf(answer: StudyAnswer): readonly StripAction[] {
  if (!isAnalysisAnswer(answer)) return answer.meshSteps ?? [];
  if (answer.kind === "no" || answer.figuresAreUnreal || answer.checks.some(({ state }) => state === "concern")) return [];
  return answer.checks.flatMap(({ id, state, button }) => (id === "meshes" && state === "open" && button ? [button.action] : []));
}

const IS_ON_MESHES: ReadonlySet<StripAction["id"]> = new Set(["check_finer_meshes", "use_finer_mesh", "run_on_mesh"]);

/** One button in the place of the single solves on finer meshes. What is still undecided is checked first: whether a point can be accepted is asked at the end. */
export function withCheck(actions: StripAction[], answer: StudyAnswer | null, study: Study): StripAction[] {
  const step = answer && nextCheckStep(answer, study);
  if (!step || step.id === "solve") return actions;
  const place = !isAnalysisAnswer(answer) && answer.kind === "undecided" ? 0 : actions.findIndex(({ id }) => IS_ON_MESHES.has(id));
  if (place < 0) return actions;
  const others = actions.filter(({ id }) => !IS_ON_MESHES.has(id));
  return [...others.slice(0, place), { id: "check_answer" }, ...others.slice(place)];
}

export function checkStepText(step: CheckStep, unitSystem: UnitSystem): string {
  switch (step.id) {
    case "solve": return "solving";
    case "compare": return "comparing three meshes";
    case "refine": {
      const { preset, targetSizeMm } = step.sizing;
      return targetSizeMm === undefined ? `solving with the ${preset} mesh` : `solving with ${formatLength(targetSizeMm, "mm", unitSystem)} elements`;
    }
  }
}
