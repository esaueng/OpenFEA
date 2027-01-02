import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CadRefusalCode } from '@openfea/cad';
import type { MeshMaker } from '@openfea/schema';
import type * as Analytics from './analytics';
import { MESH_MAKERS, parseReport } from './glimpseContract';
let analytics: typeof Analytics;
let store: Map<string,string>;
let send: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(async () => {
  vi.resetModules();
  store = new Map();
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    localStorage: { getItem: (key:string) => store.get(key) ?? null, setItem: (key:string,value:string) => {store.set(key,value);}, removeItem: (key:string) => {store.delete(key);} }
  }));
  vi.stubGlobal('navigator', {doNotTrack:'0'});
  send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null,{status:204}));
  vi.stubGlobal('fetch', send);
  analytics = await import('./analytics');
});
afterEach(() => {vi.unstubAllGlobals();vi.restoreAllMocks();});
describe('Glimpse explicit consent', () => {
  it('defaults off, including the legacy default and opt-out preferences', () => {
    store.set('opencae.analytics.optOut.v1','0');
    expect(analytics.isAnalyticsEnabled()).toBe(false);
    analytics.trackUsage('workspace_opened');
    expect(send).not.toHaveBeenCalled();
  });
  it('sends only allowlisted values after explicit opt-in and never cookies or referrers', async () => {
    expect(analytics.setAnalyticsEnabled(true)).toBe(true);
    analytics.trackUsage('export_completed');
    expect(send).toHaveBeenCalledOnce();
    const [url,options] = send.mock.calls[0]!;
    if (!options) throw new Error('missing fetch options');
    expect(url).toBe('/api/glimpse/usage');
    expect(options.credentials).toBe('omit'); expect(options.referrerPolicy).toBe('no-referrer');
    expect(JSON.parse(typeof options.body === 'string' ? options.body : '')).toEqual({event:'export_completed',bucket:'none'});
    expect([...store.values()]).toEqual(['granted-v2']);
    analytics.trackUsage('operation_latency',1234);
    expect(JSON.parse(send.mock.calls[1]![1]!.body as string)).toEqual({event:'operation_latency',bucket:'1s_10s'});
  });
  it('withdraws immediately and aborts in-flight sends without reload or retries', () => {
    send.mockImplementation(() => new Promise<Response>(() => undefined));
    analytics.setAnalyticsEnabled(true); analytics.trackUsage('workspace_opened');
    const signal = send.mock.calls[0]![1]!.signal as AbortSignal;
    analytics.setAnalyticsEnabled(false);
    expect(signal.aborted).toBe(true); expect(analytics.isAnalyticsEnabled()).toBe(false);
    analytics.trackUsage('export_completed'); expect(send).toHaveBeenCalledOnce();
  });
  it('fails closed when preference storage is blocked, including withdrawal write failures', () => {
    analytics.setAnalyticsEnabled(true);
    vi.spyOn(window.localStorage,'removeItem').mockImplementation(() => {throw new Error('blocked');});
    analytics.setAnalyticsEnabled(false); analytics.trackUsage('workspace_opened');
    expect(analytics.isAnalyticsEnabled()).toBe(false); expect(send).not.toHaveBeenCalled();
    vi.spyOn(window.localStorage,'setItem').mockImplementation(() => {throw new Error('blocked');});
    expect(analytics.setAnalyticsEnabled(true)).toBe(false);
    expect(analytics.isAnalyticsEnabled()).toBe(false);
  });
  it('rechecks consent on every send and follows cross-tab withdrawal', () => {
    send.mockImplementation(() => new Promise<Response>(() => undefined));
    analytics.setAnalyticsEnabled(true); analytics.trackUsage('workspace_opened');
    store.clear();
    const event = new Event('storage'); Object.defineProperty(event,'key',{value:null}); window.dispatchEvent(event);
    expect(send.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    analytics.trackUsage('feature_used'); expect(send).toHaveBeenCalledOnce();
  });
  it('honors DNT and GPC and rejects free-text events and invalid timings', () => {
    analytics.setAnalyticsEnabled(true);
    vi.stubGlobal('navigator',{globalPrivacyControl:true}); analytics.trackUsage('workspace_opened');
    vi.stubGlobal('navigator',{doNotTrack:'1'}); analytics.trackUsage('workspace_opened');
    vi.stubGlobal('navigator',{});
    analytics.trackUsage('operation_latency',Infinity); analytics.trackUsage('operation_latency',-1);
    analytics.trackUsage('private.step' as Parameters<typeof analytics.trackUsage>[0]);
    expect(send).not.toHaveBeenCalled();
  });
  it('never throws or retries when delivery fails synchronously', () => {
    analytics.setAnalyticsEnabled(true);
    send.mockImplementation(() => { throw new Error('unavailable'); });
    expect(() => analytics.trackUsage('export_completed')).not.toThrow();
    expect(send).toHaveBeenCalledOnce();
  });

});

it('requires fresh consent for expanded diagnostics and never includes raw data in reports', () => {
    store.set('openfea.glimpse.consent.v1','granted-v1');
    analytics.trackDetail('error_runtime');
    expect(send).not.toHaveBeenCalled();
    analytics.setAnalyticsEnabled(true);
    analytics.trackDetail('error_runtime');
    analytics.trackDetail('private.step');
    analytics.trackDetail('project_size','private-project');
    expect(analytics.diagnosticReport()).toEqual({schema:2,app:'openfea',rows:[{event:'error_runtime',bucket:'none',count:1}]});
    expect(send).toHaveBeenCalledOnce();
    analytics.setAnalyticsEnabled(false);
    expect(analytics.diagnosticReport().rows).toEqual([]);
});
it('records only coarse validated size and part observations', () => {
    analytics.setAnalyticsEnabled(true);
    analytics.trackSize('project_size',1048576);
    analytics.trackParts(7);
    analytics.trackParts(-1); analytics.trackParts(Infinity);
    analytics.trackSize('project_size',NaN);
    expect(analytics.diagnosticReport().rows).toEqual([
      {event:'project_size',bucket:'1_10mib',count:1},
      {event:'part_count',bucket:'2_10',count:1}
    ]);
});

const NEW_CODES = ['error_unresponsive', 'error_gpu_lost', 'error_out_of_memory', 'error_worker'] as const;
function sentBodies(): unknown[] {
  return send.mock.calls.map(call => JSON.parse(call[1]!.body as string));
}
class FakeLongTaskObserver {
  static supportedEntryTypes = ['longtask'];
  static instances: FakeLongTaskObserver[] = [];
  observed: unknown[] = [];
  readonly disconnect = vi.fn();
  constructor(readonly callback: (list: {getEntries(): {duration:number}[]}) => void) { FakeLongTaskObserver.instances.push(this); }
  observe(options: unknown) { this.observed.push(options); }
  emit(...durations: number[]) { this.callback({getEntries: () => durations.map(duration => ({duration}))}); }
}
describe('Glimpse diagnostic codes approved 13 Nov 2026', () => {
  it('sends each new code as the bare code after v2 opt-in only, and suppresses it under DNT/GPC', () => {
    for (const code of NEW_CODES) analytics.trackDetail(code);
    store.set('openfea.glimpse.consent.v1','granted-v1');
    for (const code of NEW_CODES) analytics.trackDetail(code);
    expect(send).not.toHaveBeenCalled();
    analytics.setAnalyticsEnabled(true);
    for (const code of NEW_CODES) analytics.trackDetail(code);
    expect(sentBodies()).toEqual(NEW_CODES.map(event => ({event, bucket:'none'})));
    for (const code of NEW_CODES) analytics.trackDetail(code, 'gte_5s');
    vi.stubGlobal('navigator',{globalPrivacyControl:true}); analytics.trackDetail('error_gpu_lost');
    vi.stubGlobal('navigator',{doNotTrack:'1'}); analytics.trackDetail('error_worker');
    expect(send).toHaveBeenCalledTimes(NEW_CODES.length);
    vi.stubGlobal('navigator',{});
    expect(analytics.diagnosticReport().rows).toEqual(NEW_CODES.map(event => ({event, bucket:'none', count:1})));
    analytics.setAnalyticsEnabled(false);
    expect(analytics.diagnosticReport().rows).toEqual([]);
    analytics.trackDetail('error_out_of_memory');
    expect(send).toHaveBeenCalledTimes(NEW_CODES.length);
  });
  it('keeps the app working when an older Glimpse rejects a code it does not know', async () => {
    analytics.setAnalyticsEnabled(true);
    send.mockResolvedValueOnce(new Response(null,{status:400})).mockRejectedValueOnce(new TypeError('network'));
    expect(() => { analytics.trackDetail('error_worker'); analytics.trackDetail('error_gpu_lost'); }).not.toThrow();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(send).toHaveBeenCalledTimes(2);
    analytics.trackDetail('error_worker');
    expect(send).toHaveBeenCalledTimes(3);
  });
});
describe('which mesher made a mesh', () => {
  const byGmsh = (code: string, message = 'ours gave none: face 3 of private.step has no mesh'): MeshMaker => ({name:'gmsh', reason:{code, message}});
  // Typed, so that a new reason to refuse a part needs a code here.
  const REFUSALS: Record<CadRefusalCode, string> = {
    'not-solid':'gmsh_not_solid', unreadable:'gmsh_unreadable', 'no-solids':'gmsh_no_solids', 'too-large':'gmsh_too_large', unmeasurable:'gmsh_unmeasurable',
    untriangulated:'gmsh_untriangulated', 'not-closed':'gmsh_not_closed', unsupported:'gmsh_unsupported', unmeshed:'gmsh_unmeshed', stopped:'gmsh_stopped',
    // The reader of the app can join bodies, and the other two are new since no mesh is made by Gmsh any more.
    'no-joining':'gmsh_other', overlap:'gmsh_other', materials:'gmsh_other',
    // Only from the check and the repair of a part, which make no mesh.
    damaged:'gmsh_other',
    // New since no mesh is made by Gmsh any more.
    'inside-out':'gmsh_other', 'mixed-sides':'gmsh_other'
  };
  const OTHERS = {'several-bodies':'gmsh_several_bodies', 'local-sizes':'gmsh_local_sizes', connections:'gmsh_connections', units:'gmsh_units', 'flat-elements':'gmsh_flat_elements', timeout:'gmsh_timeout'};
  it('is counted in the report after opt-in only, as a code, and is never sent', () => {
    analytics.countMeshMaker({name:'openfea'});
    analytics.setAnalyticsEnabled(true);
    expect(analytics.diagnosticReport().rows).toEqual([]);
    analytics.countMeshMaker({name:'openfea'}); analytics.countMeshMaker({name:'openfea'});
    analytics.countMeshMaker(byGmsh('several-bodies'));
    vi.stubGlobal('navigator',{globalPrivacyControl:true}); analytics.countMeshMaker({name:'openfea'});
    vi.stubGlobal('navigator',{});
    const report = analytics.diagnosticReport();
    expect(report.rows).toEqual([{event:'mesh_maker',bucket:'openfea',count:2},{event:'mesh_maker',bucket:'gmsh_several_bodies',count:1}]);
    expect(parseReport(JSON.parse(JSON.stringify(report)))).toEqual(report);
    for (const bucket of MESH_MAKERS) analytics.trackDetail('mesh_maker', bucket);
    expect(send).not.toHaveBeenCalled();
    analytics.setAnalyticsEnabled(false);
    expect(analytics.diagnosticReport().rows).toEqual([]);
  });
  it('has a code for every reason the app gives, and "other" for what is not on the list', () => {
    const reasons = Object.entries({...REFUSALS, ...OTHERS});
    for (const [code, bucket] of reasons) expect(analytics.meshMakerCode(byGmsh(code))).toBe(bucket);
    expect(new Set(MESH_MAKERS)).toEqual(new Set(['openfea', 'gmsh_other', ...reasons.map(([, bucket]) => bucket)]));
    for (const code of ['private.step', 'face-upload-3', '7.5 mm', 'other', '', 'openfea', 'constructor']) expect(analytics.meshMakerCode(byGmsh(code))).toBe('gmsh_other');
    expect(analytics.meshMakerCode({name:'gmsh'})).toBe('gmsh_other');
  });
  it('keeps everything that is not on the list out of a report', () => {
    const report = (row: object, app = 'openfea') => parseReport({schema:2, app, rows:[{event:'mesh_maker', bucket:'gmsh_units', count:1, ...row}]});
    expect(report({})).not.toBeNull();
    for (const bucket of ['none', 'gmsh', 'several-bodies', 'gmsh_several-bodies', 'gmsh_private.step', 'private.step', 'face-upload-3', '7.5', 'ours gave none: face 3 has no mesh', '', null, 3]) expect(report({bucket}), String(bucket)).toBeNull();
    for (const event of ['mesh_makers', 'mesher', 'private.step', 'constructor']) expect(report({event}), event).toBeNull();
    for (const key of ['message', 'reason', 'file', 'face', 'part', 'sizeMm', 'nodes']) expect(report({[key]:'x'}), key).toBeNull();
    expect(report({}, 'openzcad')).toBeNull();
  });
});
describe('error_unresponsive watchdog', () => {
  // A fresh window too, so the module instance from beforeEach cannot react.
  async function reload() {
    vi.stubGlobal('window', Object.assign(new EventTarget(), {localStorage: window.localStorage}));
    vi.resetModules(); analytics = await import('./analytics');
  }
  it('does not observe the page without consent, then counts one code per long task of 5 s or more', async () => {
    FakeLongTaskObserver.instances = [];
    vi.stubGlobal('PerformanceObserver', FakeLongTaskObserver);
    await reload();
    expect(FakeLongTaskObserver.instances).toHaveLength(0);
    analytics.setAnalyticsEnabled(true);
    expect(FakeLongTaskObserver.instances).toHaveLength(1);
    const observer = FakeLongTaskObserver.instances[0]!;
    expect(observer.observed).toEqual([{type:'longtask'}]);
    observer.emit(4999, 120);
    expect(send).not.toHaveBeenCalled();
    observer.emit(5000, 61234);
    expect(sentBodies()).toEqual([{event:'error_unresponsive',bucket:'none'},{event:'error_unresponsive',bucket:'none'}]);
    expect(JSON.stringify(sentBodies())).not.toMatch(/5000|61234/);
    analytics.setAnalyticsEnabled(false);
    expect(observer.disconnect).toHaveBeenCalledOnce();
  });
  it('stays inert where the Long Tasks API is unavailable', async () => {
    vi.stubGlobal('PerformanceObserver', undefined);
    store.set('openfea.glimpse.consent.v1','granted-v2');
    await expect(reload()).resolves.toBeUndefined();
    analytics.setAnalyticsEnabled(false); analytics.setAnalyticsEnabled(true);
    expect(send).not.toHaveBeenCalled();
  });
});
describe('error_gpu_lost for the WebGL viewer', () => {
  function renderer() {
    const canvas = Object.assign(new EventTarget(), {isConnected:true});
    const original = vi.fn();
    return {canvas, original, gl: {domElement: canvas, forceContextLoss: original}};
  }
  it('counts an unexpected context loss but not renderer teardown or a detached canvas', async () => {
    const { watchWebGlContextLoss } = await import('./diagnosticSink');
    analytics.setAnalyticsEnabled(true);
    const lost = renderer();
    watchWebGlContextLoss(lost.gl);
    lost.canvas.dispatchEvent(new Event('webglcontextlost'));
    expect(sentBodies()).toEqual([{event:'error_gpu_lost',bucket:'none'}]);

    const disposed = renderer();
    watchWebGlContextLoss(disposed.gl);
    disposed.gl.forceContextLoss();
    expect(disposed.original).toHaveBeenCalledOnce();
    disposed.canvas.dispatchEvent(new Event('webglcontextlost'));

    const detached = renderer();
    watchWebGlContextLoss(detached.gl);
    detached.canvas.isConnected = false;
    detached.canvas.dispatchEvent(new Event('webglcontextlost'));
    expect(send).toHaveBeenCalledOnce();
  });
  it('sends nothing without consent', async () => {
    const { watchWebGlContextLoss } = await import('./diagnosticSink');
    const lost = renderer();
    watchWebGlContextLoss(lost.gl);
    lost.canvas.dispatchEvent(new Event('webglcontextlost'));
    expect(send).not.toHaveBeenCalled();
  });
});
describe('worker-client failure sink', () => {
  it('connects worker-client failure codes to the consent-gated sender', async () => {
    const { reportFailureDiagnostic } = await import('./diagnosticSink');
    reportFailureDiagnostic('error_worker');
    expect(send).not.toHaveBeenCalled();
    analytics.setAnalyticsEnabled(true);
    reportFailureDiagnostic('error_worker'); reportFailureDiagnostic('error_out_of_memory'); reportFailureDiagnostic('error_gpu_lost');
    expect(sentBodies()).toEqual([{event:'error_worker',bucket:'none'},{event:'error_out_of_memory',bucket:'none'},{event:'error_gpu_lost',bucket:'none'}]);
  });
});

describe('app opens', () => {
  let page: EventTarget & { visibilityState: string };
  beforeEach(() => {
    page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('document', page);
    Object.assign(window, { location: { hostname: 'fea.esau.app' } });
  });
  const visibility = (state: string) => { page.visibilityState = state; page.dispatchEvent(new Event('visibilitychange')); };
  it('sends one empty message per page load, without a choice and without storage', () => {
    analytics.countWorkspaceSession(); analytics.countWorkspaceSession();
    visibility('hidden'); visibility('visible');
    expect(send).toHaveBeenCalledExactlyOnceWith('/api/glimpse/workspace-session', {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
    });
    expect([...store.keys()]).toEqual([]);
  });
  it('waits until the page is seen', () => {
    page.visibilityState = 'hidden';
    analytics.countWorkspaceSession();
    expect(send).not.toHaveBeenCalled();
    visibility('visible');
    expect(send).toHaveBeenCalledOnce();
  });
  it.each([{ doNotTrack: '1' }, { globalPrivacyControl: true }])('sends nothing with a privacy signal: %j', (signal) => {
    vi.stubGlobal('navigator', signal);
    analytics.countWorkspaceSession(); visibility('visible');
    expect(send).not.toHaveBeenCalled();
  });
  it.each(['localhost', '127.0.0.1', 'feature.esau.workers.dev', 'self-hosted.example', 'xfea.esau.app'])('sends nothing on %s', (hostname) => {
    Object.assign(window, { location: { hostname } });
    analytics.countWorkspaceSession();
    expect(send).not.toHaveBeenCalled();
  });
  it('never throws when delivery fails', () => {
    send.mockImplementation(() => { throw new Error('unavailable'); });
    expect(() => analytics.countWorkspaceSession()).not.toThrow();
  });
});

describe('optional web visits', () => {
  const endpoint = 'https://glimpse.esau.app/t/event';
  const page = (hostname = 'fea.esau.app') => {
    Object.assign(window, { location: { hostname, origin: 'https://' + hostname, pathname: '/private', search: '?name=secret' } });
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  };
  it.each([
    ['fea.esau.app', 'gl_adac4246eccbf073']
  ])('sends one fixed root view on %s only after separate permission', (hostname, site) => {
    page(hostname);
    analytics.setAnalyticsEnabled(true);
    expect(analytics.hasVisitConsent()).toBe(false);
    analytics.countWorkspaceSession();
    expect(send).not.toHaveBeenCalledWith(endpoint, expect.anything());
    send.mockClear();
    expect(analytics.setVisitConsent(true)).toBe(true);
    analytics.setVisitConsent(true);
    expect(send).toHaveBeenCalledExactlyOnceWith(endpoint, expect.objectContaining({
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      body: JSON.stringify({ v: 2, site, kind: 'view', page: '/' })
    }));
    analytics.setVisitConsent(false);
    expect(send.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    expect(analytics.hasAnalyticsConsent()).toBe(true);
  });
  it('honors a saved grant only after visibility and follows cross-tab withdrawal', () => {
    page();
    Object.assign(document, { visibilityState: 'hidden' });
    store.set('openfea.glimpse.visits.v1', 'yes');
    analytics.countWorkspaceSession();
    expect(send).not.toHaveBeenCalled();
    Object.assign(document, { visibilityState: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    const visit = send.mock.calls.find(([url]) => url === endpoint);
    expect(visit).toBeDefined();
    store.clear();
    window.dispatchEvent(Object.assign(new Event('storage'), { key: null }));
    expect(visit![1]!.signal!.aborted).toBe(true);
  });
  it.each([{ doNotTrack: '1' }, { globalPrivacyControl: true }])('respects %j', (signal) => {
    page();
    vi.stubGlobal('navigator', signal);
    analytics.setVisitConsent(true);
    expect(send).not.toHaveBeenCalled();
  });
  it('does not count preview origins or trust blocked storage', () => {
    page('preview.workers.dev');
    analytics.setVisitConsent(true);
    page();
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(analytics.setVisitConsent(true)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
});
