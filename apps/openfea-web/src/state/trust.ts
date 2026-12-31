import { assessResultQuality, sourceLine, type QualityStatus, type ResultQualityInput } from "../resultQuality";
import type { AnalysisButton, CheckState } from "./analysisDefinitions";
import { isAnalysisAnswer, type StudyAnswer } from "./answerRule";

export type TrustStatus = QualityStatus | "assumed" | "info";

export interface TrustLine {
  id: string;
  label: string;
  value: string;
  status: TrustStatus;
  /** What the value means and what can be done about it. */
  detail: string;
  button?: AnalysisButton;
}

/** The list "Can it be trusted?". */
export interface Trust {
  status: QualityStatus;
  headline: string;
  lines: readonly TrustLine[];
}

export const TRUST_LABELS: Record<TrustStatus, string> = { concern: "Concern", check: "Check", assumed: "Assumed", info: "Good to know", pass: "Pass" };

/** From the first a reader has to see to the last. */
export const TRUST_ORDER: readonly TrustStatus[] = ["concern", "check", "assumed", "info", "pass"];

const STATUSES: Record<CheckState, TrustStatus> = { ok: "pass", info: "info", assumed: "assumed", open: "check", concern: "concern" };

/** What the word of the answer rests on; where the answer keeps no checks of its own, what the solve recorded. */
export function trustOf(input: TrustInput): Trust {
  const trust = judgedTrust(input);
  // Last of those that passed: a computed result is what everybody expects.
  return trust.lines.some(({ id }) => id === "source") ? trust : { ...trust, lines: [...trust.lines, sourceLine(input.summary, "pass")] };
}

type TrustInput = Omit<ResultQualityInput, "meshes" | "yields"> & { answer: StudyAnswer | null };

function judgedTrust({ answer, ...input }: TrustInput): Trust {
  if (!answer || !isAnalysisAnswer(answer)) return assessResultQuality({ ...input, meshes: answer?.meshes, yields: answer?.yields });
  if (!answer.checks.length) return assessResultQuality(input);
  const lines: TrustLine[] = [
    // An estimate has no word that rests on checks, so what it is stands first.
    ...(answer.kind === "about" ? assessResultQuality(input).lines : []),
    ...answer.checks.map(({ state, ...check }) => ({ ...check, status: STATUSES[state] }))
  ];
  const count = (...statuses: TrustStatus[]) => lines.filter(({ status }) => statuses.includes(status)).length;
  const open = count("concern", "check");
  const assumed = count("assumed");
  return {
    status: count("concern") ? "concern" : open + assumed ? "check" : "pass",
    headline: [open ? `${open} to check` : "", assumed ? `${assumed} assumed` : ""].filter(Boolean).join(", ") || "Nothing open",
    lines
  };
}
