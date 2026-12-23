import { useId, useState } from "react";
import { Activity, ArrowDownToLine, AudioWaveform, ChevronsDownUp, Thermometer, TrendingUp, X, type LucideIcon } from "lucide-react";
import { STUDY_ANALYSIS_TYPES, type Study, type SupportedStudyType } from "@openfea/schema";
import { STUDY_TYPES } from "@openfea/study-core";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { useWorkspace } from "../../state/workspace";
import { notCopied } from "../../studyTypeSwitch";

const TYPE_ICONS: Record<SupportedStudyType, LucideIcon> = {
  static_stress: ArrowDownToLine,
  modal_analysis: AudioWaveform,
  linear_buckling: ChevronsDownUp,
  dynamic_structural: TrendingUp,
  harmonic_response: Activity,
  steady_state_thermal: Thermometer
};

/** What a project without a study shows: the choice that starts the first one. */
export function FirstStudyScreen() {
  return (
    <main className="first-study" aria-labelledby="first-study-title">
      <section className="workflow-modal study-type-dialog">
        <header className="workflow-modal-header"><h2 id="first-study-title">What do you want to find out?</h2></header>
        <StudyTypeForm source={null} />
      </section>
    </main>
  );
}

export function NewStudyDialog({ source, onClose }: { source: Study | null; onClose: () => void }) {
  const dialogRef = useFocusTrap<HTMLElement>(true, onClose);
  return (
    <div className="workflow-modal-backdrop" role="presentation">
      <section ref={dialogRef} className="workflow-modal study-type-dialog" role="dialog" aria-modal="true" aria-labelledby="new-study-title">
        <header className="workflow-modal-header">
          <h2 id="new-study-title">New study</h2>
          <button className="icon-button" type="button" aria-label="Close new study" onClick={onClose}><X size={18} aria-hidden="true" /></button>
        </header>
        <StudyTypeForm source={source} onDone={onClose} />
      </section>
    </div>
  );
}

/** Picks an analysis type and whether to start from the open study's setup. */
function StudyTypeForm({ source, onDone }: { source: Study | null; onDone?: () => void }) {
  const { documents } = useWorkspace();
  const name = useId();
  const [type, setType] = useState<SupportedStudyType>(() => STUDY_ANALYSIS_TYPES.find((candidate) => candidate !== source?.type) ?? "static_stress");
  const [copySetup, setCopySetup] = useState(true);
  const dropped = source && copySetup ? notCopied(source, type) : null;

  function add(): void {
    if (!source || !copySetup) documents.createStudy(type);
    else if (source.type === type) documents.duplicateStudy(source.id);
    else documents.createStudyFromActive(type);
    onDone?.();
  }

  return (
    <form onSubmit={(event) => { event.preventDefault(); add(); }}>
      <fieldset className="study-type-list">
        <legend className="visually-hidden">Analysis type</legend>
        {STUDY_ANALYSIS_TYPES.map((candidate) => {
          const Icon = TYPE_ICONS[candidate];
          const { label, term, description } = STUDY_TYPES[candidate];
          return (
            <label key={candidate} className="study-type-option" onDoubleClick={add}>
              <input type="radio" name={name} value={candidate} checked={type === candidate} data-initial-focus={type === candidate || undefined} onChange={() => setType(candidate)} />
              <Icon size={20} aria-hidden="true" />
              <span>
                <strong>{label} <small>{term}</small></strong>
                <small>{description}</small>
              </span>
            </label>
          );
        })}
      </fieldset>
      <footer className="workflow-modal-footer">
        {source ? (
          <label className="study-type-copy">
            <input type="checkbox" checked={copySetup} onChange={(event) => setCopySetup(event.currentTarget.checked)} />
            <span>
              Copy the setup of {source.name}
              {dropped ? <small>{`${dropped.charAt(0).toUpperCase()}${dropped.slice(1)} do not apply to this analysis and are left out.`}</small> : null}
            </span>
          </label>
        ) : <span />}
        <button className="primary" type="submit">Add study</button>
      </footer>
    </form>
  );
}
