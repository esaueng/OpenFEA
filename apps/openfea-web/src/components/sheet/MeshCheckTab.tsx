import { AlertTriangle, ScanLine, X } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { isStructuralResultSummary, type MeshConvergenceRecord, type StructuralResultSummary } from "@openfea/schema";
import { CHECK_FROM_FILE_NOTE, solvedLoadCaseId, solverFrameExtentsMm } from "../../meshConvergence";
import { analyzeRegionStress, convergenceHeadline, formatPercent, inconclusiveAdvice } from "../../meshConvergenceAnalysis";
import { CURVE_REACH } from "../../peakStressSite";
import { factorText, judgedPeakOf, type OpenPointId } from "../../state/answer";
import { answerButtons, doAnswerAction, type StripAction } from "../../state/answerActions";
import { closingAction } from "../../state/answerStrip";
import { NAMES_IN_TEXT, POINT_TITLES } from "../../state/answerWords";
import { missingText } from "../../state/gaps";
import { meshCheckOf, type StaticStudy } from "../../state/meshCheck";
import { IN_SHEET } from "../../state/openEdits";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { isSolverRunning } from "../../state/workspaceState";
import { meshesAgreeFromMm } from "../../stressCurve";
import { formatDisplayNumber, formatLength, formatStress, lengthForUnits, type UnitSystem } from "../../unitDisplay";
import { QuantityField } from "../panels/QuantityField";
import { useOpenEdit } from "../panels/useOpenEdit";
import { ConvergenceChart, ConvergenceFigures, MeshTable } from "./ConvergenceFigures";
import { JudgeField } from "./JudgeField";
import { StressCurveChart } from "./StressCurveChart";
import { comparedMeshes, stressLines, type StressLine } from "./stressLines";

const PLACES: readonly OpenPointId[] = ["corner", "held_edge"];

/** From where on the stress of a static study can be relied on, and what finer meshes say of it. */
export function MeshCheckTab({ study }: { study: StaticStudy }) {
  const workspace = useWorkspace();
  const { select, edits, runs, meshes, documents, viewer } = workspace;
  const project = useWorkspaceState((state) => state.document.project)!;
  const displayModel = useWorkspaceState((state) => state.document.displayModel)!;
  const data = useWorkspaceState((state) => (select.resultsOutdatedBy(state) ? null : select.resultData(state)));
  const answer = useWorkspaceState(select.staticAnswer);
  const basisFactor = useWorkspaceState((state) => select.safetyFactorBasis(state)?.factor ?? 1);
  const live = useWorkspaceState((state) => state.viewer.judgeLine);
  useEffect(() => () => viewer.setViewer({ judgeLine: null }), [viewer]);
  const { unitSystem } = project;

  // A case chosen here holds until the part shows another one.
  const shownId = data?.activeVariantId ?? "";
  const [chosen, setChosen] = useState<{ id: string; shownId: string }>();
  const variants = data?.variants ?? [];
  const shown = variants.find(({ id }) => id === shownId);
  const deciding = variants.find(({ id }) => id === answer?.judgedStress?.place.variantId);
  const followed = shown?.kind === "envelope" ? deciding : shown;
  const optionId = chosen?.shownId === shownId ? chosen.id : solvedLoadCaseId(study, followed);
  const { cases, caseId, record, current } = meshCheckOf({ project, study, displayModel, chosenId: optionId });
  const variant = variants.find((item) => solvedLoadCaseId(study, item) === caseId);
  // What a check found for another setup says nothing about the study as it is.
  const check = current ? record : undefined;
  const summary = variants.length ? variant?.summary : solvedLoadCaseId(study, undefined) === caseId ? data?.summary : undefined;
  const run = summary && isStructuralResultSummary(summary) ? summary : undefined;

  const linesOf = useMemo(() => Object.fromEntries(PLACES.map((place) => [place, stressLines(place, check, run)])) as Record<OpenPointId, StressLine[]>, [check, run]);
  const places = PLACES.filter((place) => linesOf[place].length);
  const [view, setView] = useState<OpenPointId | "part">();
  const isMovable = (place: OpenPointId) => run !== undefined && Boolean(answer?.openPoints.some(({ id }) => id === place) || answer?.judgedAtPlace?.includes(place));
  const views = check ? [...places, "part" as const] : places;
  const shownView = views.find((item) => item === view) ?? places.find(isMovable) ?? (check ? "part" : places[0]);

  function choose(nextId: string): void {
    const target = variants.find((item) => solvedLoadCaseId(study, item) === nextId);
    setChosen({ id: nextId, shownId: target?.id ?? shownId });
    if (target) void runs.showVariant(target.id);
  }

  const place = shownView === "part" ? undefined : shownView;
  const lines = place ? linesOf[place] : [];
  const usualMm = lines.at(-1)?.curve.usualMm ?? 0;
  const openPoint = place && answer?.openPoints.find(({ id }) => id === place);
  const storedMm = openPoint ? openPoint.judgedFrom?.mm ?? usualMm : 0;
  const lineMm = live !== null && live.place === place ? live.mm : storedMm;

  const judge = place && isMovable(place) ? {
    mm: lineMm,
    move: (mm: number | null) => {
      // At zero it is no open place any more, and would lose its chart to another one.
      setView(place);
      viewer.setViewer({ judgeLine: mm === null ? null : { place, mm } });
    },
    store: (mm: number | undefined) => {
      viewer.setViewer({ judgeLine: null });
      documents.judgeStressFrom(place, mm);
    }
  } : undefined;

  const checkRun = <CheckRun study={study} caseId={caseId} hasRecord={Boolean(record)} unitSystem={unitSystem} onRun={(probe) => void meshes.runConvergence(caseId!, probe)} onStop={meshes.cancelConvergence} />;

  return (
    <div className="check-tab">
      {cases.length > 1 || views.length > 1 ? (
        <div className="check-choices">
          {cases.length > 1 ? (
            <label className="sheet-choice"><span>Load case</span>
              <select value={caseId} onChange={(event) => choose(event.currentTarget.value)}>{cases.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select>
            </label>
          ) : null}
          {views.length > 1 ? (
            <label className="sheet-choice"><span>Look at</span>
              <select value={shownView} onChange={({ currentTarget: { value } }) => edits.leave(() => setView(value as OpenPointId | "part"), IN_SHEET)}>
                {views.map((item) => <option key={item} value={item}>{item === "part" ? "Stress and movement of the part" : POINT_TITLES[item]}</option>)}
              </select>
            </label>
          ) : null}
          {deciding && variant && deciding !== variant ? <p>{`${deciding.name} has the highest stress that is judged. `}<button className="text-button" type="button" onClick={() => { if (edits.commit()) choose(solvedLoadCaseId(study, deciding)!); }}>Look at it</button></p> : null}
          {shown?.kind === "envelope" && variant ? <p>{`The part shows ${shown.name}. This is about ${variant.name}${deciding === variant ? ", which has the highest stress that is judged" : ""}.`}</p> : null}
        </div>
      ) : null}
      {record && !current ? <p className="panel-warning"><AlertTriangle size={16} />This check was made for another setup or by an earlier version, so its meshes are not compared here. Run it again for the study as it is now.</p> : null}
      {check?.importedFromFile ? <p className="panel-warning"><AlertTriangle size={16} />{CHECK_FROM_FILE_NOTE}</p> : null}
      {place ? (
        <StressCurveChart
          key={place}
          lines={lines}
          // Far enough to see the meshes come together. It only grows when a dragged line has been let go.
          endMm={(storedMm > 2.4 * usualMm || lineMm > 3 * usualMm ? CURVE_REACH : 3) * usualMm}
          line={judge && { mm: lineMm, mayMove: edits.commit, onMove: judge.move, onMoved: judge.store, onCancel: () => judge.move(null) }}
          placeName={NAMES_IN_TEXT[place]}
          unitSystem={unitSystem}
        />
      ) : check ? <ConvergenceChart record={check} unitSystem={unitSystem} /> : null}
      <div className="check-side">
        {!check && !places.length && (run || !record) ? <p><strong>{run ? "One mesh cannot tell how close its result is." : "No check yet."}</strong></p> : null}
        {check && !place ? <p><strong>{`${convergenceHeadline(check)}.`}</strong></p> : null}
        {run && !places.length && answer?.openPoints.length ? <p>{`This result was saved by an earlier version, which did not keep the stress by its distance from ${answer.openPoints.map(({ id }) => NAMES_IN_TEXT[id]).join(" and ")}. Run it again to see how far that reaches.`}</p> : null}
        {place ? <PlaceReading place={place} study={study} check={check} finer={answer?.next.find((action) => action.id === "use_finer_mesh") ?? BEYOND_CHECK} run={run} lines={lines} isLeftOut={openPoint !== undefined} isMovable={judge !== undefined} blocks={openPoint?.blocks ?? false} unitSystem={unitSystem} /> : null}
        {check ? null : checkRun}
        {judge && place && run ? (
          <>
            <JudgeField key={place} mm={lineMm} storedMm={storedMm} usualMm={usualMm} onMove={judge.move} onStore={judge.store} unitSystem={unitSystem} />
            <JudgedStress place={place} mm={lineMm} run={run} openPoints={answer!.openPoints} basisFactor={basisFactor} unitSystem={unitSystem} />
            {lineMm > 0
              ? <p className="muted">Or drag the line. The hatched elements on the part follow. Where a wall is thinner they reach less far, in the same proportion.</p>
              : <p>{`Nothing is left out: the stress of ${NAMES_IN_TEXT[place]} itself is judged. It rises with every finer mesh.`}</p>}
            {openPoint?.blocks ? (
              <div className="check-actions">
                {place === "corner" ? <button className="text-button" type="button" onClick={() => doAnswerAction(workspace, { id: "use_part_with_fillets" })}>Use a part with fillets</button> : null}
                <button className="text-button" type="button" onClick={() => doAnswerAction(workspace, { id: "accept", point: place })}>{place === "corner" ? "Accept the corner…" : "Accept the edge…"}</button>
              </div>
            ) : null}
          </>
        ) : null}
        {check ? checkRun : null}
      </div>
      {record ? (
        <div className="check-figures">
          <MeshTable record={record} shownNodes={check && run?.solveRecord?.mesh.nodes} around={check && place ? { place, lines, fromMm: judge ? lineMm : usualMm } : undefined} unitSystem={unitSystem} />
          {check && place ? <p><strong>{convergenceHeadline(check)}</strong></p> : null}
          {check ? <ConvergenceFigures record={check} unitSystem={unitSystem} /> : null}
        </div>
      ) : null}
    </div>
  );
}

/** What is held against the goal while the line stands where it is. */
function JudgedStress({ place, mm, run, openPoints, basisFactor, unitSystem }: { place: OpenPointId; mm: number; run: StructuralResultSummary; openPoints: Parameters<typeof judgedPeakOf>[1]; basisFactor: number; unitSystem: UnitSystem }) {
  const others = openPoints.filter(({ id }) => id !== place);
  const judged = judgedPeakOf(run.solveRecord?.stress?.regions ?? {}, mm > 0 ? [...others, { id: place, judgedFrom: { mm } }] : others);
  const elsewhere = judged && judged.region !== "rest" && judged.region !== place ? judged.region : undefined;
  return (
    <dl className="check-figure">
      <dt>{mm > 0 ? "Highest beyond it" : "Highest"}</dt>
      <dd>{judged ? `${formatStress(judged.peak.stress, run.maxStressUnits, unitSystem)}${judged.peak.safetyFactor ? `, safety factor ${factorText(judged.peak.safetyFactor * basisFactor)}` : ""}` : "--"}</dd>
      {elsewhere ? <dd className="muted">{`At ${NAMES_IN_TEXT[elsewhere]}, which the curve leaves out.`}</dd> : null}
    </dl>
  );
}

const BEYOND_CHECK: Extract<StripAction, { id: "use_finer_mesh" }> = { id: "use_finer_mesh", beyondCheck: true };

/** What the meshes say of the stress near a place, in words. */
function PlaceReading({ place, study, check, finer, run, lines, isLeftOut, isMovable, blocks, unitSystem }: {
  place: OpenPointId;
  study: StaticStudy;
  check?: MeshConvergenceRecord;
  /** The mesh to run next where the meshes do not agree. */
  finer: typeof BEYOND_CHECK;
  run?: StructuralResultSummary;
  lines: readonly StressLine[];
  /** Whether the answer leaves the stress there out, and whether that can be chosen. */
  isLeftOut: boolean;
  isMovable: boolean;
  blocks: boolean;
  unitSystem: UnitSystem;
}) {
  const workspace = useWorkspace();
  const activeStep = useWorkspaceState((state) => state.navigation.activeStep);
  const canRun = useWorkspaceState(workspace.select.canRun);
  const name = NAMES_IN_TEXT[place];
  const atPlace = place === "corner" ? "at the corner" : "at the edge";
  const why = !isMovable ? "" : place === "corner"
    ? "A sharp inside corner has no true stress: right at it every finer mesh shows a higher one. "
    : "A face held rigidly has no true stress at its edge: right at it every finer mesh shows a higher one. ";
  const { curve, own, units } = lines.at(-1)!;
  const highest = curve.steps[0]!.stress;
  const farther = highest > own ? <p>{`The highest stress is not ${atPlace} here, where it is ${formatStress(own, units, unitSystem)}, but farther from it: ${formatStress(highest, units, unitSystem)}.`}</p> : null;
  if (!check || lines.length < 2) {
    return (
      <>
        <p><strong>{`One mesh cannot tell from where on its stress near ${name} holds.`}</strong></p>
        <p>{why}Farther away the meshes agree. Finer meshes show from where.</p>
        {farther}
      </>
    );
  }
  const compared = comparedMeshes(check, run);
  const obstacle = inconclusiveAdvice(compared)?.message;
  if (obstacle) return <><p><strong>The meshes cannot be compared.</strong></p><p>{obstacle}</p></>;
  const agreeFrom = meshesAgreeFromMm(compared, place);
  if (agreeFrom === undefined) {
    const [button] = answerButtons([finer], { study, activeStep, canRun, unitSystem, report: { busy: false, disabled: false } });
    return (
      <>
        <p><strong>{`The two finest meshes do not agree yet, not even away from ${name}.`}</strong></p>
        <p>{why}Farther away they agree once the elements are small enough. {`Run the study with a finer mesh${finer.beyondCheck ? ": its result goes on where this check ended" : ""}.`}</p>
        {button ? <button className="secondary" type="button" disabled={button.disabled} onClick={() => doAnswerAction(workspace, button.action)}>{button.label}</button> : null}
      </>
    );
  }
  const change = analyzeRegionStress(compared, [place])?.lastChange;
  const remedy = place === "corner"
    ? "Give the part its real fillets to know the stress there, or accept the corner if it does not matter."
    : "Hold the part the way it is really mounted to know the stress there, or accept the edge if it does not matter.";
  return (
    <>
      <p><strong>{agreeFrom === 0
        ? `The two finest meshes agree right up to ${name}.`
        : `From ${formatLength(agreeFrom, "mm", unitSystem)} on the two finest meshes agree.${isMovable ? ` Nearer they differ, and right ${atPlace} they do not settle.` : ""}`}</strong></p>
      {isMovable ? <p>{why}{blocks ? remedy : ""}</p> : null}
      {!isLeftOut && !isMovable && agreeFrom > 0 && change !== undefined ? <p>{`Right ${atPlace} they differ by ${formatPercent(change)}. Its stress is judged as it is.`}</p> : null}
      {farther}
    </>
  );
}

/** The button that solves the case on three meshes, and how far it is. */
function CheckRun({ study, caseId, hasRecord, unitSystem, onRun, onStop }: { study: StaticStudy; caseId?: string; hasRecord: boolean; unitSystem: UnitSystem; onRun: (probe?: { point: [number, number, number] }) => void; onStop: () => void }) {
  const workspace = useWorkspace();
  const { select } = workspace;
  const displayModel = useWorkspaceState((state) => state.document.displayModel)!;
  const convergence = useWorkspaceState((state) => state.mesh.convergence);
  const gaps = useWorkspaceState(select.gaps);
  const setup = useWorkspaceState((state) => state.setup);
  const activeStep = useWorkspaceState((state) => state.navigation.activeStep);
  const isBusy = useWorkspaceState((state) => state.mesh.active !== null || isSolverRunning(state));
  const [closing] = gaps[0] ? answerButtons([closingAction(gaps[0], setup)], { study, activeStep, canRun: false, unitSystem, report: { busy: false, disabled: false } }) : [];
  const obstacle = gaps.length ? `Missing for the check: ${missingText(gaps)}`
    : isBusy ? "It can start once the calculation that is running has ended."
      : caseId ? null : "Switch a load case on to check it.";
  const obstacleId = useId();
  const [tracks, setTracks] = useState(false);
  const [point, setPoint] = useState<[number, number, number]>([Number.NaN, Number.NaN, Number.NaN]);
  const extents = useMemo(() => (tracks ? solverFrameExtentsMm(study, displayModel) : null), [tracks, study, displayModel]);
  const lacksPoint = tracks && !point.every(Number.isFinite);
  useOpenEdit(tracks && point.some(Number.isFinite) ? {} : null);
  if (convergence) {
    return (
      <div className="check-run">
        <p>{convergence.progress || "Checking with finer meshes."}</p>
        <button className="secondary" type="button" onClick={onStop}><X size={16} aria-hidden="true" />Stop the check</button>
      </div>
    );
  }
  const lengthUnit = lengthForUnits(1, "mm", unitSystem);
  const bound = (mm: number) => formatDisplayNumber(mm * lengthUnit.value);
  return (
    <div className="check-run">
      <button className="secondary" type="button" disabled={obstacle !== null || lacksPoint} aria-describedby={obstacle ? obstacleId : undefined} onClick={() => onRun(tracks ? { point } : undefined)}><ScanLine size={16} aria-hidden="true" />{hasRecord ? "Check again" : "Check with finer meshes"}</button>
      {obstacle ? <small id={obstacleId} className="check-obstacle">{obstacle}</small> : null}
      {closing ? <button className="secondary" type="button" onClick={() => doAnswerAction(workspace, closing.action)}>{closing.label}</button> : null}
      <small>Solves this load case on a coarse, a medium and a fine mesh. Your mesh and results stay as they are.</small>
      <label className="toggle"><input type="checkbox" checked={tracks} onChange={(event) => setTracks(event.currentTarget.checked)} /><span>Also track movement at a point</span></label>
      {tracks ? (
        <fieldset className="check-point">
          <legend>Point on the surface, global axes</legend>
          <div>
            {(["X", "Y", "Z"] as const).map((axis, index) => <QuantityField key={axis} label={axis} kind="length" value={point[index]!} unitSystem={unitSystem} onChange={(value) => setPoint((now) => now.map((old, at) => (at === index ? value : old)) as [number, number, number])} />)}
          </div>
          <small>{extents ? `The part spans ${(["X", "Y", "Z"] as const).map((axis, index) => `${axis} ${bound(extents.min[index]!)} to ${bound(extents.max[index]!)}`).join(", ")} ${lengthUnit.units}.` : "Make a mesh to see the range of coordinates."}</small>
          {lacksPoint ? <small role="status">Enter X, Y and Z for the point.</small> : null}
        </fieldset>
      ) : null}
    </div>
  );
}
