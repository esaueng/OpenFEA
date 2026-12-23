import { Fragment } from "react";
import { solverSettingsDefinition, type SolverSetting, type SolverSettingKey } from "@openfea/study-core";
import type { Study } from "@openfea/schema";
import type { SettingHelpId } from "../../../settingHelp";
import type { SolverSettingsPatch } from "../../../state/solverSettings";
import { HelpLabel, SettingHelpTrigger } from "../PanelChrome";
import { SettingNumberField } from "./SettingNumberField";
import { SETTING_NOTES, STUDY_NOTES, type SolverNoteProps } from "./solverNotes";

export const HELP_FOR_SETTING: Record<SolverSettingKey, SettingHelpId> = {
  startTime: "dynamicStartTime",
  endTime: "dynamicEndTime",
  timeStep: "dynamicTimeStep",
  outputInterval: "dynamicOutputInterval",
  loadProfile: "dynamicLoadProfile",
  minimumFrequency: "sweepRange",
  maximumFrequency: "sweepRange",
  frequencyCount: "sweepPoints",
  dampingRatio: "dampingRatio",
  modeCount: "modeCount",
  yielding: "yielding",
  loadSteps: "loadSteps"
};

/** The settings of the study's analysis type, each followed by what it means for this part. */
export function SolverSettingsForm(props: SolverNoteProps) {
  const { study } = props;
  const StudyNote = STUDY_NOTES[study.type];
  return (
    <>
      {solverSettingsDefinition(study).settings.map((setting) => {
        if (setting.kind === "number" && setting.applies?.(study) === false) return null;
        const Note = SETTING_NOTES[setting.key];
        return (
          <Fragment key={setting.key}>
            <SettingControl setting={setting} study={study} onChange={props.onChange} />
            {Note && <Note {...props} />}
          </Fragment>
        );
      })}
      {StudyNote && <StudyNote {...props} />}
    </>
  );
}

function SettingControl({ setting, study, onChange }: { setting: SolverSetting<Study>; study: Study; onChange?: (patch: SolverSettingsPatch) => void }) {
  const value = (study.solverSettings as Record<string, unknown>)[setting.key];
  const helpId = HELP_FOR_SETTING[setting.key];
  const store = (next: unknown) => onChange?.({ [setting.key]: next } as SolverSettingsPatch);
  switch (setting.kind) {
    case "number":
      return (
        <>
          <SettingNumberField
            name={setting.key}
            label={setting.label}
            helpId={helpId}
            unit={setting.unit}
            integer={setting.integer}
            value={typeof value === "number" ? value : undefined}
            automatic={setting.automatic?.(study)}
            limits={setting.limits(study)}
            step={typeof setting.step === "function" ? setting.step(study) : setting.step}
            onCommit={store}
          />
          {setting.description && <p className="field-note">{setting.description}</p>}
        </>
      );
    case "choice":
      return (
        <>
          <label className="field">
            <HelpLabel helpId={helpId}>{setting.label}</HelpLabel>
            <select value={String(value)} onChange={(event) => store(event.currentTarget.value)}>
              {setting.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <p className="field-note">{setting.options.find((option) => option.value === value)?.description}</p>
        </>
      );
    case "switch":
      return (
        <>
          <div className="solver-switch">
            <label className="toggle">
              <input type="checkbox" checked={value === true} onChange={(event) => store(event.currentTarget.checked || undefined)} />
              {setting.label}
            </label>
            <SettingHelpTrigger helpId={helpId} />
          </div>
          <p className="field-note">{setting.description}</p>
        </>
      );
  }
}
