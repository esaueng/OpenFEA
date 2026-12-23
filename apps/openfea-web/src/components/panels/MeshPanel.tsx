/* Step panel extracted from RightPanel.tsx: file move only, no behavior change.
   Shared contracts live in ./RightPanelProps; panels never import each other. */
import { AlertTriangle, Eye, Grid3X3, ScanLine, Wrench, X } from "lucide-react";

import { PREVIEW_ONLY_GEOMETRY_NOTICE, isPreviewOnlyGeometry } from "../../geometryFormats";

import { convergenceHeadline } from "../../meshConvergenceAnalysis";
import { stepGeometryMetadataForProject } from "../../stepGeometryState";

import { formatLength } from "../../unitDisplay";

import { foldedElementsText } from "../../meshQualityDisplay";
import type { RightPanelProps } from "./RightPanelProps";
import { MeshLocalSizingSection } from "./MeshLocalSizingSection";
import { MeshSizeSection, useMeshSizeForm } from "./MeshSizeSection";
import { Info, Panel, SectionTitle } from "./PanelChrome";

export function MeshPanel({ project, displayModel, study, selectedFace, meshShown, onShowMesh, onGenerateMesh, onMeshSizingChange, onMeshLocalSizingChange, onCancelMesh, meshPhaseProgress, meshError, onRepairModel, isRepairingModel = false, meshCheck, onOpenSheet, onRunMeshConvergence, onCancelMeshConvergence, convergenceBusy = false, convergenceProgress = "", askedForm, onAskedFormOpened }: RightPanelProps) {
  const unitSystem = project.unitSystem;
  const sizeForm = useMeshSizeForm(study, displayModel, unitSystem);
  const meshing = Boolean(meshPhaseProgress);
  const meshSummary = study.meshSettings.summary;
  const askedSizeMm = typeof meshSummary?.density?.requestedMeshSizeMm === "number" ? meshSummary.density.requestedMeshSizeMm : sizeForm.plan?.sizeMm;
  const hasVerifiedMeshSummary = meshSummary?.source === "core_solver" || meshSummary?.source === "wasm_gmsh";
  const stepGeometry = stepGeometryMetadataForProject(project);
  const stepGeometryResolvedByMesh = Boolean(study.meshSettings.summary?.artifacts?.actualCoreModel);
  const folded = hasVerifiedMeshSummary && meshSummary?.qualityMetrics ? foldedElementsText(meshSummary.qualityMetrics) : null;
  const previewOnlyGeometry = isPreviewOnlyGeometry(displayModel) && !stepGeometryResolvedByMesh;

  return (
    <Panel title="Mesh" helper="The mesh divides the part into small elements. Smaller elements follow the result more closely and take longer to solve.">
      <MeshSizeSection study={study} unitSystem={unitSystem} form={sizeForm} meshed={hasVerifiedMeshSummary} disabled={meshing || convergenceBusy} onChange={onMeshSizingChange} />
      <MeshLocalSizingSection
        study={study}
        displayModel={displayModel}
        selectedFace={selectedFace}
        unitSystem={unitSystem}
        meshPlan={sizeForm.stepPlan}
        disabled={meshing || convergenceBusy}
        onChange={onMeshLocalSizingChange}
        askedForm={askedForm}
        onAskedFormOpened={onAskedFormOpened}
      />
      {previewOnlyGeometry && <p className="panel-warning" role="alert">{PREVIEW_ONLY_GEOMETRY_NOTICE}</p>}
      <button
        className="outline-action wide"
        type="button"
        disabled={convergenceBusy || previewOnlyGeometry || sizeForm.blocked || (meshing && !onCancelMesh)}
        aria-label={meshing ? "Stop mesh generation" : "Generate mesh"}
        title={previewOnlyGeometry ? PREVIEW_ONLY_GEOMETRY_NOTICE : undefined}
        onClick={() => meshing ? onCancelMesh?.() : onGenerateMesh()}
      >
        {meshing ? <X size={18} /> : <Grid3X3 size={18} />}
        {meshing ? "Stop meshing" : "Generate mesh"}
      </button>
      {meshError && !meshing && (
        <div className="mesh-failure" role="alert">
          <p className="panel-warning"><AlertTriangle size={16} />{meshError}</p>
          <button className="secondary wide" type="button" disabled={convergenceBusy} onClick={() => onGenerateMesh()}>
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
          <p className="panel-copy mesh-progress-message">{meshPhaseProgress.message}</p>
        </>
      )}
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
          {askedSizeMm !== undefined && <Info label="Target element size" value={formatLength(askedSizeMm, "mm", unitSystem)} />}
          {typeof meshSummary.density?.actualMeshSizeMm === "number" && meshSummary.density.actualMeshSizeMm !== meshSummary.density.requestedMeshSizeMm && (
            <Info label="Meshed at" value={formatLength(meshSummary.density.actualMeshSizeMm, "mm", unitSystem)} />
          )}
          <Info label="Warnings" value={String(meshSummary.warnings.length)} />
        </div>
      )}
      {meshSummary && stepGeometryResolvedByMesh && (
        <button
          type="button"
          className="secondary wide mesh-view-toggle"
          aria-pressed={meshShown}
          onClick={() => onShowMesh(!meshShown)}
        >
          <Eye size={16} />{meshShown ? "Hide mesh" : "Show mesh in viewer"}
        </button>
      )}
      {meshSummary?.qualityMetrics && hasVerifiedMeshSummary && (
        <p className="panel-copy mesh-shapes-line">
          {`${meshSummary.qualityMetrics.flagged.any.toLocaleString()} of ${meshSummary.qualityMetrics.elementCount.toLocaleString()} elements ${meshSummary.qualityMetrics.flagged.any === 1 ? "is" : "are"} poorly shaped. `}
          <button className="text-button" type="button" onClick={() => onOpenSheet?.("element_shapes")}>Element shapes</button>
        </p>
      )}
      {folded && <p className="panel-warning" role="alert"><AlertTriangle size={16} />{folded}</p>}
      {meshSummary && meshSummary.warnings.length > 0 && (
        <ul className="mesh-warning-list" aria-label="Mesh warnings">
          {meshSummary.warnings.map((warning) => <li key={warning}><AlertTriangle size={14} aria-hidden="true" />{warning}</li>)}
        </ul>
      )}
      {meshSummary && !hasVerifiedMeshSummary && <p className="panel-copy mesh-not-made">This study has no mesh yet. Its nodes and elements are counted once it is generated.</p>}
      {meshCheck && (
        <section className="mesh-check-line" aria-label="Mesh check">
          <SectionTitle>Mesh check</SectionTitle>
          <p className="panel-copy">{convergenceBusy ? convergenceProgress || "Checking with finer meshes." : meshCheck.record ? `${convergenceHeadline(meshCheck.record)}${meshCheck.current ? "." : ", for another setup."}` : "Finer meshes show how far the result still depends on the mesh."}</p>
          <button className="secondary wide" type="button" disabled={!convergenceBusy && (meshing || previewOnlyGeometry || !meshCheck.caseId)} onClick={() => (convergenceBusy ? onCancelMeshConvergence?.() : onRunMeshConvergence?.(meshCheck.caseId!))}>
            {convergenceBusy ? <X size={16} aria-hidden="true" /> : <ScanLine size={16} aria-hidden="true" />}{convergenceBusy ? "Stop the check" : "Check with finer meshes"}
          </button>
          <button className="text-button" type="button" onClick={() => onOpenSheet?.("mesh_check")}>Open the mesh check</button>
        </section>
      )}
    </Panel>
  );
}
