import { AlertTriangle, Check, Circle, Clock, Contrast, EqualApproximately, X, type LucideIcon } from "lucide-react";
import { doAnswerAction } from "../../state/answerActions";
import type { StripSign } from "../../state/answerStrip";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { displayUnitText } from "../../unitDisplay";
import "../../styles/answer.css";

const SIGN_ICONS: Record<StripSign, LucideIcon> = { met: Check, probable: EqualApproximately, undecided: Contrast, missed: X, problem: AlertTriangle, missing: Circle, outdated: Clock };

/** The answer of the open study, or the way to one, above the part and the panel. It never scrolls away. */
export function AnswerStrip() {
  const workspace = useWorkspace();
  const strip = useWorkspaceState(workspace.select.strip);
  const buttons = useWorkspaceState(workspace.select.answerActions);
  const hasOpenPlace = useWorkspaceState((state) => Boolean(workspace.select.answer(state)?.openPoints.some(({ blocks }) => blocks)));
  if (!strip) return null;
  const { sign, word, sentence, reason, progress } = strip;
  const Icon = sign && SIGN_ICONS[sign];
  return (
    <section className="answer-strip" data-sign={sign} aria-label="Answer">
      <div className="answer-text">
        {/* Only what is new to hear: the numbers of a running solve change with every step. */}
        <p className="answer-sentence" role="status" aria-atomic="true">
          {word ? <strong>{Icon ? <Icon size={18} aria-hidden="true" /> : null}{word}.</strong> : null}
          {word && sentence ? " " : null}
          {sentence ? <span>{displayUnitText(sentence)}</span> : null}
        </p>
        {progress ? <p className="answer-reason is-progress">{progress.text}</p> : null}
        {reason ? (
          <div className="answer-why">
            <p className="answer-reason" title={displayUnitText(reason)}>{displayUnitText(reason)}</p>
            {hasOpenPlace ? <button className="text-button" type="button" onClick={() => workspace.openSheet("mesh_check")}>See how far it reaches</button> : null}
          </div>
        ) : null}
      </div>
      {buttons.length ? (
        <div className="answer-actions">
          {/* The main one is at the end, where it stays when there is no other. */}
          {buttons.slice(0, 2).reverse().map(({ action, label, disabled }) => (
            <button
              key={action.id}
              className={action === buttons[0]!.action && action.id !== "stop" ? "primary" : "secondary"}
              type="button"
              disabled={disabled}
              title={action.id === "run" || action.id === "run_again" ? `${label} (Ctrl/Cmd Enter)` : undefined}
              onClick={() => doAnswerAction(workspace, action)}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {progress?.share === undefined ? null : (
        <div className="answer-progress" role="progressbar" aria-label={word} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.share * 100)} aria-valuetext={progress.text}>
          <span style={{ width: `${progress.share * 100}%` }} />
        </div>
      )}
    </section>
  );
}
