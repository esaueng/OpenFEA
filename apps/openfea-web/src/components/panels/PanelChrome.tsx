/* Step panel extracted from RightPanel.tsx: file move only, no behavior change.
   Shared contracts live in ./RightPanelProps; panels never import each other. */
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Check, ChevronDown, CircleHelp, X } from "lucide-react";
import { finiteExtrema } from "@openfea/core";

import type { Material, MeshQuality, ResultField, StructuralResultSummary, Study } from "@openfea/schema";

import type { WorkspaceNotice } from "../../workspaceNotice";

import type { StepId } from "../../state/steps";

import { type ResolvedResultProbe } from "../../resultSelection";


import { SETTING_HELP, type SettingHelpId, type SettingHelpVisual } from "../../settingHelp";

import { getViewportTooltipPosition } from "../../tooltipPosition";
import { displayUnitText, forceForUnits, formatDisplayNumber, type UnitSystem } from "../../unitDisplay";

export const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Where floating layers portal to. The theme class lives on `.app-shell`, not
 * on <body>, so a layer portalled to <body> always rendered with the dark
 * tokens — the export menu and every help tooltip stayed dark in light mode.
 * `.app-shell` has no transform or containment, so `position: fixed` inside it
 * still resolves against the viewport.
 */
export function themedPortalRoot(anchor: Element | null): Element {
  return anchor?.closest(".app-shell") ?? document.body;
}

export function WorkspaceNoticeBanner({ notice, activeStep, onDismiss, onGoToStep }: { notice: WorkspaceNotice; activeStep: StepId; onDismiss?: () => void; onGoToStep?: (step: StepId) => void }) {
  const showStepLink = Boolean(notice.step && notice.step !== activeStep && onGoToStep);
  return (
    <div className={`workspace-notice ${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}>
      {notice.tone === "success" ? <Check size={16} aria-hidden="true" /> : <AlertTriangle size={16} aria-hidden="true" />}
      <div className="workspace-notice-body">
        <strong>{notice.title}</strong>
        <p>{notice.message}</p>
        {showStepLink && (
          <button type="button" className="text-button" onClick={() => notice.step && onGoToStep?.(notice.step)}>
            Go to {notice.stepLabel ?? notice.step}
          </button>
        )}
      </div>
      {onDismiss && <button type="button" className="remove-glyph" aria-label="Dismiss notice" onClick={onDismiss}><X size={16} /></button>}
    </div>
  );
}

export function selectionLabelForPanel(study: Study, selectionRef: string): string {
  return study.namedSelections.find((selection) => selection.id === selectionRef)?.name ?? selectionRef;
}

/**
 * Each section leads with the question it answers, under its name in the outline.
 * A panel without a question (Results, where the verdict is the answer) keeps its
 * title as the heading.
 */
export function Panel({ title, helper, aside, children }: { title: ReactNode; helper?: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="panel-section">
      <div className="panel-header">
        <h2 tabIndex={-1}>{title}</h2>
        {aside}
        {helper ? <p className="helper">{helper}</p> : null}
      </div>
      <div className="panel-body">{children}</div>
    </div>
  );
}

export function meshPresetDescription(preset: MeshQuality) {
  if (preset === "coarse") return "a fast preview mesh for early setup checks";
  if (preset === "medium") return "a good balance between accuracy and speed";
  if (preset === "fine") return "a denser mesh for more detailed result gradients";
  return "an ultra-dense mesh for the finest contour gradients";
}

export function formatProbeReading(probe: ResolvedResultProbe): string {
  const value = Number.isFinite(probe.value) ? formatDisplayNumber(probe.value) : "Unavailable";
  return `${value}${probe.units ? ` ${probe.units}` : ""}`;
}

export function HelpLabel({ children, helpId }: { children: ReactNode; helpId: SettingHelpId }) {
  return (
    <span className="field-label-with-help">
      {children}
      <SettingHelpTrigger helpId={helpId} />
    </span>
  );
}

export const TOOLTIP_CLOSE_DELAY_MS = 140;

export function SettingHelpTrigger({ helpId }: { helpId: SettingHelpId }) {
  const tooltipId = useId();
  const help = SETTING_HELP[helpId];
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const tooltipRef = useRef<HTMLSpanElement | null>(null);
  const [isTooltipOpen, setIsTooltipOpen] = useState(false);
  const [tooltipStyle, setTooltipStyle] = useState<CSSProperties | undefined>();
  const closeTimerRef = useRef(0);

  /* WCAG 1.4.13 Hoverable: the panel portals ~8px from the trigger, so moving the pointer
     toward it left the trigger and closed the tooltip before it could be reached — and
     .field-tooltip's `pointer-events: none` meant it could not be hovered anyway. The
     grace period spans the gap; the portaled node cancels it on enter. */
  const cancelClose = () => window.clearTimeout(closeTimerRef.current);
  const closeSoon = () => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => setIsTooltipOpen(false), TOOLTIP_CLOSE_DELAY_MS);
  };

  useEffect(() => () => window.clearTimeout(closeTimerRef.current), []);

  useEffect(() => {
    if (!isTooltipOpen || typeof window === "undefined") return undefined;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      cancelClose();
      setIsTooltipOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [isTooltipOpen]);

  const updateTooltipPosition = () => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === "undefined") return;
    const tooltipRect = tooltipRef.current?.getBoundingClientRect();
    const position = getViewportTooltipPosition({
      triggerRect: trigger.getBoundingClientRect(),
      viewport: { width: window.innerWidth, height: window.innerHeight },
      tooltip: { width: tooltipRect?.width || 340, height: tooltipRect?.height || 142 }
    });
    setTooltipStyle({ top: position.top, left: position.left });
  };

  useIsomorphicLayoutEffect(() => {
    if (!isTooltipOpen) return;
    updateTooltipPosition();
  }, [isTooltipOpen, helpId]);

  useEffect(() => {
    if (!isTooltipOpen || typeof window === "undefined") return;
    window.addEventListener("resize", updateTooltipPosition);
    window.addEventListener("scroll", updateTooltipPosition, true);
    return () => {
      window.removeEventListener("resize", updateTooltipPosition);
      window.removeEventListener("scroll", updateTooltipPosition, true);
    };
  }, [isTooltipOpen]);

  return (
    <span
      ref={triggerRef}
      className="tooltip-trigger"
      tabIndex={0}
      role="button"
      aria-label={`${help.title} help`}
      aria-describedby={isTooltipOpen ? tooltipId : undefined}
      onMouseEnter={() => { cancelClose(); setIsTooltipOpen(true); }}
      onMouseLeave={closeSoon}
      onFocus={() => { cancelClose(); setIsTooltipOpen(true); }}
      onBlur={() => { cancelClose(); setIsTooltipOpen(false); }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setIsTooltipOpen((current) => !current);
      }}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <CircleHelp size={15} aria-hidden="true" />
      {isTooltipOpen &&
        createPortal(
          <span
            ref={tooltipRef}
            id={tooltipId}
            className="field-tooltip field-tooltip--floating"
            role="tooltip"
            style={tooltipStyle}
            onMouseEnter={cancelClose}
            onMouseLeave={closeSoon}
          >
            <HelpVisual kind={help.visual} />
            <strong>{help.title}</strong>
            <span>{help.body}</span>
          </span>,
          themedPortalRoot(triggerRef.current)
        )}
    </span>
  );
}

export function HelpVisual({ kind }: { kind: SettingHelpVisual }) {
  return (
    <span className={`help-visual ${kind}`} aria-hidden="true">
      <span className="help-part" />
      <span className="help-force" />
      <span className="help-grid" />
    </span>
  );
}

export function Info({ label, value }: { label: string; value: string }) {
  return <div className="info-row"><span>{label}</span><strong>{displayUnitText(value)}</strong></div>;
}

export function SectionTitle({ children, helpId }: { children: ReactNode; helpId?: SettingHelpId }) {
  return <h3 className="section-title">{helpId ? <HelpLabel helpId={helpId}>{children}</HelpLabel> : children}</h3>;
}

export function Callout({ children }: { children: ReactNode }) {
  return <p className="callout">{children}</p>;
}

export function Collapsible({ title, subtitle, helpId, defaultOpen = false, children }: { title: string; subtitle?: string; helpId?: SettingHelpId; defaultOpen?: boolean; children: ReactNode }) {
  const details = (
    <details className="collapsible-section" open={defaultOpen}>
      <summary className="collapsible-summary">
        <span className="collapsible-title">{title}</span>
        {subtitle && <span className="collapsible-subtitle">{subtitle}</span>}
        <ChevronDown className="collapsible-chevron" size={16} aria-hidden="true" />
      </summary>
      <div className="collapsible-body">{children}</div>
    </details>
  );
  if (!helpId) return details;
  // A <summary> is itself the toggle button, so a help button inside it was a control nested
  // in a control (axe nested-interactive): screen readers announced one merged button and
  // the trigger could not be reached on its own. It sits beside the summary instead,
  // overlaid on the same row.
  return (
    <div className="collapsible-help-anchor">
      {details}
      <span className="collapsible-help">
        <SettingHelpTrigger helpId={helpId} />
      </span>
    </div>
  );
}

export function materialForId(materialId: string, materials: readonly Material[]): Material | undefined {
  return materials.find((material) => material.id === materialId);
}

export function formatDimension(value: number) {
  return Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function formatEquivalentForce(valueNewtons: number, unitSystem: UnitSystem) {
  const converted = forceForUnits(valueNewtons, "N", unitSystem);
  return `${formatNumber(converted.value)} ${converted.units}`;
}

export function interpolatedFrameTimeSeconds(frames: Array<{ frameIndex: number; timeSeconds: number }>, framePosition: number): number {
  if (!frames.length) return 0;
  const first = frames[0]!;
  const last = frames[frames.length - 1]!;
  if (framePosition <= first.frameIndex) return first.timeSeconds;
  if (framePosition >= last.frameIndex) return last.timeSeconds;
  const lower = [...frames].reverse().find((frame) => frame.frameIndex <= framePosition) ?? first;
  const upper = frames.find((frame) => frame.frameIndex >= framePosition) ?? last;
  if (lower.frameIndex === upper.frameIndex) return lower.timeSeconds;
  const blend = (framePosition - lower.frameIndex) / (upper.frameIndex - lower.frameIndex);
  return lower.timeSeconds + (upper.timeSeconds - lower.timeSeconds) * Math.max(0, Math.min(1, blend));
}

export function peakDisplacementFrame(fields: ResultField[], summary: StructuralResultSummary): { value: number; units: string; timeSeconds: number } | null {
  const displacementFields = fields.filter((field) => field.type === "displacement");
  if (!displacementFields.length) {
    if (!summary.transient || !Number.isFinite(summary.maxDisplacement)) return null;
    return {
      value: summary.maxDisplacement,
      units: summary.maxDisplacementUnits,
      timeSeconds: summary.transient.peakDisplacementTimeSeconds
    };
  }
  const peak = displacementFields
    .map((field) => ({ field, value: activeFieldAbsMax(field) }))
    .reduce((best, item) => item.value > best.value ? item : best, { field: displacementFields[0]!, value: activeFieldAbsMax(displacementFields[0]!) });
  return { value: peak.value, units: peak.field.units, timeSeconds: peak.field.timeSeconds ?? summary.transient?.peakDisplacementTimeSeconds ?? 0 };
}

export function activeFieldAbsMax(field: ResultField): number {
  const valueExtent = finiteExtrema(field.values, (value) => Math.abs(value));
  const sampleExtent = finiteExtrema(field.samples ?? [], (sample) => Math.abs(sample.value));
  const maximum = Math.max(valueExtent?.max ?? 0, sampleExtent?.max ?? 0);
  if (valueExtent || sampleExtent) return maximum;
  return Math.max(Math.abs(Number(field.min) || 0), Math.abs(Number(field.max) || 0));
}

export function formatNumber(value: number) {
  if (!Number.isFinite(value)) return "--";
  return value.toLocaleString(undefined, { maximumFractionDigits: value >= 100 ? 0 : 1 });
}

export function formatSeconds(value: number) {
  if (!Number.isFinite(value)) return "--";
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 6 })} s`;
}
