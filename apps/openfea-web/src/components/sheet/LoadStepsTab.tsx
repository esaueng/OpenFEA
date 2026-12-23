import { useState } from "react";
import type { StructuralResultSummary, Study } from "@openfea/schema";
import { displayUnit, toDisplayUnit } from "@openfea/units";
import { AWAY_FROM_OPEN_PLACES, formatLoadReached, formatPlasticStrain } from "../../resultAssessment";
import { LARGEST_FOLLOWED_STRAIN, judgedStrain, passesBetween } from "../../state/analysisDefinitions";
import { forCase } from "../../state/answer";
import { goalOf, valueText } from "../../state/goals";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { formatResultNumber } from "../../unitDisplay";
import { valueCurve } from "../../valueCurve";
import { ChoiceTable, headIn } from "./ChoiceTable";
import { CurveAndNumbers } from "./CurveAndNumbers";
import { ValueCurve } from "./ValueCurve";

const LIMIT_TEXT = formatPlasticStrain(LARGEST_FOLLOWED_STRAIN);

/** How far a part that can yield moves and stretches while the load comes on: a curve that starts without load, and the numbers of each step. */
export function LoadStepsTab({ study, summary: { nonlinear, solveRecord, ...summary }, caseName, isOutdated }: { study: Study; summary: StructuralResultSummary; caseName?: string; isOutdated: boolean }) {
  const { select } = useWorkspace();
  const unitSystem = useWorkspaceState(select.unitSystem);
  const resultMode = useWorkspaceState((state) => state.viewer.resultMode);
  const isEnvelope = useWorkspaceState((state) => {
    const data = select.resultData(state);
    return data?.variantRefs.find(({ id }) => id === data.activeVariantId)?.kind === "envelope";
  });
  const [pointed, setPointed] = useState<number | null>(null);
  if (isEnvelope) return <p className="sheet-empty">Each load case has load steps of its own. Choose one over the part to see them.</p>;
  if (!nonlinear?.loadStepHistory?.length || !nonlinear.plasticity) return <p className="sheet-empty">This result does not say what each load step gave. Run it again.</p>;

  const { loadStepHistory, loadFraction, plasticity: { maxPlasticStrain } } = nonlinear;
  const isWhole = loadFraction >= 1;
  const isStretched = maxPlasticStrain > LARGEST_FOLLOWED_STRAIN;
  // Of a part that gives way, steps past what the calculation can follow are no state it can be in.
  const steps = loadStepHistory.filter((step) => isWhole || step.maxPlasticStrain! <= LARGEST_FOLLOWED_STRAIN);
  const reached = isWhole ? "" : isStretched ? `Gives way at ${formatLoadReached(loadFraction)} of the load at the latest.` : `Solved up to ${formatLoadReached(loadFraction)} of the load only.`;
  const leftOut = steps.length < loadStepHistory.length ? `Steps with more than ${LIMIT_TEXT} permanent strain are left out, because they are not real.` : "";
  if (!steps.length) return <p className="sheet-empty">{`${reached} ${leftOut}`}</p>;

  const goal = isOutdated ? {} : goalOf(study);
  const strain = judgedStrain({ summary: { ...summary, nonlinear, solveRecord }, goal });
  const isAgainstStrain = strain.steps !== undefined && maxPlasticStrain > 0 && (resultMode === "plastic_strain" || (resultMode !== "displacement" && goal.maxPlasticStrain !== undefined && goal.maxDisplacementMm === undefined));
  const [kind, name, limit] = isAgainstStrain
    ? ["strain", `the permanent strain${strain.isRest ? " in the rest" : ""}`, goal.maxPlasticStrain] as const
    : ["length", "the largest movement", goal.maxDisplacementMm] as const;
  const values = isAgainstStrain ? strain.steps!.slice(0, steps.length) : steps.map(({ maxDisplacement }) => maxDisplacement);
  const shown = (value: number) => toDisplayUnit(value, kind, unitSystem);
  const units = displayUnit(kind, unitSystem).symbol;
  const loads = [0, ...steps.map((step) => 100 * step.loadFraction)];
  const xs = [0, ...values.map(shown)];
  const last = xs.length - 1;
  // A new run can take fewer steps while the pointer still rests on the curve.
  const read = pointed !== null && pointed <= last ? pointed : last;
  // Where the largest strain sits at a corner or a support edge, that of the rest says more.
  const restSteps = strain.at && solveRecord?.plasticStrain?.restSteps;
  const strainNumber = (value: number) => formatResultNumber(100 * value);
  return (
    <CurveAndNumbers
      curve={(
        <ValueCurve
          title={`Load against ${name}${forCase(caseName)}`}
          curve={valueCurve(xs, loads, { askedAlong: limit === undefined ? undefined : shown(limit), upTo: 100 })}
          xs={xs}
          xLabel={`${isAgainstStrain ? "Permanent strain" : "Largest movement"}, ${units}`}
          units="% of the load"
          index={read}
          reading={(index) => `${index ? formatPlasticStrain(steps[index - 1]!.loadFraction) : "None"} of the load: ${index ? valueText(values[index - 1]!, kind, unitSystem) : `0 ${units}`}`}
          asked={limit === undefined ? undefined : `at most ${valueText(limit, kind, unitSystem)}`}
          hasDots
          onRead={setPointed}
          onLeave={() => setPointed(null)}
        />
      )}
      note={(
        <span>
          {[
            reached,
            limit === undefined ? "" : passesBetween(steps, values, limit, valueText(limit, kind, unitSystem)),
            isWhole ? "The part shows the last step. No other has a picture." : leftOut
          ].filter(Boolean).join(" ")}
        </span>
      )}
    >
      <ChoiceTable
        label="Load steps"
        head={headIn("Load", "%")}
        columns={[
          { head: headIn("Movement", displayUnit("length", unitSystem).symbol) },
          { head: headIn("Permanent strain", "%") },
          ...(restSteps ? [{ head: headIn("In the rest", "%") }] : [])
        ]}
        rows={steps.map((step, index) => ({
          id: index + 1,
          name: formatResultNumber(100 * step.loadFraction),
          cells: [
            formatResultNumber(toDisplayUnit(step.maxDisplacement, "length", unitSystem)),
            strainNumber(step.maxPlasticStrain!),
            ...(restSteps ? [strainNumber(restSteps[index]!)] : [])
          ]
        }))}
        shownId={read}
      />
      {restSteps ? <p className="muted">{`The rest is the part ${AWAY_FROM_OPEN_PLACES}.`}</p> : null}
      {isWhole && isStretched ? <p className="muted">{`${passesBetween(steps, steps.map((step) => step.maxPlasticStrain!), LARGEST_FOLLOWED_STRAIN, LIMIT_TEXT)} Past that the part stretches more than this calculation can follow, so the numbers do not hold.`}</p> : null}
      {isWhole && !isAgainstStrain && maxPlasticStrain > 0 ? <p className="muted">Choose Permanent strain over the part to draw the load against it.</p> : null}
    </CurveAndNumbers>
  );
}
