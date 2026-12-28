import { AlertTriangle, Check, ChevronDown, Clock, Contrast, EqualApproximately, Gauge, X, type LucideIcon } from "lucide-react";
import { ONE_COLUMN_QUERY, useMediaQuery } from "../../hooks/useMediaQuery";
import { doAnswerAction, HOLD_TOO, type AnswerButton } from "../../state/answerActions";
import { closingAction, phoneButtons, saysResult, type Strip, type StripSign } from "../../state/answerStrip";
import { compareParts } from "../../state/comparison";
import type { Gap } from "../../state/gaps";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { displayUnitText } from "../../unitDisplay";
import { MenuButton } from "../ui/PopupMenu";
import "../../styles/answer.css";

export const SIGN_ICONS: Partial<Record<StripSign, LucideIcon>> = { met: Check, probable: EqualApproximately, undecided: Contrast, missed: X, problem: AlertTriangle, outdated: Clock, holding: Gauge };

/** The answer of the open study, or the way to one, above the part of a phone, or how two compared results differ. It never scrolls away. */
export function AnswerStrip() {
  const isComparing = useWorkspaceState((state) => state.comparison !== null);
  if (!isComparing) return <StudyAnswer />;
  const { CompareStrip } = compareParts();
  return <CompareStrip />;
}

function StudyAnswer() {
  const workspace = useWorkspace();
  const strip = useWorkspaceState(workspace.select.strip);
  const buttons = useWorkspaceState(workspace.select.answerActions);
  const inPhoneFrame = useMediaQuery(ONE_COLUMN_QUERY);
  const hasOpenPlace = useOpenPlace();
  if (!strip) return null;
  const { sign, word, sentence, reason, progress, actions, gaps } = strip;
  const Icon = sign && SIGN_ICONS[sign];
  const isQuestion = sign === "question";
  const shown = inPhoneFrame ? phoneButtons(strip, buttons).strip : isQuestion ? buttons : buttons.slice(0, 2);
  const main = isQuestion ? actions[0] : buttons[0]?.action;
  return (
    <section className="answer-strip" data-sign={sign} aria-label="Answer">
      <div className="answer-text">
        <div className="answer-line">
          {/* Only what is new to hear: the numbers of a running solve change with every step. */}
          <p className="answer-sentence" role="status" aria-atomic="true">
            {word ? <strong>{Icon ? <Icon size={18} aria-hidden="true" /> : null}{word}.</strong> : null}
            {word && sentence ? " " : null}
            {sentence ? <span>{displayUnitText(sentence)}</span> : null}
          </p>
          {gaps && !inPhoneFrame ? <MissingButton className="answer-gaps" gaps={gaps} /> : null}
        </div>
        {progress ? <p className="answer-reason">{progress.text}</p> : null}
        {reason ? (
          <div className="answer-why">
            <p className="answer-reason" title={displayUnitText(reason)}>{displayUnitText(reason)}</p>
            {/* On a phone the panel has it. */}
            {hasOpenPlace && saysResult(strip) && !inPhoneFrame ? <button className="text-button" type="button" onClick={() => workspace.openSheet("mesh_check")}>See how far it reaches</button> : null}
          </div>
        ) : null}
      </div>
      {shown.length ? (
        <div className="answer-actions">
          {/* The main one is at the end, where it stays when there is no other. Materials are read as a list. */}
          {(shown.some(({ action }) => action.id === "give_material") ? shown : [...shown].reverse()).map((button) => <ActionButton key={button.label} button={button} isMain={button.action === main} />)}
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
