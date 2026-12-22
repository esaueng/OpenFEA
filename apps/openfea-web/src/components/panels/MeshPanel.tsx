/* Step panel extracted from RightPanel.tsx: file move only, no behavior change.
   Shared contracts live in ./RightPanelProps; panels never import each other. */
import { Fragment, useMemo, useState } from "react";
import "../../styles/result-quality.css";

import { AlertTriangle, Eye, Grid3X3, Plus, ScanLine, Wrench, X } from "lucide-react";

import { convergenceDisplacements } from "@openfea/schema";
import type { MeshConnection, MeshConvergenceRecord, MeshConvergenceRung, MeshQuality } from "@openfea/schema";

import { PREVIEW_ONLY_GEOMETRY_NOTICE, isPreviewOnlyGeometry } from "../../geometryFormats";

import { meshTargetSizeMmForPreset } from "../../lib/api";

import { convergenceRecordForStudy, solverFrameExtentsMm, type SolverFrameExtents } from "../../meshConvergence";
import { EXTRAPOLATION_NOTE, analyzeConvergence, convergenceHeadline, describeConvergence, formatConvergenceValue, formatPercent, type ConvergenceAnalysis } from "../../meshConvergenceAnalysis";
import { stepGeometryMetadataForProject } from "../../stepGeometryState";

import { formatDisplayNumber, formatLength, lengthForUnits, stressForUnits, type UnitSystem } from "../../unitDisplay";

import type { RightPanelProps } from "./RightPanelProps";
import { ContactBehavior } from "./ContactBehavior";
import { MeshQualityCard } from "./MeshQualityCard";
import { MeshLocalSizingSection } from "./MeshLocalSizingSection";
import { useStepMeshPlan } from "./useStepMeshPlan";
import { Panel, meshPresetDescription, structuralLoadCasesForPanel } from "./PanelChrome";
import { MESH_PRESETS } from "./RightPanelProps";
import { Callout, Collapsible, HelpLabel, Info, SectionTitle, capitalize, selectionLabelForPanel } from "./PanelChrome";

const CONNECTION_LABELS: Record<MeshConnection["type"], string> = { tie: "Tied", contact: "Contact", fuse: "Boolean fuse" };
const CONNECTION_TYPES = Object.keys(CONNECTION_LABELS) as MeshConnection["type"][];

export function MeshPanel({ project, displayModel, study, selectedFace, viewMode, onViewModeChange, onGenerateMesh, onConnectionsChange, onMeshLocalSizingChange, onCancelMesh, meshPhaseProgress, showWorstMeshElements = false, onShowWorstMeshElementsChange, meshError, onRepairModel, isRepairingModel = false, onRunMeshConvergence, onCancelMeshConvergence, convergenceBusy = false, convergenceProgress = "" }: RightPanelProps) {
  const unitSystem = project.unitSystem;
  const [preset, setPreset] = useState<MeshQuality>(study.meshSettings.preset);
  const meshPlan = useStepMeshPlan(study, displayModel, preset);
  const stepPart = displayModel.nativeCad?.format === "step";
  const targetSizeMm = stepPart ? meshPlan?.plan.sizing.size : meshTargetSizeMmForPreset(preset);
  const meshing = Boolean(meshPhaseProgress);
  const meshSummary = study.meshSettings.summary;
  const hasVerifiedMeshSummary = meshSummary?.source === "core_solver" || meshSummary?.source === "wasm_gmsh";
  const stepGeometry = stepGeometryMetadataForProject(project);
  const stepGeometryResolvedByMesh = Boolean(study.meshSettings.summary?.artifacts?.actualCoreModel);
  const previewOnlyGeometry = isPreviewOnlyGeometry(displayModel) && !stepGeometryResolvedByMesh;
  const staticStudy = study.type === "static_stress" ? study : null;
  const convergenceCases = staticStudy ? structuralLoadCasesForPanel(staticStudy).filter((loadCase) => loadCase.enabled && loadCase.loadIds.length) : [];
  const [chosenCaseId, setChosenCaseId] = useState(convergenceCases[0]?.id ?? "");
  const convergenceCaseId = convergenceCases.some((loadCase) => loadCase.id === chosenCaseId) ? chosenCaseId : convergenceCases[0]?.id ?? "";
  const [probeEnabled, setProbeEnabled] = useState(false);
  const [probeCoordinates, setProbeCoordinates] = useState<[string, string, string]>(["", "", ""]);
  const probeUnits = lengthForUnits(1, "mm", unitSystem).units;
  const probePointMm = probeCoordinates.map((value) => lengthForUnits(Number(value), probeUnits, "SI").value) as [number, number, number];
  const validProbe = probeCoordinates.every((value) => value.trim() !== "") && probePointMm.every(Number.isFinite);
  const extents = useMemo(() => probeEnabled ? solverFrameExtentsMm(study, displayModel) : null, [probeEnabled, study, displayModel]);
  const latestConvergence = convergenceRecordForStudy(project.convergenceRecords, study, convergenceCaseId);
  const faceSelections = study.namedSelections.filter((selection) => selection.entityType === "face");
  const [connectionType, setConnectionType] = useState<MeshConnection["type"]>("tie");
  const [connectionSource, setConnectionSource] = useState(faceSelections[0]?.id ?? "");
  const [connectionTarget, setConnectionTarget] = useState(faceSelections[1]?.id ?? "");

  function runConvergence() {
    if (!staticStudy || !convergenceCaseId || (probeEnabled && !validProbe)) return;
    onRunMeshConvergence?.(convergenceCaseId, probeEnabled ? { point: probePointMm } : undefined);
  }

  return (
    <Panel title="Mesh" question="How finely should it be divided?" step="mesh" helper="The mesh breaks the model into small pieces so OpenFEA can calculate results." study={study}>
      <div className="field">
        <HelpLabel helpId="meshQuality">Quality preset</HelpLabel>
        <div className="segmented mesh-quality" role="group" aria-label="Mesh quality">
          {MESH_PRESETS.map((option) => (
            <button key={option} className={preset === option ? "active" : ""} type="button" aria-pressed={preset === option} disabled={meshing || convergenceBusy} onClick={() => setPreset(option)}>{capitalize(option)}</button>
          ))}
        </div>
      </div>
      <MeshLocalSizingSection
        study={study}
        displayModel={displayModel}
        selectedFace={selectedFace}
        unitSystem={unitSystem}
        meshPlan={meshPlan}
        disabled={meshing || convergenceBusy}
        onChange={onMeshLocalSizingChange}
      />
      {displayModel.bodyCount > 1 || study.contacts.length ? (
        <section className="load-case-editor" aria-label="Assembly connections">
          <SectionTitle>Assembly connections</SectionTitle>
          <label className="field">Behavior<select value={connectionType} onChange={(event) => setConnectionType(event.currentTarget.value as MeshConnection["type"])}>{CONNECTION_TYPES.map((type) => <option key={type} value={type}>{CONNECTION_LABELS[type]}</option>)}</select></label>
          <label className="field">Source face<select value={connectionSource} onChange={(event) => setConnectionSource(event.currentTarget.value)}>{faceSelections.map((selection) => <option key={selection.id} value={selection.id}>{selection.name}</option>)}</select></label>
          <label className="field">Target face<select value={connectionTarget} onChange={(event) => setConnectionTarget(event.currentTarget.value)}>{faceSelections.map((selection) => <option key={selection.id} value={selection.id}>{selection.name}</option>)}</select></label>
          <button className="secondary wide" type="button" disabled={!connectionSource || !connectionTarget || connectionSource === connectionTarget || !onConnectionsChange} onClick={() => onConnectionsChange?.([...study.contacts, {
            id: `connection-${crypto.randomUUID()}`,
            type: connectionType,
            source: connectionSource,
            target: connectionTarget,
            ...(connectionType === "contact" ? { formulation: "frictionless" as const } : {}),
            kinematics: "small_sliding",
            status: "ready"
          }])}><Plus size={16} />Add connection</button>
          {study.contacts.map((connection) => (
            <Fragment key={connection.id}>
              <div className="load-case-row connection-row">
                <span>
                  <strong>{CONNECTION_LABELS[connection.type]}</strong>
                  {connection.type === "contact" && !connection.separation && <span className="result-tier-chip approximation" title="A stiff layer holds the faces together, so they can overlap very slightly.">Penalty contact (approximation)</span>}
                  <small>{selectionLabelForPanel(study, connection.source)} → {selectionLabelForPanel(study, connection.target)}</small>
                </span>
                <button className="remove-glyph" type="button" aria-label="Remove connection" onClick={() => onConnectionsChange?.(study.contacts.filter((candidate) => candidate.id !== connection.id))}><X size={15} /></button>
              </div>
              {connection.type === "contact" && (
                <ContactBehavior study={study} contact={connection} onChange={(contact) => onConnectionsChange?.(study.contacts.map((candidate) => candidate.id === contact.id ? contact : candidate))} />
              )}
            </Fragment>
          ))}
          {connectionType === "contact" && <Callout>The faces stay together and slide without friction. In a static study you can let them open and add friction once the contact is in the list. Large sliding is not covered.</Callout>}
        </section>
      ) : null}
      {previewOnlyGeometry && <p className="panel-warning" role="alert">{PREVIEW_ONLY_GEOMETRY_NOTICE}</p>}
      <button
        className="primary wide"
        type="button"
        disabled={convergenceBusy || previewOnlyGeometry || (meshing && !onCancelMesh)}
        aria-label={meshing ? "Stop mesh generation" : "Generate mesh"}
        title={previewOnlyGeometry ? PREVIEW_ONLY_GEOMETRY_NOTICE : undefined}
        onClick={() => meshing ? onCancelMesh?.() : onGenerateMesh(preset)}
      >
        {meshing ? <X size={18} /> : <Grid3X3 size={18} />}
        {meshing ? "Stop meshing" : "Generate mesh"}
      </button>
      {meshError && !meshing && (
        <div className="mesh-failure" role="alert">
          <p className="panel-warning"><AlertTriangle size={16} />{meshError}</p>
          <button className="secondary wide" type="button" disabled={convergenceBusy} onClick={() => onGenerateMesh(preset)}>
            <Grid3X3 size={16} />Try meshing again
          </button>
        </div>
      )}
      {stepGeometry?.status === "repairable" && !stepGeometryResolvedByMesh && (
        <div className="step-repair-card" role="alert" aria-label="Open STEP surfaces detected">
          <p className="panel-warning"><AlertTriangle size={16} />{stepGeometry.message ?? "This STEP model has open or invalid surfaces and is not a closed simulation solid."}</p>
          <button className="outline-action wide" type="button" onClick={onRepairModel} disabled={isRepairingModel || !onRepairModel}>
            <Wrench size={16} />
            {isRepairingModel ? "Fixing model..." : "Fix open surfaces"}
          </button>
          <p className="panel-copy">Fix model sews small gaps and may patch closed boundary loops. Review the repaired shape; face-based setup will be reset.</p>
        </div>
      )}
      {(stepGeometry?.status === "unrepairable" || stepGeometry?.status === "invalid") && !stepGeometryResolvedByMesh && (
        <p className="panel-warning" role="alert"><AlertTriangle size={16} />{stepGeometry.message ?? "Automatic repair cannot close this model. Re-export it from CAD as a solid body."}</p>
      )}
      {meshPhaseProgress && (
        <>
          {/* Honest phase progress: worker phase position, not a synthetic percent —
              phase durations vary with geometry and quality retries revisit phases. */}
          <div
            className="progress"
            role="progressbar"
            aria-valuemin={1}
            aria-valuemax={meshPhaseProgress.phaseCount}
            aria-valuenow={meshPhaseProgress.phaseIndex + 1}
            aria-valuetext={meshPhaseProgress.message}
            aria-label="Mesh generation progress"
          >
            <span style={{ width: `${Math.round(((meshPhaseProgress.phaseIndex + 1) / meshPhaseProgress.phaseCount) * 100)}%` }} />
            <strong className="progress-label">{meshPhaseProgress.phaseIndex + 1} / {meshPhaseProgress.phaseCount}</strong>
          </div>
          <p className="panel-copy mesh-progress-message" aria-live="polite">{meshPhaseProgress.message}</p>
        </>
      )}
      <Callout>{capitalize(preset)} creates {meshPresetDescription(preset)}{targetSizeMm === undefined ? "" : ` (target element size ${formatLength(targetSizeMm, "mm", unitSystem)})`}.{meshPlan && !meshPlan.plan.localSizing ? ` For this part that is about ${meshPlan.plan.sizing.estimate.elements.toLocaleString()} elements before meshing (estimate).` : ""}</Callout>
      {meshSummary && (
        <div className="summary-box">
          {hasVerifiedMeshSummary ? (
            <>
              <Info label="Nodes" value={meshSummary.nodes.toLocaleString()} />
              <Info label="Elements" value={meshSummary.elements.toLocaleString()} />
            </>
          ) : (
            <>
              {/* Preset-only summaries carry no geometry-specific counts; "--" is the
                  app-wide honest placeholder and the copy below says when real counts arrive. */}
              <Info label="Nodes" value="--" />
              <Info label="Elements" value="--" />
            </>
          )}
          {/* "Analysis samples" meant nothing to a user; the element size does (2026-09 review F5). */}
          {(typeof meshSummary.density?.requestedMeshSizeMm === "number" || targetSizeMm !== undefined) && (
            <Info label="Target element size" value={formatLength(typeof meshSummary.density?.requestedMeshSizeMm === "number" ? meshSummary.density.requestedMeshSizeMm : targetSizeMm!, "mm", unitSystem)} />
          )}
          {typeof meshSummary.density?.actualMeshSizeMm === "number" && meshSummary.density.actualMeshSizeMm !== meshSummary.density.requestedMeshSizeMm && (
            <Info label="Meshed at" value={formatLength(meshSummary.density.actualMeshSizeMm, "mm", unitSystem)} />
          )}
          <Info label="Warnings" value={String(meshSummary.warnings.length)} />
        </div>
      )}
      {meshSummary && stepGeometryResolvedByMesh && (
        <button
          type="button"
          className={viewMode === "mesh" ? "primary wide" : "secondary wide"}
          aria-pressed={viewMode === "mesh"}
          onClick={() => onViewModeChange(viewMode === "mesh" ? "model" : "mesh")}
        >
          <Eye size={16} />{viewMode === "mesh" ? "Hide mesh" : "Show mesh in viewer"}
        </button>
      )}
      {meshSummary?.qualityMetrics && hasVerifiedMeshSummary && (
        <MeshQualityCard
          quality={meshSummary.qualityMetrics}
          showWorst={showWorstMeshElements}
          onShowWorstChange={stepGeometryResolvedByMesh && onShowWorstMeshElementsChange ? (show) => {
            onShowWorstMeshElementsChange(show);
            // Highlights are drawn in the mesh view only.
            if (show && viewMode !== "mesh") onViewModeChange("mesh");
          } : undefined}
        />
      )}
      {meshSummary && meshSummary.warnings.length > 0 && (
        <ul className="mesh-warning-list" aria-label="Mesh warnings">
          {meshSummary.warnings.map((warning) => <li key={warning}><AlertTriangle size={14} aria-hidden="true" />{warning}</li>)}
        </ul>
      )}
      <p className="panel-copy">Meshing runs locally in your browser at the selected quality. Preset-only summaries do not predict solver mesh counts; actual node and element counts appear with the results.</p>
      {staticStudy ? (
        <Collapsible title="Mesh convergence" subtitle="Are the results mesh independent?" defaultOpen={convergenceBusy || Boolean(latestConvergence)}>
        <section className="convergence-card" aria-label="Static mesh convergence">
          <p className="panel-copy">Solves one case on coarse, medium and fine meshes and compares max displacement and peak stress. Your mesh and results stay unchanged.</p>
          <label className="field">
            <span>Static case</span>
            <select value={convergenceCaseId} disabled={convergenceBusy} onChange={(event) => setChosenCaseId(event.currentTarget.value)}>
              {convergenceCases.map((loadCase) => <option key={loadCase.id} value={loadCase.id}>{loadCase.name}</option>)}
            </select>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={probeEnabled} disabled={convergenceBusy} onChange={(event) => setProbeEnabled(event.currentTarget.checked)} />
            <span>Also track displacement at a point</span>
          </label>
          {probeEnabled && (
            <div className="field">
              <span>Point on the surface ({probeUnits}, global axes)</span>
              <div className="convergence-probe-grid">
                {(["X", "Y", "Z"] as const).map((axis, index) => (
                  <label key={axis}>
                    <span>{axis}</span>
                    <input
                      type="number"
                      step="any"
                      value={probeCoordinates[index]}
                      disabled={convergenceBusy}
                      onChange={(event) => {
                        const next = [...probeCoordinates] as [string, string, string];
                        next[index] = event.currentTarget.value;
                        setProbeCoordinates(next);
                      }}
                    />
                  </label>
                ))}
              </div>
              <small>{extents ? probeRangeText(extents, unitSystem) : "Generate a mesh to see the range of coordinates."}</small>
            </div>
          )}
          {probeEnabled && !validProbe && <p className="panel-warning"><AlertTriangle size={16} />Enter X, Y and Z for the point, or turn it off.</p>}
          {convergenceBusy && onCancelMeshConvergence ? (
            // Three meshes and three solves can take minutes; the ladder stops the
            // in-flight mesh or solve worker and saves no record.
            <button className="secondary wide" type="button" aria-label="Stop mesh-convergence study" onClick={onCancelMeshConvergence}>
              <X size={16} />Stop convergence
            </button>
          ) : (
            <button className="secondary wide" type="button" disabled={!onRunMeshConvergence || convergenceBusy || meshing || previewOnlyGeometry || (probeEnabled && !validProbe) || !convergenceCaseId} onClick={runConvergence}>
              <ScanLine size={16} />{convergenceBusy ? "Running convergence…" : "Check convergence"}
            </button>
          )}
          {convergenceBusy && <p className="panel-copy" aria-live="polite">{convergenceProgress || "Running convergence study."}</p>}
          {latestConvergence && <ConvergenceRecordCard record={latestConvergence.record} current={latestConvergence.current} unitSystem={unitSystem} />}
        </section>
        </Collapsible>
      ) : (
        <p className="panel-copy">Mesh-convergence studies are available for static load cases only.</p>
      )}
    </Panel>
  );
}

function probeRangeText({ min, max }: SolverFrameExtents, unitSystem: UnitSystem): string {
  const units = lengthForUnits(1, "mm", unitSystem).units;
  const bound = (value: number) => formatDisplayNumber(lengthForUnits(value, "mm", unitSystem).value);
  return `The part spans ${(["X", "Y", "Z"] as const).map((axis, index) => `${axis} ${bound(min[index]!)} to ${bound(max[index]!)}`).join(", ")} ${units}.`;
}

function ConvergenceRecordCard({ record, current, unitSystem }: { record: MeshConvergenceRecord; current: boolean; unitSystem: UnitSystem }) {
  const analysis = analyzeConvergence(record);
  const finest = [...record.rungs].reverse().find((rung) => rung.status === "complete");
  const probed = record.rungs.filter((rung) => rung.status === "complete" && rung.probeDisplacement !== undefined && rung.maxDisplacement !== undefined);
  const probeReason = record.rungs.find((rung) => rung.probeSkipReason)?.probeSkipReason;
  return (
    <div className="convergence-record">
      <strong>{convergenceHeadline(record)}</strong>
      {!current && <p className="panel-warning"><AlertTriangle size={16} />This check was made for another setup or by an earlier version. Run it again for the current material, supports and loads.</p>}
      <ConvergenceQuantityCard analysis={analysis.displacement} unitSystem={unitSystem} />
      <ConvergenceQuantityCard analysis={analysis.peak_stress} unitSystem={unitSystem} site={finest?.peakStressSite} />
      {(analysis.displacement.extrapolated !== undefined || analysis.peak_stress.extrapolated !== undefined) && <p className="panel-copy">{EXTRAPOLATION_NOTE}</p>}
      {probed.length > 0 && (
        <p className="panel-copy">Displacement at the tracked point: {probed.map((rung) => formatCompactQuantity(rung.probeDisplacement, rung.displacementUnits, unitSystem, lengthForUnits)).join(", ")}.</p>
      )}
      {probeReason && <p className="panel-warning"><AlertTriangle size={16} />{probeReason}</p>}
      <ConvergenceChart record={record} />
      <div className="convergence-rungs">
        {record.rungs.map((rung) => (
          <div key={rung.requestedPreset} className={`convergence-rung ${rung.status}`}>
            <span>{capitalize(rung.requestedPreset)}</span>
            <div>
              <small>{rung.totalDofs?.toLocaleString() ?? "--"} total · {rung.freeDofs?.toLocaleString() ?? "--"} free DOF</small>
              <small>{rung.actualNodeCount?.toLocaleString() ?? "--"} nodes · {rung.actualElementCount?.toLocaleString() ?? "--"} {rung.elementType ? `${rung.elementType} ` : ""}elements · {formatCompactQuantity(rung.actualMeshSizeMm, "mm", unitSystem, lengthForUnits)}</small>
              <small>{rung.status === "complete"
              ? `${formatCompactQuantity(rung.maxDisplacement ?? rung.probeDisplacement, rung.displacementUnits, unitSystem, lengthForUnits)} · ${formatCompactQuantity(rung.rawElementPeakVonMises, rung.stressUnits, unitSystem, stressForUnits)}`
              : rung.skipReason ?? capitalize(rung.status)}</small>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ConvergenceQuantityCard({ analysis, unitSystem, site }: { analysis: ConvergenceAnalysis; unitSystem: UnitSystem; site?: MeshConvergenceRung["peakStressSite"] }) {
  return (
    <div className="convergence-quantity" data-verdict={analysis.verdict}>
      <p className="panel-copy">{describeConvergence(analysis, unitSystem, site)}</p>
      <div className="summary-box">
        {analysis.values.length === 3 && <Info label={`${analysis.label}, fine mesh`} value={formatConvergenceValue(analysis, analysis.values[2]!, unitSystem)} />}
        {analysis.lastChange !== undefined && <Info label="Change in last step" value={formatPercent(analysis.lastChange)} />}
        {analysis.observedOrder !== undefined && <Info label="Observed order of convergence" value={analysis.observedOrder.toFixed(1)} />}
        {analysis.extrapolated !== undefined && <Info label="Mesh-independent estimate" value={formatConvergenceValue(analysis, analysis.extrapolated, unitSystem)} />}
      </div>
    </div>
  );
}

function ConvergenceChart({ record }: { record: MeshConvergenceRecord }) {
  const plottable = record.rungs.filter((rung) => rung.totalDofs !== undefined);
  const complete = plottable.filter((rung) => rung.status === "complete" && rung.rawElementPeakVonMises !== undefined);
  const displacementValues = convergenceDisplacements(complete);
  if (!plottable.length || !displacementValues) return null;
  const dofs = plottable.map((rung) => rung.totalDofs!);
  const minDof = Math.min(...dofs);
  const maxDof = Math.max(...dofs);
  const x = (dof: number) => 18 + ((dof - minDof) / Math.max(1, maxDof - minDof)) * 204;
  const normalizedY = (value: number, values: number[]) => {
    const min = Math.min(...values);
    const max = Math.max(...values);
    return 82 - ((value - min) / Math.max(Number.EPSILON, max - min)) * 58;
  };
  const stressValues = complete.map((rung) => rung.rawElementPeakVonMises!);
  const displacementPoints = complete.map((rung, index) => `${x(rung.totalDofs!)},${normalizedY(displacementValues[index]!, displacementValues)}`).join(" ");
  const stressPoints = complete.map((rung) => `${x(rung.totalDofs!)},${normalizedY(rung.rawElementPeakVonMises!, stressValues)}`).join(" ");
  return (
    <svg className="convergence-chart" viewBox="0 0 240 112" role="img" aria-label="Displacement and peak stress versus degrees of freedom, each scaled to its own range. Displacement: solid line, round markers. Stress: dashed line, square markers.">
      <title>Convergence of displacement and peak stress with degrees of freedom</title>
      <line x1="18" y1="86" x2="222" y2="86" className="chart-axis" />
      <line x1="18" y1="18" x2="18" y2="86" className="chart-axis" />
      {/* The two series differ by more than colour: displacement is a solid line
          with round markers, stress a dashed line with square markers, and the
          legend below repeats both encodings. */}
      {displacementPoints && <polyline points={displacementPoints} className="chart-displacement" data-series="displacement" />}
      {stressPoints && <polyline points={stressPoints} className="chart-stress" data-series="stress" strokeDasharray={STRESS_DASH} />}
      {complete.map((rung, index) => (
        <g key={`point-${rung.requestedPreset}`}>
          <ConvergenceMarker series="displacement" cx={x(rung.totalDofs!)} cy={normalizedY(displacementValues[index]!, displacementValues)} />
          <ConvergenceMarker series="stress" cx={x(rung.totalDofs!)} cy={normalizedY(rung.rawElementPeakVonMises!, stressValues)} />
        </g>
      ))}
      {plottable.filter((rung) => rung.status !== "complete").map((rung) => (
        <g key={`skip-${rung.requestedPreset}`} className="chart-skipped" aria-label={`${rung.requestedPreset} ${rung.status}`}>
          <line x1={x(rung.totalDofs!) - 4} y1="78" x2={x(rung.totalDofs!) + 4} y2="86" />
          <line x1={x(rung.totalDofs!) + 4} y1="78" x2={x(rung.totalDofs!) - 4} y2="86" />
        </g>
      ))}
      <g className="chart-legend" aria-hidden="true">
        <line x1="18" y1="101" x2="34" y2="101" className="chart-displacement" strokeWidth="2" />
        <ConvergenceMarker series="displacement" cx={26} cy={101} />
        <text x="38" y="104" className="chart-displacement-label">Displacement</text>
        <line x1="100" y1="101" x2="116" y2="101" className="chart-stress" strokeWidth="2" strokeDasharray={STRESS_DASH} />
        <ConvergenceMarker series="stress" cx={108} cy={101} />
        <text x="120" y="104" className="chart-stress-label">Stress</text>
      </g>
      <text x="190" y="104" className="chart-axis-label">DOF</text>
    </svg>
  );
}

const STRESS_DASH = "5 3";

/** Round markers for displacement, square markers for stress. */
function ConvergenceMarker({ series, cx, cy }: { series: "displacement" | "stress"; cx: number; cy: number }) {
  return series === "displacement"
    ? <circle cx={cx} cy={cy} r="3" className="chart-displacement" data-marker="circle" />
    : <rect x={cx - 3} y={cy - 3} width="6" height="6" className="chart-stress" strokeWidth="1.5" data-marker="square" />;
}

/** Converts a stored rung quantity into the project's units, then formats it compactly. */
function formatCompactQuantity(
  value: number | undefined,
  units: string | undefined,
  unitSystem: UnitSystem,
  convert: (value: number, units: string, unitSystem: UnitSystem) => { value: number; units: string }
): string {
  if (value === undefined || !Number.isFinite(value)) return "--";
  const converted = units ? convert(value, units, unitSystem) : { value, units: "" };
  return `${formatFourFigures(converted.value)} ${converted.units}`.trim();
}

/** Fixed significant figures, so neighbouring rungs that differ in the fourth do not read as equal. */
function formatFourFigures(value: number): string {
  if (!Number.isFinite(value)) return "--";
  return Math.abs(value) >= 1000 ? value.toLocaleString(undefined, { maximumFractionDigits: 0 }) : value !== 0 && Math.abs(value) < 0.001 ? value.toExponential(3) : value.toPrecision(4);
}
