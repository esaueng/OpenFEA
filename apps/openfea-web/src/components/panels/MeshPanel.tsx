/* Step panel extracted from RightPanel.tsx: file move only, no behavior change.
   Shared contracts live in ./RightPanelProps; panels never import each other. */
import { useId } from "react";
import { Eye, Grid3X3, ScanLine, X } from "lucide-react";

import { PREVIEW_ONLY_GEOMETRY_NOTICE, isPreviewOnlyGeometry } from "../../geometryFormats";

import { convergenceHeadline } from "../../meshConvergenceAnalysis";

import { formatLength } from "../../unitDisplay";

import { hasCountedMesh } from "../../meshMaker";
import { foldedElementsText } from "../../meshQualityDisplay";
import type { RightPanelProps } from "./RightPanelProps";
import { MeshLocalSizingSection } from "./MeshLocalSizingSection";
import { MeshSizeSection, useMeshSizeForm } from "./MeshSizeSection";
import { OpenGaps } from "./OpenGaps";
import { Info, Panel, PanelWarning, SectionTitle } from "./PanelChrome";

export function MeshPanel({ project, displayModel, study, selectedFace, meshShown, onShowMesh, onGenerateMesh, onMeshSizingChange, onMeshLocalSizingChange, onCancelMesh, meshPhaseProgress, meshError, meshObstacle, onRepairModel, isRepairingModel = false, meshCheck, onOpenSheet, onRunMeshConvergence, onCancelMeshConvergence, convergenceBusy = false, isCheckingAnswer, convergenceProgress = "", finerMeshAsked, onFinerMeshMade }: RightPanelProps) {
  const unitSystem = project.unitSystem;
  const sizeForm = useMeshSizeForm(study, displayModel, unitSystem);
  const meshing = Boolean(meshPhaseProgress);
  const meshSummary = study.meshSettings.summary;
  const askedSizeMm = typeof meshSummary?.density?.requestedMeshSizeMm === "number" ? meshSummary.density.requestedMeshSizeMm : sizeForm.plan?.sizeMm;
  const hasVerifiedMeshSummary = hasCountedMesh(meshSummary);
  const isMeshed = Boolean(meshSummary?.artifacts?.actualCoreModel);
  const folded = hasVerifiedMeshSummary && meshSummary?.qualityMetrics ? foldedElementsText(meshSummary.qualityMetrics) : null;
  const obstacle = meshing ? null : meshObstacle;
  const obstacleId = useId();
  const previewOnlyGeometry = isPreviewOnlyGeometry(displayModel) && !isMeshed;

  return (
    <Panel step="mesh" title="Mesh" helper="The mesh divides the part into small elements. Smaller elements follow the result more closely and take longer to solve.">
      <MeshSizeSection study={study} unitSystem={unitSystem} form={sizeForm} meshed={hasVerifiedMeshSummary} disabled={meshing || convergenceBusy} isCheckingAnswer={isCheckingAnswer} onChange={onMeshSizingChange} />
      <MeshLocalSizingSection
        study={study}
        displayModel={displayModel}
        selectedFace={selectedFace}
        unitSystem={unitSystem}
        meshPlan={sizeForm.stepPlan}
        disabled={meshing || convergenceBusy}
        onChange={onMeshLocalSizingChange}
        asked={finerMeshAsked}
        onAskTaken={onFinerMeshMade}
      />
      {previewOnlyGeometry && <PanelWarning role="alert">{PREVIEW_ONLY_GEOMETRY_NOTICE}</PanelWarning>}
      <OpenGaps project={project} study={study} onRepairModel={onRepairModel} isRepairingModel={isRepairingModel} />
      <button
        className="outline-action wide"
        type="button"
        disabled={convergenceBusy || previewOnlyGeometry || Boolean(obstacle) || sizeForm.blocked || (meshing && !onCancelMesh)}
        title={previewOnlyGeometry ? PREVIEW_ONLY_GEOMETRY_NOTICE : undefined}
        aria-describedby={obstacle ? obstacleId : undefined}
        onClick={() => meshing ? onCancelMesh?.() : onGenerateMesh()}
      >
        {meshing ? <X size={16} aria-hidden="true" /> : <Grid3X3 size={16} aria-hidden="true" />}
        {meshing ? "Stop meshing" : meshError ? "Try again" : "Generate mesh"}
      </button>
      {obstacle ? <p id={obstacleId} className="panel-copy">{obstacle}</p> : null}
      {meshSummary && (
        <>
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
        </>
      )}
      {isMeshed && (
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
      {folded && <PanelWarning role="alert">{folded}</PanelWarning>}
      {meshSummary && meshSummary.warnings.length > 0 && (
        <ul className="mesh-warning-list" aria-label="Mesh warnings">
          {meshSummary.warnings.map((warning) => <li key={warning}><PanelWarning>{warning}</PanelWarning></li>)}
        </ul>
      )}
      {meshSummary && !hasVerifiedMeshSummary && <p className="panel-copy">This study has no mesh yet. Its nodes and elements are counted once it is generated.</p>}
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
