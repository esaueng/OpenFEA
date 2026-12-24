import { useMemo, useState } from "react";
import type { FrequencyResponseSummary, Study } from "@openfea/schema";
import { forCase } from "../../state/answer";
import { goalOf, valueText } from "../../state/goals";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { formatResultMetric, formatResultNumber, lengthForUnits } from "../../unitDisplay";
import { responseAtModes, responseCurve } from "../../valueCurve";
import { CurveAndNumbers } from "./CurveAndNumbers";
import { headIn } from "./ChoiceTable";
import { ValueCurve } from "./ValueCurve";

/** How far a frequency response moves the part at each frequency, read from its peak until another one is pointed at. */
export function FrequenciesTab({ study, response, caseName, isOutdated }: { study: Study; response: FrequencyResponseSummary; caseName?: string; isOutdated: boolean }) {
  const { select } = useWorkspace();
  const unitSystem = useWorkspaceState(select.unitSystem);
  const limit = isOutdated ? undefined : goalOf(study).maxDisplacementMm;
  const { frequenciesHz, displacementAmplitudes: amplitudes, displacementUnits: units } = response;
  const curve = useMemo(() => responseCurve(response, limit === undefined ? undefined : lengthForUnits(limit, "mm", unitSystem).value), [response, limit, unitSystem]);
  const [pointed, setPointed] = useState<number | null>(null);
  // A new run can sweep fewer frequencies while the pointer still rests on the curve.
  const read = pointed !== null && pointed < frequenciesHz.length ? pointed : curve.peak;
  return (
    <CurveAndNumbers
      curve={(
        <ValueCurve
          title={`Largest movement of the part${forCase(caseName)}`}
          curve={curve}
          xs={frequenciesHz}
          xLabel="Frequency, Hz"
          yLabel={`Movement, ${units}`}
          index={read}
          reading={(index) => `${index === curve.peak ? "Peak " : ""}${formatResultMetric(amplitudes[index]!, units)} at ${formatResultMetric(frequenciesHz[index]!, "Hz")}`}
          asked={limit === undefined ? undefined : `at most ${valueText(limit, "length", unitSystem)}`}
          onRead={setPointed}
          onLeave={() => setPointed(null)}
        />
      )}
      note={<span>{`The part is shown at ${formatResultMetric(response.peakFrequencyHz, "Hz")} only, where it moves most.`}</span>}
    >
      {response.modeFrequenciesHz.length > 0 ? (
        <table className="sheet-table choice-table" aria-label="Movement at the natural frequencies">
          <thead><tr><th scope="col">{headIn("Natural frequency", "Hz")}</th><th scope="col" className="is-number">{headIn("Movement there", units)}</th></tr></thead>
          <tbody>
            {responseAtModes(response).map(({ frequencyHz, amplitude }, index) => (
              <tr key={index}><th scope="row">{formatResultNumber(frequencyHz)}</th><td className="is-number">{amplitude === undefined ? "Outside the range" : formatResultNumber(amplitude)}</td></tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <p className="muted">Colors for another frequency are not kept. Stress from steady loads, and fatigue, are not included.</p>
    </CurveAndNumbers>
  );
}
