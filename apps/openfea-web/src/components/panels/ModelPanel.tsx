import { useMemo, useRef, useState } from "react";
import { effectiveMaterialProperties, materialCatalog } from "@openfea/materials";
import type { DisplayModel, Project, Study } from "@openfea/schema";
import { AlertTriangle, Eye, RotateCcw, Upload, Wrench } from "lucide-react";
import { GEOMETRY_FILE_ACCEPT, PREVIEW_ONLY_GEOMETRY_NOTICE, STL_PREVIEW_SCOPE_NOTE, SUPPORTED_GEOMETRY_FORMAT_LABEL, isPreviewOnlyGeometry } from "../../geometryFormats";
import { dimensionValuesForDisplayModel, sizeLabel, unusualSizeWarning } from "../../modelDimensions";
import { formatModelOrientation, getModelOrientation } from "../../modelOrientation";
import { massGramsForVolume, sampleSolidVolumeMm3, isSampleProject } from "../../modelPanelState";
import { stepGeometryMetadataForProject } from "../../stepGeometryState";
import { isAnalysisAnswer, type StudyAnswer } from "../../state/answerRule";
import { formatMass, formatVolume } from "../../unitDisplay";
import { ParametricPartBuilder } from "../ParametricPartBuilder";
import { SampleRows } from "../SampleRows";
import { sampleOptionFor, sampleStudiesFor } from "../sampleOptions";
import { Callout, Collapsible, HelpLabel, Info, Panel, SectionTitle, materialForId } from "./PanelChrome";
import type { RightPanelProps } from "./RightPanelProps";
import { NamedFaces } from "./NamedFaces";
import { useOpenEdit } from "./useOpenEdit";

/** Whether a sharp corner stands between the study and its answer. */
const offersFillets = (answer: StudyAnswer) => (isAnalysisAnswer(answer)
  ? answer.buttons.some(({ action }) => action.id === "use_part_with_fillets")
  : answer.openPoints.some(({ id, blocks }) => id === "corner" && blocks));

/** The part itself: what was loaded, how big it is, and how to replace it. Samples and built parts come after. */
export function ModelPanel({ project, displayModel, study, sampleModel, sampleAnalysisType = "static_stress", onRotateModel, onResetModelOrientation, onLoadSample, onUploadModel, onRepairModel, isRepairingModel = false, modelBodies = [], answer, pickedNameId, onPickNamedSelection, onRenameNamedSelection, onDeleteNamedSelection }: RightPanelProps) {
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  /** The part the dimensions typed below are for. A new one ends that. */
  const [buildsInsteadOf, setBuildsInsteadOf] = useState<Project["geometryFiles"] | null>(null);
  useOpenEdit(buildsInsteadOf === project.geometryFiles ? {} : null);
  const geometry = project.geometryFiles[0];
  const isSample = isSampleProject(project);
  const hasPart = Boolean(geometry) || displayModel.faces.length > 0;
  // A STEP import records one body at upload; its face registry knows the real solid count.
  const bodyCount = modelBodies.length > 1 ? modelBodies.length : displayModel.bodyCount;
  // A study added to the sample later has its own setup, which the lesson does not describe.
  const lesson = isSample && study.type === sampleAnalysisType
    ? sampleStudiesFor(sampleAnalysisType).find((option) => option.id === sampleModel)?.lesson
    : undefined;

  return (
    <Panel
      title="Geometry"
      helper={lesson
        ? "What this sample shows, and the part it uses."
        : hasPart ? "Check that this is the right part: compare its size and shape with the real one before you go on." : "Which part do you want to check? Upload your own, build a simple one, or open a sample."}
    >
      <StepGeometryNotice project={project} study={study} onRepairModel={onRepairModel} isRepairingModel={isRepairingModel} />
      {lesson && <Callout>{lesson} Press Run simulation to see it, or go through the steps first to see how it is set up.</Callout>}
      {hasPart && (
        <div className="summary-box part-facts">
          <PartSize displayModel={displayModel} unitSystem={project.unitSystem} fromFile={geometry?.metadata.source === "local-upload"} />
          {isSample ? <Info label="Sample" value={sampleOptionFor(sampleModel).title} /> : geometry && <Info label="File" value={geometry.filename} />}
          <Info label="Bodies" value={String(bodyCount)} />
          {/* A sample names only the faces its setup needs, not every side. */}
          <Info label={isSample ? "Selectable faces" : "Faces"} value={String(displayModel.faces.length)} />
          {isSample && <SampleSolidInfo project={project} displayModel={displayModel} study={study} />}
        </div>
      )}
      {displayModel.coreCloudGeometry?.kind === "sample_procedural" && (
        <p className="panel-copy">The solver meshes a simplified bracket (base plate, upright, rib and drilled holes), not a STEP file. Volume, mass and results describe that shape.</p>
      )}
      {modelBodies.length > 1 && <Callout>Each body can have its own material. Set it in the Material step.</Callout>}
      {isPreviewOnlyGeometry(displayModel) && <p className="panel-warning"><AlertTriangle size={16} />{PREVIEW_ONLY_GEOMETRY_NOTICE}</p>}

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
      <button className={hasPart ? "secondary wide" : "primary wide"} type="button" onClick={() => uploadInputRef.current?.click()}>
        <Upload size={16} />
        {hasPart ? "Replace part" : "Upload part"}
      </button>
      {answer && offersFillets(answer) && <Callout>For fillets at the sharp corner, add them in your CAD program and load its STEP file here. Supports and loads have to be placed again.</Callout>}
      {!hasPart && <Callout>Reads {SUPPORTED_GEOMETRY_FORMAT_LABEL} files. {STL_PREVIEW_SCOPE_NOTE}</Callout>}

      {hasPart && <OrientationControls displayModel={displayModel} onRotateModel={onRotateModel} onResetModelOrientation={onResetModelOrientation} />}

      {hasPart && <NamedFaces study={study} pickedNameId={pickedNameId} onPick={onPickNamedSelection} onRename={onRenameNamedSelection} onDelete={onDeleteNamedSelection} />}

      {(isSample || !hasPart) && (
        <Collapsible title={isSample ? "Open another sample" : "Open a sample"} subtitle="Ready to run" helpId="sampleModel">
          <SampleRows onOpen={onLoadSample} />
        </Collapsible>
      )}
      <Collapsible title="Build a simple part" subtitle="From a few dimensions">
        <div onChange={() => setBuildsInsteadOf(project.geometryFiles)}>
          <ParametricPartBuilder unitSystem={project.unitSystem} onCreatePart={onUploadModel} />
        </div>
      </Collapsible>
    </Panel>
  );
}

/** The size in the project's unit with the other unit beside it, so a wrong unit stands out before anything is solved. */
function PartSize({ displayModel, unitSystem, fromFile }: { displayModel: DisplayModel; unitSystem: Project["unitSystem"]; fromFile: boolean }) {
  const dimensions = dimensionValuesForDisplayModel(displayModel);
  if (!dimensions) return <Info label="Size" value="Not measured yet" />;
  const warning = fromFile ? unusualSizeWarning(dimensions, unitSystem) : undefined;
  return (
    <>
      <div className="part-size">
        <HelpLabel helpId="dimensions">Size (X × Y × Z)</HelpLabel>
        <strong>{sizeLabel(dimensions, unitSystem)}</strong>
        <small>
          {`= ${sizeLabel(dimensions, unitSystem === "US" ? "SI" : "US")}.`}
          {fromFile && (isPreviewOnlyGeometry(displayModel)
            ? " STL and OBJ files do not say which unit they use, so their numbers are read as millimeters."
            : " If this is not the size of the real part, the file was exported in the wrong unit.")}
        </small>
      </div>
      {warning && <p className="panel-warning" role="alert"><AlertTriangle size={16} />{warning} If it is wrong, export the part again from your CAD program in the right unit and replace it here.</p>}
    </>
  );
}

/**
 * Volume and mass of the solid the solver meshes for a sample, at the assigned
 * material's effective density. The beam's payload is a load, not part of it.
 */
function SampleSolidInfo({ project, displayModel, study }: { project: Project; displayModel: DisplayModel; study: Study }) {
  const materials = useMemo(() => materialCatalog(project.customMaterials), [project.customMaterials]);
  const assignment = study.materialAssignments.find((candidate) => !candidate.bodyId) ?? study.materialAssignments[0];
  const material = assignment ? materialForId(assignment.materialId, materials) : undefined;
  const volumeMm3 = sampleSolidVolumeMm3(displayModel.coreCloudGeometry);
  const massG = volumeMm3 !== undefined && material ? massGramsForVolume(volumeMm3, effectiveMaterialProperties(material, assignment?.parameters ?? {}).density) : undefined;
  return (
    <>
      {volumeMm3 !== undefined && <Info label="Volume" value={formatVolume(volumeMm3, "mm^3", project.unitSystem)} />}
      {massG !== undefined && <Info label="Mass" value={formatMass(massG, "g", project.unitSystem)} />}
    </>
  );
}

function StepGeometryNotice({ project, study, onRepairModel, isRepairingModel }: { project: Project; study: Study; onRepairModel?: () => void; isRepairingModel: boolean }) {
  const stepGeometry = stepGeometryMetadataForProject(project);
  const resolvedByMesh = Boolean(study.meshSettings.summary?.artifacts?.actualCoreModel);
  if (!stepGeometry) return null;
  if (stepGeometry.status === "repaired" || (resolvedByMesh && stepGeometry.status === "repairable")) {
    return <Callout>Geometry repair complete. Open boundaries were converted into a closed solid for simulation; review the shape before relying on results.</Callout>;
  }
  if (resolvedByMesh) return null;
  if (stepGeometry.status === "repairable") {
    return (
      <div className="step-repair-card" role="alert" aria-label="Open STEP surfaces detected">
        <p className="panel-warning"><AlertTriangle size={16} />{stepGeometry.message ?? "This STEP model has open or invalid surfaces and is not a closed simulation solid."}</p>
        <button className="outline-action wide" type="button" onClick={onRepairModel} disabled={isRepairingModel || !onRepairModel}>
          <Wrench size={16} />
          {isRepairingModel ? "Fixing model..." : "Fix open surfaces"}
        </button>
        <p className="panel-copy">This closes small gaps and may patch open edges. Review the repaired shape; everything placed on its faces is reset.</p>
      </div>
    );
  }
  if (stepGeometry.status === "unrepairable" || stepGeometry.status === "invalid") {
    return <p className="panel-warning" role="alert"><AlertTriangle size={16} />{stepGeometry.message ?? "This STEP model is not a closed solid and automatic repair could not produce one. Repair it in CAD and upload it again."}</p>;
  }
  return null;
}

function OrientationControls({ displayModel, onRotateModel, onResetModelOrientation }: Pick<RightPanelProps, "displayModel" | "onRotateModel" | "onResetModelOrientation">) {
  const orientation = getModelOrientation(displayModel);
  // The axis buttons only move the camera, so the model angles stay at zero.
  // Reset appears only for a project saved with a rotated model.
  const isRotated = orientation.x !== 0 || orientation.y !== 0 || orientation.z !== 0;
  return (
    <>
      <SectionTitle helpId="orientation">Orientation</SectionTitle>
      <div className="orientation-controls" role="group" aria-label="Axis view">
        {(["x", "y", "z"] as const).map((axis) => (
          <button key={axis} className="secondary" type="button" onClick={() => onRotateModel(axis)} title={`View perpendicular to ${axis.toUpperCase()} axis`}>
            <Eye size={15} />
            {axis.toUpperCase()}
          </button>
        ))}
        {isRotated && (
          <button className="secondary" type="button" onClick={onResetModelOrientation} title="Reset model orientation">
            <RotateCcw size={15} />
            Reset
          </button>
        )}
      </div>
      {isRotated
        ? <p className="orientation-readout">{formatModelOrientation(displayModel)}</p>
        : <p className="panel-copy">Turns the view, not the part. Z points up.</p>}
    </>
  );
}
