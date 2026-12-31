import type { CSSProperties } from "react";
import type { GoalState } from "../state/answer";
import "../styles/goal-bar.css";

/**
 * The gauge laid flat, for a row: missed at the left, met at the right, the goal in the middle.
 * The figure, the goal and the word for it stand beside it in text. Without a `state` nothing is said
 * of whether it holds.
 */
export function GoalBar({ position, state }: { /** As in goalGauge.ts. */ position: number; state?: GoalState }) {
  return <span className="goal-bar" data-state={state} style={{ "--at": position.toFixed(4) } as CSSProperties} aria-hidden="true"><i /></span>;
}
