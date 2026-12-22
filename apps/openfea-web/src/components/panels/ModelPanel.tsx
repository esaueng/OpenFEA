/* Step panel extracted from RightPanel.tsx: file move only, no behavior change.
   Shared contracts live in ./RightPanelProps; panels never import each other. */
import { useEffect, useMemo, useRef, useState } from "react";

import { effectiveMaterialProperties, materialCatalog } from "@openfea/materials";
import { AlertTriangle, ArrowDown, Atom, Eye, Factory, RotateCcw, Upload, Wrench } from "lucide-react";

import { GEOMETRY_FILE_ACCEPT, PREVIEW_ONLY_GEOMETRY_NOTICE, STL_PREVIEW_SCOPE_NOTE, SUPPORTED_GEOMETRY_FORMAT_LABEL } from "../../geometryFormats";


import { type SampleAnalysisType, type SampleModelId } from "../../lib/api";

import { stepGeometryMetadataForProject } from "../../stepGeometryState";

import { formatModelOrientation, getModelOrientation } from "../../modelOrientation";
import { massGramsForVolume, sampleSolidVolumeMm3, sampleSolverGeometryLabel, shouldShowSampleModelPicker } from "../../modelPanelState";

import { formatMass, formatVolume } from "../../unitDisplay";

import { ParametricPartBuilder } from "../ParametricPartBuilder";
import { SampleOptionCard } from "../SampleOptionCard";
import { SAMPLE_ANALYSIS_OPTIONS, sampleAnalysisOptionFor } from "../sampleAnalysisOptions";
import { SAMPLE_OPTIONS, sampleOptionFor } from "../sampleOptions";

import type { RightPanelProps } from "./RightPanelProps";
import { Panel } from "./PanelChrome";
import { Callout, Collapsible, ConceptCard, HelpLabel, Info, ModelDimensions, SectionTitle, SupportIcon, formatEquivalentForce, materialForId } from "./PanelChrome";
export function ModelPanel({ project, displayModel, study, showDimensions, sampleModel, sampleAnalysisType = "static_stress", onRotateModel, onResetModelOrientation, onLoadSample, onUploadModel, onRepairModel, isRepairingModel = false, modelBodies = [] }: RightPanelProps) {
  const [pendingSampleModel, setPendingSampleModel] = useState<SampleModelId>(sampleModel);
  const [pendingAnalysisType, setPendingAnalysisType] = useState<SampleAnalysisType>(sampleAnalysisType);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    setPendingSampleModel(sampleModel);
  }, [sampleModel]);
  useEffect(() => {
    setPendingAnalysisType(sampleAnalysisType);
  }, [sampleAnalysisType]);
  const geometry = project.geometryFiles[0];
  const isBlankProject = !geometry;
  const isUploadedProject = geometry?.metadata.source === "local-upload";
  const showSampleModelPicker = shouldShowSampleModelPicker(project);
  const uploadPreviewFormat = typeof geometry?.metadata.previewFormat === "string" ? geometry.metadata.previewFormat.toUpperCase() : "";
  const isNativeCadImport = Boolean(geometry?.metadata.nativeCadImport);
  const faceCount = Number(geometry?.metadata.faceCount ?? 0);
  // A STEP import records one body at upload; its face registry knows the real solid count.
  const bodyCount = modelBodies.length > 1 ? modelBodies.length : Number(geometry?.metadata.bodyCount ?? 0);
  const stepGeometry = stepGeometryMetadataForProject(project);
  const stepGeometryResolvedByMesh = Boolean(study.meshSettings.summary?.artifacts?.actualCoreModel);
  const sampleLabel = sampleOptionFor(pendingSampleModel).title;
  const sampleAnalysis = sampleAnalysisOptionFor(pendingAnalysisType);
  const sampleAnalysisLabel = sampleAnalysis.fullLabel;
  const sampleForceLabel = formatEquivalentForce(500, project.unitSystem);
  // Volume and mass describe the solid the solver meshes (the sample's
  // procedural or structured-block geometry, not a STEP file) at the assigned
  // material's effective density. The beam's separate 0.498 kg payload is
  // reported below as a load and is not counted here.
  const solverGeometry = displayModel.coreCloudGeometry;
  const solverGeometryLabel = sampleSolverGeometryLabel(solverGeometry);
  const modelVolumeMm3 = sampleSolidVolumeMm3(solverGeometry);
  const modelMaterials = useMemo(() => materialCatalog(project.customMaterials), [project.customMaterials]);
  const modelAssignment = study.materialAssignments.find((assignment) => !assignment.bodyId) ?? study.materialAssignments[0];
  const modelMaterial = modelAssignment ? materialForId(modelAssignment.materialId, modelMaterials) : undefined;
  const modelDensity = modelMaterial ? effectiveMaterialProperties(modelMaterial, modelAssignment?.parameters ?? {}).density : undefined;
  const modelMassG = modelVolumeMm3 !== undefined && modelDensity !== undefined ? massGramsForVolume(modelVolumeMm3, modelDensity) : undefined;
  const sampleLoadTitle = pendingSampleModel === "plate" ? `Payload mass · ${formatMass(0.497664, "kg", project.unitSystem)}` : `Force · ${sampleForceLabel}`;
  const orientation = getModelOrientation(displayModel);
  // The axis buttons only move the camera, so the model angles stay at zero.
  // Reset appears only for a project saved with a rotated model.
  const hasCustomOrientation = orientation.x !== 0 || orientation.y !== 0 || orientation.z !== 0;
  const preconfigured =
    pendingSampleModel === "bracket"
      ? { support: "underside of the base", load: "top face · -Z direction", callout: "An L-bracket is fixed across the underside of its base; a vertical load on the top face runs down the upright, with the highest stress beside the hole." }
      : pendingSampleModel === "plate"
        ? { support: "fixed end face", load: "end payload mass · -Y direction", callout: "A simple beam is fixed at one end and carries a payload mass sitting on the free end, producing bending stress along the span." }
        : { support: "fixed end face", load: "free end face · -Z direction", callout: "A cantilever beam is fixed at one end and loaded at the free end, producing bending stress along the beam span." };
  const sampleSetup = pendingAnalysisType === "modal_analysis"
    ? {
        boundaryTitle: "Fixed support",
        boundaryDetail: preconfigured.support,
        actionTitle: "6 natural modes",
        actionDetail: "Natural frequencies and mode shapes",
        actionIcon: <Atom size={18} />,
        callout: `The ${sampleLabel.toLowerCase()} is supported without an external load so its first six natural frequencies and mode shapes can be calculated.`
      }
    : pendingAnalysisType === "steady_state_thermal"
      ? {
          boundaryTitle: "20 °C reference",
          boundaryDetail: preconfigured.support,
          actionTitle: "Heat flux · 10 kW/m²",
          actionDetail: pendingSampleModel === "bracket" ? "Top face" : "Free-end face",
          actionIcon: <Factory size={18} />,
          callout: `A 20 °C reference temperature and an inward 10 kW/m² heat flux create a steady conduction gradient through the ${sampleLabel.toLowerCase()}.`
        }
      : {
          boundaryTitle: "Fixed support",
          boundaryDetail: preconfigured.support,
          actionTitle: sampleLoadTitle,
          actionDetail: preconfigured.load,
          actionIcon: <ArrowDown size={18} />,
          callout: preconfigured.callout
        };

  /* Loading a sample replaces the model. The workspace routes it through the
     geometry-replacement dialog, which names the setup that will be cleared and
     opens with focus on "Keep the current model", so a double-click here cannot
     discard supports or loads on its own. */
  function handleLoadSampleClick() {
    onLoadSample(pendingSampleModel, pendingAnalysisType);
  }

  function handleSampleSelect(sample: SampleModelId) {
    setPendingSampleModel(sample);
  }

  function handleSampleOpen(sample: SampleModelId) {
    setPendingSampleModel(sample);
    onLoadSample(sample, pendingAnalysisType);
  }

  function handleAnalysisSelect(analysisType: SampleAnalysisType) {
    setPendingAnalysisType(analysisType);
  }

  const uploadInput = (
    <input
      ref={uploadInputRef}
      className="hidden-file-input"
      type="file"
      tabIndex={-1}
      aria-hidden="true"
      accept={GEOMETRY_FILE_ACCEPT}
      onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) onUploadModel(file);
      }}
    />
  );
  const uploadAction = (
    <>
      <button className={isBlankProject ? "primary wide" : "secondary wide"} type="button" onClick={() => uploadInputRef.current?.click()}>
        <Upload size={16} />
        {isBlankProject ? "Upload model" : "Replace model"}
      </button>
      {isBlankProject ? (
        <Callout>Upload {SUPPORTED_GEOMETRY_FORMAT_LABEL} to import a model. {STL_PREVIEW_SCOPE_NOTE}</Callout>
      ) : isUploadedProject ? (
        <Callout>{isNativeCadImport ? `${geometry.filename} is loaded as a selectable STEP import.` : uploadPreviewFormat ? `${geometry.filename} is loaded with a ${uploadPreviewFormat} viewport preview. ${PREVIEW_ONLY_GEOMETRY_NOTICE}` : `${geometry.filename} cannot be previewed in this local viewer. Replace it with ${SUPPORTED_GEOMETRY_FORMAT_LABEL}.`}</Callout>
      ) : null}
    </>
  );
  const parametricBuilder = (
    <Collapsible title="Create parametric part" subtitle="Analytic STEP solid" defaultOpen={isBlankProject}>
      <ParametricPartBuilder onCreatePart={onUploadModel} />
    </Collapsible>
  );

  /* Plan 027 B: the panel leads with the state of THIS model. Alternatives
     (other samples, other analysis types) and the parametric builder sit in
     closed collapsibles below the actions; a blank project inverts that, since
     getting a model in is its only state. */
  return (
    <Panel title="Model" question="Is this the right part?" step="model" helper="Inspect the 3D part. Orbit with left-drag, pan with right-drag, zoom with scroll." study={study}>
      {uploadInput}
      {isBlankProject && uploadAction}
      {isBlankProject && parametricBuilder}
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
        <p className="panel-warning" role="alert"><AlertTriangle size={16} />{stepGeometry.message ?? "This STEP model is not a closed solid and automatic repair could not produce one. Repair it in CAD and upload it again."}</p>
      )}
      {(stepGeometry?.status === "repaired" || (stepGeometryResolvedByMesh && stepGeometry?.status === "repairable")) && (
        <Callout>Geometry repair complete. Open boundaries were converted into a closed solid for simulation; review the shape before relying on results.</Callout>
      )}
      <div className="summary-box">
        <Info label="Project" value={project.name} />
        <Info label="Study" value={study.name} />
        <Info label="Model" value={geometry?.filename ?? "No model loaded"} />
        <Info label="Bodies" value={String(bodyCount)} />
        <Info label="Faces" value={String(faceCount)} />
        {showSampleModelPicker && (
          <>
            {solverGeometryLabel && <Info label="Solved geometry" value={solverGeometryLabel} />}
            {modelVolumeMm3 !== undefined && <Info label="Volume" value={formatVolume(modelVolumeMm3, "mm^3", project.unitSystem)} />}
            {modelMassG !== undefined && <Info label="Mass" value={formatMass(modelMassG, "g", project.unitSystem)} />}
            <Info label="Sample analysis" value={sampleAnalysisLabel} />
          </>
        )}
        <Info label="Units" value={project.unitSystem === "US" ? "in" : "mm"} />
      </div>
      {/* Fit, views, section, mesh and dimensions live on the viewer toolbar now (plan 035,
          increment 3), so they work from every step. The measured dimensions still read
          here when they are switched on. */}
      {showDimensions && (
        <div className="view-tool-detail">
          <HelpLabel helpId="dimensions">Overall dimensions</HelpLabel>
          <ModelDimensions displayModel={displayModel} />
        </div>
      )}
      <SectionTitle helpId="orientation">Orientation</SectionTitle>
      <div className="orientation-controls" role="group" aria-label="Axis view">
        {(["x", "y", "z"] as const).map((axis) => (
          <button key={axis} className="secondary" type="button" onClick={() => onRotateModel(axis)} title={`View perpendicular to ${axis.toUpperCase()} axis`}>
            <Eye size={15} />
            {axis.toUpperCase()}
          </button>
        ))}
        {hasCustomOrientation && (
          <button className="secondary" type="button" onClick={onResetModelOrientation} title="Reset model orientation">
            <RotateCcw size={15} />
            Reset
          </button>
        )}
      </div>
      <p className="orientation-readout">{formatModelOrientation(displayModel)}</p>
      {!isBlankProject && !isUploadedProject && (
        <>
          <SectionTitle helpId="preconfigured">Preconfigured</SectionTitle>
          <div className="concept-card-list">
            <ConceptCard icon={<SupportIcon />} title={sampleSetup.boundaryTitle} detail={sampleSetup.boundaryDetail} tone="warning" />
            <ConceptCard icon={sampleSetup.actionIcon} title={sampleSetup.actionTitle} detail={sampleSetup.actionDetail} tone="accent" />
          </div>
          <Callout>{sampleSetup.callout}</Callout>
          {solverGeometry?.kind === "sample_procedural" && (
            <Callout>The solver meshes a simplified procedural bracket (base plate, upright, rib and drilled bores) rather than a STEP file, so volume, mass and results describe that shape.</Callout>
          )}
        </>
      )}
      {!isBlankProject && uploadAction}
      {showSampleModelPicker && (
        <Collapsible title="Change model" subtitle="Sample and analysis type" helpId="sampleModel">
          <div className="field">
            <div className="sample-option-grid panel-sample-grid" role="group" aria-label="Sample model">
              {SAMPLE_OPTIONS.map((option) => (
                <SampleOptionCard
                  key={option.id}
                  option={option}
                  selected={pendingSampleModel === option.id}
                  compact
                  analysisType={pendingAnalysisType}
                  onSelect={handleSampleSelect}
                  onOpen={handleSampleOpen}
                />
              ))}
            </div>
            <HelpLabel helpId="sampleModel">Analysis type</HelpLabel>
            <div className="segmented analysis-type sample-analysis-type-grid" role="group" aria-label="Analysis type">
              {SAMPLE_ANALYSIS_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  className={pendingAnalysisType === option.id ? "active" : ""}
                  type="button"
                  aria-pressed={pendingAnalysisType === option.id}
                  onClick={() => handleAnalysisSelect(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <button className="secondary wide" type="button" onClick={handleLoadSampleClick} title={`Reload ${sampleLabel} as ${sampleAnalysisLabel}`}>
              <RotateCcw size={16} />
              {`Load ${sampleAnalysis.label.toLowerCase()} sample`}
            </button>
          </div>
        </Collapsible>
      )}
      {!isBlankProject && parametricBuilder}
    </Panel>
  );
}
