import { AlertTriangle, ScanLine, X } from "lucide-react";
import { useMemo, useState } from "react";
import { isStructuralResultSummary, type MeshConvergenceRecord, type StructuralResultSummary } from "@openfea/schema";
import { CHECK_FROM_FILE_NOTE, solvedLoadCaseId, solverFrameExtentsMm } from "../../meshConvergence";
import { convergenceHeadline, inconclusiveAdvice } from "../../meshConvergenceAnalysis";
import { factorText, type OpenPointId } from "../../state/answer";
import { doAnswerAction } from "../../state/answerActions";
import { NAMES_IN_TEXT, POINT_TITLES } from "../../state/answerWords";
import { meshCheckOf, type StaticStudy } from "../../state/meshCheck";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { isSolverRunning } from "../../state/workspaceState";
import { meshesAgreeFromMm, regionsBeyond } from "../../stressCurve";
import { formatDisplayNumber, formatLength, formatStress, lengthForUnits, type UnitSystem } from "../../unitDisplay";
import { QuantityField } from "../panels/QuantityField";
import { ConvergenceChart, ConvergenceFigures, MeshTable } from "./ConvergenceFigures";
import { StressCurveChart } from "./StressCurveChart";
import { comparedMeshes, stressLines } from "./stressLines";

const PLACES: readonly OpenPointId[] = ["corner", "held_edge"];

/** From where on the stress of a static study can be relied on, and what finer meshes say of it. */
export function MeshCheckTab({ study }: { study: StaticStudy }) {
  const workspace = useWorkspace();
  const { select, runs, meshes, documents, viewer } = workspace;
  const project = useWorkspaceState((state) => state.document.project)!;
  const displayModel = useWorkspaceState((state) => state.document.displayModel)!;
  const data = useWorkspaceState((state) => (select.resultsOutdatedBy(state) ? null : select.resultData(state)));
  const answer = useWorkspaceState(select.answer);
  const basisFactor = useWorkspaceState((state) => select.safetyFactorBasis(state)?.factor ?? 1);
  const live = useWorkspaceState((state) => state.viewer.judgeLine);
  const { unitSystem } = project;

  // A case chosen here holds until the part shows another one.
  const shownId = data?.activeVariantId ?? "";
  const [chosen, setChosen] = useState<{ caseId: string; shownId: string }>();
  const variants = data?.variants ?? [];
  const { cases, caseId, record, current } = meshCheckOf({
    project, study, displayModel, shown: variants.find(({ id }) => id === shownId), chosenId: chosen?.shownId === shownId ? chosen.caseId : undefined
  });
  const variant = variants.find((item) => solvedLoadCaseId(study, item) === caseId);
  const summary = variants.length ? variant?.summary : solvedLoadCaseId(study, undefined) === caseId ? data?.summary : undefined;
  const run = summary && isStructuralResultSummary(summary) ? summary : undefined;

  const linesOf = useMemo(() => Object.fromEntries(PLACES.map((place) => [place, stressLines(place, record, run)])) as Record<OpenPointId, ReturnType<typeof stressLines>>, [record, run]);
  const places = PLACES.filter((place) => linesOf[place].length);
  const [view, setView] = useState<OpenPointId | "part">();
  const openPlace = answer?.openPoints.find(({ id }) => places.includes(id))?.id;
  const views = record ? [...places, "part" as const] : places;
  const shownView = views.find((item) => item === view) ?? openPlace ?? (record ? "part" : places[0]);

  function chooseCase(nextId: string): void {
    const target = variants.find((item) => solvedLoadCaseId(study, item) === nextId);
    setChosen({ caseId: nextId, shownId: target?.id ?? shownId });
    if (target) void runs.showVariant(target.id);
  }

  function judgeFrom(place: OpenPointId, mm: number | undefined): void {
    viewer.setViewer({ judgeLine: null });
    documents.judgeStressFrom(place, mm);
  }

  const place = shownView === "part" ? undefined : shownView;
  const lines = place ? linesOf[place] : [];
  const openPoint = place && answer?.openPoints.find(({ id }) => id === place);
  const usualMm = lines.at(-1)?.curve.usualMm ?? 0;
  const storedMm = openPoint?.judgedFrom?.mm ?? usualMm;
  const lineMm = live && live.place === place ? live.mm : storedMm;
  const beyond = place && openPoint && run ? regionsBeyond(run.solveRecord?.stress?.regions ?? {}, {
    ...Object.fromEntries(answer!.openPoints.map(({ id, judgedFrom }) => [id, judgedFrom?.mm])),
    ...(openPoint.judgedFrom || live ? { [place]: lineMm } : {})
  })?.rest : undefined;

  const checkRun = <CheckRun study={study} caseId={caseId} hasRecord={Boolean(record)} unitSystem={unitSystem} onRun={(probe) => void meshes.runConvergence(caseId!, probe)} onStop={meshes.cancelConvergence} />;

  return (
    <div className="check-tab">
      {cases.length > 1 || views.length > 1 ? (
        <div className="check-choices">
          {cases.length > 1 ? (
            <label className="sheet-choice"><span>Load case</span>
              <select value={caseId} onChange={(event) => chooseCase(event.currentTarget.value)}>{cases.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select>
            </label>
          ) : null}
          {views.length > 1 ? (
            <label className="sheet-choice"><span>Look at</span>
              <select value={shownView} onChange={(event) => setView(event.currentTarget.value as OpenPointId | "part")}>
                {views.map((item) => <option key={item} value={item}>{item === "part" ? "Stress and movement of the part" : POINT_TITLES[item]}</option>)}
              </select>
            </label>
          ) : null}
        </div>
      ) : null}
      {place ? (
        <StressCurveChart
          key={place}
          lines={lines}
          endMm={scaleEnd(usualMm, storedMm)}
          line={openPoint ? { mm: lineMm, onMove: (mm) => viewer.setViewer({ judgeLine: { place, mm } }), onMoved: (mm) => judgeFrom(place, mm) } : undefined}
          placeName={NAMES_IN_TEXT[place]}
          unitSystem={unitSystem}
        />
      ) : record ? <ConvergenceChart record={record} unitSystem={unitSystem} /> : null}
      <div className="check-side">
        {!record && !places.length ? <p><strong>{run ? "One mesh cannot tell how close its result is." : "No check yet."}</strong></p> : null}
        {record && !place ? <p><strong>{`${convergenceHeadline(record)}.`}</strong></p> : null}
        {run && !places.length && answer?.openPoints.length ? <p>{`This result was saved by an earlier version, which did not keep the stress by its distance from ${answer.openPoints.map(({ id }) => NAMES_IN_TEXT[id]).join(" and ")}. Run it again to see how far that reaches.`}</p> : null}
        {place ? <PlaceReading place={place} record={record} run={run} lines={lines.length} unitSystem={unitSystem} /> : null}
        {record ? null : checkRun}
        {place && openPoint ? (
          <>
            <div className="judge-field">
              <QuantityField label="Judge the stress from" kind="length" value={lineMm} unitSystem={unitSystem} onChange={(mm) => { if (mm >= 0) viewer.setViewer({ judgeLine: { place, mm } }); }} onCommit={(mm) => { if (live || mm === null) judgeFrom(place, mm ?? undefined); }} />
              {openPoint.judgedFrom ? <button className="text-button" type="button" onClick={() => judgeFrom(place, undefined)}>{`Back to the usual ${formatLength(usualMm, "mm", unitSystem)}`}</button> : null}
            </div>
            <dl className="check-figure"><dt>Highest beyond it</dt><dd>{beyond ? `${formatStress(beyond.stress, run!.maxStressUnits, unitSystem)}${beyond.safetyFactor ? `, safety factor ${factorText(beyond.safetyFactor * basisFactor)}` : ""}` : "--"}</dd></dl>
            <p className="muted">Or drag the line. The hatched band on the part follows. Where a wall is thinner the band is narrower, in the same proportion.</p>
            {openPoint.blocks ? (
              <div className="check-actions">
                {place === "corner" ? <button className="text-button" type="button" onClick={() => doAnswerAction(workspace, { id: "use_part_with_fillets" })}>Use a part with fillets</button> : null}
                <button className="text-button" type="button" onClick={() => doAnswerAction(workspace, { id: "accept", point: place })}>{place === "corner" ? "Accept the corner…" : "Accept the edge…"}</button>
              </div>
            ) : null}
          </>
        ) : null}
        {record ? checkRun : null}
      </div>
      {record ? (
        <div className="check-figures">
          {!current ? <p className="panel-warning"><AlertTriangle size={16} />This check was made for another setup or by an earlier version. Run it again for the study as it is now.</p> : null}
          {current && record.importedFromFile ? <p className="panel-warning"><AlertTriangle size={16} />{CHECK_FROM_FILE_NOTE}</p> : null}
          <MeshTable record={record} lines={lines} distances={openPoint ? [0, lineMm] : place ? [0, usualMm] : []} unitSystem={unitSystem} />
          {place ? <p><strong>{convergenceHeadline(record)}</strong></p> : null}
          <ConvergenceFigures record={record} unitSystem={unitSystem} />
        </div>
      ) : null}
    </div>
  );
}

/** Far enough to see the meshes come together. It only moves when the line has been let go. */
function scaleEnd(usualMm: number, lineMm: number): number {
  return Math.max((lineMm > 2.4 * usualMm ? 5 : 3) * usualMm, 1.1 * lineMm);
}

function PlaceReading({ place, record, run, lines, unitSystem }: { place: OpenPointId; record?: MeshConvergenceRecord; run?: StructuralResultSummary; lines: number; unitSystem: UnitSystem }) {
  const name = NAMES_IN_TEXT[place];
  const why = place === "corner"
    ? "A sharp inside corner has no true stress: every finer mesh shows a higher one."
    : "A face held rigidly has no true stress at its edge: every finer mesh shows a higher one.";
  const remedy = place === "corner"
    ? "Give the part its real fillets to know the stress there, or accept the corner if it does not matter."
    : "Hold the part the way it is really mounted to know the stress there, or accept the edge if it does not matter.";
  if (!record || lines < 2) {
    return (
      <>
        <p><strong>{`One mesh cannot tell from where on its stress near ${name} holds.`}</strong></p>
        <p>{why} Farther away the meshes agree. Finer meshes show from where.</p>
      </>
    );
  }
  const compared = comparedMeshes(record, run);
  const agreeFrom = meshesAgreeFromMm(compared, place);
  const obstacle = inconclusiveAdvice(compared)?.message;
  return (
    <>
      <p><strong>{agreeFrom !== undefined
        ? `From ${formatLength(agreeFrom, "mm", unitSystem)} on the two finest meshes agree. Nearer to ${name} they never will.`
        : obstacle ? "The meshes cannot be compared." : `The two finest meshes do not agree yet, not even away from ${name}.`}</strong></p>
      <p>{obstacle ?? (agreeFrom === undefined ? `${why} Farther away they agree once the elements are small enough. Use a finer mesh, then check again.` : `${why} ${remedy}`)}</p>
    </>
  );
}

/** The button that solves the case on three meshes, and how far it is. */
function CheckRun({ study, caseId, hasRecord, unitSystem, onRun, onStop }: { study: StaticStudy; caseId?: string; hasRecord: boolean; unitSystem: UnitSystem; onRun: (probe?: { point: [number, number, number] }) => void; onStop: () => void }) {
  const { select } = useWorkspace();
  const displayModel = useWorkspaceState((state) => state.document.displayModel)!;
  const convergence = useWorkspaceState((state) => state.mesh.convergence);
  const canRun = useWorkspaceState((state) => select.canRun(state) && !state.mesh.active && !isSolverRunning(state));
  const [tracks, setTracks] = useState(false);
  const [point, setPoint] = useState<[number, number, number]>([Number.NaN, Number.NaN, Number.NaN]);
  const extents = useMemo(() => (tracks ? solverFrameExtentsMm(study, displayModel) : null), [tracks, study, displayModel]);
  const lacksPoint = tracks && !point.every(Number.isFinite);
  if (convergence) {
    return (
      <div className="check-run">
        <p role="status" aria-live="polite">{convergence.progress || "Checking with finer meshes."}</p>
        <button className="secondary" type="button" onClick={onStop}><X size={16} aria-hidden="true" />Stop the check</button>
      </div>
    );
  }
  const lengthUnit = lengthForUnits(1, "mm", unitSystem);
  const bound = (mm: number) => formatDisplayNumber(mm * lengthUnit.value);
  return (
    <div className="check-run">
      <button className="secondary" type="button" disabled={!caseId || !canRun || lacksPoint} onClick={() => onRun(tracks ? { point } : undefined)}><ScanLine size={16} aria-hidden="true" />{hasRecord ? "Check again" : "Check with finer meshes"}</button>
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
