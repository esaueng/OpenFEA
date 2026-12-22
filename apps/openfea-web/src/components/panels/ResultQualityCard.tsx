import { AlertTriangle, CircleAlert, CircleCheck } from "lucide-react";
import { QUALITY_STATUS_LABEL, type QualityStatus, type ResultQuality } from "../../resultQuality";
import { displayUnitText } from "../../unitDisplay";
import { SectionTitle } from "./PanelChrome";
import "../../styles/result-quality.css";

const STATUS_ICON: Record<QualityStatus, typeof CircleCheck> = { pass: CircleCheck, check: CircleAlert, concern: AlertTriangle };

/** Whether the numbers above can be relied on: one line per check, with what to do for each open one. */
export function ResultQualityCard({ quality }: { quality: ResultQuality }) {
  return (
    <section className="result-quality" aria-label="Result quality">
      <SectionTitle>Result quality</SectionTitle>
      <p className={`result-quality-summary ${quality.status}`}>{quality.headline}</p>
      <ul>
        {quality.lines.map((line) => {
          const Icon = STATUS_ICON[line.status];
          return (
            <li key={line.id} className={line.status} data-check={line.id}>
              <Icon size={15} aria-hidden="true" />
              <span className="result-quality-label">{line.label}</span>
              <strong>{displayUnitText(line.value)}</strong>
              <span className="result-quality-status">{QUALITY_STATUS_LABEL[line.status]}</span>
              <small>{line.detail}</small>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
