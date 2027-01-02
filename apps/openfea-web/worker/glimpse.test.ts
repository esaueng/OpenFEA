import { describe, expect, it, vi } from 'vitest';
import worker from './index';
import { handleGlimpseUsage, handleGlimpseWorkspaceSession, parseUsage, countApi, type GlimpseEnv } from './glimpse';
const valid = {event:'export_completed',bucket:'none'};
function request(body: unknown = valid, headers: Record<string,string> = {}) {
  return new Request('https://app.test/api/glimpse/usage',{method:'POST',headers:{Origin:'https://app.test','Content-Type':'application/json',...headers},body:JSON.stringify(body)});
}
function setup() { const record=vi.fn().mockResolvedValue(undefined); const env:GlimpseEnv={GLIMPSE:{record},GLIMPSE_BASIC_ENABLED:'true',GLIMPSE_USAGE_ENABLED:'true',GLIMPSE_USAGE_LIMITER:{limit:vi.fn().mockResolvedValue({success:true})}}; return {record,env}; }
describe('Glimpse privacy boundary',()=>{
  it('rejects every identifying or caller-controlled extra field',()=>{
    for(const key of ['filename','geometry','email','projectName','url','app','level','timestamp','count']) expect(parseUsage({...valid,[key]:'secret'})).toBeNull();
    expect(parseUsage({...valid,event:'private.step'})).toBeNull();
  });
  it('accepts only same-origin POSTs with bounded JSON and strips transport metadata',async()=>{
    const {record,env}=setup();
    expect((await handleGlimpseUsage(request(valid,{'Cookie':'session=private','CF-Connecting-IP':'192.0.2.1'}),env)).status).toBe(204);
    expect(record).toHaveBeenCalledExactlyOnceWith({level:'optional',...valid});
    for(const req of [request(valid,{Origin:'https://other.test'}),request(valid,{'Content-Type':'text/plain'}),request({...valid,email:'secret'}),request({event:'x'.repeat(300),bucket:'none'})]) expect((await handleGlimpseUsage(req,env)).status).toBeGreaterThanOrEqual(400);
    expect(record).toHaveBeenCalledOnce();
  });
  it('enforces the real byte bound without trusting Content-Length',async()=>{
    const {record,env}=setup(); const encoder=new TextEncoder();
    const req=new Request('https://app.test/api/glimpse/usage',{method:'POST',headers:{Origin:'https://app.test','Content-Type':'application/json'},body:new ReadableStream({start(c){c.enqueue(encoder.encode(' '.repeat(300)));c.close();}}),duplex:'half'} as RequestInit);
    expect((await handleGlimpseUsage(req,env)).status).toBe(413);expect(record).not.toHaveBeenCalled();
  });
  it('limits anonymous ingress using a constant app-scoped key',async()=>{
    const {record,env}=setup(); env.GLIMPSE_USAGE_LIMITER={limit:vi.fn().mockResolvedValue({success:false})};
    expect((await handleGlimpseUsage(request(),env)).status).toBe(429);expect(record).not.toHaveBeenCalled();
  });
  it('has deployment kill switches and no required analytics dependency',async()=>{
    const {record,env}=setup(); env.GLIMPSE_USAGE_ENABLED='false'; env.GLIMPSE_BASIC_ENABLED='false';
    await handleGlimpseUsage(request(),env); await countApi(env,500,1400); expect(record).not.toHaveBeenCalled();
    await expect(countApi({},500,1)).resolves.toBeUndefined();
  });
  it('measures the backup API without counting unknown paths or retired solver traffic', async () => {
    const { record, env } = setup();
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (work: Promise<unknown>) => pending.push(work) } as unknown as ExecutionContext;
    const get = (path: string) => worker.fetch(new Request('https://fea.esau.app' + path), env as unknown as Env, ctx);
    expect((await get('/api/unknown')).status).toBe(404);
    expect((await get('/api/cloud-core/solve')).status).toBe(410);
    expect(pending).toHaveLength(0);
    expect(record).not.toHaveBeenCalled();
    // The test environment deliberately has no backup binding.
    expect((await get('/api/project-backups/example')).status).toBe(503);
    await Promise.all(pending);
    expect(record.mock.calls.map(([metric]) => metric.event)).toEqual(['api_request', 'api_latency', 'api_error']);
  });
  it('records only fixed backend counters and coarse latency; collector failures never affect operations',async()=>{
    const {record,env}=setup();await countApi(env,503,1500);
    expect(record.mock.calls.map(c=>c[0])).toEqual([{level:'basic',event:'api_request',bucket:'none'},{level:'basic',event:'api_latency',bucket:'1s_10s'},{level:'basic',event:'api_error',bucket:'none'}]);
    record.mockRejectedValue(new Error('unavailable')); await expect(countApi(env,200,10)).resolves.toBeUndefined();
  });
});

it('accepts bounded expanded diagnostics and rejects private text and extra dimensions', () => {
  expect(parseUsage({event:'project_size',bucket:'1_10mib'})).toEqual({level:'optional',event:'project_size',bucket:'1_10mib'});
  expect(parseUsage({event:'error_runtime',bucket:'none'})).toEqual({level:'optional',event:'error_runtime',bucket:'none'});
  expect(parseUsage({event:'error_runtime',bucket:'private.step'})).toBeNull();
  expect(parseUsage({event:'error_runtime',bucket:'none',stack:'private'})).toBeNull();
});

it('keeps client and relay wire vocabularies aligned', async () => {
  const client=await import('../src/glimpseContract');
  const relay=await import('./glimpseContract');
  expect(client.EXPANDED).toEqual(relay.EXPANDED);
  expect(client.CENSUS_FIELDS).toEqual(relay.CENSUS_FIELDS);
});

it('relays the four approved diagnostic codes as bare optional codes only', () => {
  for (const event of ['error_unresponsive','error_gpu_lost','error_out_of_memory','error_worker']) {
    expect(parseUsage({event,bucket:'none'})).toEqual({level:'optional',event,bucket:'none'});
    for (const bucket of ['gte_60s','1_10mib','5000','NVIDIA','private.step']) expect(parseUsage({event,bucket})).toBeNull();
    for (const key of ['message','stack','url','adapter','driver','bytes','durationMs']) expect(parseUsage({event,bucket:'none',[key]:'x'})).toBeNull();
  }
});

it('refuses the codes that only the downloaded report holds', async () => {
  const client=await import('../src/glimpseContract');
  const relay=await import('./glimpseContract');
  expect(relay.MESH_MAKERS).toEqual(client.MESH_MAKERS);
  for (const bucket of relay.MESH_MAKERS) {
    const {record,env}=setup();
    expect((await handleGlimpseUsage(request({event:'mesh_maker',bucket}),env)).status).toBe(400);
    expect(record).not.toHaveBeenCalled();
  }
});

it('answers 204 without retrying when an older Glimpse rejects a newer code', async () => {
  const {record,env}=setup(); record.mockRejectedValue(new Error('Invalid metric'));
  const response=await handleGlimpseUsage(request({event:'error_gpu_lost',bucket:'none'}),env);
  expect(response.status).toBe(204);
  expect(record).toHaveBeenCalledExactlyOnceWith({level:'optional',event:'error_gpu_lost',bucket:'none'});
});

it('mirrors the Glimpse diagnostic allowlist in client and relay', async () => {
  const client=await import('../src/glimpseContract');
  const relay=await import('./glimpseContract');
  expect(relay.DIAGNOSTICS).toEqual(client.DIAGNOSTICS);
  expect(client.DIAGNOSTICS).toEqual(expect.arrayContaining(['error_unresponsive','error_gpu_lost','error_out_of_memory','error_worker']));
  for (const app of ['openfea','openzcad']) expect(client.expandedMetric('error_worker','none',app)).toBe(true);
});

describe('app opens', () => {
  const origin = 'https://fea.esau.app';
  const open = (headers: Record<string, string> = {}, init: RequestInit = {}, query = '') =>
    new Request(`${origin}/api/glimpse/workspace-session${query}`, {
      method: 'POST', headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', ...headers }, ...init,
    });
  it('hands Glimpse one fixed value and nothing from the request', async () => {
    const { record, env } = setup();
    const response = await handleGlimpseWorkspaceSession(open({ Cookie: 'session=private', 'CF-Connecting-IP': '192.0.2.1', 'User-Agent': 'private' }), env);
    expect(response.status).toBe(204);
    expect(record).toHaveBeenCalledExactlyOnceWith({ level: 'basic', event: 'workspace_session', bucket: 'none' });
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect(env.GLIMPSE_USAGE_LIMITER!.limit).toHaveBeenCalledExactlyOnceWith({ key: 'workspace-session' });
  });
  it('counts an empty stream as no body, and refuses any content, query, method or other origin', async () => {
    const { record, env } = setup();
    const stream = (chunks: string[]) => ({ duplex: 'half', body: new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); } }) }) as RequestInit;
    expect((await handleGlimpseWorkspaceSession(open({}, stream([])), env)).status).toBe(204);
    expect(record).toHaveBeenCalledOnce();
    for (const [request, status] of [
      [open({}, stream(['part.step'])), 400], [open({ 'Content-Length': '4' }), 400], [open({}, {}, '?name=private'), 400],
      [open({ Origin: 'https://other.test' }), 403], [open({ 'Sec-Fetch-Site': 'same-site' }), 403],
      [new Request(`${origin}/api/glimpse/workspace-session`), 405],
    ] as const) expect((await handleGlimpseWorkspaceSession(request, env)).status).toBe(status);
    expect(record).toHaveBeenCalledOnce();
  });
  it.each(['DNT', 'Sec-GPC'])('counts nothing with a privacy signal: %s', async (signal) => {
    const { record, env } = setup();
    expect((await handleGlimpseWorkspaceSession(open({ [signal]: '1' }), env)).status).toBe(204);
    expect(record).not.toHaveBeenCalled();
  });
  it('stops with the Basic switch, without a binding and at the limit, and never fails the app', async () => {
    const { record, env } = setup();
    for (const off of [{}, { ...env, GLIMPSE_BASIC_ENABLED: 'false' }, { ...env, GLIMPSE: undefined }] as GlimpseEnv[])
      expect((await handleGlimpseWorkspaceSession(open(), off)).status).toBe(204);
    const full = { limit: vi.fn().mockResolvedValue({ success: false }) };
    expect((await handleGlimpseWorkspaceSession(open(), { ...env, GLIMPSE_USAGE_LIMITER: full })).status).toBe(429);
    expect(record).not.toHaveBeenCalled();
    // An older Glimpse does not know the value.
    record.mockRejectedValue(new Error('Invalid metric'));
    expect((await handleGlimpseWorkspaceSession(open(), env)).status).toBe(204);
  });
  it.each(['https://preview.example', 'https://1a2b3c4d-app.esau.workers.dev', 'http://localhost:8787'])('counts nothing at %s with everything switched on', async (at) => {
    const { record, env } = setup();
    const request = new Request(`${at}/api/glimpse/workspace-session`, { method: 'POST', headers: { Origin: at, 'Sec-Fetch-Site': 'same-origin' } });
    expect((await handleGlimpseWorkspaceSession(request, env)).status).toBe(204);
    expect(record).not.toHaveBeenCalled();
  });
  it('has a route that is not an API request itself', async () => {
    const { record, env } = setup(); const waitUntil = vi.fn();
    const response = await worker.fetch(open(), env as unknown as Env, { waitUntil } as unknown as ExecutionContext);
    expect(response.status).toBe(204);
    expect(record).toHaveBeenCalledOnce(); expect(waitUntil).not.toHaveBeenCalled();
  });
});
