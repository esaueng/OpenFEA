import type { MeshMaker } from '@openfea/schema';
import { expandedMetric, MESH_MAKERS, type MeshMakerCode, type Report } from './glimpseContract';
import { setFailureDiagnosticSink } from './diagnosticSink';
// Glimpse analytics: a basic count of app opens, and optional events under an app-scoped
// consent preference. Never a visitor ID.
const CONSENT_KEY = 'openfea.glimpse.consent.v1';
const EVENTS = ['workspace_opened', 'export_completed', 'export_failed', 'solver_completed', 'solver_failed', 'workflow_model', 'workflow_mesh', 'workflow_setup', 'workflow_run', 'workflow_results', 'feature_used', 'operation_latency'] as const;
export type UsageEvent = typeof EVENTS[number];
let withdrawn = false;
const pending = new Set<AbortController>();
function stopPending(): void {
  for (const controller of pending) controller.abort();
  pending.clear();
  reportCounts.clear();
}
export function hasAnalyticsConsent(): boolean {
  if (withdrawn || typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(CONSENT_KEY) === 'granted-v2';
  } catch {
    return false;
  }
}
function privacySignal(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    (navigator.doNotTrack === '1' ||
      (navigator as Navigator & { globalPrivacyControl?: boolean })
        .globalPrivacyControl === true)
  );
}
export function isAnalyticsEnabled(): boolean {
  return !privacySignal() && hasAnalyticsConsent();
}
/** The public app. Previews, self-hosted copies and local development count no opens. */
const COUNTED_HOSTS: readonly string[] = ['fea.esau.app'];
let openCounted = false;
/**
 * Basic statistics, without a choice to make: this page load was opened and seen. An empty
 * message to the app's own server, once per page load. It reads and stores nothing in the
 * browser, so reloads count again and people are not told apart. Not sent with DNT or GPC.
 */
export function countWorkspaceSession(): void {
  if (openCounted || typeof window === 'undefined' || !COUNTED_HOSTS.includes(window.location.hostname)) return;
  openCounted = true;
  const sendWhenVisible = () => {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', sendWhenVisible);
    void countVisit();
    if (privacySignal()) return;
    try {
      void fetch('/api/glimpse/workspace-session', {
        method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
      }).catch(() => undefined);
    } catch { /* Best effort. */ }
  };
  document.addEventListener('visibilitychange', sendWhenVisible);
  sendWhenVisible();
}
export function setAnalyticsEnabled(enabled: boolean): boolean {
  if (typeof window === 'undefined') return false;
  if (!enabled) {
    withdrawn = true;
    stopPending();
  }
  try {
    if (enabled) window.localStorage.setItem(CONSENT_KEY, 'granted-v2');
    else window.localStorage.removeItem(CONSENT_KEY);
    // A persisted revocation is represented by storage, so a later opt-in in
    // another tab is visible. Keep the page-local latch only after failure.
    withdrawn = false;
    window.dispatchEvent(new Event('glimpse-consent-changed'));
    return true;
  } catch {
    // Withdrawal always takes effect in this page, even if persistence fails.
    withdrawn = true;
    stopPending();
    window.dispatchEvent(new Event('glimpse-consent-changed'));
    return false;
  }
}
export function durationBucket(ms: number): string | null {
  if (!Number.isFinite(ms) || ms < 0) return null;
  return ms < 100 ? 'lt_100ms' : ms < 1000 ? '100ms_1s' : ms < 10000 ? '1s_10s' : ms < 60000 ? '10s_60s' : 'gte_60s';
}
const reportCounts = new Map<string, { event: string; bucket: string; count: number }>();
function countForReport(event: string, bucket: string): void {
  const key = `${event}:${bucket}`;
  const prior = reportCounts.get(key);
  if (prior) prior.count = Math.min(10000000, prior.count + 1);
  else if (reportCounts.size < 128) reportCounts.set(key, { event, bucket, count: 1 });
}
function sendMetric(event: string, bucket: string, detailed = false): void {
  if (!isAnalyticsEnabled()) return;
  if (detailed) countForReport(event, bucket);
  if (pending.size >= 4) return;
  const controller = new AbortController();
  pending.add(controller);
  try {
    void fetch('/api/glimpse/usage', {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event, bucket }), signal: controller.signal
    }).catch(() => undefined).finally(() => pending.delete(controller));
  } catch { pending.delete(controller); }
}
export function trackUsage(event: UsageEvent, elapsedMs?: number): void {
  if (!(EVENTS as readonly string[]).includes(event)) return;
  const bucket = event === 'operation_latency' ? durationBucket(elapsedMs ?? NaN) : 'none';
  if (bucket) sendMetric(event, bucket);
}
export function trackDetail(event: string, bucket = 'none'): void {
  if (expandedMetric(event, bucket, 'openfea')) sendMetric(event, bucket, true);
}
/** The code of a mesher and its reason. The reason's own words stay behind, and a code that is not on the list becomes "other". */
export function meshMakerCode({ name, reason }: MeshMaker): MeshMakerCode {
  const code = name === 'openfea' ? name : `gmsh_${reason?.code.replaceAll('-', '_')}`;
  return MESH_MAKERS.find((known) => known === code) ?? 'gmsh_other';
}
/** Counts who made a mesh, for the report alone: nothing is sent. */
export function countMeshMaker(maker: MeshMaker): void {
  if (isAnalyticsEnabled()) countForReport('mesh_maker', meshMakerCode(maker));
}
export function sizeBucket(bytes: number): string | null {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return null;
  return bytes < 1048576 ? 'lt_1mib' : bytes < 10485760 ? '1_10mib' : bytes < 104857600 ? '10_100mib' : 'gte_100mib';
}
export function trackSize(event: 'project_size' | 'transfer_upload' | 'transfer_download', bytes: number): void {
  const bucket = sizeBucket(bytes);
  if (bucket) trackDetail(event, bucket);
}
export function trackParts(count: number): void {
  if (!Number.isSafeInteger(count) || count < 0) return;
  trackDetail('part_count', count === 0 ? '0' : count === 1 ? '1' : count <= 10 ? '2_10' : count <= 100 ? '11_100' : 'gte_101');
}
export function diagnosticReport(): Report {
  // No timestamps, IDs, sequence, URLs, model contents or exception text.
  return { schema: 2, app: 'openfea', rows: isAnalyticsEnabled() ? [...reportCounts.values()].map(r => ({...r})) : [] };
}
export function downloadDiagnosticReport(): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(diagnosticReport(), null, 2)], {type: 'application/json'}));
  const link = document.createElement('a');
  link.href = url; link.download = 'glimpse-diagnostics.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
// Main-thread watchdog for `error_unresponsive`: one count per Long Task of
// 5 s or more, reported after the task ends. Only the fixed code is sent; the
// measured duration never leaves this function. It runs only while optional
// analytics is enabled, so nothing observes the page without consent. Engines
// without the Long Tasks API (currently non-Chromium) are not observed; a timer
// heartbeat fallback was left out to stay within the total JS budget.
export const UNRESPONSIVE_THRESHOLD_MS = 5000;
let stopWatchdog: (() => void) | null = null;
function startUnresponsiveWatchdog(): (() => void) | null {
  const Observer = (globalThis as { PerformanceObserver?: typeof PerformanceObserver }).PerformanceObserver;
  if (!Observer?.supportedEntryTypes?.includes('longtask')) return null;
  const observer = new Observer((list) => {
    for (const entry of list.getEntries()) if (entry.duration >= UNRESPONSIVE_THRESHOLD_MS) trackDetail('error_unresponsive');
  });
  try { observer.observe({ type: 'longtask' }); } catch { return null; }
  return () => observer.disconnect();
}
function syncWatchdog(): void {
  if (isAnalyticsEnabled()) stopWatchdog ??= startUnresponsiveWatchdog();
  else { stopWatchdog?.(); stopWatchdog = null; }
}
if (typeof window !== 'undefined') {
  window.addEventListener('error', () => trackDetail('error_runtime'));
  window.addEventListener('unhandledrejection', () => trackDetail('error_runtime'));
  window.addEventListener('storage', (event) => {
    if (event.key === CONSENT_KEY || event.key === null) {
      if (!isAnalyticsEnabled()) stopPending();
      window.dispatchEvent(new Event('glimpse-consent-changed'));
    }
  });
  window.addEventListener('glimpse-consent-changed', syncWatchdog);
  // Worker clients report error_worker / error_gpu_lost / error_out_of_memory here.
  setFailureDiagnosticSink(trackDetail);
  syncWatchdog();
}

// Visit counting is a separate, default-off choice. No existing usage grant
// covers it. Public Glimpse keys are scoped to exact production origins.
const VISIT_KEY = 'openfea.glimpse.visits.v1';
const VISIT_CHANGED = 'glimpse-visits-changed';
const visitSites = new Map([
  ['https://fea.esau.app', 'gl_adac4246eccbf073']
]);
let visitAttempted = false;
let visitBlocked = false;
let visitRequest: AbortController | undefined;

export function hasVisitConsent(): boolean {
  try {
    return !visitBlocked && window.localStorage.getItem(VISIT_KEY) === 'yes';
  } catch {
    return false;
  }
}

export function subscribeVisitConsent(listener: () => void) {
  window.addEventListener(VISIT_CHANGED, listener);
  return () => window.removeEventListener(VISIT_CHANGED, listener);
}

export function setVisitConsent(enabled: boolean): boolean {
  if (typeof window === 'undefined') return false;
  if (!enabled) visitRequest?.abort();
  try {
    if (enabled) window.localStorage.setItem(VISIT_KEY, 'yes');
    else window.localStorage.removeItem(VISIT_KEY);
    visitBlocked = false;
  } catch {
    visitBlocked = true;
    window.dispatchEvent(new Event(VISIT_CHANGED));
    return false;
  }
  window.dispatchEvent(new Event(VISIT_CHANGED));
  if (enabled) void countVisit();
  return true;
}

async function countVisit() {
  if (visitAttempted || typeof document === 'undefined' || document.visibilityState !== 'visible') return;
  const site = visitSites.get(window.location?.origin);
  if (!site || !hasVisitConsent() || privacySignal()) return;
  visitAttempted = true;
  visitRequest = new AbortController();
  try {
    await fetch('https://glimpse.esau.app/t/event', {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
      signal: visitRequest.signal,
      body: JSON.stringify({ v: 2, site, kind: 'view', page: '/' })
    });
  } catch {
    // Best effort. Never retry or let a blocked request affect the app.
  } finally {
    visitRequest = undefined;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== VISIT_KEY && event.key !== null) return;
    if (!hasVisitConsent()) visitRequest?.abort();
    window.dispatchEvent(new Event(VISIT_CHANGED));
  });
}
