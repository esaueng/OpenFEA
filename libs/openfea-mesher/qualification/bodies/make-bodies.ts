// Builds the bodies in this folder with OpenZCAD. It runs there, not here: copy it
// to `test/zz-bodies.test.ts` of an OpenZCAD checkout and run
//   L16_OUT=<folder> pnpm exec vitest run test/zz-bodies.test.ts
// The fixtures that it imports are OpenZCAD's own.
import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, it } from 'vitest';
import {
  addPrimitiveFeature, createProjectDocument, holeBody, shellBody, booleanBodies, transformBody, threadBody
} from '@openzcad/document-core';
import { createExactKernelAdapter, type ExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { toUserId, type ProjectDocument, type UnitSystem } from '@openzcad/shared';
import { buildDemoDocument, DEMO_DEFINITIONS } from '../apps/web/src/lib/demos';
import { twoFilletCylinder } from './fixtures/two-fillet-cylinder';
import { roundedCornerBox } from './fixtures/rounded-corner-box';
import { loftedHollowDuct } from './fixtures/lofted-hollow-duct';
import { stackedLoft, circle } from './fixtures/stacked-loft';
import { elbowPath, roundProfile, sweptAlong } from './fixtures/swept-elbow';
import { curvedChainDocument } from './fixtures/curved-chamfer-chain';
import { filletedCornerDocument } from './fixtures/chamfer-fillet-corner';
import { roundedBlockDocument } from './fixtures/chamfer-rounded-block';
import { nativeDetail } from './fixtures/native-detail';

const OUT = process.env.L16_OUT!;
mkdirSync(OUT, { recursive: true });
const user = toUserId('user_bodies');
const adapters: ExactKernelAdapter[] = [];
afterAll(() => adapters.forEach((a) => a.dispose()));
const index: unknown[] = [];

async function capture(name: string, document: ProjectDocument, adapter: ExactKernelAdapter) {
  const history = adapter as unknown as { buildWithHistoryCache: (...a: unknown[]) => Promise<any> };
  const original = history.buildWithHistoryCache;
  let built: any;
  history.buildWithHistoryCache = async (...args) => (built = await original.apply(adapter, args));
  let derived;
  try { derived = await adapter.syncDocument(document); } finally { history.buildWithHistoryCache = original; }
  const { kernel, build } = built;
  let n = 0;
  for (const id of document.bodyOrder) {
    if (build.consumed.has(id)) continue;
    const solids: number[] = build.shapes.get(id)?.solids ?? [];
    for (const solid of solids) {
      const file = `${name}${n ? `-${n}` : ''}`; n += 1;
      const bytes = kernel.serializeSolids(Uint32Array.of(solid));
      writeFileSync(`${OUT}/${file}.arena.json`, bytes);
      const box = Array.from(kernel.boundingBox(solid) as Float64Array);
      const size = Math.max(...[0, 1, 2].map((k) => box[k + 3]! - box[k]!));
      const faces = Array.from(kernel.getSolidFaces(solid) as Uint32Array).map((face) => ({
        type: kernel.getSurfaceType(face), area: kernel.faceArea(face, size * 1e-4)
      }));
      index.push({ file, units: document.units, bytes: bytes.length, box, faces,
        volume: kernel.volume(solid, size * 1e-4),
        lineage: derived.bodyRepresentations[id]?.topology?.faces.length,
        shown: shown(derived.bodyRepresentations[id]) });
    }
  }
  if (!n) index.push({ file: name, missing: true, warnings: derived.featureWarnings });
  writeFileSync(`${OUT}/${process.env.L16_PART ?? 'bodies'}.json`, JSON.stringify(index));
}

function shown(body: any) {
  const mesh = body?.mesh ?? body; const p = mesh?.vertices ?? mesh?.positions; const ix = mesh?.indices;
  if (!p || !ix) return Object.keys(body ?? {});
  return body.topology.faces.map((f: any) => {
    let area = 0; const c = [0, 0, 0];
    for (let t = f.triangleStart; t < f.triangleStart + f.triangleCount; t += 1) {
      const [a, b, d] = [0, 1, 2].map((k) => [0, 1, 2].map((m) => p[ix[3 * t + k] * 3 + m])) as number[][];
      const u = b!.map((x, m) => x - a![m]!), v = d!.map((x, m) => x - a![m]!);
      const r = Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
      area += r; for (let m = 0; m < 3; m += 1) c[m]! += (r * (a![m]! + b![m]! + d![m]!)) / 3;
    }
    return { name: f.reference?.lineageName ?? null, area, center: c.map((x) => x / area) };
  });
}
const fresh = async () => { const a = await createExactKernelAdapter(); adapters.push(a); return a; };
const boxDoc = (w: number, d: number, h: number, units: UnitSystem = 'mm') =>
  addPrimitiveFeature(createProjectDocument('Beam', user, units), {
    name: 'Box', primitiveKind: 'box', dimensions: { width: w, height: d, depth: h } });
const make: Record<string, (a: ExactKernelAdapter) => Promise<ProjectDocument>> = {
  'beam-mm': async () => boxDoc(200, 20, 20),
  'beam-cm': async () => boxDoc(20, 2, 2, 'cm'),
  'beam-m': async () => boxDoc(0.2, 0.02, 0.02, 'm'),
  'beam-inch': async () => boxDoc(200 / 25.4, 20 / 25.4, 20 / 25.4, 'inch'),
  // The two bodies that the app's own validation cases use, and a thick pipe for Lame.
  'validation-cantilever': async () => boxDoc(180, 24, 24),
  'validation-plate': async (a) => plate(a, 'mm', 1, 120, 60, 6, 15),
  'thick-pipe': async () => cut(cylinderDoc(20, 60), 'cylinder', { radius: 10, height: 80 }, [0, 0, -10]),
  // Voids that no face opens to the outside.
  'cavity-box': async () => cut(boxDoc(60, 40, 30), 'box', { width: 30, height: 20, depth: 10 }, [15, 10, 10]),
  'cavity-ball': async () => cut(boxDoc(40, 40, 40), 'sphere', { radius: 10 }, [20, 20, 20]),
  'cavity-channel': async () => cut(boxDoc(80, 30, 30), 'cylinder', { radius: 6, height: 50 }, [15, 15, 15], { x: 0, y: 90, z: 0 }),
  'plate-hole': async (a) => plate(a, 'mm', 1),
  'plate-hole-m': async (a) => plate(a, 'm', 1000),
  'plate-hole-inch': async (a) => plate(a, 'inch', 25.4),
  'two-fillet-cylinder': async (a) => (await twoFilletCylinder(a) as any).document ?? await twoFilletCylinder(a),
  'rounded-corner-box': async (a) => (await roundedCornerBox((d) => a.syncDocument(d))).document,
  'lofted-duct': async (a) => (await loftedHollowDuct(a)).document,
  'loft-ruled': async () => stackedLoft('ruled', [circle(25), circle(10, 12)]).document,
  'loft-smooth': async () => stackedLoft('smooth', [circle(25), circle(10, 12), circle(18)]).document,
  'swept-elbow': async () => sweptAlong(roundProfile(5), elbowPath, 'smooth').document,
  'curved-chain': async (a) => unwrap(await curvedChainDocument(a)),
  'filleted-corner': async (a) => unwrap(await filletedCornerDocument(a)),
  'rounded-block': async (a) => unwrap(await roundedBlockDocument(a)),
  'counterbore': async (a) => unwrap(await nativeDetail(a, 'hole', { style: 'counterbore', depthMode: 'blind' })),
  'chamfer-4': async (a) => unwrap(await nativeDetail(a, 'chamfer', {}, 4)),
  'thin-tray': async (a) => tray(a),
  'threaded-rod': async (a) => rod(a),
  ...Object.fromEntries(DEMO_DEFINITIONS.map((d) => [`demo-${d.key}`,
    async (a: ExactKernelAdapter) => buildDemoDocument(d, user, (doc) => a.syncDocument(doc))]))
};
const unwrap = (v: any): ProjectDocument => (v.nodes ? v : v.document);

async function plate(a: ExactKernelAdapter, units: UnitSystem, mm: number, w = 200, d = 100, h = 4, hole = 20) {
  const source = boxDoc(w / mm, d / mm, h / mm, units);
  const id = source.bodyOrder[0]!;
  const faces = (await a.syncDocument(source)).bodyRepresentations[id]!.topology!.faces;
  const top = faces.find((f) => f.reference?.lineageName === 'primitive.box.face.z-max')!;
  return holeBody(source, { name: 'Hole', targetBodyId: id, faceHash: top.hash, faceReference: top.reference,
    style: 'simple', depthMode: 'through', diameter: hole / mm, position: { u: 0, v: 0 } } as any).document;
}
const cylinderDoc = (radius: number, height: number) =>
  addPrimitiveFeature(createProjectDocument('Pipe', user), {
    name: 'Pipe', primitiveKind: 'cylinder', dimensions: { radius, height } });
function cut(source: ProjectDocument, kind: string, dimensions: object, at: number[], rotationDeg = { x: 0, y: 0, z: 0 }) {
  const outer = source.bodyOrder[0]!;
  const withTool = addPrimitiveFeature(source, { name: 'Tool', primitiveKind: kind, dimensions } as any);
  const tool = withTool.bodyOrder.find((id) => id !== outer)!;
  const moved = transformBody(withTool, { name: 'Move', targetBodyId: tool, rotationDeg,
    translation: { x: at[0]!, y: at[1]!, z: at[2]! } } as any);
  return booleanBodies(moved.document, { name: 'Cut', operation: 'subtract', targetBodyIds: [outer, moved.bodyId] } as any).document;
}
async function tray(a: ExactKernelAdapter) {
  const source = boxDoc(100, 60, 25);
  const id = source.bodyOrder[0]!;
  const faces = (await a.syncDocument(source)).bodyRepresentations[id]!.topology!.faces;
  const top = faces.find((f) => f.reference?.lineageName === 'primitive.box.face.z-max')!;
  return shellBody(source, { name: 'Shell', targetBodyId: id, openingFaceHashes: [top.hash],
    openingFaceReferences: [top.reference!], thickness: 1.5 }).document;
}
async function rod(a: ExactKernelAdapter) {
  const source = addPrimitiveFeature(createProjectDocument('Rod', user), {
    name: 'Rod', primitiveKind: 'cylinder', dimensions: { radius: 5, height: 20 } });
  const id = source.bodyOrder[0]!;
  const wall = (await a.syncDocument(source)).bodyRepresentations[id]!.topology!.faces
    .find((f) => f.geometry?.surfaceType === 'cylinder')!;
  return threadBody(source, { name: 'Thread', targetBodyId: id, faceHash: wall.hash,
    ...(wall.reference ? { faceReference: wall.reference } : {}), profile: 'iso-metric' } as any).document;
}

const only = process.env.L16_ONLY?.split(',');
for (const [name, build] of Object.entries(make))
  if (!only || only.includes(name))
    it(name, { timeout: 200_000 }, async () => { const a = await fresh(); await capture(name, await build(a), a); });
