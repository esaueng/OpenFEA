import type { ComponentType } from "react";
import type { DisplayModel, DynamicSolverSettings, HarmonicSolverSettings, MeshConnection, Project, Study, StudyType, SupportedStudyType } from "@openfea/schema";
import { isNonlinearStudy, openingContacts, solverSettingsDefinition, storedFrames, yields, type NumberSetting, type SolverSettingKey } from "@openfea/study-core";
import { scaledLoads } from "../../../resultAssessment";
import { SLOW_LOAD_PERIODS, STEPS_PER_PERIOD } from "../../../resultQuality";
import { effectiveAssignedMaterial } from "../../../safetyFactorBasis";
import type { NaturalFrequencies } from "../../../state/naturalFrequencies";
import type { SolverSettingsPatch } from "../../../state/solverSettings";
import { formatMaterialStress, formatResultMetric } from "../../../unitDisplay";
import type { StepId } from "../../../state/steps";
import { formatSeconds, Info, selectionLabelForPanel } from "../PanelChrome";
import { numberText } from "./numberSetting";

export interface SolverNoteProps {
  study: Study;
  project: Project;
  displayModel: DisplayModel;
  naturalFrequencies?: NaturalFrequencies | null;
  onChange?: (patch: SolverSettingsPatch) => void;
  onStepSelect: (step: StepId) => void;
  onOpenStudyOfType?: (type: SupportedStudyType) => void;
}

const formatHz = (value: number) => formatResultMetric(value, "Hz");

/** What a setting means for this part, shown under it. */
export const SETTING_NOTES: Partial<Record<SolverSettingKey, ComponentType<SolverNoteProps>>> = {
  timeStep: TimeStepNote,
  dampingRatio: DampingNote,
  maximumFrequency: SweepRangeNote,
  yielding: YieldStrengthNote
};

/** What a run of the whole study involves, shown under its settings. */
export const STUDY_NOTES: Partial<Record<StudyType, ComponentType<SolverNoteProps>>> = {
  static_stress: NonlinearNote,
  linear_buckling: LoadFactorNote,
  dynamic_structural: StoredFramesNote
};

/** Whether an answer that hangs on the damping has to call it an assumption. No run changes with it. */
function DampingNote({ study, onChange }: SolverNoteProps) {
  return (
    <label className="toggle">
      <input type="checkbox" name="dampingMeasured" checked={(study.solverSettings as HarmonicSolverSettings).dampingMeasured === true} onChange={(event) => onChange?.({ dampingMeasured: event.currentTarget.checked || undefined })} />
      This damping was measured on the part
    </label>
  );
}

/** The longest step that follows a vibration at this frequency, rounded down to two digits. */
export function timeStepFollowing(frequencyHz: number): number {
  const longest = 1 / (frequencyHz * STEPS_PER_PERIOD.pass);
  const digit = 10 ** (Math.floor(Math.log10(longest)) - 1);
  return Number((Math.floor(longest / digit + 1e-9) * digit).toPrecision(2));
}

function TimeStepNote({ study, project, naturalFrequencies, onChange, onOpenStudyOfType }: SolverNoteProps) {
  const settings = study.solverSettings as DynamicSolverSettings;
  const { timeStep } = settings;
  if (!naturalFrequencies) {
    return (
      <div className="solver-note">
        <p>
          A step of {formatSeconds(timeStep)} follows vibration up to about {formatHz(1 / (timeStep * STEPS_PER_PERIOD.pass))}. Small stiff parts often vibrate at hundreds of hertz, and a step that is too long gives wrong peaks. A vibration study finds the lowest frequency of this part.
        </p>
        <ModalStudyButton project={project} onOpenStudyOfType={onOpenStudyOfType} />
      </div>
    );
  }
  const first = naturalFrequencies.hz[0]!;
  const source = `${formatHz(first)} (from “${naturalFrequencies.studyName}”)`;
  if (follows(timeStep, first)) {
    return <p className="solver-note">Short enough to follow the first natural frequency of the part, {source}.</p>;
  }
  const slowLoad = spreadsLoad(settings, first);
  const needed = timeStepFollowing(first);
  const limit = numberSetting(study, "timeStep").limits(study).lower!;
  return (
    <div className={slowLoad ? "solver-note" : "solver-note warning"}>
      <p>This step is too long to follow the first natural frequency of the part, {source}. That takes {formatSeconds(needed)} or less, a twentieth of one vibration.</p>
      {slowLoad && <p>Your load changes slowly compared with this vibration, so the part follows it almost as it would a static load and little is missed.</p>}
      {needed >= limit.value && <button className="text-button" type="button" onClick={() => onChange?.({ timeStep: needed })}>Use {formatSeconds(needed)}</button>}
      {needed < limit.value && !slowLoad && <p>The shortest step this run allows is {formatSeconds(limit.value)}. {limit.because ? `${limit.because} A shorter run allows shorter steps.` : "Peaks of this vibration cannot be followed here."}</p>}
    </div>
  );
}

function follows(timeStep: number, frequencyHz: number): boolean {
  return timeStep <= 1 / (frequencyHz * STEPS_PER_PERIOD.pass) + 1e-12;
}

/** Every load profile but the step spreads its load over the whole run. */
function spreadsLoad({ startTime, endTime, loadProfile }: DynamicSolverSettings, frequencyHz: number): boolean {
  return loadProfile !== "step" && (endTime - startTime) * frequencyHz >= SLOW_LOAD_PERIODS;
}

function numberSetting(study: Study, key: SolverSettingKey): NumberSetting<Study> {
  return solverSettingsDefinition(study).settings.find((setting): setting is NumberSetting<Study> => setting.key === key)!;
}

function StoredFramesNote({ study, naturalFrequencies }: SolverNoteProps) {
  const settings = study.solverSettings as DynamicSolverSettings;
  const { startTime, endTime, timeStep } = settings;
  const frames = storedFrames(settings);
  const first = naturalFrequencies?.hz[0];
  return (
    <>
      <div className="summary-box">
        <Info label="Time steps" value={Math.ceil((endTime - startTime) / timeStep - 1e-9).toLocaleString()} />
        <Info label="Stored frames" value={`${frames.count.toLocaleString()}, every ${formatSeconds(frames.interval)}`} />
      </div>
      {frames.count > 1000 && <p className="panel-copy">Many frames can make results slow to load and play.</p>}
      {frames.hasShortLastInterval && <p className="panel-copy">The last frame is stored at the end time, sooner after the one before it.</p>}
      {first !== undefined && follows(timeStep, first) && 1 / (first * frames.interval) < STEPS_PER_PERIOD.check && (
        <p className="panel-copy">Fewer than {STEPS_PER_PERIOD.check} frames are stored during one vibration at {formatHz(first)}, so playback jumps. The moments of largest deformation are stored as well.</p>
      )}
    </>
  );
}

const LISTED_FREQUENCIES = 4;

function SweepRangeNote({ study, project, naturalFrequencies, onOpenStudyOfType }: SolverNoteProps) {
  const { minimumFrequency, maximumFrequency } = study.solverSettings as HarmonicSolverSettings;
  if (!naturalFrequencies) {
    return (
      <div className="solver-note">
        <p>The part shakes hardest at its natural frequencies, so the range should include the ones your load can reach. A vibration study lists them.</p>
        <ModalStudyButton project={project} onOpenStudyOfType={onOpenStudyOfType} />
      </div>
    );
  }
  const { hz, studyName } = naturalFrequencies;
  const covered = hz.filter((frequency) => frequency >= minimumFrequency && frequency <= maximumFrequency);
  const highest = hz.at(-1)!;
  return (
    <p className="solver-note">
      {covered.length
        ? `The range covers ${covered.length === 1 ? "one natural frequency" : `${covered.length} natural frequencies`} of the part: ${listed(covered)}, from “${studyName}”.`
        : `The range covers none of the natural frequencies found in “${studyName}”. The nearest is ${formatHz(nearestTo(hz, minimumFrequency, maximumFrequency))}.`}
      {highest < maximumFrequency && ` That study lists none above ${formatHz(highest)}, so the range may hold more.`}
    </p>
  );
}

function listed(frequencies: readonly number[]): string {
  const shown = frequencies.slice(0, LISTED_FREQUENCIES).map(formatHz);
  const more = frequencies.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown[0]!;
}

function nearestTo(frequencies: readonly number[], low: number, high: number): number {
  const distance = (frequency: number) => Math.max(low - frequency, frequency - high, 0);
  return frequencies.reduce((nearest, frequency) => (distance(frequency) < distance(nearest) ? frequency : nearest));
}

function ModalStudyButton({ project, onOpenStudyOfType }: Pick<SolverNoteProps, "project" | "onOpenStudyOfType">) {
  if (!onOpenStudyOfType) return null;
  const exists = project.studies.some((study) => study.type === "modal_analysis");
  return <button className="text-button" type="button" onClick={() => onOpenStudyOfType("modal_analysis")}>{exists ? "Open the vibration study" : "Add a vibration study"}</button>;
}

function LoadFactorNote({ study }: SolverNoteProps) {
  return (
    <div className="solver-note">
      <p>Each mode has a load factor: how many times larger {scaledLoads(study)} would have to be, all at the same time, for the part to buckle in that shape. At 3 it buckles under three times your loads, below 1 before they are reached. The lowest factor decides.</p>
      <p>The calculation assumes that the part is perfectly shaped and stays elastic until then. Real parts are slightly bent and may yield first, so they buckle at a lower load. Keep a margin.</p>
    </div>
  );
}

function YieldStrengthNote({ study, project, displayModel, onStepSelect }: SolverNoteProps) {
  if (!yields(study)) return null;
  const assigned = study.materialAssignments.flatMap((assignment) => effectiveAssignedMaterial(study, assignment, project.customMaterials ?? [], displayModel) ?? []);
  // Bodies of one material can still differ in strength, by how each is made.
  const strengths = new Map(assigned.map(({ material, effective }) => {
    const label = `${material.name} yields at`;
    const strength = formatMaterialStress(effective.yieldStrength, project.unitSystem);
    return [`${label} ${strength}`, { label, strength }];
  }));
  return (
    <div className="solver-note">
      {strengths.size > 0 && (
        <div className="summary-box">
          {[...strengths].map(([key, { label, strength }]) => <Info key={key} label={label} value={strength} />)}
        </div>
      )}
      <p>The material carries no more than this. Most metals harden as they stretch and carry somewhat more, so real parts usually deform less than calculated.</p>
      <button className="text-button" type="button" onClick={() => onStepSelect("material")}>{strengths.size ? "Change the strength in Material" : "Choose a material"}</button>
    </div>
  );
}

function NonlinearNote({ study, onStepSelect }: SolverNoteProps) {
  const contacts = study.contacts.filter((connection) => connection.type === "contact");
  const opening = openingContacts(study);
  if (!isNonlinearStudy(study)) {
    return (
      <div className="solver-note">
        <p>This study is linear: twice the load gives twice the result.{contacts.length > 0 && " Its contacts stay closed, even where the parts would lift off."}</p>
        {contacts.length > 0 && <button className="text-button" type="button" onClick={() => onStepSelect("connections")}>Let a contact open in Connections</button>}
      </div>
    );
  }
  return (
    <section className="solver-note" aria-label="Why this study is nonlinear">
      <p>This study is nonlinear, because:</p>
      <ul>
        {yields(study) && <li>the material can yield</li>}
        {opening.map((contact) => <li key={contact.id}>{contactName(study, contact)} can open{contact.frictionCoefficient ? `, with friction ${numberText(contact.frictionCoefficient)}` : ""}</li>)}
      </ul>
      <p>The solver finds the answer in steps, which takes longer. Twice the load no longer gives twice the result, so every load case and combination is solved on its own and results cannot be added or scaled afterwards. Deformations are taken to be small.</p>
    </section>
  );
}

function contactName(study: Study, { source, target }: MeshConnection): string {
  return `the contact between ${selectionLabelForPanel(study, source)} and ${selectionLabelForPanel(study, target)}`;
}
