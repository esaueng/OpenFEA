import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { FrequencyResponseSummary } from "@openfea/schema";
import { nearestCurvePoint, responseAtModes, responseCurve } from "../../../frequencyResponseCurve";
import { formatResultMetric } from "../../../unitDisplay";
import "../../../styles/frequency-response.css";

const VIEW = { width: 320, height: 190 };
const PLOT = { left: 44, right: 12, top: 10, bottom: 26 };
const PLOT_WIDTH = VIEW.width - PLOT.left - PLOT.right;
const PLOT_HEIGHT = VIEW.height - PLOT.top - PLOT.bottom;

/** Displacement amplitude over the swept frequencies, with a crosshair that starts on the peak. */
export function FrequencyResponseChart({ response }: { response: FrequencyResponseSummary }) {
  const curve = useMemo(() => responseCurve(response), [response]);
  const [pointed, setRead] = useState<number | null>(null);
  // A new run can sweep fewer frequencies while the pointer still rests on the chart.
  const read = pointed !== null && pointed < curve.points.length ? pointed : null;
  const titleId = useId();
  const index = read ?? curve.peak;
  const place = (point: { x: number; y: number }) => ({ x: PLOT.left + point.x * PLOT_WIDTH, y: PLOT.top + (1 - point.y) * PLOT_HEIGHT });
  const marked = place(curve.points[index]!);
  const path = curve.points.map((point, at) => {
    const { x, y } = place(point);
    return `${at ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`;
  }).join("");
  const reading = `${formatResultMetric(response.displacementAmplitudes[index]!, response.displacementUnits)} at ${formatResultMetric(response.frequenciesHz[index]!, "Hz")}`;

  function readPointer(event: PointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - bounds.left) / bounds.width) * VIEW.width;
    setRead(nearestCurvePoint(curve, (x - PLOT.left) / PLOT_WIDTH));
  }

  function readKey(event: KeyboardEvent<SVGSVGElement>) {
    const step = event.shiftKey ? 10 : 1;
    const next = event.key === "ArrowRight" ? index + step
      : event.key === "ArrowLeft" ? index - step
        : event.key === "Home" ? 0
          : event.key === "End" ? curve.points.length - 1
            : null;
    if (next === null) return;
    event.preventDefault();
    setRead(Math.max(0, Math.min(curve.points.length - 1, next)));
  }

  return (
    <figure className="frequency-response">
      <figcaption id={titleId}>
        <strong>Displacement amplitude</strong>
        <output aria-live="polite">{read === null ? `Peak ${reading}` : reading}</output>
      </figcaption>
      <svg
        viewBox={`0 0 ${VIEW.width} ${VIEW.height}`}
        role="slider"
        tabIndex={0}
        aria-labelledby={titleId}
        aria-valuemin={response.frequenciesHz[0]}
        aria-valuemax={response.frequenciesHz.at(-1)}
        aria-valuenow={response.frequenciesHz[index]}
        aria-valuetext={reading}
        onPointerMove={readPointer}
        onPointerDown={readPointer}
        onPointerLeave={() => setRead(null)}
        onKeyDown={readKey}
        onBlur={() => setRead(null)}
      >
        {curve.yTicks.map(({ at, label }) => {
          const y = PLOT.top + (1 - at) * PLOT_HEIGHT;
          return (
            <g key={label}>
              <line className="frequency-response-grid" x1={PLOT.left} x2={VIEW.width - PLOT.right} y1={y} y2={y} />
              <text x={PLOT.left - 6} y={y} textAnchor="end" dominantBaseline="middle">{label}</text>
            </g>
          );
        })}
        {curve.xTicks.map(({ at, label }) => (
          <text key={label} x={PLOT.left + at * PLOT_WIDTH} y={VIEW.height - PLOT.bottom + 14} textAnchor="middle">{label}</text>
        ))}
        <line className="frequency-response-crosshair" x1={marked.x} x2={marked.x} y1={PLOT.top} y2={PLOT.top + PLOT_HEIGHT} />
        <path className="frequency-response-curve" d={path} />
        <circle className="frequency-response-marker" cx={marked.x} cy={marked.y} r={4} />
      </svg>
      <p className="frequency-response-axis">{`Frequency (Hz) · amplitude in ${response.displacementUnits}${curve.logarithmic ? ", logarithmic scale" : ""}`}</p>
      {response.modeFrequenciesHz.length > 0 && (
        <table className="modal-participation-table" aria-label="Response at natural frequencies">
          <thead><tr><th scope="col">Natural frequency</th><th scope="col">Amplitude</th></tr></thead>
          <tbody>
            {responseAtModes(response).map(({ frequencyHz, amplitude }) => (
              <tr key={frequencyHz}>
                <th scope="row">{formatResultMetric(frequencyHz, "Hz")}</th>
                <td>{amplitude === undefined ? "Outside the sweep" : formatResultMetric(amplitude, response.displacementUnits)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </figure>
  );
}
