import type { ModalResultSummary, Study, StudyGoal } from "@openfea/schema";
import { MODAL_DIRECTIONS, PROJECTED_PARTICIPATION_NOTE, massFreeToMove, massRows } from "../../modalMassParticipation";
import { awayFromBand, distanceFromBand } from "../../state/analysisDefinitions";
import { showShape } from "../../state/answerActions";
import { goalOf } from "../../state/goals";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { formatDisplayNumber } from "../../unitDisplay";
import { valueCurve } from "../../valueCurve";
import { SettingHelpTrigger } from "../panels/PanelChrome";
import { ChoiceTable, headIn } from "./ChoiceTable";
import { useWidth } from "./useWidth";

/** Where the natural frequencies of a part lie, how far from what is asked, and how much of its mass each shape moves. */
export function NaturalFrequenciesTab({ study, summary: { modes, massParticipation: mass }, isOutdated }: { study: Study; summary: ModalResultSummary; isOutdated: boolean }) {
  const workspace = useWorkspace();
  const unitSystem = useWorkspaceState(workspace.select.unitSystem);
  const shownId = useWorkspaceState((state) => (state.comparison ? null : state.viewer.modeIndex));
  const goal = isOutdated ? {} : goalOf(study);
  const { clearBandHz: band } = goal;
  const masses = mass && massRows(mass);
  const frequencies = modes.map(({ frequencyHz }) => frequencyHz);
  return (
    <div className="numbers">
      <FrequencyLine frequencies={frequencies} shown={modes.findIndex(({ modeIndex }) => modeIndex === shownId)} goal={goal} />
      <ChoiceTable
        label="Natural frequencies"
        head="Shape"
        columns={[
          { head: headIn("Frequency", "Hz") },
          ...(band ? [{ head: headIn("Away from the band", "Hz") }] : []),
          ...(mass ? [{ head: "How it moves", isText: true }, ...MODAL_DIRECTIONS.map((direction) => ({ head: `Mass along ${direction}` }))] : [])
        ]}
        rows={modes.map(({ modeIndex, frequencyHz }, index) => ({
          id: modeIndex,
          name: `Shape ${index + 1}`,
          cells: [
            formatDisplayNumber(frequencyHz),
            ...(band ? [distanceFromBand(frequencyHz, band) <= 0 ? <strong key="away" className="missed">{awayFromBand(frequencyHz, band)}</strong> : awayFromBand(frequencyHz, band)] : []),
            ...(masses ? [masses.shapes[index]?.moves ?? "–", ...MODAL_DIRECTIONS.map((_, direction) => masses.shapes[index]?.along[direction] ?? "–")] : [])
          ]
        }))}
        foot={mass ? <tr><th scope="row">Together</th><td />{band ? <td /> : null}<td>{`Of ${massFreeToMove(mass, unitSystem)} free to move`}</td>{masses?.together.map((share, index) => <td key={index} className="is-number">{share}</td>)}</tr> : undefined}
        shownId={shownId}
        onShow={(id) => showShape(workspace, Number(id))}
      />
      {mass ? <p className="muted">{`Shaking along an axis stirs the shapes that move much of the mass along it. ${mass.computedOnProjectedModel ? `${PROJECTED_PARTICIPATION_NOTE} ` : ""}`}<SettingHelpTrigger helpId="modalMassParticipation" /></p> : null}
    </div>
  );
}

const [HEIGHT, LEFT, RIGHT, LINE] = [58, 8, 24, 34];

/** The frequencies as ticks on one line, with what is asked. The table has the same as numbers. */
function FrequencyLine({ frequencies, shown, goal: { clearBandHz: band, minFrequencyHz: least } }: { frequencies: readonly number[]; shown: number; goal: StudyGoal }) {
  const [frameRef, width] = useWidth();
  const end = Math.max(...frequencies, band?.[1] ?? 0, least ?? 0) * 1.04;
  const x = (frequency: number) => LEFT + (frequency / end) * (width - LEFT - RIGHT);
  const { xTicks } = valueCurve([0, end], [0, 0]);
  const asked = band ? `Keep free: ${formatDisplayNumber(band[0])} to ${formatDisplayNumber(band[1])} Hz` : least === undefined ? null : `Asked: at least ${formatDisplayNumber(least)} Hz`;
  const from = band?.[0] ?? least ?? 0;
  const isAtEnd = x(from) > width - 190;
  return (
    <figure ref={frameRef} className="value-curve frequency-line">
      <svg width={width} height={HEIGHT} role="img" aria-label={`The natural frequencies on a line up to ${formatDisplayNumber(end)} Hz${asked ? `. ${asked}` : ""}`}>
        {band ? <rect className="curve-band" x={x(band[0])} y={LINE - 18} width={Math.max(2, x(band[1]) - x(band[0]))} height={24} /> : null}
        {!band && least !== undefined ? <g className="curve-asked"><line x1={x(least)} x2={x(least)} y1={LINE - 18} y2={LINE + 6} /></g> : null}
        {asked ? <g className="curve-asked"><text x={isAtEnd ? x(band?.[1] ?? from) : x(from)} y={11} textAnchor={isAtEnd ? "end" : "start"}>{asked}</text></g> : null}
        <g className="curve-axes">
          <line x1={LEFT} x2={width - RIGHT} y1={LINE + 6} y2={LINE + 6} />
          {xTicks.map(({ at, label }) => <text key={label} x={x(at * end)} y={HEIGHT - 3} textAnchor="middle">{label}</text>)}
          <text x={width} y={LINE + 10} textAnchor="end">Hz</text>
        </g>
        <g className="curve-lines">
          {frequencies.map((frequency, index) => <line key={index} className="curve-tick" data-shown={index === shown || undefined} x1={x(frequency)} x2={x(frequency)} y1={index === shown ? LINE - 16 : LINE - 9} y2={LINE + 6} />)}
        </g>
      </svg>
    </figure>
  );
}
