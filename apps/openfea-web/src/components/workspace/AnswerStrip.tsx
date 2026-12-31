import { AlertTriangle, Check, ChevronDown, ChevronRight, Clock, Contrast, EqualApproximately, Gauge, X, type LucideIcon } from "lucide-react";
import { doAnswerAction, HOLD_TOO, type AnswerButton } from "../../state/answerActions";
import { closingAction, phoneButtons, saysResult, type Strip, type StripSign } from "../../state/answerStrip";
import { compareParts } from "../../state/comparison";
import { pullableQuantity } from "../../state/entryCommands";
import type { Gap } from "../../state/gaps";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { studyOf } from "../../state/workspaceState";
import { displayUnitText } from "../../unitDisplay";
import { MenuButton } from "../ui/PopupMenu";
import { AnswerGauge } from "./AnswerGauge";
import { LoadSlider } from "./LoadSlider";
import "../../styles/answer.css";

export const SIGN_ICONS: Partial<Record<StripSign, LucideIcon>> = { met: Check, probable: EqualApproximately, undecided: Contrast, missed: X, problem: AlertTriangle, outdated: Clock, holding: Gauge };

/** On a phone the answer of the open study at the head of the sheet, and in both frames how two compared results differ. It never scrolls away. */
export function AnswerStrip() {
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  if (!isComparing) return <PhoneAnswer />;
  const { CompareStrip } = compareParts();
  return <CompareStrip />;
}

/** The figure that decides it, what it says, and the load to try. It keeps its height, so that nothing moves under a finger, and its buttons are in the bar and the form. */
function PhoneAnswer() {
  const { select, selection, showForm } = useWorkspace();
  const strip = useWorkspaceState(select.strip);
  const buttons = useWorkspaceState(select.answerActions);
  const hasResult = useWorkspaceState((state) => Boolean(select.resultData(state)));
  const hasLoadToTry = useWorkspaceState((state) => {
    const study = studyOf(state);
    return study?.type === "static_stress" && study.loads.some((load) => pullableQuantity(load));
  });
  if (!strip) return null;
  const { sign, word, sentence, reason, brief, progress } = strip;
  const Icon = sign && SIGN_ICONS[sign];
  // What is asked, and what went wrong, stands nowhere else.
  const isWhole = sign === "question" || sign === "problem";
  const shown = phoneButtons(strip, buttons).strip;
  const said = brief ? `${brief}.` : sentence;
  const more = [progress?.text, reason].filter(Boolean).join(" ");
  return (
    <section className={`answer-strip phone-answer${isWhole ? " whole" : ""}`} data-sign={sign} data-has-load={(!isWhole && hasLoadToTry) || undefined} aria-label="Answer">
      {isWhole ? null : <AnswerGauge />}
      <div className="answer-text">
        <p className="answer-sentence" title={isWhole ? undefined : displayUnitText([word && `${word}.`, said, more].filter(Boolean).join(" "))}>
          {/* Only what is new to hear: the numbers of a running solve change with every step. */}
          <span role="status" aria-atomic="true">
            {word ? <strong>{Icon ? <Icon size={16} aria-hidden="true" /> : null}{word}{brief ? "," : "."}</strong> : null}
            {word && said ? " " : null}
            {said ? displayUnitText(said) : null}
          </span>
          {more ? <span className="answer-reason"> {displayUnitText(more)}</span> : null}
        </p>
      </div>
      {hasResult && saysResult(strip) ? (
        <button className="answer-more" type="button" aria-label="All results" title="Show all results" onClick={() => {
          selection.goToStep("results");
          showForm();
          requestAnimationFrame(() => document.querySelector<HTMLElement>(".side-panel h2")?.focus());
        }}><ChevronRight size={18} aria-hidden="true" /></button>
      ) : null}
      {isWhole ? null : <LoadSlider />}
      {shown.length ? (
        <div className="answer-actions">
          {/* The main one is at the end, where it stays when there is no other. Materials are read as a list. */}
          {(shown.some(({ action }) => action.id === "give_material") ? shown : [...shown].reverse()).map((button) => <ActionButton key={button.label} button={button} isMain={sign === "question" && button.action === strip.actions[0]} />)}
        </div>
      ) : null}
      <AnswerProgress word={word} progress={progress} />
    </section>
  );
}

export function AnswerProgress({ word, progress }: Pick<Strip, "word" | "progress">) {
  return progress?.share === undefined ? null : (
    <div className="answer-progress" role="progressbar" aria-label={word} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.share * 100)} aria-valuetext={progress.text}>
      <span style={{ width: `${progress.share * 100}%` }} />
    </div>
  );
}

/** Whether a place that decides the answer is still open, which the mesh check says more of. */
export function useOpenPlace(): boolean {
  const { select } = useWorkspace();
  return useWorkspaceState((state) => !select.isBeyondRun(state) && Boolean(select.staticAnswer(state)?.openPoints.some(({ blocks }) => blocks)));
}

export function ActionButton({ button: { action, label, disabled }, words = label, isMain, className = "" }: { button: AnswerButton; /** For a small place. */ words?: string; isMain: boolean; className?: string }) {
  const workspace = useWorkspace();
  // Of several materials none is the one to choose.
  const isPrimary = isMain && action.id !== "stop" && action.id !== "give_material";
  return (
    <button
      className={`${isPrimary ? "primary" : "secondary"} ${className}`.trim()}
      type="button"
      disabled={disabled}
      title={action.id === "run" || action.id === "run_again" ? `${label} (Ctrl/Cmd Enter)` : action.id === "hold_too" ? action.does : words === label ? undefined : label}
      onClick={() => doAnswerAction(workspace, action)}
    >
      {words}
    </button>
  );
}

/** Opens the list of all that keeps the study from running. */
export function MissingButton({ gaps, className }: { gaps: readonly Gap[]; className: string }) {
  const workspace = useWorkspace();
  return (
    <MenuButton
      className={className}
      label={`${gaps.length} missing`}
      title="Show all that is missing"
      menuLabel="Missing before it can run"
      items={() => gaps.map((gap) => {
        const action = closingAction(gap, workspace.store.getState().setup);
        return { id: gap.id, label: gap.task, detail: action.id === "hold_too" ? HOLD_TOO : gap.missing ? undefined : gap.detail, run: () => doAnswerAction(workspace, action) };
      })}
    >
      {`${gaps.length}\u00a0missing`}<ChevronDown size={14} aria-hidden="true" />
    </MenuButton>
  );
}
