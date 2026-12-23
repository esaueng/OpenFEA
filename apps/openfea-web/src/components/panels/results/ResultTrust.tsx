import { AlertTriangle, ChevronDown, CircleAlert, CircleCheck, Contrast, Info } from "lucide-react";
import type { AnswerButton } from "../../../state/answerActions";
import { TRUST_LABELS, TRUST_ORDER, type Trust, type TrustLine, type TrustStatus } from "../../../state/trust";
import type { SheetTab } from "../../../state/workspaceState";
import { unbrokenText } from "../../../unitDisplay";
import { SectionTitle } from "../PanelChrome";

/** The checks that a table under the part tells more about. */
const TABLES: Partial<Record<string, { tab: SheetTab; label: string }>> = {
  mesh: { tab: "mesh_check", label: "Open the mesh check" },
  convergence: { tab: "mesh_check", label: "Open the mesh check" },
  meshes: { tab: "mesh_check", label: "Open the mesh check" },
  shape: { tab: "element_shapes", label: "Open the element shapes" }
};

const STATUS_ICONS: Record<TrustStatus, typeof CircleCheck> = { pass: CircleCheck, info: Info, assumed: Contrast, check: CircleAlert, concern: AlertTriangle };

/** Whether the numbers can be relied on. The first line sums up, the open checks follow, and the passed ones fold away. Each row opens to what it means. */
export function ResultTrust({ trust, buttons = [], onAction, onOpenSheet }: { trust: Trust; buttons?: readonly AnswerButton[] } & RowActions) {
  const open = TRUST_ORDER.filter((status) => status !== "pass").flatMap((status) => trust.lines.filter((line) => line.status === status));
  const passed = trust.lines.filter(({ status }) => status === "pass");
  return (
    <section className="result-part result-trust" aria-label="Can it be trusted?">
      <div className="result-part-heading">
        <SectionTitle>Can it be trusted?</SectionTitle>
        <span data-status={trust.status}>{trust.headline}</span>
      </div>
      {open.length > 0 && <TrustList lines={open} onAction={onAction} onOpenSheet={onOpenSheet} />}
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
          <TrustList lines={passed} onAction={onAction} onOpenSheet={onOpenSheet} />
        </details>
      )}
    </section>
  );
}

interface RowActions {
  onAction?: (action: AnswerButton["action"]) => void;
  onOpenSheet?: (tab: SheetTab) => void;
}

function TrustList({ lines, onAction, onOpenSheet }: { lines: readonly TrustLine[] } & RowActions) {
  return (
    <ul>
      {lines.map((line) => {
        const Icon = STATUS_ICONS[line.status];
        const table = TABLES[line.id];
        return (
          <li key={line.id} data-status={line.status} data-check={line.id}>
            <details open={line.status === "concern"}>
              <summary>
                <Icon size={15} role="img" aria-label={TRUST_LABELS[line.status]} />
                <span>{line.label}</span>
                <strong>{unbrokenText(line.value)}</strong>
                <ChevronDown size={15} aria-hidden="true" />
              </summary>
              <p>{unbrokenText(line.detail)}</p>
              {line.button && onAction ? <button className="text-button" type="button" onClick={() => onAction(line.button!.action)}>{unbrokenText(line.button.label)}</button> : null}
              {table && onOpenSheet ? <button className="text-button" type="button" onClick={() => onOpenSheet(table.tab)}>{table.label}</button> : null}
            </details>
          </li>
        );
      })}
    </ul>
  );
}
