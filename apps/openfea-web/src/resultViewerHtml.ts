import { isModeShapeResultSummary } from "@openfea/schema";
import type { DisplayModel, Project, ResultField, ResultSummary, StressComponent, Study } from "@openfea/schema";
import type { SolverSurfaceMesh } from "./projectFile";
import type { ReportData } from "./report/reportTypes";
import { resolvedDeformation } from "./resultDeformation";
import { statementText } from "./state/answerStrip";
import { displayUnitText, lengthForUnits, resultFieldForUnits, type UnitSystem } from "./unitDisplay";
import { RESULT_COLOR_LOOKUP_SIZE, resultRampFloatStops, resultScaleCssGradient, SAFETY_FACTOR_BANDS, SAFETY_FACTOR_SCALE_MAX } from "./resultColorScale";

export type ResultViewerPayload = {
  format: "openfea-result-viewer" | "opencae-result-viewer";
  version: 1;
  exportedAt: string;
  project: { name: string; unitSystem: Project["unitSystem"] };
  study: { name: string; type: Study["type"] };
  displayModel: Pick<DisplayModel, "name" | "bodyCount" | "dimensions">;
  summary: ResultSummary;
  fields: ResultField[];
  surfaceMesh: SolverSurfaceMesh;
  /** What the safety factor divides by, e.g. "yield, von Mises" (plan 036 R3.4); optional, so the payload stays version 1. */
  safetyFactorBasis?: string;
  statement: ViewerStatement;
  /** Null when no field moves the surface. */
  deformation: ViewerDeformation | null;
};

/** What the report says about the same result, so a colleague reads the same labels, verdict and checks. */
type ViewerStatement = {
  headlineOf?: string;
  headline: Array<{ label: string; value: string }>;
  /** The sentence of the strip above the part, with its sign. */
  verdict: { status?: ReportData["statement"]["sign"]; title: string; message: string };
  quality: Array<{ label: string; value: string; status: string; detail: string }>;
  provenance: string;
};

type ViewerDeformation =
  /** `factor` is the true exaggeration at slider 1; `meshUnitsPerFieldUnit` puts the vectors on the mesh. */
  | { kind: "displacement"; factor: number; meshUnitsPerFieldUnit: number }
  /** A mode shape has no physical size, so its largest motion is drawn as a share of the part. */
  | { kind: "mode_shape"; shareOfPart: number };

const MODE_SHAPE_SHARE_OF_PART = 0.1;

export function buildResultViewerHtml(input: {
  project: Project;
  study: Study;
  displayModel: DisplayModel;
  summary: ResultSummary;
  statement: Pick<ReportData, "keyResults" | "keyResultsOf" | "statement" | "points" | "resultQuality" | "provenanceLabel">;
  /** Units to show; the fields arrive in the units they were solved in. */
  unitSystem: UnitSystem;
  fields: ResultField[];
  surfaceMesh: SolverSurfaceMesh;
  exportedAt?: string;
  /** Short basis label for the safety-factor metric and legend; the summary and fields are already re-based to it. */
  safetyFactorBasis?: string;
}): string {
  assertSafeResultViewerUnits(input.summary, input.fields);
  const payload: ResultViewerPayload = {
    format: "openfea-result-viewer",
    version: 1,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    project: { name: input.project.name, unitSystem: input.unitSystem },
    study: { name: input.study.name, type: input.study.type },
    displayModel: { name: input.displayModel.name, bodyCount: input.displayModel.bodyCount, dimensions: input.displayModel.dimensions },
    summary: input.summary,
    fields: input.fields.map((field) => {
      const shown = resultFieldForUnits(field, input.unitSystem);
      return { ...shown, units: displayUnitText(shown.units) };
    }),
    surfaceMesh: input.surfaceMesh,
    statement: viewerStatement(input.statement),
    deformation: viewerDeformation(input.fields, input.surfaceMesh, input.unitSystem),
    ...(input.safetyFactorBasis ? { safetyFactorBasis: input.safetyFactorBasis } : {})
  };
  const encodedPayload = encodeBase64Utf8(JSON.stringify(payload));
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>OpenFEA result viewer</title><style>${RESULT_VIEWER_CSS}</style></head>
<body><header><span class="mark">O</span><span><strong id="projectName">OpenFEA result</strong><small id="studyName"></small></span><span class="offline">Works offline</span></header>
<main><section class="viewport"><canvas id="canvas" aria-label="Result on the part. Drag to turn it."></canvas><div id="error" class="error" hidden></div><div class="hint">Drag to turn · Scroll to zoom</div></section>
<aside><label>Result<select id="field"></select></label><label id="frameLabel">${isModeShapeResultSummary(input.summary) ? "Shape" : "Moment"}<input id="frame" type="range" min="0" max="0" value="0"><span id="frameValue"></span></label>
<label id="deformationLabel">Bent shape<input id="deformation" type="range" min="0" max="2" step="0.1" value="1"><span id="deformationValue"></span></label>
<button id="fit" type="button">Fit view</button><div class="legend"><div class="legend-bar" id="legendBar"></div><span id="legendMin">0</span><span id="legendMax">1</span></div>
<div id="verdict" class="verdict"><strong id="verdictTitle"></strong><span id="verdictMessage"></span></div><p id="metricsOf"></p><div id="metrics" class="metrics"></div>
<details open><summary>Can it be trusted?</summary><div id="quality"></div></details><details><summary>Where this result comes from</summary><p id="provenanceLabel"></p><pre id="provenance"></pre></details></aside></main>
<footer>Generated by OpenFEA · <span id="exportedAt"></span></footer>
<script id="openfea-result-data" type="application/octet-stream">${encodedPayload}</script><script>${RESULT_VIEWER_SCRIPT}</script></body></html>`;
}

function viewerStatement({ keyResults, keyResultsOf, statement, points, resultQuality, provenanceLabel }: Parameters<typeof buildResultViewerHtml>[0]["statement"]): ViewerStatement {
  return {
    ...(keyResultsOf ? { headlineOf: keyResultsOf } : {}),
    headline: keyResults.map(({ label, value }) => ({ label, value: displayUnitText(value) })),
    verdict: { status: statement.sign, title: displayUnitText(statementText(statement)), message: displayUnitText([...statement.reasons, ...points.map(({ notes }) => notes.join(" "))].join(" ")) },
    quality: resultQuality.rows.map(([label = "", value = "", status = "", detail = ""]) => ({ label, value: displayUnitText(value), status, detail })),
    provenance: provenanceLabel
  };
}

function viewerDeformation(fields: ResultField[], surfaceMesh: SolverSurfaceMesh, unitSystem: UnitSystem): ViewerDeformation | null {
  if (fields.some((field) => field.type === "mode_shape" && field.vectors?.length)) {
    return { kind: "mode_shape", shareOfPart: MODE_SHAPE_SHARE_OF_PART };
  }
  const resolved = resolvedDeformation({ surfaceMesh, resultFields: fields, resultMode: "displacement", deformationScale: 1, showDeformed: true });
  const displacement = fields.find((field) => field.type === "displacement");
  if (!resolved || !displacement) return null;
  const shownUnits = resultFieldForUnits({ ...displacement, values: [], vectors: undefined, samples: undefined, tensorValues: undefined }, unitSystem).units;
  // A solver-space surface is in metres, as resolvedDeformation assumes.
  const meshUnitsPerMm = surfaceMesh.coordinateSpace === "solver" ? 1e-3 : 1;
  return { kind: "displacement", factor: resolved.factor, meshUnitsPerFieldUnit: lengthForUnits(1, shownUnits, "SI").value * meshUnitsPerMm };
}

/** Safety-factor bands as 0-1 RGB triples: the offline viewer colours factors of safety on
 *  the same fixed, absolute scale as the workspace rather than relative to the field range. */
function safetyFactorBandsForViewer() {
  const rgb = (hex: string) => [1, 3, 5].map((offset) => Number((Number.parseInt(hex.slice(offset, offset + 2), 16) / 255).toFixed(3)));
  return SAFETY_FACTOR_BANDS.map((band) => ({ from: band.from, to: band.to, a: rgb(band.colors[0]), b: rgb(band.colors[1]) }));
}

function assertSafeResultViewerUnits(summary: ResultSummary, fields: ResultField[]): void {
  const values: unknown[] = [
    ...Object.entries(summary).filter(([key]) => key.toLowerCase().includes("units")).map(([, value]) => value),
    ...fields.map((field) => field.units)
  ];
  if (values.some((value) => typeof value === "string" && /[<>&"'`]/u.test(value))) {
    throw new Error("Result units contain unsafe HTML characters.");
  }
}

export function suggestedResultHtmlFilename(projectName: string): string {
  const slug = projectName.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `${slug || "openfea"}-results.html`;
}

export function resultViewerPayloadFromHtml(html: string): ResultViewerPayload | null {
  const match = html.match(/<script id="(?:openfea|opencae)-result-data" type="application\/octet-stream">([A-Za-z0-9+/=]+)<\/script>/);
  if (!match?.[1]) return null;
  return JSON.parse(decodeBase64Utf8(match[1])) as ResultViewerPayload;
}

function encodeBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function decodeBase64Utf8(value: string): string {
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Keyed as type:component. */
const FIELD_LABELS: Record<`${ResultField["type"]}:` | `stress:${StressComponent}`, string> = {
  "stress:": "Von Mises stress, averaged at the nodes",
  "stress:von_mises": "Von Mises stress, averaged at the nodes",
  "stress:principal_max": "Largest principal stress σ₁, averaged at the nodes",
  "stress:principal_min": "Smallest principal stress σ₃, averaged at the nodes",
  "stress:max_shear": "Highest shear stress, averaged at the nodes",
  "displacement:": "Movement",
  "safety_factor:": "Safety factor",
  "contact_pressure:": "Contact pressure",
  "plastic_strain:": "Permanent strain, averaged at the nodes",
  "velocity:": "Velocity",
  "acceleration:": "Acceleration",
  "mode_shape:": "Shape",
  "temperature:": "Temperature",
  "heat_flux:": "Heat flux, averaged at the nodes"
};

const RESULT_VIEWER_CSS = `
:root{color-scheme:dark;font-family:Inter,system-ui,sans-serif;background:#080c11;color:#e7edf5}*{box-sizing:border-box}body{margin:0;height:100vh;display:grid;grid-template-rows:56px minmax(0,1fr) 28px;background:#080c11}header,footer{display:flex;align-items:center;gap:12px;padding:0 18px;border-bottom:1px solid #263140;background:#111821}header>span:nth-child(2){display:grid}.mark{display:grid;place-items:center;width:30px;height:30px;border-radius:9px;background:#4da3ff;color:#04121f;font-weight:900}small,.offline,footer{color:#8b949e}.offline{margin-left:auto;font-size:12px}main{display:grid;grid-template-columns:minmax(0,1fr) 310px;min-height:0}.viewport{position:relative;min-height:0;background:radial-gradient(circle at 50% 45%,#15202d,#070b10 68%)}canvas{display:block;width:100%;height:100%}.hint{position:absolute;left:14px;bottom:12px;padding:6px 9px;border-radius:6px;background:#111821cc;color:#8b949e;font-size:11px}.error{position:absolute;inset:20px;display:grid;place-items:center;color:#ef4444}.error[hidden]{display:none}aside{overflow:auto;padding:18px;border-left:1px solid #263140;background:#111821}label{display:grid;gap:7px;margin-bottom:17px;color:#aeb9c7;font-size:12px}select,input,button{width:100%;font:inherit}select,button{padding:9px 10px;border:1px solid #354154;border-radius:7px;color:#e7edf5;background:#17202b}button{cursor:pointer}.legend{display:grid;grid-template-columns:1fr 1fr;gap:5px;margin:18px 0}.legend-bar{grid-column:1/-1;height:10px;border-radius:999px;background:linear-gradient(90deg,#0759d6,#0ea5e9,#22c55e,#facc15,#f97316,#ef4444)}.legend span:last-child{text-align:right}#metricsOf{margin:0 0 8px;font-size:12px;font-weight:600}#metricsOf:empty{display:none}.metrics{display:grid;gap:8px}.metric{padding:10px;border:1px solid #263140;border-radius:8px;background:#17202b}.metric small,.metric strong{display:block}.metric strong{margin-top:3px}.verdict{display:grid;gap:4px;margin-bottom:12px;padding:10px;border-left:3px solid #4da3ff;background:#17202b;font-size:12px;color:#aeb9c7}.verdict strong{font-size:14px;color:#e7edf5}.verdict[data-status=met],.verdict[data-status=probable]{border-color:#22c55e}.verdict[data-status=undecided]{border-color:#f59e0b}.verdict[data-status=missed]{border-color:#ef4444}#quality .metric{margin-top:8px;font-size:12px}#quality .metric[data-status=Check] small,#quality .metric[data-status=Assumed] small{color:#f59e0b}#quality .metric[data-status=Concern] small{color:#f87171}#quality p{margin:4px 0 0}details{margin-top:18px;color:#aeb9c7}pre{white-space:pre-wrap;font-size:10px;color:#8b949e}footer{justify-content:center;border-top:1px solid #263140;border-bottom:0;font-size:10px}@media(max-width:760px){main{grid-template-columns:1fr;grid-template-rows:minmax(320px,1fr) auto}aside{border-left:0;border-top:1px solid #263140}}`;

/* Like the workspace, it interpolates the result between nodes and looks its colour up at each
 * pixel. A safety factor is interpolated as its reciprocal (see resultAveraging.ts). The colour
 * table is clamped: repeated, the top of the scale would take the colour of its bottom. */
const RESULT_VIEWER_SCRIPT = String.raw`
const VERT='#version 300 es\nprecision highp float;in vec3 aPosition;in float aShare;in vec3 aDisplacement;uniform mat4 uMatrix;uniform vec3 uCenter;uniform float uScale;uniform float uDeform;out float vShare;void main(){gl_Position=uMatrix*vec4((aPosition-uCenter+aDisplacement*uDeform)*uScale,1.0);vShare=aShare;}';
const FRAG='#version 300 es\nprecision highp float;in float vShare;uniform sampler2D uColors;uniform float uReciprocal;out vec4 outColor;void main(){float share=uReciprocal>0.5?1.0/(max(vShare,1e-6)*${SAFETY_FACTOR_SCALE_MAX.toFixed(1)}):vShare;outColor=vec4(texture(uColors,vec2(clamp(share,0.0,1.0),0.5)).rgb,1.0);}';
const FIELD_LABELS=${JSON.stringify(FIELD_LABELS)};
const SF_BANDS=${JSON.stringify(safetyFactorBandsForViewer())},SF_MAX=${SAFETY_FACTOR_SCALE_MAX},SF_GRADIENT=${JSON.stringify(resultScaleCssGradient({ type: "safety_factor", min: 0, max: SAFETY_FACTOR_SCALE_MAX, bands: "continuous" }))};function sf(v){v=Number.isNaN(v)?0:Math.max(0,Math.min(SF_MAX,v));const b=SF_BANDS.find(x=>v<x.to)||SF_BANDS[SF_BANDS.length-1],a=(v-b.from)/(b.to-b.from);return b.a.map((c,j)=>c+(b.b[j]-c)*a)}function rampStops(type){return type==='displacement'||type==='velocity'||type==='acceleration'?${JSON.stringify(resultRampFloatStops("displacement"))}:${JSON.stringify(resultRampFloatStops("stress"))}}function ramp(t,type){t=Math.max(0,Math.min(1,t));const stops=rampStops(type),x=t*(stops.length-1),i=Math.min(stops.length-2,Math.floor(x)),a=x-i;return stops[i].map((v,j)=>v+(stops[i+1][j]-v)*a)}
function contourShare(f,v){return f.type!=="safety_factor"?(v-f.min)/Math.max(f.max-f.min,Number.EPSILON):v>1e-6?1/v:1e6}
const TEXELS=${RESULT_COLOR_LOOKUP_SIZE};
(()=>{'use strict';const dataNode=document.getElementById('openfea-result-data');const decode=s=>new TextDecoder().decode(Uint8Array.from(atob(s),c=>c.charCodeAt(0)));let data;try{data=JSON.parse(decode(dataNode.textContent.trim()))}catch(e){showError('The embedded OpenFEA result is invalid.');return}document.getElementById('projectName').textContent=data.project.name;document.getElementById('studyName').textContent=data.study.name;document.getElementById('exportedAt').textContent=new Date(data.exportedAt).toLocaleString();document.getElementById('provenance').textContent=JSON.stringify(data.summary.provenance||{},null,2);const metrics=document.getElementById('metrics'),said=data.statement;document.getElementById('provenanceLabel').textContent=said.provenance;document.getElementById('verdict').dataset.status=said.verdict.status||'';document.getElementById('verdictTitle').textContent=said.verdict.title;document.getElementById('verdictMessage').textContent=said.verdict.message;document.getElementById('metricsOf').textContent=said.headlineOf||'';metrics.replaceChildren(...said.headline.map(m=>metric(m.label,m.value)));document.getElementById('quality').replaceChildren(...said.quality.map(q=>{const d=metric(q.label+': '+q.status,q.value);d.dataset.status=q.status;const p=document.createElement('p');p.textContent=q.detail;d.append(p);return d}));
const mesh=data.surfaceMesh,nodes=mesh.nodes||[],triangles=mesh.triangles||[];if(!nodes.length||!triangles.length){showError('This result does not include a solver surface mesh.');return}const fields=(data.fields||[]).filter(f=>Array.isArray(f.values)&&f.values.length===nodes.length);if(!fields.length){showError('No result field aligns with the solver surface mesh.');return}const groups=new Map;for(const f of fields){const key=f.type+':'+(f.component||'');if(!groups.has(key))groups.set(key,[]);groups.get(key).push(f)}for(const list of groups.values())list.sort((a,b)=>(a.frameIndex||a.modeIndex||0)-(b.frameIndex||b.modeIndex||0));const select=document.getElementById('field');for(const [key,list]of groups){const o=document.createElement('option');o.value=key;o.textContent=label(list[0]);select.appendChild(o)}const frame=document.getElementById('frame'),deformation=document.getElementById('deformation');const zUp=mesh.coordinateSpace==='solver',tilt=zUp?.45:-.45;let rx=tilt,ry=.65,zoom=2.8,drag=false,lastX=0,lastY=0;const canvas=document.getElementById('canvas'),gl=canvas.getContext('webgl2',{antialias:true});if(!gl){showError('WebGL 2 is required to view this result.');return}const program=createProgram(gl,VERT,FRAG);gl.useProgram(program);const positions=new Float32Array(nodes.flat()),indices=new Uint32Array(triangles.flat()),shares=new Float32Array(nodes.length),displacements=new Float32Array(nodes.length*3);const bounds=extent(nodes),center=bounds.center,scale=2/Math.max(bounds.size[0],bounds.size[1],bounds.size[2],1e-12);const posBuffer=buffer(gl,gl.ARRAY_BUFFER,positions),shareBuffer=buffer(gl,gl.ARRAY_BUFFER,shares),dispBuffer=buffer(gl,gl.ARRAY_BUFFER,displacements),indexBuffer=buffer(gl,gl.ELEMENT_ARRAY_BUFFER,indices);attribute(gl,program,'aPosition',posBuffer,3);attribute(gl,program,'aShare',shareBuffer,1);attribute(gl,program,'aDisplacement',dispBuffer,3);const uMatrix=gl.getUniformLocation(program,'uMatrix'),uCenter=gl.getUniformLocation(program,'uCenter'),uScale=gl.getUniformLocation(program,'uScale'),uDeform=gl.getUniformLocation(program,'uDeform'),uReciprocal=gl.getUniformLocation(program,'uReciprocal');gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());for(const filter of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,filter,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);const texels=new Uint8Array(TEXELS*4).fill(255);gl.uniform3fv(uCenter,center);gl.uniform1f(uScale,scale);gl.enable(gl.DEPTH_TEST);gl.enable(gl.CULL_FACE);gl.clearColor(.027,.043,.063,1);
const shape=data.deformation,vectorScale=!shape?0:shape.kind==='displacement'?shape.factor*shape.meshUnitsPerFieldUnit:shape.shareOfPart*Math.hypot(...bounds.size);document.getElementById('deformationLabel').style.display=shape?'grid':'none';function sayDeformation(){const v=Number(deformation.value),x=shape&&shape.kind==='displacement'?v*shape.factor:0;document.getElementById('deformationValue').textContent=!shape?'':!v?'Undeformed':x?'×'+(x>=10?Math.round(x).toLocaleString():x.toFixed(1))+' exaggeration':'Shape only, no physical size'}sayDeformation();
function update(){const list=groups.get(select.value)||fields;frame.max=String(Math.max(0,list.length-1));frame.disabled=list.length<2;document.getElementById('frameLabel').style.display=list.length<2?'none':'grid';const f=list[Math.min(Number(frame.value),list.length-1)]||list[0];document.getElementById('frameValue').textContent=f.timeSeconds!==undefined?f.timeSeconds.toFixed(5)+' s':f.modeIndex?'Shape '+f.modeIndex:'';const isSf=f.type==='safety_factor';document.getElementById('legendBar').style.background=isSf?SF_GRADIENT:'linear-gradient(90deg,'+rampStops(f.type).map(c=>'rgb('+c.map(v=>Math.round(v*255)).join(',')+')').join(',')+')';document.getElementById('legendMin').textContent=isSf?'SF 0 · fixed scale'+(data.safetyFactorBasis?' · '+data.safetyFactorBasis:''):fmt(f.min)+' '+f.units;document.getElementById('legendMax').textContent=isSf?'SF ≥ '+SF_MAX:fmt(f.max)+' '+f.units;for(let i=0;i<f.values.length;i++)shares[i]=contourShare(f,f.values[i]);for(let i=0;i<TEXELS;i++){const at=(i+.5)/TEXELS,c=isSf?sf(at*SF_MAX):ramp(at,f.type);texels.set(c.map(v=>Math.round(v*255)),i*4)}gl.uniform1f(uReciprocal,isSf?1:0);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,TEXELS,1,0,gl.RGBA,gl.UNSIGNED_BYTE,texels);const df=fields.find(x=>(x.type==='displacement'||x.type==='mode_shape')&&x.frameIndex===f.frameIndex&&x.modeIndex===f.modeIndex&&Array.isArray(x.vectors));displacements.fill(0);if(df)for(let i=0;i<Math.min(nodes.length,df.vectors.length);i++)displacements.set(df.vectors[i],i*3);gl.bindBuffer(gl.ARRAY_BUFFER,shareBuffer);gl.bufferData(gl.ARRAY_BUFFER,shares,gl.DYNAMIC_DRAW);gl.bindBuffer(gl.ARRAY_BUFFER,dispBuffer);gl.bufferData(gl.ARRAY_BUFFER,displacements,gl.DYNAMIC_DRAW);draw()}
function draw(){resize();gl.viewport(0,0,canvas.width,canvas.height);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.useProgram(program);gl.uniformMatrix4fv(uMatrix,false,matrix(canvas.width/canvas.height,rx,ry,zoom,zUp));gl.uniform1f(uDeform,Number(deformation.value)*vectorScale);gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,indexBuffer);gl.drawElements(gl.TRIANGLES,indices.length,gl.UNSIGNED_INT,0)}select.onchange=()=>{frame.value='0';update()};frame.oninput=update;deformation.oninput=()=>{sayDeformation();draw()};document.getElementById('fit').onclick=()=>{rx=tilt;ry=.65;zoom=2.8;draw()};canvas.onpointerdown=e=>{drag=true;lastX=e.clientX;lastY=e.clientY;canvas.setPointerCapture(e.pointerId)};canvas.onpointermove=e=>{if(!drag)return;ry+=(e.clientX-lastX)*.008;rx+=(e.clientY-lastY)*.008;lastX=e.clientX;lastY=e.clientY;draw()};canvas.onpointerup=()=>drag=false;canvas.onwheel=e=>{e.preventDefault();zoom=Math.max(1.2,Math.min(8,zoom*Math.exp(e.deltaY*.001)));draw()};window.onresize=draw;update();
function showError(message){const e=document.getElementById('error');e.hidden=false;e.textContent=message}function metric(l,v){const d=document.createElement('div');d.className='metric';const sm=document.createElement('small');sm.textContent=l;const st=document.createElement('strong');st.textContent=v;d.append(sm,st);return d}function label(f){return FIELD_LABELS[f.type+':'+(f.component||'')]||FIELD_LABELS[f.type+':']}function fmt(v){return Math.abs(v)>=1000?Math.round(v).toLocaleString():Number(v).toPrecision(4)}function extent(n){let lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];for(const p of n)for(let i=0;i<3;i++){lo[i]=Math.min(lo[i],p[i]);hi[i]=Math.max(hi[i],p[i])}return{center:lo.map((v,i)=>(v+hi[i])/2),size:lo.map((v,i)=>hi[i]-v)}}function resize(){const d=devicePixelRatio||1,w=Math.floor(canvas.clientWidth*d),h=Math.floor(canvas.clientHeight*d);if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}}function buffer(g,target,data){const b=g.createBuffer();g.bindBuffer(target,b);g.bufferData(target,data,g.STATIC_DRAW);return b}function attribute(g,p,n,b,size){const l=g.getAttribLocation(p,n);g.bindBuffer(g.ARRAY_BUFFER,b);g.enableVertexAttribArray(l);g.vertexAttribPointer(l,size,g.FLOAT,false,0,0)}function createProgram(g,v,f){const p=g.createProgram(),vs=shader(g,g.VERTEX_SHADER,v),fs=shader(g,g.FRAGMENT_SHADER,f);g.attachShader(p,vs);g.attachShader(p,fs);g.linkProgram(p);if(!g.getProgramParameter(p,g.LINK_STATUS))throw Error(g.getProgramInfoLog(p));return p}function shader(g,t,s){const x=g.createShader(t);g.shaderSource(x,s);g.compileShader(x);if(!g.getShaderParameter(x,g.COMPILE_STATUS))throw Error(g.getShaderInfoLog(x));return x}function matrix(aspect,x,y,z,zUp){const c=Math.cos,s=Math.sin,px=Math.PI/3,f=1/Math.tan(px/2),near=.1,far=20;const proj=new Float32Array([f/aspect,0,0,0,0,f,0,0,0,0,(far+near)/(near-far),-1,0,0,2*far*near/(near-far),0]),mx=new Float32Array([1,0,0,0,0,c(x),s(x),0,0,-s(x),c(x),0,0,0,-z,1]),my=new Float32Array([c(y),0,-s(y),0,0,1,0,0,s(y),0,c(y),0,0,0,0,1]);const up=new Float32Array(zUp?[1,0,0,0,0,0,-1,0,0,1,0,0,0,0,0,1]:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);return mul(proj,mul(mx,mul(my,up)))}function mul(a,b){const o=new Float32Array(16);for(let c=0;c<4;c++)for(let r=0;r<4;r++)for(let k=0;k<4;k++)o[c*4+r]+=a[k*4+r]*b[c*4+k];return o}
})();`;
