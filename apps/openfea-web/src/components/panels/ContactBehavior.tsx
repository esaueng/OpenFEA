import "../../styles/solver-settings.css";
import type { MeshConnection, Study } from "@openfea/schema";
import { PanelWarning, SettingHelpTrigger, selectionLabelForPanel } from "./PanelChrome";
import { SettingNumberField } from "./solver/SettingNumberField";

/** Whether one contact may open, and how it slides once it can. */
export function ContactBehavior({ study, contact, onChange }: { study: Study; contact: MeshConnection; onChange?: (contact: MeshConnection) => void }) {
  const followed = study.type === "static_stress";
  // Contacts copied from a static study can still be closed here, never opened.
  if (!followed && !contact.separation) return null;
  const { separation: _separation, frictionCoefficient: _friction, ...closed } = contact;
  const pair = `${selectionLabelForPanel(study, contact.source)} and ${selectionLabelForPanel(study, contact.target)}`;
  return (
    <div className="contact-behavior">
      <div className="solver-switch">
        <label className="toggle">
          <input
            type="checkbox"
            aria-label={`Contact between ${pair} can open`}
            checked={contact.separation === true}
            onChange={(event) => onChange?.(event.currentTarget.checked ? { ...closed, separation: true } : closed)}
          />
          Can open
        </label>
        <SettingHelpTrigger helpId="contactOpening" />
      </div>
      {!followed && <PanelWarning>Only a static stress study can follow a contact that opens. Turn this off to run.</PanelWarning>}
      {followed && contact.separation && (
        <SettingNumberField
          label="Friction coefficient"
          helpId="contactFriction"
          value={contact.frictionCoefficient ?? 0}
          limits={{ lower: { value: 0 } }}
          step={0.05}
          onCommit={(friction) => onChange?.({ ...closed, separation: true, ...(friction ? { frictionCoefficient: friction } : {}) })}
        />
      )}
    </div>
  );
}
