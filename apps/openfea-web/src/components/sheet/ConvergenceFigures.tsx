import { convergenceDisplacements, type MeshConvergenceRecord, type MeshConvergenceRung } from "@openfea/schema";
import { EXTRAPOLATION_NOTE, analyzeConvergence, describeConvergence, formatConvergenceValue, formatPercent, inconclusiveAdvice, statedEstimate } from "../../meshConvergenceAnalysis";
import type { OpenPointId } from "../../state/answer";
import { stressBeyond } from "../../stressCurve";
import { capitalize } from "../../textCase";
import { formatDisplayNumber, formatLength, formatStress, lengthForUnits, stressForUnits, type UnitSystem } from "../../unitDisplay";
import { spreadLabels, ticksUpTo, type StressLine } from "./stressLines";

/** What each mesh of a check found. `around` adds the stress at a place and from the distance on, the same values as the lines of the chart. */
export function MeshTable({ record, shownNodes, around, unitSystem }: { record: MeshConvergenceRecord; /** Of the mesh of the result on the part. */ shownNodes?: number; around?: { place: OpenPointId; lines: readonly StressLine[]; fromMm: number }; unitSystem: UnitSystem }) {
  const count = (value: number | undefined) => value?.toLocaleString() ?? "--";
  const stresses = around ? [
    { name: around.place === "corner" ? "At the corner" : "At the edge", of: ({ own }: StressLine) => own },
    ...(around.fromMm > 0 ? [{ name: `From ${formatLength(around.fromMm, "mm", unitSystem)} on`, of: ({ curve }: StressLine) => stressBeyond(curve, around.fromMm).stress }] : [])
  ] : [];
  return (
    <div className="table-scroll" tabIndex={0} role="group" aria-label="Meshes of the check">
      <table className="sheet-table" aria-label="Meshes of the check">
        <thead>
          <tr>
            <th scope="col">Mesh</th>
            {["Nodes", "Elements", "Element size", "DOF", "Free DOF", "Movement", "Highest stress"].map((name) => <th key={name} scope="col" className="is-number">{name}</th>)}
            {stresses.map(({ name }) => <th key={name} scope="col" className="is-number">{name}</th>)}
          </tr>
        </thead>
        <tbody>
          {record.rungs.map((rung) => {
            const line = around?.lines.find(({ nodes }) => nodes === rung.actualNodeCount);
            return (
              <tr key={rung.requestedPreset}>
                <th scope="row">{capitalize(rung.requestedPreset)}{shownNodes !== undefined && rung.actualNodeCount === shownNodes ? <small>shown on the part</small> : null}</th>
                <td className="is-number">{count(rung.actualNodeCount)}</td>
                <td className="is-number">{count(rung.actualElementCount)}{rung.elementType ? <small>{rung.elementType}</small> : null}</td>
                <td className="is-number">{figure(rung.actualMeshSizeMm, "mm", unitSystem)}</td>
                <td className="is-number">{count(rung.totalDofs)}</td>
                <td className="is-number">{count(rung.freeDofs)}</td>
                {rung.status === "complete" ? (
                  <>
                    <td className="is-number">{figure(rung.maxDisplacement ?? rung.probeDisplacement, rung.displacementUnits, unitSystem)}</td>
                    <td className="is-number">{figure(rung.rawElementPeakVonMises, rung.stressUnits, unitSystem, stressForUnits)}</td>
                    {stresses.map(({ name, of }) => <td key={name} className="is-number">{line ? formatStress(of(line), line.units, unitSystem) : "--"}</td>)}
                  </>
                ) : <td colSpan={2 + stresses.length}>{rung.skipReason ?? capitalize(rung.status)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The verdicts of the whole part, and what they rest on. */
export function ConvergenceFigures({ record, unitSystem }: { record: MeshConvergenceRecord; unitSystem: UnitSystem }) {
  const { displacement, peak_stress: stress } = analyzeConvergence(record);
  const advice = inconclusiveAdvice(record);
  const site = record.rungs.findLast(({ status }) => status === "complete")?.peakStressSite;
  const probed = record.rungs.filter(({ status, probeDisplacement, maxDisplacement }) => status === "complete" && probeDisplacement !== undefined && maxDisplacement !== undefined);
  const probeProblem = record.rungs.find(({ probeSkipReason }) => probeSkipReason)?.probeSkipReason;
  const rows = [displacement, stress];
  const hasEstimate = rows.some((row) => statedEstimate(row) !== undefined);
  return (
    <>
      <div className="table-scroll" tabIndex={0} role="group" aria-label="How the values settle">
        <table className="sheet-table" aria-label="How the values settle">
          <thead><tr><th scope="col">Whole part</th>{["Fine mesh", "Change in last step", "Observed order", "Mesh-independent estimate"].map((name) => <th key={name} scope="col" className="is-number">{name}</th>)}</tr></thead>
          <tbody>
            {rows.map((row) => {
              const estimate = statedEstimate(row);
              return (
                <tr key={row.quantity} data-verdict={row.verdict}>
                  <th scope="row">{row.label}<small>{describeConvergence(row, unitSystem, row === stress ? site : undefined)}</small></th>
                  <td className="is-number">{row.values.length === 3 ? formatConvergenceValue(row, row.values[2]!, unitSystem) : "--"}</td>
                  <td className="is-number">{row.lastChange !== undefined ? formatPercent(row.lastChange) : "--"}</td>
                  <td className="is-number">{row.observedOrder?.toFixed(1) ?? "--"}</td>
                  <td className="is-number">{estimate !== undefined ? formatConvergenceValue(row, estimate, unitSystem) : "--"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {advice ? <p className="muted">{advice.message}</p> : null}
      {hasEstimate ? <p className="muted">{EXTRAPOLATION_NOTE}</p> : null}
      {probed.length ? <p className="muted">{`Movement at the tracked point: ${probed.map(({ probeDisplacement, displacementUnits }) => figure(probeDisplacement, displacementUnits, unitSystem)).join(", ")}.`}</p> : null}
      {probeProblem ? <p data-status="check">{probeProblem}</p> : null}
    </>
  );
}

const WIDTH = 560;
const HEIGHT = 200;
const [LEFT, RIGHT, TOP, BOTTOM] = [50, 420, 18, 164];

/** Movement and highest stress of each mesh as shares of the finest one, so that both read on one scale. */
export function ConvergenceChart({ record, unitSystem }: { record: MeshConvergenceRecord; unitSystem: UnitSystem }) {
  const solved = record.rungs.filter((rung): rung is MeshConvergenceRung & { totalDofs: number; rawElementPeakVonMises: number } => rung.status === "complete" && rung.totalDofs !== undefined && rung.rawElementPeakVonMises !== undefined);
  const movements = convergenceDisplacements(solved);
  if (!solved.length || !movements) return null;
  const series = [
    { id: "movement", label: "Movement", values: movements },
    { id: "stress", label: "Highest stress", values: solved.map((rung) => rung.rawElementPeakVonMises) }
  ].filter(({ values }) => values.at(-1)! > 0).map((one) => ({ ...one, shares: one.values.map((value) => (value / one.values.at(-1)!) * 100) }));
  const end = Math.max(110, ...series.flatMap(({ shares }) => shares.map((share) => share * 1.05)));
  const largest = solved.at(-1)!.totalDofs * 1.02;
  const x = (dofs: number) => LEFT + (dofs / largest) * (RIGHT - LEFT);
  const y = (share: number) => BOTTOM - (share / end) * (BOTTOM - TOP);
  const labelAt = spreadLabels(series.map(({ shares }) => y(shares.at(-1)!)), 15, BOTTOM);
  const exact = (id: string, rung: (typeof solved)[number], value: number) => (id === "stress" ? formatStress(value, rung.stressUnits ?? "MPa", unitSystem) : figure(value, rung.displacementUnits, unitSystem));
  return (
    <figure className="stress-curve">
      <figcaption><strong>Movement and highest stress by mesh, in percent of the finest</strong></figcaption>
      <svg className="convergence-chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label="Movement and highest stress of each mesh in percent of the finest one. The table below has the values.">
        <g className="curve-axes">
          {ticksUpTo(end, 4).map((tick) => <g key={tick}><line x1={LEFT} x2={RIGHT} y1={y(tick)} y2={y(tick)} /><text x={LEFT - 6} y={y(tick) + 4} textAnchor="end">{`${tick}%`}</text></g>)}
          {solved.map(({ totalDofs, requestedPreset }) => <text key={requestedPreset} x={x(totalDofs)} y={BOTTOM + 16} textAnchor="middle">{capitalize(requestedPreset)}</text>)}
          <text x={RIGHT} y={HEIGHT - 3} textAnchor="end">Degrees of freedom</text>
        </g>
        <g className="curve-lines">
          {series.map(({ id, label, values, shares }, index) => (
            <g key={id} data-series={id}>
              <polyline points={solved.map(({ totalDofs }, at) => `${x(totalDofs)},${y(shares[at]!)}`).join(" ")} strokeDasharray={id === "stress" ? "6 4" : undefined} />
              {solved.map((rung, at) => {
                const [cx, cy] = [x(rung.totalDofs), y(shares[at]!)];
                const title = <title>{`${label}, ${rung.requestedPreset} mesh: ${exact(id, rung, values[at]!)}, ${formatDisplayNumber(shares[at]!)}% of the finest`}</title>;
                return id === "stress" ? <rect key={rung.requestedPreset} x={cx - 4} y={cy - 4} width="8" height="8">{title}</rect> : <circle key={rung.requestedPreset} cx={cx} cy={cy} r="4.5">{title}</circle>;
              })}
              <text x={RIGHT + 10} y={labelAt[index]! + 4}>{label}</text>
            </g>
          ))}
        </g>
      </svg>
    </figure>
  );
}

/** Four significant figures, so that meshes that differ in the fourth do not read as equal. */
function figure(value: number | undefined, units: string | undefined, unitSystem: UnitSystem, convert = lengthForUnits): string {
  if (value === undefined || !units || !Number.isFinite(value)) return "--";
  const converted = convert(value, units, unitSystem);
  const { value: shown } = converted;
  const text = Math.abs(shown) >= 1000 ? shown.toLocaleString(undefined, { maximumFractionDigits: 0 }) : shown !== 0 && Math.abs(shown) < 0.001 ? shown.toExponential(3) : shown.toPrecision(4);
  return `${text} ${converted.units}`;
}
