import { Check, Contrast, X, type LucideIcon } from "lucide-react";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import type { GoalState, OpenPoint } from "../../../state/answer";
import { ACCEPT_FORM_ID } from "../../../state/answerActions";
import { isAnalysisAnswer, staticAnswerOf, type StudyAnswer } from "../../../state/answerRule";
import { GOAL_STATE_WORDS, POINT_TITLES, goalLinesOf, pointDetails, pointStateText, reasonsOf, type GoalLine } from "../../../state/answerWords";
import { goalPositions } from "../../../state/goalGauge";
import { unbrokenText } from "../../../unitDisplay";
import { GoalBar } from "../../GoalBar";
import { SectionTitle } from "../PanelChrome";
import type { RightPanelProps } from "../RightPanelProps";

const STATE_ICONS: Record<GoalState, LucideIcon> = { met: Check, missed: X, open: Contrast };

/** What the goal asks against what the run found, and the places that stand between the two. `children` follow the table. */
export function GoalFindings({ answer, onStepSelect, onShowPlace, onAcceptPoint, onWithdrawAcceptance, onAnswerAction, onOpenSheet, children }: { answer: StudyAnswer; children?: ReactNode } & Pick<RightPanelProps, "onStepSelect" | "onShowPlace" | "onAcceptPoint" | "onWithdrawAcceptance" | "onAnswerAction" | "onOpenSheet">) {
  const goals = goalLinesOf(answer);
  const positions = goalPositions(answer);
  const staticAnswer = staticAnswerOf(answer);
  const meshes = staticAnswer?.meshes?.detail;
  // A plain static answer has this among its reasons.
  const isUnasked = !staticAnswer && answer.kind === "figures";
  // The strip says the first half of what comes before any goal.
  const failsFirst = isAnalysisAnswer(answer) && (answer.kind === "no" || answer.kind === "undecided") && answer.goals.every(({ decides }) => !decides);
  return (
    <>
      <section className="result-part goal-findings" aria-label="Goal">
        {goals.length ? (
          <table>
            <thead>
              <tr>
                <th scope="col">Goal</th>
                <th scope="col">Found</th>
                <th scope="col"><span className="visually-hidden">Met or missed</span></th>
              </tr>
            </thead>
            <tbody>
              {goals.map((goal) => <GoalRow key={goal.key} goal={goal} position={positions[goal.key]} onShowPlace={onShowPlace} />)}
            </tbody>
          </table>
        ) : <SectionTitle>Goal</SectionTitle>}
        {children}
        {(failsFirst ? [`${answer.sentence} ${answer.line}`] : reasonsOf(answer)).filter((reason) => reason !== meshes).map((reason) => <p className="muted" key={reason}>{unbrokenText(reason)}</p>)}
        {isUnasked ? <p className="muted">Nothing is asked of the part, so there is no yes or no.</p> : null}
        <button className="text-button" type="button" onClick={() => onStepSelect("goal")}>{Object.keys(answer.goal).length === 0 ? "Set a goal" : answer.isStartingGoal ? "Set your own goal" : "Change the goal"}</button>
      </section>
      {staticAnswer?.openPoints.map((point) => (
        <OpenPointBlock
          key={point.id}
          point={point}
          decides={point.blocks && staticAnswer.kind === "undecided"}
          state={pointStateText(point, staticAnswer)}
          canAccept={staticAnswer.next.some((action) => action.id === "accept" && action.point === point.id)}
          other={staticAnswer.openPoints.find(({ id }) => id !== point.id)}
          onOpenCheck={onOpenSheet && (() => onOpenSheet("mesh_check"))}
          onReplacePart={() => onAnswerAction?.({ id: "use_part_with_fillets" })}
          onAccept={(reason) => onAcceptPoint?.(point.id, reason, point.judgedFrom?.mm) ?? false}
          onWithdraw={() => onWithdrawAcceptance?.()}
        />
      ))}
    </>
  );
}

/** Whether it holds, never by colour alone. */
export const GoalMark = ({ state }: { state: GoalState }) => {
  const Icon = STATE_ICONS[state];
  return <><Icon size={15} aria-hidden="true" />{GOAL_STATE_WORDS[state]}</>;
};

function GoalRow({ goal: { asked, found, state, place, where }, position, onShowPlace }: { goal: GoalLine; position: number | undefined } & Pick<RightPanelProps, "onShowPlace">) {
  const inCase = place.caseName ? `${where ? "in" : "In"} ${place.caseName}` : "";
  return (
    <tr data-state={state}>
      <th scope="row">
        {unbrokenText(asked)}
        {position === undefined ? null : <GoalBar position={position} state={state} />}
        {where || inCase ? <small>{unbrokenText([where, inCase].filter(Boolean).join(", "))}</small> : null}
        {place.pointMm ? <button className="text-button" type="button" onClick={() => onShowPlace?.(place)}>Show where</button> : null}
      </th>
      <td>{unbrokenText(found)}</td>
      <td><GoalMark state={state} /></td>
    </tr>
  );
}

function OpenPointBlock({ point, decides, state, canAccept, other, onOpenCheck, onReplacePart, onAccept, onWithdraw }: { point: OpenPoint; decides: boolean; state: string; canAccept: boolean; other?: OpenPoint; onOpenCheck?: () => void; onReplacePart: () => void; onAccept: (reason: string) => boolean; onWithdraw: () => void }) {
  const { id, note, blocks, acceptedReason, lapsedReason } = point;
  const ref = useRef<HTMLElement>(null);
  const [isBlank, setBlank] = useState(false);
  /** The control that was pressed goes, so the focus moves on to the one that undoes it. */
  const moveFocus = () => requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>("summary, .take-back")?.focus());
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get("reason")).trim();
    setBlank(!reason);
    if (!reason) return event.currentTarget.querySelector("textarea")!.focus();
    if (onAccept(reason)) moveFocus();
  };
  return (
    <section ref={ref} className={decides ? "result-part open-point decides" : "result-part open-point"} aria-label={POINT_TITLES[id]}>
      <div className="result-part-heading">
        <SectionTitle>{POINT_TITLES[id]}</SectionTitle>
        <span data-status={decides ? "check" : undefined}>{state}</span>
      </div>
      <p>{unbrokenText(note)}</p>
      {pointDetails(point).map((detail) => <p className="muted" key={detail}>{unbrokenText(detail)}</p>)}
      {decides && other?.acceptedReason ? <p className="muted">A study holds one accepted place. Take the other one back to accept this one.</p> : null}
      {decides && other?.blocks ? <p className="muted">Both places are open, and a study holds one accepted place. This one can be accepted once the other one is settled.</p> : null}
      <div className="open-point-actions">
        {onOpenCheck ? <button className="text-button" type="button" onClick={onOpenCheck}>See how far it reaches</button> : null}
        {blocks && id === "corner" ? <button className="text-button" type="button" onClick={onReplacePart}>Use a part with fillets</button> : null}
        {acceptedReason ? <button className="text-button take-back" type="button" onClick={() => { onWithdraw(); moveFocus(); }}>Take it back</button> : null}
        {canAccept ? (
          <details id={ACCEPT_FORM_ID}>
            <summary className="text-button">Accept…</summary>
            <form onSubmit={submit}>
              <label className="field">
                <span>Why does the stress there not matter?</span>
                <textarea name="reason" rows={3} maxLength={500} required defaultValue={lapsedReason} aria-invalid={isBlank} aria-describedby="accept-point-note" />
              </label>
              {isBlank ? <p className="field-error" role="alert">Write a reason.</p> : null}
              <p className="muted" id="accept-point-note">The reason stands in the report. It lapses when the setup changes.</p>
              <button className="secondary" type="submit">Accept this point</button>
            </form>
          </details>
        ) : null}
      </div>
    </section>
  );
}
