import { useState } from "react";
import type { StructuralResultSummary, Study } from "@openfea/schema";
import { AWAY_FROM_OPEN_PLACES } from "../../resultAssessment";
import { loadStepsOf } from "../../state/analysisTables";
import { forCase } from "../../state/answer";
import { goalOf } from "../../state/goals";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { formatResultNumber } from "../../unitDisplay";
import { ChoiceTable, headIn } from "./ChoiceTable";
import { CurveAndNumbers } from "./CurveAndNumbers";
import { ValueCurve } from "./ValueCurve";

/** How far a part that can yield moves and stretches while the load comes on: a curve that starts without load, and the numbers of each step. */
export function LoadStepsTab({ study, summary, caseName, isOutdated }: { study: Study; summary: StructuralResultSummary; caseName?: string; isOutdated: boolean }) {
  const { select } = useWorkspace();
  const unitSystem = useWorkspaceState(select.unitSystem);
  const resultMode = useWorkspaceState((state) => state.viewer.resultMode);
  const isEnvelope = useWorkspaceState((state) => {
    const data = select.resultData(state);
    return data?.variantRefs.find(({ id }) => id === data.activeVariantId)?.kind === "envelope";
  });
  const [pointed, setPointed] = useState<number | null>(null);
  if (isEnvelope) return <p className="sheet-empty">Each load case has load steps of its own. Choose one over the part to see them.</p>;
  const goal = isOutdated ? {} : goalOf(study);
  const read = loadStepsOf(summary, goal, unitSystem, resultMode === "plastic_strain" || (resultMode !== "displacement" && goal.maxPlasticStrain !== undefined && goal.maxDisplacementMm === undefined));
  if (!read) return <p className="sheet-empty">This result does not say what each load step gave. Run it again.</p>;
  const { steps, columns, isWhole, xs, reached, leftOut, tooFar } = read;
  if (!steps.length) return <p className="sheet-empty">{`${reached} ${leftOut}`}</p>;
  const last = xs.length - 1;
  // A new run can take fewer steps while the pointer still rests on the curve.
  const at = pointed !== null && pointed <= last ? pointed : last;
  return (
    <CurveAndNumbers
      curve={(
        <ValueCurve
          title={`Load against ${read.name}${forCase(caseName)}`}
          curve={read.curve}
          xs={xs}
          xLabel={read.xLabel}
          units="% of the load"
          index={at}
          reading={read.reading}
          asked={read.asked}
          hasDots
          onRead={setPointed}
          onLeave={() => setPointed(null)}
        />
      )}
      note={(
        <span>
          {[reached, read.passes, isWhole ? "The part shows the last step. No other has a picture." : leftOut].filter(Boolean).join(" ")}
        </span>
      )}
    >
      <ChoiceTable
        label="Load steps"
        head={headIn("Load", "%")}
        columns={columns.map(({ name, units }) => ({ head: headIn(name, units) }))}
        rows={steps.map((step, index) => ({ id: index + 1, name: formatResultNumber(100 * step.loadFraction), cells: columns.map(({ cell }) => cell(step)) }))}
        shownId={at}
      />
      {read.hasRest ? <p className="muted">{`The rest is the part ${AWAY_FROM_OPEN_PLACES}.`}</p> : null}
      {tooFar ? <p className="muted">{tooFar}</p> : null}
      {isWhole && !read.isAgainstStrain && read.hasStrain ? <p className="muted">Choose Permanent strain over the part to draw the load against it.</p> : null}
    </CurveAndNumbers>
  );
}
