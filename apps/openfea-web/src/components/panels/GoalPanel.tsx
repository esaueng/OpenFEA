import { useState } from "react";
import type { StudyGoal } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";
import { displayUnit, parseQuantity, toDisplayUnit, type UnitKind } from "@openfea/units";
import { isAnalysisAnswer } from "../../state/answerRule";
import { goalLinesOf, type GoalLine } from "../../state/answerWords";
import { foundFactor, goalPositions } from "../../state/goalGauge";
import { GOALS, STARTING_GOALS, askedLabel, goalOf, isStartingGoal, type GoalKey } from "../../state/goals";
import { displayUnitText, type UnitSystem } from "../../unitDisplay";
import { GoalBar } from "../GoalBar";
import { sampleAnalysisOptionFor } from "../sampleAnalysisOptions";
import { AskSlider } from "./AskSlider";
import { HelpLabel, Panel } from "./PanelChrome";
import { QuantityBox, quantityText } from "./QuantityField";
import type { RightPanelProps } from "./RightPanelProps";
import { SafetyFactorBasisControl } from "./SafetyFactorBasisControl";
import { askFor, StoredQuantityField, useStoredText } from "./StoredField";
import { GoalMark } from "./results/GoalFindings";

type NumberGoal = Exclude<GoalKey, "clearBandHz">;

/** Shown in grey where nothing is asked, as a round number of the project's units. */
const EXAMPLES: Record<NumberGoal, number> = { safetyFactor: 2, maxDisplacementMm: 0.5, maxPlasticStrain: 0.02, minLoadFactor: 3, minFrequencyHz: 50, maxTemperatureC: 80, minTemperatureC: 5 };
const EXAMPLE_BAND = [45, 55] as const;

/** Once the material yields, how far the part moves says more than a factor against yield. */
const YIELDING_ORDER: readonly GoalKey[] = ["maxDisplacementMm", "maxPlasticStrain", "safetyFactor"];

const WHAT_TO_TYPE: Partial<Record<UnitKind, string>> = { temperature: "temperature", length: "length", frequency: "frequency", strain: "strain" };

const ABSOLUTE_ZERO_C = -273.15;

function problemOf(kind: UnitKind, value: number): string | null {
  if (kind === "temperature") return value > ABSOLUTE_ZERO_C ? null : "Enter a temperature above absolute zero, or leave the field empty.";
  return value > 0 ? null : "Enter a number above zero, or leave the field empty.";
}

/** What the study asks of the part. The last run is held against it at once: a new goal needs no new run. */
export function GoalPanel({ project, study, answer = null, judgesByMovement = false, safetyFactorBasis, resultSummary, onGoalChange, onSafetyFactorBasisChange, onStepSelect }: RightPanelProps) {
  if (study.type === "unsupported") return null;
  const goal = goalOf(study);
  const start = STARTING_GOALS[study.type];
  const { unitSystem } = project;
  const yields = study.type === "static_stress" && study.solverSettings.yielding === true;
  const { goals } = STUDY_TYPES[study.type];
  // A strain that was asked before stays in sight, so that it can be taken back.
  const keys = yields ? YIELDING_ORDER : goals.filter((key) => key !== "maxPlasticStrain" || goal.maxPlasticStrain !== undefined);
  const asksNothing = Object.keys(goal).length === 0;
  const isJudged = answer && answer.kind !== "outdated" && answer.kind !== "about" && !(isAnalysisAnswer(answer) && answer.figuresAreUnreal && answer.kind !== "no");
  const found = isJudged ? goalLinesOf(answer) : [];
  const positions = isJudged ? goalPositions(answer) : {};
  const change = (key: GoalKey, value: StudyGoal[GoalKey]) => {
    const others: StudyGoal = { ...goal };
    delete others[key];
    if (judgesByMovement && key === "maxDisplacementMm" && value !== undefined) delete others.maxPlasticStrain;
    onGoalChange?.({ ...others, ...(value === undefined ? {} : { [key]: value }) });
  };
  const startText = start?.safetyFactor ? `a safety factor of ${start.safetyFactor}` : `${start?.minLoadFactor} times the load`;
  return (
    <Panel step="goal" title="Goal" helper={yields ? "Does it carry the load once the material gives, and how far does it move?" : study.type === "static_stress" ? "What does the part have to meet, in every load case?" : sampleAnalysisOptionFor(study.type).question}>
      {keys.map((key) => (
        <div className="goal-field" data-goal={key} key={key}>
          {key === "clearBandHz"
            ? <BandField band={goal.clearBandHz} unitSystem={unitSystem} onStore={(band) => change(key, band)} />
            : <NumberField goalKey={key} value={goal[key]} found={isJudged ? foundFactor(answer, key) : undefined} unitSystem={unitSystem} onStore={(value) => change(key, value)} />}
          <FoundValue line={found.find((line) => line.key === key)} position={positions[key]} />
          {key === "maxPlasticStrain" && judgesByMovement ? <p className="muted">It goes once you enter the largest movement.</p> : null}
          {key === "safetyFactor" && safetyFactorBasis ? <SafetyFactorBasisControl basis={safetyFactorBasis} unitSystem={unitSystem} onChange={onSafetyFactorBasisChange} /> : null}
        </div>
      ))}
      {yields ? <p className="muted">That the part carries the whole load is always asked.</p> : null}
      {study.type === "harmonic_response" ? <p className="muted">A safety factor cannot be asked here yet: stress is worked out at one frequency only.</p> : null}
      {asksNothing ? (
        <>
          <p className="muted">Nothing is asked of the part. The results give the figures, without a yes or no.</p>
          {start ? <button className="secondary wide" type="button" onClick={() => onGoalChange?.({ ...start })}>Ask for {startText}</button> : null}
        </>
      ) : (
        <>
          <p className="muted">An empty field asks for nothing. {isStartingGoal(study) ? `A study starts with ${startText}; enter what your part needs. ` : ""}Changing the goal needs no new run.</p>
          <button className="secondary wide" type="button" onClick={() => onGoalChange?.({})}>Ask for nothing</button>
        </>
      )}
      {resultSummary ? <button className="secondary wide" type="button" onClick={() => onStepSelect("results")}>Back to the results</button> : null}
    </Panel>
  );
}

function FoundValue({ line, position }: { line: GoalLine | undefined; position: number | undefined }) {
  return line ? (
    <p className="goal-found" data-state={line.state}>
      <span>Found <strong>{displayUnitText(line.found)}</strong></span>
      {position === undefined ? null : <GoalBar position={position} state={line.state} />}
      <span><GoalMark state={line.state} /></span>
    </p>
  ) : null;
}

/** A factor is asked in small steps up or down from the one there is, so it has a slider as well. */
const FACTORS: ReadonlySet<NumberGoal> = new Set(["safetyFactor", "minLoadFactor"]);

function NumberField({ goalKey, value, found, unitSystem, onStore }: { goalKey: NumberGoal; value: number | undefined; /** What the last run found, of a factor. */ found?: number; unitSystem: UnitSystem; onStore: (value: number | undefined) => void }) {
  const [tried, setTried] = useState<number | null>(null);
  const { label, kind } = GOALS[goalKey];
  const example = Number(toDisplayUnit(EXAMPLES[goalKey], kind, unitSystem).toPrecision(1));
  const text = askedLabel(goalKey);
  return (
    <>
      <StoredQuantityField
        name={label}
        label={goalKey === "safetyFactor" ? <HelpLabel helpId="goalSafetyFactor">{text}</HelpLabel> : <span>{text}</span>}
        what={WHAT_TO_TYPE[kind] ?? "number"}
        kind={kind}
        value={tried ?? value}
        unitSystem={unitSystem}
        example={`${example} ${displayUnit(kind, unitSystem).symbol}`.trim()}
        placeholder={`e.g. ${example}`}
        optional
        check={(stored) => problemOf(kind, stored)}
        onStore={onStore}
      />
      {FACTORS.has(goalKey) && value !== undefined ? <AskSlider name={label} asked={value} found={found} onTry={setTried} onStore={onStore} /> : null}
    </>
  );
}

/** Two frequencies that are stored together. */
function BandField({ band, unitSystem, onStore }: { band: StudyGoal["clearBandHz"]; unitSystem: UnitSystem; onStore: (band: StudyGoal["clearBandHz"]) => void }) {
  const name = GOALS.clearBandHz.label;
  const shown = [0, 1].map((end) => quantityText(band?.[end], "frequency", unitSystem));
  const field = useStoredText({
    name,
    stored: band,
    shown,
    read(texts) {
      const unread = texts.findIndex((text) => text.trim() && !/\d/.test(text));
      if (unread >= 0) return { at: unread, problem: askFor("frequency", `${EXAMPLE_BAND[unread]} Hz`) };
      const [from, to] = texts.map((text) => parseQuantity(text, "frequency", unitSystem));
      if (!from!.ok && from!.empty && !to!.ok && to!.empty) return band ? { store: () => onStore(undefined) } : null;
      if (!from!.ok) return { at: 0, problem: from!.empty ? "Type the lower end too." : from!.error };
      if (!to!.ok) return { at: 1, problem: to!.empty ? "Type the upper end too." : to!.error };
      if (from!.stored < 0) return { at: 0, problem: "A frequency cannot be below zero." };
      if (from!.stored >= to!.stored) return { at: 1, problem: "The upper end has to be above the lower one." };
      return band && from!.stored === band[0] && to!.stored === band[1] ? null : { store: () => onStore([from!.stored, to!.stored]) };
    }
  });
  return (
    <div className="goal-band" role="group" aria-label={name} {...field.group}>
      <span className="goal-band-name" aria-hidden="true">{name}</span>
      {(["Lower end", "Upper end"] as const).map((label, end) => (
        <QuantityBox key={label} aria-label={label} text={field.texts[end]!} kind="frequency" unitSystem={unitSystem} placeholder={`e.g. ${EXAMPLE_BAND[end]}`} error={field.problem !== null && field.problemAt === end} onText={(text) => field.setText(end, text)} />
      ))}
      {field.problem ? <p className="field-error" role="alert">{field.problem}</p> : null}
    </div>
  );
}
