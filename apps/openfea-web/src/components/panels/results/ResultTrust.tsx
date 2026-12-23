import { AlertTriangle, ChevronDown, CircleAlert, CircleCheck } from "lucide-react";
import { QUALITY_STATUS_LABEL, type QualityLine, type QualityStatus, type ResultQuality } from "../../../resultQuality";
import type { AnswerButton } from "../../../state/answerActions";
import type { SheetTab } from "../../../state/workspaceState";
import { displayUnitText } from "../../../unitDisplay";
import { SectionTitle } from "../PanelChrome";

/** The checks that a table under the part tells more about. */
const TABLES: Partial<Record<QualityLine["id"], { tab: SheetTab; label: string }>> = {
  mesh: { tab: "mesh_check", label: "Open the mesh check" },
  convergence: { tab: "mesh_check", label: "Open the mesh check" },
  shape: { tab: "element_shapes", label: "Open the element shapes" }
};

const STATUS_ICONS: Record<QualityStatus, typeof CircleCheck> = { pass: CircleCheck, check: CircleAlert, concern: AlertTriangle };

/** Whether the numbers can be relied on. The first line sums up, the open checks follow, and the passed ones fold away. Each row opens to what it means. */
export function ResultTrust({ quality, buttons = [], onAction, onOpenSheet }: { quality: ResultQuality; buttons?: readonly AnswerButton[]; onAction?: (action: AnswerButton["action"]) => void; onOpenSheet?: (tab: SheetTab) => void }) {
  const ofStatus = (status: QualityStatus) => quality.lines.filter((line) => line.status === status);
  const open = [...ofStatus("concern"), ...ofStatus("check")];
  const passed = ofStatus("pass");
  return (
    <section className="result-part result-trust" aria-label="Can it be trusted?">
      <div className="result-part-heading">
        <SectionTitle>Can it be trusted?</SectionTitle>
        <span data-status={quality.status}>{quality.headline}</span>
      </div>
      {open.length > 0 && <QualityList lines={open} onOpenSheet={onOpenSheet} />}
      {buttons.map(({ action, label, disabled }) => (
        <button key={action.id} className="text-button" type="button" disabled={disabled} onClick={() => onAction?.(action)}>{label}</button>
      ))}
      {passed.length > 0 && (
        <details className="result-trust-passed">
          <summary>
            <CircleCheck size={15} aria-hidden="true" />
            <span>{passed.length} {passed.length === 1 ? "check" : "checks"} passed</span>
            <ChevronDown size={15} aria-hidden="true" />
          </summary>
          <QualityList lines={passed} onOpenSheet={onOpenSheet} />
        </details>
      )}
    </section>
  );
}

function QualityList({ lines, onOpenSheet }: { lines: readonly QualityLine[]; onOpenSheet?: (tab: SheetTab) => void }) {
  return (
    <ul>
      {lines.map((line) => {
        const Icon = STATUS_ICONS[line.status];
        const table = TABLES[line.id];
        return (
          <li key={line.id} data-status={line.status} data-check={line.id}>
            <details open={line.status === "concern"}>
              <summary>
                <Icon size={15} role="img" aria-label={QUALITY_STATUS_LABEL[line.status]} />
                <span>{line.label}</span>
                <strong>{displayUnitText(line.value)}</strong>
                <ChevronDown size={15} aria-hidden="true" />
              </summary>
              <p>{line.detail}</p>
              {table && onOpenSheet ? <button className="text-button" type="button" onClick={() => onOpenSheet(table.tab)}>{table.label}</button> : null}
            </details>
          </li>
        );
      })}
    </ul>
  );
}
