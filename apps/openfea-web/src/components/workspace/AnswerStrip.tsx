import { useEffect, useRef } from "react";
import { AlertTriangle, Check, ChevronDown, Clock, Contrast, EqualApproximately, X, type LucideIcon } from "lucide-react";
import { doAnswerAction, type StripAction } from "../../state/answerActions";
import { closingAction, type StripSign } from "../../state/answerStrip";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { displayUnitText } from "../../unitDisplay";
import { MenuButton } from "../ui/PopupMenu";
import "../../styles/answer.css";

const SIGN_ICONS: Partial<Record<StripSign, LucideIcon>> = { met: Check, probable: EqualApproximately, undecided: Contrast, missed: X, problem: AlertTriangle, outdated: Clock };

/** The answer of the open study, or the way to one, above the part and the panel. It never scrolls away. */
export function AnswerStrip() {
  const workspace = useWorkspace();
  const strip = useWorkspaceState(workspace.select.strip);
  const buttons = useWorkspaceState(workspace.select.answerActions);
  const stripRef = useRef<HTMLElement>(null);
  const wasPressed = useRef(false);
  // The next question brings other buttons. The one that was pressed is gone then, and the focus with it.
  useEffect(() => {
    if (!wasPressed.current) return;
    wasPressed.current = false;
    if (document.activeElement === document.body) ["button.primary", ".answer-actions button", "button"].map((control) => stripRef.current?.querySelector<HTMLElement>(control)).find(Boolean)?.focus();
  }, [buttons, strip]);
  if (!strip) return null;
  const { sign, word, sentence, reason, progress, actions, gaps } = strip;
  const Icon = sign && SIGN_ICONS[sign];
  const isQuestion = sign === "question";
  const shown = isQuestion ? buttons : buttons.slice(0, 2);
  const main = isQuestion ? actions[0] : buttons[0]?.action;
  // Of several materials none is the one to choose.
  const isMain = (action: StripAction) => action === main && action.id !== "stop" && action.id !== "give_material";
  const act = (action: StripAction) => {
    wasPressed.current = true;
    doAnswerAction(workspace, action);
  };
  return (
    <section ref={stripRef} className="answer-strip" data-sign={sign} aria-label="Answer">
      <div className="answer-text">
        <div className="answer-line">
          {/* Only what is new to hear: the numbers of a running solve change with every step. */}
          <p className="answer-sentence" role="status" aria-atomic="true">
            {word ? <strong>{Icon ? <Icon size={18} aria-hidden="true" /> : null}{word}.</strong> : null}
            {word && sentence ? " " : null}
            {sentence ? <span>{displayUnitText(sentence)}</span> : null}
          </p>
          {gaps ? (
            <MenuButton
              className="answer-gaps"
              label={`${gaps.length} missing`}
              title="Show all that is missing"
              menuLabel="Missing before it can run"
              items={() => gaps.map((gap) => ({ id: gap.id, label: gap.task, detail: gap.missing ? undefined : gap.detail, run: () => act(closingAction(gap, workspace.store.getState().setup)) }))}
            >
              {gaps.length} missing<ChevronDown size={14} aria-hidden="true" />
            </MenuButton>
          ) : null}
        </div>
        {progress ? <p className="answer-reason is-progress">{progress.text}</p> : null}
        {reason ? <p className="answer-reason" title={displayUnitText(reason)}>{displayUnitText(reason)}</p> : null}
      </div>
      {buttons.length ? (
        <div className="answer-actions">
          {/* The main one is at the end, where it stays when there is no other. */}
          {(main?.id === "give_material" ? shown : [...shown].reverse()).map(({ action, label, disabled }) => (
            <button
              key={label}
              className={isMain(action) ? "primary" : "secondary"}
              type="button"
              disabled={disabled}
              title={action.id === "run" || action.id === "run_again" ? `${label} (Ctrl/Cmd Enter)` : undefined}
              onClick={() => act(action)}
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
