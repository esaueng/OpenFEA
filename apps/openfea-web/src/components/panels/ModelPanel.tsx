import { useMemo, useRef, useState } from "react";
import { effectiveMaterialProperties, materialCatalog } from "@openfea/materials";
import type { DisplayModel, Project, Study } from "@openfea/schema";
import { RotateCcw, Upload } from "lucide-react";
import { GEOMETRY_FILE_ACCEPT, PREVIEW_ONLY_GEOMETRY_NOTICE, STL_PREVIEW_SCOPE_NOTE, SUPPORTED_GEOMETRY_FORMAT_LABEL, isPreviewOnlyGeometry } from "../../geometryFormats";
import { dimensionValuesForDisplayModel, sizeLabel, unusualSizeWarning } from "../../modelDimensions";
import { formatModelOrientation, getModelOrientation } from "../../modelOrientation";
import { massGramsForVolume, sampleSolidVolumeMm3, isSampleProject } from "../../modelPanelState";
import { REPAIRED_PART_NOTE, UNCHECKED_PART_NOTE, repairDoubtSentences } from "../../repairDoubts";
import { stepGeometryMetadataForProject } from "../../stepGeometryState";
import { isAnalysisAnswer, type StudyAnswer } from "../../state/answerRule";
import { formatMass, formatVolume } from "../../unitDisplay";
import { ParametricPartBuilder } from "../ParametricPartBuilder";
import { SampleRows } from "../SampleRows";
import { sampleOptionFor, sampleStudiesFor } from "../sampleOptions";
import { Collapsible, HelpLabel, Info, Panel, PanelWarning, materialForId } from "./PanelChrome";
import { OpenGaps } from "./OpenGaps";
import type { RightPanelProps } from "./RightPanelProps";
import { NamedFaces } from "./NamedFaces";
import { useOpenEdit } from "./useOpenEdit";

/** Whether a sharp corner stands between the study and its answer. */
const offersFillets = (answer: StudyAnswer) => (isAnalysisAnswer(answer)
  ? answer.buttons.some(({ action }) => action.id === "use_part_with_fillets")
  : answer.openPoints.some(({ id, blocks }) => id === "corner" && blocks));

/** That the part is not as it came and what of it is a guess, or that nobody could check it. */
function PartCheckNote({ project }: { project: Project }) {
  const { status, repair } = stepGeometryMetadataForProject(project) ?? {};
  if (status === "unchecked") return <p className="panel-copy">{UNCHECKED_PART_NOTE}</p>;
  if (status !== "repaired") return null;
  const doubts = repairDoubtSentences(repair?.doubts);
  if (!doubts.length) return <p className="panel-copy">{REPAIRED_PART_NOTE}</p>;
  return <PanelWarning>{["The gaps of this part were closed here.", ...doubts, "Look at the part and compare it with the real one before you rely on the results."].join(" ")}</PanelWarning>;
}

/** The part itself: what was loaded, how big it is, and how to replace it. Samples and built parts come after. */
export function ModelPanel({ project, displayModel, study, sampleModel, sampleAnalysisType = "static_stress", onResetModelOrientation, onLoadSample, onUploadModel, onRepairModel, isRepairingModel = false, modelBodies = [], answer, pickedNameId, onPickNamedSelection, onRenameNamedSelection, onDeleteNamedSelection }: RightPanelProps) {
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
      step="model"
      title="Part"
      helper={lesson
        ? "What this sample shows, and the part it uses."
        : hasPart ? "Check that this is the right part: compare its size and shape with the real one before you go on." : "Which part do you want to check? Upload your own, build a simple one, or open a sample."}
    >
      <OpenGaps project={project} study={study} onRepairModel={onRepairModel} isRepairingModel={isRepairingModel} />
      <PartCheckNote project={project} />
      {lesson && <p className="panel-copy">{lesson} Press Run simulation to see it. The outline shows how it is set up.</p>}
      {hasPart && (
        <>
          <PartSize displayModel={displayModel} unitSystem={project.unitSystem} fromFile={geometry?.metadata.source === "local-upload"} />
          {isSample ? <Info label="Sample" value={sampleOptionFor(sampleModel).title} /> : geometry && <Info label="File" value={geometry.filename} />}
          <Info label="Bodies" value={String(bodyCount)} />
          {/* A sample names only the faces its setup needs, not every side. */}
          <Info label={isSample ? "Selectable faces" : "Faces"} value={String(displayModel.faces.length)} />
          {isSample && <SampleSolidInfo project={project} displayModel={displayModel} study={study} />}
        </>
      )}
      {displayModel.coreCloudGeometry?.kind === "sample_procedural" && (
        <p className="panel-copy">The run uses a simplified bracket (base plate, upright, rib and drilled holes). Volume, mass and results describe that shape.</p>
      )}
      {modelBodies.length > 1 && <p className="panel-copy">Each body can have its own material. Choose it under Material.</p>}
      {isPreviewOnlyGeometry(displayModel) && <PanelWarning>{PREVIEW_ONLY_GEOMETRY_NOTICE}</PanelWarning>}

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
      {answer && offersFillets(answer) && <p className="field-note">For fillets at the sharp corner, add them in your CAD program and load its STEP file here. Supports and loads have to be placed again.</p>}
      {!hasPart && <p className="field-note">Reads {SUPPORTED_GEOMETRY_FORMAT_LABEL} files. {STL_PREVIEW_SCOPE_NOTE}</p>}
      {hasPart && isTurned(displayModel) && (
        <>
          <button className="secondary wide" type="button" onClick={onResetModelOrientation}><RotateCcw size={16} aria-hidden="true" />Turn the part back</button>
          <p className="field-note">It was saved turned by {formatModelOrientation(displayModel)}.</p>
        </>
      )}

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

function isTurned(displayModel: DisplayModel) {
  const { x, y, z } = getModelOrientation(displayModel);
  return x !== 0 || y !== 0 || z !== 0;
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
      {warning && <PanelWarning role="alert">{warning} If it is wrong, export the part again from your CAD program in the right unit and replace it here.</PanelWarning>}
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
