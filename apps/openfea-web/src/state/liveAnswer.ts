import type { Load, Study } from "@openfea/schema";
import { fromDisplayUnit, toDisplayUnit, type UnitKind } from "@openfea/units";
import { capitalize } from "../textCase";
import { formatLength, type UnitSystem } from "../unitDisplay";
import type { LiveRefusal, OpenRegionId } from "../workers/liveProtocol";
import { factorText, forCase, goalResult, judgedPlaceText, leftOutText, YIELDS } from "./answer";
import type { StripAction } from "./answerActions";
import type { Strip } from "./answerStrip";
import { entryName, pullableQuantity, storedQuantity } from "./entryCommands";
import { goalOf, valueText } from "./goals";
import type { LiveFigures, LiveLimit } from "./liveFigures";

/** What the unit loads of the open study add up to at the size on screen. Never a run: it is not stored, and says no more than "so far". */
export interface LiveAnswer {
  figures: LiveFigures;
  /** The size of the open load at which the goal is only just met, in the unit it is stored in. */
  holdsTo?: LiveLimit & { text: string; isPassed: boolean };
}

/** Three digits, and never more than the load may really be. */
export function holdsToText(size: number, kind: UnitKind, unitSystem: UnitSystem): string {
  const shown = toDisplayUnit(size, kind, unitSystem);
  const step = 10 ** (Math.floor(Math.log10(shown)) - 2);
  return valueText(fromDisplayUnit(Math.floor(shown / step + 1e-9) * step, kind, unitSystem), kind, unitSystem);
}

export function liveAnswerFor(figures: LiveFigures, holdsTo: LiveLimit | undefined, size: number, load: Load | undefined, unitSystem: UnitSystem, /** What the answer on screen judges and these figures leave out. */ settled: readonly OpenRegionId[] = []): LiveAnswer {
  const quantity = load && pullableQuantity(load);
  const isPassed = holdsTo !== undefined && size > holdsTo.size;
  // Where the load holds the part against another one, less of it can miss the goal too.
  const isSaid = holdsTo !== undefined && quantity && (isPassed || figures.state !== "misses") && !holdsTo.leftOut.some((place) => settled.includes(place));
  return { figures, ...(isSaid ? { holdsTo: { ...holdsTo, text: holdsToText(holdsTo.size, quantity.kind, unitSystem), isPassed } } : {}) };
}

/** Why the answer cannot follow a load. */
const REFUSALS: Record<LiveRefusal, string> = {
  nonlinear: "The answer cannot follow the load, because parts can separate or the material can yield. Run again for the new answer.",
  too_large: "The answer cannot follow the load, because the mesh is too large to keep it ready. Run again for the new answer.",
  failed: "The answer cannot follow the load. Run again for the new answer."
};

export interface LiveStripInput {
  study: Study;
  unitSystem: UnitSystem;
  answer: LiveAnswer | null;
  isSolving: boolean;
  refusal: LiveRefusal | null;
  /** What the last run said, and of which load. */
  before: string | null;
  /** Whether a load has another size on screen than in the study. */
  isPulled: boolean;
  /** Whether the part shows a result of the last run that does not follow the load. */
  showsLastRun?: boolean;
  runs: StripAction;
}

/** The strip while a load is not the one of the last run. Null where there is nothing to say but that it is not. */
export function liveStrip({ study, unitSystem, answer, isSolving, refusal, before, isPulled, showsLastRun = false, runs }: LiveStripInput): Strip | null {
  if (answer) return { ...figuresStrip(study, answer, unitSystem, showsLastRun), actions: [runs] };
  if (!before || !(isSolving || isPulled)) return null;
  return {
    sign: "before",
    sentence: before,
    ...(isSolving ? { progress: { text: "Working out what the new load does." } } : { reason: refusal ? REFUSALS[refusal] : "Run again for the answer to the new load." }),
    actions: [runs]
  };
}

const WORDS = { holds: { sign: "holding", word: "Holds so far" }, misses: { sign: "missed", word: "Misses your goal" } } as const;

function figuresStrip(study: Study, { figures, holdsTo }: LiveAnswer, unitSystem: UnitSystem, showsLastRun: boolean): Omit<Strip, "actions"> {
  const { state, safetyFactor, movementMm, leftOut, isBeyondYield } = figures;
  const { safetyFactor: asked, maxDisplacementMm: limitMm } = goalOf(study);
  const chosen = (study.type === "static_stress" && study.judgedFromMm) || {};
  const lengthText = (value: number) => formatLength(value, "mm", unitSystem);
  const away = leftOut.length ? ` ${judgedPlaceText(leftOut.map((id) => ({ id, ...(chosen[id] ? { judgedFrom: { mm: chosen[id], text: lengthText(chosen[id]) } } : {}) })))}` : "";
  const factor = safetyFactor && (asked === undefined ? { found: factorText(safetyFactor.value) } : goalResult("safety_factor", safetyFactor.value, asked, factorText, {}));
  const moves = limitMm === undefined ? { found: lengthText(movementMm.value) } : goalResult("movement", movementMm.value, limitMm, lengthText, {});
  const text = [
    ...(factor ? [`Safety factor ${factor.found}${away}${forCase(safetyFactor.caseName)}${asked === undefined ? "" : `, asked ${asked}`}.`] : []),
    `Moves ${moves.found}${forCase(movementMm.caseName)}${limitMm === undefined ? "" : `, allowed ${lengthText(limitMm)}`}.`
  ].join(" ");
  const reason = holdsTo ? holdsToSentence(holdsTo) : isBeyondYield ? YIELDS : undefined;
  const noted = leftOut.length ? leftOutText(leftOut.map((id) => ({ id }))) : undefined;
  const asks = (found: string, limit: string | undefined, word: string) => (limit === undefined ? found : `${found}, ${limit} ${word}`);
  const briefly = holdsTo ? `${state === "misses" ? "holds " : ""}to ${holdsTo.text}` : factor ? `safety factor ${factor.found}` : `moves ${moves.found}`;
  return {
    ...(state === "open" ? {} : WORDS[state]),
    brief: `${state === "open" ? capitalize(briefly) : briefly}${noted ? `, ${noted} left out` : ""}`,
    figures: [
      ...(holdsTo ? [{ name: "Holds to", value: holdsTo.text }] : []),
      ...(factor ? [{ name: "Safety factor", value: asks(`${factor.found}${forCase(safetyFactor.caseName)}`, asked?.toString(), "asked") }] : []),
      { name: "Moves", value: asks(`${moves.found}${forCase(movementMm.caseName)}`, limitMm === undefined ? undefined : lengthText(limitMm), "allowed") },
      ...(noted ? [{ name: "Left out", value: capitalize(noted) }] : [])
    ],
    sentence: `This follows the load.${showsLastRun ? " The part still shows the last run." : ""} Run it for the answer.`,
    progress: { text },
    ...(reason ? { reason } : {})
  };
}

export const holdsToSentence = ({ text, leftOut }: Pick<NonNullable<LiveAnswer["holdsTo"]>, "text" | "leftOut">) => `Holds to ${text}${leftOut.length ? `, ${leftOutText(leftOut.map((id) => ({ id })))} left out` : ""}.`;

/** What the last run said and at which size of the open load, for as long as another size has no answer. */
export function answerAtSize(study: Study, load: Load, statement: string, unitSystem: UnitSystem): string | null {
  const pullable = pullableQuantity(load);
  const stored = storedQuantity(load, "value");
  if (!pullable || stored === undefined) return null;
  const size = valueText(stored, pullable.kind, unitSystem);
  return `${study.loads.length > 1 ? `With ${entryName(study, { kind: "load", id: load.id })} at` : "At"} ${size}: ${statement}`;
}
