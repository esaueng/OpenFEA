/* Step panel extracted from RightPanel.tsx: file move only, no behavior change.
   Shared contracts live in ./RightPanelProps; panels never import each other. */
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Anchor, ArrowRight, Check, ChevronDown, CircleHelp, X } from "lucide-react";
import { finiteExtrema } from "@openfea/core";

import type { DisplayModel, DynamicSolverSettings, LoadCase, Material, MeshQuality, ResultField, StructuralResultSummary, Study } from "@openfea/schema";
import { LOAD_DEFINITIONS, STUDY_TYPES } from "@openfea/study-core";

import type { WorkspaceNotice } from "../../workspaceNotice";

import type { StepId } from "../StepNav";
import { type LoadDirectionLabel, type LoadType } from "../../loadPreview";

import { type ResolvedResultProbe } from "../../resultSelection";

import { dimensionValuesForDisplayModel } from "../../modelDimensions";

import { SETTING_HELP, type SettingHelpId, type SettingHelpVisual } from "../../settingHelp";

import { getViewportTooltipPosition } from "../../tooltipPosition";
import { displayUnitText, forceForUnits, formatDisplayNumber, type UnitSystem } from "../../unitDisplay";
import type { NextSection } from "../../state/outline";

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

import { DEFAULT_DYNAMIC_OUTPUT_INTERVAL_SECONDS, MIN_DYNAMIC_OUTPUT_INTERVAL_SECONDS } from "./RightPanelProps";
import { faceSelectionForFace } from "../../namedSelections";
export function WorkspaceNoticeBanner({ notice, activeStep, onDismiss, onGoToStep, onRerun }: { notice: WorkspaceNotice; activeStep: StepId; onDismiss?: () => void; onGoToStep?: (step: StepId) => void; onRerun?: () => void }) {
  const showStepLink = Boolean(notice.step && notice.step !== activeStep && onGoToStep);
  return (
    <div className={`workspace-notice ${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}>
      <AlertTriangle size={16} aria-hidden="true" />
      <div className="workspace-notice-body">
        <strong>{notice.title}</strong>
        <p>{notice.message}</p>
        {notice.rerun && onRerun && <button type="button" className="text-button" onClick={onRerun}>Run again</button>}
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

/** The face's own per-face selection; a managed named selection that contains the face is not it (plan 036 R1.2). */
export function selectionForFace(study: Study, faceId: string) {
  return faceSelectionForFace(study, faceId);
}

export function selectionLabelForPanel(study: Study, selectionRef: string): string {
  return study.namedSelections.find((selection) => selection.id === selectionRef)?.name ?? selectionRef;
}

/**
 * Each section leads with the question it answers, under its name in the outline.
 * A panel without a question (Results, where the verdict is the answer) keeps its
 * title as the heading.
 */
export function Panel({ title, question, helper, children }: { title: string; question?: string; helper: string; step?: StepId; study?: Study; children: ReactNode }) {
  return (
    <div className="panel-section">
      <div className="panel-header">
        {question ? <div className="panel-eyebrow">{title}</div> : null}
        <h2 className={question ? "panel-question" : undefined}>{question ?? title}</h2>
        <p className="helper">{helper}</p>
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

export function sameLoadDirection(stored: unknown, draft: readonly number[]): boolean {
  if (!Array.isArray(stored) || stored.length !== 3 || !stored.every((value) => Number.isFinite(value))) return false;
  const norm = (vector: readonly number[]) => Math.hypot(vector[0] ?? 0, vector[1] ?? 0, vector[2] ?? 0) || 1;
  const dot = ((stored[0] as number) * (draft[0] ?? 0) + (stored[1] as number) * (draft[1] ?? 0) + (stored[2] as number) * (draft[2] ?? 0)) / (norm(stored as number[]) * norm(draft));
  return dot > 0.999;
}

export function structuralLoadCasesForPanel(study: Extract<Study, { type: "static_stress" | "dynamic_structural" }>): LoadCase[] {
  return study.loadCases?.length
    ? study.loadCases
    : [{ id: "case-default", name: "Default", enabled: true, loadIds: study.loads.map((load) => load.id) }];
}

/** What to do next, at the foot of the panel. Results puts its own actions here instead. */
export function PanelFooter({ next, ready, onNext, slotRef }: { next: NextSection | null; ready: boolean; onNext: () => void; slotRef?: (element: HTMLDivElement | null) => void }) {
  if (slotRef) return <div className="panel-footer" ref={slotRef} />;
  if (next) {
    return (
      <div className="panel-footer">
        <button className={next.missing ? "secondary panel-next missing" : "secondary panel-next"} type="button" onClick={onNext}>
          <span>Next: {next.label}</span>
          <ArrowRight size={16} aria-hidden="true" />
        </button>
      </div>
    );
  }
  return ready ? <div className="panel-footer"><p className="panel-ready"><Check size={15} aria-hidden="true" />Ready to run</p></div> : null;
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

/** Splits "0.001433 mm" into its number and a trailing unit, so the unit can be set smaller. */
export function splitHeadlineValue(value: string): { number: string; unit: string | null } {
  const match = /^(.*\d\S*)\s+([^\d\s]\S*)$/.exec(value);
  return match ? { number: match[1]!, unit: match[2]! } : { number: value, unit: null };
}

/* The one display level in the app. --fs-xl was defined in tokens.css and used nowhere,
   so the largest type in the workspace was 16px and the number a user ran the solve for
   rendered at the same size and weight as the solver-runner string. Every result panel
   states its headline figures through this, so the answer reads as the answer. */
export function Headline({ items }: { items: Array<{ label: string; value: string }> }) {
  return (
    <div className="result-headline">
      {items.map((item) => {
        // At 22px mono the unit made "0.001433 mm" wrap in a half-width column.
        const { number, unit } = splitHeadlineValue(displayUnitText(item.value));
        return (
          <div className="result-headline-item" key={item.label}>
            <span>{item.label}</span>
            <strong aria-label={displayUnitText(item.value)}>{number}{unit && <small className="result-headline-unit">{unit}</small>}</strong>
          </div>
        );
      })}
    </div>
  );
}

export function ModelDimensions({ displayModel }: { displayModel: DisplayModel }) {
  const dimensions = dimensionValuesForDisplayModel(displayModel);
  if (!dimensions) {
    return (
      <div className="summary-box dimension-box">
        <Info label="Dimensions" value="Unavailable" />
        <p>Real model extents are not available for this imported preview.</p>
      </div>
    );
  }

  return (
    <div className="summary-box dimension-box">
      <Info label="Overall" value={`${formatDimension(dimensions.x)} x ${formatDimension(dimensions.y)} x ${formatDimension(dimensions.z)} ${dimensions.units}`} />
      <Info label="X length" value={`${formatDimension(dimensions.x)} ${dimensions.units}`} />
      <Info label="Y depth" value={`${formatDimension(dimensions.y)} ${dimensions.units}`} />
      <Info label="Z height" value={`${formatDimension(dimensions.z)} ${dimensions.units}`} />
    </div>
  );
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

export function ConceptCard({ icon, title, detail, tone = "accent" }: { icon: ReactNode; title: string; detail: string; tone?: "accent" | "warning" }) {
  return (
    <div className="concept-card">
      <span className={`concept-icon ${tone}`}>{icon}</span>
      <span>
        <strong>{title}</strong>
        <small>{detail}</small>
      </span>
    </div>
  );
}

export function PlacementReadout({ selectedRef, label: labelOverride, fallbackLabel, detail, helpId }: { selectedRef: ReturnType<typeof selectionForFace> | undefined; /** Display form of the selection's label (e.g. in project units); wins over the stored one. */ label?: string; fallbackLabel?: string; detail?: string; helpId?: SettingHelpId }) {
  const label = labelOverride ?? selectedRef?.geometryRefs[0]?.label ?? fallbackLabel;
  const chip = (
    <div className={label ? "placement-chip ready" : "placement-chip"}>
      {label ? `Selected ${label}${detail ? ` · ${detail}` : ""}` : "Select a face in the model viewport"}
    </div>
  );
  if (!helpId) return chip;
  // The placement help used to render as a lone (?) on its own row above the chip.
  return (
    <div className="field placement-field">
      <HelpLabel helpId={helpId}>Placement</HelpLabel>
      {chip}
    </div>
  );
}

export function materialForId(materialId: string, materials: readonly Material[]): Material | undefined {
  return materials.find((material) => material.id === materialId);
}

export function SupportIcon() {
  return <Anchor size={18} strokeWidth={1.8} aria-hidden="true" />;
}

export function formatDimension(value: number) {
  return Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function formatLoadCapacity(value: number) {
  if (!Number.isFinite(value)) return "--";
  return value.toLocaleString(undefined, { maximumFractionDigits: value >= 100 ? 0 : 2 });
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

export function dynamicFrameEstimate(settings: DynamicSolverSettings): { count: number; hasFinalPartialStep: boolean } {
  const duration = Math.max(0, settings.endTime - settings.startTime);
  const outputInterval = normalizedDynamicOutputInterval(settings);
  const wholeSteps = Math.floor(duration / outputInterval);
  const remainder = duration - wholeSteps * outputInterval;
  const hasFinalPartialStep = remainder > outputInterval * 1e-9;
  return {
    count: Math.max(1, wholeSteps + 1 + (hasFinalPartialStep ? 1 : 0)),
    hasFinalPartialStep
  };
}

export function normalizedDynamicOutputInterval(settings: DynamicSolverSettings) {
  const requestedOutputInterval = Number.isFinite(settings.outputInterval) ? settings.outputInterval : DEFAULT_DYNAMIC_OUTPUT_INTERVAL_SECONDS;
  const backendMinimum = Math.max(DEFAULT_DYNAMIC_OUTPUT_INTERVAL_SECONDS, MIN_DYNAMIC_OUTPUT_INTERVAL_SECONDS);
  return Math.max(requestedOutputInterval, settings.timeStep, backendMinimum);
}

export function isDynamicLoadProfile(value: unknown): value is DynamicSolverSettings["loadProfile"] {
  return value === "ramp" || value === "step" || value === "quasi_static" || value === "sinusoidal";
}

export function formatNumber(value: number) {
  if (!Number.isFinite(value)) return "--";
  return value.toLocaleString(undefined, { maximumFractionDigits: value >= 100 ? 0 : 1 });
}

export function formatSeconds(value: number) {
  if (!Number.isFinite(value)) return "--";
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 6 })} s`;
}

export function loadTypeLabel(type: LoadType) {
  return LOAD_DEFINITIONS[type].label;
}

export function defaultValueForLoadType(type: LoadType) {
  return LOAD_DEFINITIONS[type].quantities[0]?.defaultValue ?? 0;
}

/** "Normal" is the face's outward normal, so "Opposite normal" pushes into the face. */
export function directionOptionLabel(direction: LoadDirectionLabel) {
  if (direction === "Normal") return "Out of face";
  if (direction === "Opposite normal") return "Into face";
  return `Global ${direction}`;
}

/** The same direction as a phrase for a load's summary line. */
export function directionPhrase(direction: LoadDirectionLabel) {
  if (direction === "Normal") return "out of the face";
  if (direction === "Opposite normal") return "into the face";
  return `along global ${direction}`;
}

export function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
