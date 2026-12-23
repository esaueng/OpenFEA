import { Check, Contrast, X, type LucideIcon } from "lucide-react";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import type { StressRegion } from "@openfea/schema";
import type { Answer, GoalResult, GoalState, OpenPoint, OpenPointId } from "../../../state/answer";
import { ACCEPT_FORM_ID } from "../../../state/answerActions";
import { displayUnitText } from "../../../unitDisplay";
import { SectionTitle } from "../PanelChrome";
import type { RightPanelProps } from "../RightPanelProps";

const STATES: Record<GoalState, { icon: LucideIcon; word: string }> = {
  met: { icon: Check, word: "Met" },
  missed: { icon: X, word: "Missed" },
  open: { icon: Contrast, word: "Open" }
};

const POINT_TITLES: Record<OpenPointId, string> = { corner: "Sharp inside corner", held_edge: "Edge of the held face" };
const PLACES: Record<StressRegion, string> = { corner: "At the inside corner", held_edge: "At the edge of the held face", rest: "" };

/** What the goal asks against what the run found, and the places that stand between the two. `children` follow the table. */
export function GoalFindings({ answer, onStepSelect, onShowPlace, onAcceptPoint, onWithdrawAcceptance, children }: { answer: Answer; children?: ReactNode } & Pick<RightPanelProps, "onStepSelect" | "onShowPlace" | "onAcceptPoint" | "onWithdrawAcceptance">) {
  const { goals, openPoints, meshes } = answer;
  const reasons = answer.reasons.filter((reason) => reason !== meshes?.detail && !openPoints.some(({ note }) => note.startsWith(reason)));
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
              {goals.map((goal) => <GoalRow key={goal.quantity} goal={goal} answer={answer} onShowPlace={onShowPlace} />)}
            </tbody>
          </table>
        ) : <SectionTitle>Goal</SectionTitle>}
        {children}
        {reasons.map((reason) => <p className="muted" key={reason}>{displayUnitText(reason)}</p>)}
        <button className="text-button" type="button" onClick={() => onStepSelect("goal")}>{answer.isStartingGoal ? "Set your own goal" : "Change the goal"}</button>
      </section>
      {openPoints.map((point) => (
        <OpenPointBlock
          key={point.id}
          point={point}
          decides={point.blocks && answer.kind === "undecided"}
          state={point.acceptedReason ? "Accepted" : point.blocks ? "Open" : goals.length ? "Not in the way" : "Left out"}
          canAccept={answer.next.some((action) => action.id === "accept" && action.point === point.id)}
          onReplacePart={() => onStepSelect("model")}
          onAccept={(reason) => onAcceptPoint?.(point.id, reason)}
          onWithdraw={() => onWithdrawAcceptance?.()}
        />
      ))}
    </>
  );
}

function GoalRow({ goal, answer, onShowPlace }: { goal: GoalResult; answer: Answer } & Pick<RightPanelProps, "onShowPlace">) {
  const { quantity, asked, found, state, place } = goal;
  const { icon: Icon, word } = STATES[state];
  const leftOut = answer.openPoints.map(({ id }) => POINT_TITLES[id].toLowerCase()).join(" and ");
  const where = place.region === "rest" && leftOut ? `Away from the ${leftOut}` : place.region ? PLACES[place.region] : "";
  const inCase = place.caseName ? `${where ? "in" : "In"} ${place.caseName}` : "";
  return (
    <tr data-state={state}>
      <th scope="row">
        {quantity === "safety_factor" ? "Safety factor, at least" : "Movement, at most"} {displayUnitText(asked)}
        {where || inCase ? <small>{[where, inCase].filter(Boolean).join(", ")}</small> : null}
        {place.pointMm ? <button className="text-button" type="button" onClick={() => onShowPlace?.(place)}>Show where</button> : null}
      </th>
      <td>{displayUnitText(found)}</td>
      <td><Icon size={15} aria-hidden="true" />{word}</td>
    </tr>
  );
}

function OpenPointBlock({ point, decides, state, canAccept, onReplacePart, onAccept, onWithdraw }: { point: OpenPoint; decides: boolean; state: string; canAccept: boolean; onReplacePart: () => void; onAccept: (reason: string) => void; onWithdraw: () => void }) {
  const { id, note, blocks, leftOutWithin, acceptedReason, lapsedReason } = point;
  const ref = useRef<HTMLElement>(null);
  const [isBlank, setBlank] = useState(false);
  /** The control that was pressed goes, so the focus moves on to the one that undoes it. */
  const moveFocus = () => requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>("summary, .take-back")?.focus());
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get("reason")).trim();
    setBlank(!reason);
    if (!reason) return event.currentTarget.querySelector("textarea")!.focus();
    onAccept(reason);
    moveFocus();
  };
  return (
    <section ref={ref} className={decides ? "result-part open-point decides" : "result-part open-point"} aria-label={POINT_TITLES[id]}>
      <div className="result-part-heading">
        <SectionTitle>{POINT_TITLES[id]}</SectionTitle>
        <span data-status={decides ? "check" : undefined}>{state}</span>
      </div>
      <p>{displayUnitText(note)}</p>
      {leftOutWithin ? <p className="muted">Stress within {displayUnitText(leftOutWithin)} of it is left out.</p> : null}
      {lapsedReason ? <p className="muted">You accepted it for a setup that has changed since: {lapsedReason}</p> : null}
      <div className="open-point-actions">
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
