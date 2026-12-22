import { AlertTriangle, ChevronDown, CircleAlert, CircleCheck } from "lucide-react";
import { QUALITY_STATUS_LABEL, type QualityLine, type QualityStatus, type ResultQuality } from "../../resultQuality";
import { displayUnitText } from "../../unitDisplay";
import { SectionTitle } from "./PanelChrome";
import "../../styles/result-quality.css";

const STATUS_ICON: Record<QualityStatus, typeof CircleCheck> = { pass: CircleCheck, check: CircleAlert, concern: AlertTriangle };

/**
 * Whether the numbers above can be relied on: one line per check, with what to do
 * for each open one. Concerns lead and passed checks fold away, so the list reads
 * as a to-do list and shrinks as the result improves.
 */
export function ResultQualityCard({ quality }: { quality: ResultQuality }) {
  const open = [...quality.lines.filter((line) => line.status === "concern"), ...quality.lines.filter((line) => line.status === "check")];
  const passed = quality.lines.filter((line) => line.status === "pass");
  return (
    <section className="result-quality" aria-label="Result quality">
      <SectionTitle>Result quality</SectionTitle>
      {open.length > 0 && <QualityList lines={open} />}
      {passed.length > 0 && (
        <details className="result-quality-passed">
          <summary>
            <CircleCheck size={15} aria-hidden="true" />
            <span>{open.length ? `${passed.length} ${passed.length === 1 ? "check" : "checks"} passed` : quality.headline}</span>
            <ChevronDown size={15} aria-hidden="true" />
          </summary>
          <QualityList lines={passed} />
        </details>
      )}
    </section>
  );
}

function QualityList({ lines }: { lines: readonly QualityLine[] }) {
  return (
    <ul>
      {lines.map((line) => {
        const Icon = STATUS_ICON[line.status];
        return (
          <li key={line.id} data-status={line.status} data-check={line.id}>
            <Icon size={15} aria-hidden="true" />
            <span>{line.label}</span>
            <span className="result-quality-status">{QUALITY_STATUS_LABEL[line.status]}</span>
            <strong>{displayUnitText(line.value)}</strong>
            <small>{line.detail}</small>
          </li>
        );
      })}
    </ul>
  );
}
