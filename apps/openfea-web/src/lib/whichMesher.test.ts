// Which mesher makes the mesh of a STEP part, and what is kept and said about it.
// The worker is replaced: its answers are what the test gives, or a real mesh.
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CadRefusal } from "@openfea/cad";
import * as intake from "@openfea/mesh-intake";
import { StudySchema, type DisplayModel, type MeshMaker, type Project, type Study } from "@openfea/schema";
import { runInputsSignature } from "../state/runInputs";
import { readStepFileForDisplay } from "../stepDisplayTessellation";
import { stepFaceRegistryFromBase64, type StepFaceRegistry } from "../stepFaces";
import { loadCadReaderFromDisk } from "../testing/cadReader";
import { runMeshOperation } from "../workers/meshOperations";
import type { MeshWorkerPayloads, MeshWorkerPhase, MeshWorkerResults } from "../workers/meshProtocol";
import { generateOverlappingTBarStep, generateTouchingTBarStep } from "../../../../libs/openfea-mesh-intake/src/stepFixtures";
import { cancelWasmMeshing, generateWasmMeshForStudy, type WasmMeshPhaseProgress } from "./wasmMeshing";

type StepPayload = MeshWorkerPayloads["meshStepFile"];
type Answer = (payload: StepPayload) => Promise<MeshWorkerResults["meshStepFile"]>;

const { answers, requests, payloads, makers } = vi.hoisted(() => ({ answers: { own: null as Answer | null }, requests: [] as string[], payloads: [] as StepPayload[], makers: [] as MeshMaker[] }));

vi.stubGlobal("Worker", class {});
vi.mock("../analytics", () => ({ countMeshMaker: (maker: MeshMaker) => makers.push(maker) }));
vi.mock("../workers/meshWorkerClient", () => ({
  meshStepFileInWorker: (payload: StepPayload, onProgress?: (progress: { phase: MeshWorkerPhase }) => void) => {
    requests.push(payload.ownMesher ? "openfea" : "gmsh");
    payloads.push(payload);
    if (payload.ownMesher && answers.own) return answers.own(payload);
    return runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, (phase) => onProgress?.({ phase }), loadCadReaderFromDisk);
  },
  cancelMeshWork: () => {}
}));
vi.mock("../workers/stepDisplayWorkerClient", () => ({
  readStepFileInDisplayWorker: async (content: Uint8Array) => {
    const { default: occtimportjs } = await import("occt-import-js");
    return readStepFileForDisplay(await occtimportjs(), content);
  }
}));

type Part = { registry: StepFaceRegistry; displayModel: DisplayModel; contentBase64: string };
let block: Part;

async function partOf(step: string): Promise<Part> {
  const contentBase64 = Buffer.from(step, "utf8").toString("base64");
  const registry = await stepFaceRegistryFromBase64(contentBase64);
  return { registry, contentBase64, displayModel: { id: "display-uploaded", name: "part.step", bodyCount: registry.meshes.length, faces: registry.displayFaces } as DisplayModel };
}

function studyOf({ displayModel }: Part, change: Partial<Study> = {}): Study {
  const study: Study = StudySchema.parse({
    id: "study-1", projectId: "project-1", name: "Static", type: "static_stress", geometryScope: [], contacts: [], constraints: [], loads: [],
    materialAssignments: [{ id: "steel", materialId: "mat-steel", selectionRef: "body", parameters: {}, status: "complete" }],
    namedSelections: displayModel.faces.map((face) => ({ id: face.id, name: face.label, entityType: "face", fingerprint: face.id, geometryRefs: [{ bodyId: "body-uploaded", entityType: "face", entityId: face.id, label: face.label }] })),
    meshSettings: { preset: "medium", status: "not_started", targetSizeMm: 8 }, solverSettings: {}
  });
  return { ...study, ...change } as Study;
}

async function mesh(part: Part, change: Partial<Study> = {}) {
  const { study, log, phases } = await meshStudy(part, change);
  return { summary: study.meshSettings.summary!, meshRef: study.meshSettings.meshRef, log, phases };
}

async function meshStudy(part: Part, change: Partial<Study> = {}) {
  const log: string[] = [];
  const phases: WasmMeshPhaseProgress[] = [];
  const result = await generateWasmMeshForStudy({
    study: studyOf(part, change),
    displayModel: part.displayModel,
    geometry: { kind: "uploaded_cad", format: "step", filename: "part.step", contentBase64: part.contentBase64, units: part.displayModel.dimensions?.units ?? "mm" } as never,
    onProgress: (message) => log.push(message),
    onPhaseProgress: (progress) => phases.push(progress)
  });
  return { study: result!.study, log, phases };
}

const GMSH_IS_NAMED = /^Gmsh makes this mesh, because /;

beforeAll(async () => {
  block = await partOf(readFileSync(new URL("../../../../libs/openfea-mesh-intake/fixtures/box-with-bore.step", import.meta.url), "utf8"));
}, 60_000);
beforeEach(() => {
  answers.own = null;
  requests.length = 0;
  payloads.length = 0;
  makers.length = 0;
});

describe("the mesh of a STEP part", { timeout: 120_000 }, () => {
  it("comes from our own mesher, which says what it is doing", async () => {
    const { summary, meshRef, log, phases } = await mesh(block);
    expect(requests).toEqual(["openfea"]);
    expect(summary).toMatchObject({ source: "wasm_openfea", mesher: { name: "openfea" }, warnings: [] });
    expect(summary.mesher).not.toHaveProperty("reason");
    expect(makers).toEqual([{ name: "openfea" }]);
    expect(meshRef).toBe("project-1/mesh/wasm-gmsh-mesh.json");
    expect(log).toEqual(["Loading the mesher.", "Reading the part.", "Meshing the part.", "Preparing the mesh for the solver."]);
    expect(phases.map(({ phaseIndex, phaseCount }) => `${phaseIndex + 1}/${phaseCount}`)).toEqual(["1/4", "2/4", "3/4", "4/4"]);
  });

  it.each<[string, () => unknown, { code: string; message: string }]>([
    ["refuses the part", () => new CadRefusal("unmeshed", "face 3 has no mesh."), { code: "unmeshed", message: "ours gave none: face 3 has no mesh" }],
    ["makes almost flat elements", () => new intake.MeshQualityError("The worst element is almost flat."), { code: "flat-elements", message: "the worst element of ours is almost flat" }],
    ["runs out of time", () => Object.assign(new Error("It took too long."), { name: "AbortError", code: "timeout" }), { code: "timeout", message: "ours gave none: It took too long" }],
    ["breaks down", () => new WebAssembly.RuntimeError("unreachable"), { code: "stopped", message: "ours gave none: unreachable" }]
  ])("comes from Gmsh when ours %s, and the reason is kept", async (_, error, reason) => {
    answers.own = () => Promise.reject(error());
    const { summary, log } = await mesh(block);
    expect(requests).toEqual(["openfea", "gmsh"]);
    expect(summary).toMatchObject({ source: "wasm_gmsh", mesher: { name: "gmsh", reason } });
    expect(makers).toEqual([summary.mesher]);
    expect(log).toContain(`Gmsh makes this mesh, because ${reason.message}.`);
    expect(summary.warnings).toEqual([]);
  });

  it("is asked of each mesher at its own size for a preset, and at the size that was typed", async () => {
    answers.own = () => Promise.reject(new CadRefusal("unmeshed", "face 3 has no mesh."));
    const { summary } = await mesh(block, { meshSettings: { preset: "medium", status: "not_started" } });
    const [ours, gmsh] = payloads;
    // The part is 60x40x20 mm: a twentieth of its diagonal, and nine tenths of that.
    expect(gmsh).toMatchObject({ meshSizeMm: 3.74 });
    expect(gmsh!.ownMesher).toBeUndefined();
    expect(ours!.ownMesher!.sizeMm).toBe(3.37);
    expect(ours!.ownMesher!.minSizeMm).toBeCloseTo(0.2 * 3.74, 12);
    expect(summary.density).toMatchObject({ requestedMeshSizeMm: 3.74, actualMeshSizeMm: 3.74 });
  });

  it("is made at the size that was typed, up to the largest one, and says which it was", async () => {
    const at = async (targetSizeMm: number) => (await mesh(block, { meshSettings: { preset: "medium", status: "not_started", targetSizeMm } })).summary.density;
    // The field takes this one: 7.48 is the largest size it shows, rounded from 7.483.
    expect(await at(7.485)).toMatchObject({ requestedMeshSizeMm: 7.485, actualMeshSizeMm: 7.485 });
    expect(payloads[0]!.ownMesher).toMatchObject({ sizeMm: 7.485, minSizeMm: expect.closeTo(1.497, 12) });
    // A project can hold a larger one.
    expect(await at(8)).toMatchObject({ requestedMeshSizeMm: 8, actualMeshSizeMm: 7.48 });
    expect(payloads[1]!.ownMesher).toMatchObject({ sizeMm: 7.48, minSizeMm: expect.closeTo(1.496, 12) });
    answers.own = () => Promise.reject(new CadRefusal("unmeshed", "face 3 has no mesh."));
    expect(await at(8)).toMatchObject({ requestedMeshSizeMm: 8, actualMeshSizeMm: expect.closeTo(7.483, 3) });
    expect(payloads[3]).toMatchObject({ meshSizeMm: 8 });
    expect(requests).toEqual(["openfea", "openfea", "openfea", "gmsh"]);
  });

  it("says when our elements are as large as the thinnest wall is thick", async () => {
    const plate = await partOf(await intake.generateBoxWithBoreStep({ x: 60, y: 40, z: 4, boreDiameter: 10 }));
    const notesAt = async (targetSizeMm: number) => (await mesh(plate, { meshSettings: { preset: "medium", status: "not_started", targetSizeMm } })).summary.warnings;
    expect(await notesAt(4)).toEqual(["The thinnest walls (about 4 mm) get one layer of 4 mm elements. Use a finer preset or local sizes where a load or support acts on them or their bending stress matters."]);
    expect(await notesAt(3)).toEqual([]);
    // Gmsh keeps the limit it had.
    answers.own = () => Promise.reject(new CadRefusal("unmeshed", "face 3 has no mesh."));
    expect(await notesAt(4)).toEqual([]);
    expect(requests).toEqual(["openfea", "openfea", "openfea", "gmsh"]);
  });

  it("is another one to the results when Gmsh makes it at the same settings", async () => {
    const plate = await partOf(await intake.generateBoxWithBoreStep({ x: 60, y: 40, z: 4, boreDiameter: 10 }));
    const project = { studies: [], geometryFiles: [] } as Pick<Project, "studies" | "geometryFiles">;
    const signatureNow = async () => runInputsSignature(project, (await meshStudy(plate, { meshSettings: { preset: "medium", status: "not_started", targetSizeMm: 4 } })).study, plate.displayModel);
    const solved = await signatureNow();
    expect(await signatureNow()).toBe(solved);
    answers.own = () => Promise.reject(Object.assign(new Error("It took too long."), { name: "AbortError", code: "timeout" }));
    expect(await signatureNow()).not.toBe(solved);
    expect(requests).toEqual(["openfea", "openfea", "openfea", "gmsh"]);
  });

  it("is the same one by ours for a project in metres as for one in millimetres", async () => {
    const settings = { meshSettings: { preset: "medium", status: "not_started" } } as const;
    const inUnits = async (units: "mm" | "m") => (await mesh({ ...block, displayModel: { ...block.displayModel, dimensions: { x: 60, y: 40, z: 20, units } } }, settings)).summary;
    const [inMillimetres, inMetres] = [await inUnits("mm"), await inUnits("m")];
    expect(requests).toEqual(["openfea", "openfea"]);
    expect(inMetres.mesher).toEqual({ name: "openfea" });
    expect(inMetres).toEqual(inMillimetres);
  });

  it("is a coarser one when none has few enough nodes, and says so", async () => {
    const settings = { meshSettings: { preset: "fine", status: "not_started" } } as const;
    const noMesh = () => Promise.reject(new CadRefusal("too-large", "no element size was found that needs at most 166666 nodes."));
    const made = (payload: StepPayload) => runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, loadCadReaderFromDisk) as Promise<MeshWorkerResults["meshStepFile"]>;
    answers.own = (payload) => (payloads.length === 1 ? noMesh() : made(payload));
    const { summary, log } = await mesh(block, settings);
    const [asked, next] = payloads.map(({ ownMesher, curvatureSegments }) => ({ ...ownMesher!, curvatureSegments }));
    expect(requests).toEqual(["openfea", "openfea"]);
    expect(next!.sizeMm).toBeGreaterThan(asked!.sizeMm);
    expect([next!.maxNodes, next!.curvatureSegments]).toEqual([Math.floor(0.8 * asked!.maxNodes), 10]);
    expect(summary.mesher).toEqual({ name: "openfea" });
    expect(summary.quality).toBe("fine");
    expect(summary.density).toMatchObject({ requestedMeshSizeMm: asked!.sizeMm, actualMeshSizeMm: next!.sizeMm, isAtNodeBudget: true });
    expect(summary.warnings).toEqual([`No mesh was found for the fine preset with at most ${asked!.maxNodes.toLocaleString("en-US")} nodes, which is what can be solved here. This one is coarser, with elements up to ${next!.sizeMm} mm large. It shows the stress in less detail. The elements stay quadratic.`]);
    expect(log).toContain("No mesh with few enough nodes was found. Trying a coarser one.");
    expect(log.some((line) => GMSH_IS_NAMED.test(line))).toBe(false);

    // The last one has half of the nodes, and after that it is Gmsh, which says nothing of a coarser mesh.
    payloads.length = requests.length = 0;
    answers.own = noMesh;
    const byGmsh = await mesh(block, settings);
    expect(requests).toEqual(["openfea", "openfea", "openfea", "gmsh"]);
    expect(payloads.slice(0, 3).map(({ ownMesher }) => ownMesher!.maxNodes / asked!.maxNodes)).toEqual([1, expect.closeTo(0.8, 4), expect.closeTo(0.5, 4)]);
    expect(byGmsh.summary).toMatchObject({ mesher: { name: "gmsh", reason: { code: "too-large" } }, warnings: [] });

    // Other faults do not go away with larger elements.
    payloads.length = requests.length = 0;
    answers.own = () => Promise.reject(new CadRefusal("unmeshed", "face 3 has no mesh."));
    await mesh(block, settings);
    expect(requests).toEqual(["openfea", "gmsh"]);
  });

  it("is not asked of Gmsh once the user has stopped it", async () => {
    answers.own = () => Promise.reject(Object.assign(new Error("Mesh generation stopped."), { name: "AbortError" }));
    await expect(mesh(block)).rejects.toMatchObject({ name: "AbortError" });
    expect(requests).toEqual(["openfea"]);
  });

  it("is not asked of Gmsh when it was stopped just as ours refused", async () => {
    answers.own = () => {
      cancelWasmMeshing();
      return Promise.reject(new CadRefusal("unmeshed", "face 3 has no mesh."));
    };
    await expect(mesh(block)).rejects.toMatchObject({ name: "AbortError" });
    expect(requests).toEqual(["openfea"]);
  });

  it("has the sizes on faces that ours was given, and says which it could not use", async () => {
    const { meshLocalSizeForFace } = await import("../meshLocalSizing");
    const bore = block.registry.faces.find(({ cylinder }) => cylinder?.interior)!;
    const end = block.registry.faces.find(({ centroid }) => centroid[0] === 0)!;
    const rules = [meshLocalSizeForFace({ id: bore.faceId, label: "Bore" }, 2, block.registry, "size-1"), meshLocalSizeForFace({ id: end.faceId, label: "End" }, 9, block.registry, "size-2"), { ...meshLocalSizeForFace({ id: end.faceId, label: "Lost" }, 2, block.registry, "size-3"), faceId: "step-face-99", fingerprint: "" }];
    const plain = await mesh(block);
    const { summary, log } = await mesh(block, { meshSettings: { preset: "medium", status: "not_started", targetSizeMm: 7, localSizing: rules } });
    expect(requests).toEqual(["openfea", "openfea"]);
    expect(summary.mesher).toEqual({ name: "openfea" });
    expect(summary.nodes).toBeGreaterThan(1.5 * plain.summary.nodes!);
    expect(summary.density!.localSizing).toMatchObject({ requested: 3, applied: [{ id: "size-1", faceId: bore.faceId, sizeMm: 2 }] });
    expect(summary.warnings).toEqual([
      "Local size on Lost was not applied: the face is not on this part. Pick the face again.",
      "Local size on End was not applied: it is not finer than the element size of the rest of the part."
    ]);
    expect(log.some((line) => GMSH_IS_NAMED.test(line))).toBe(false);
  });

  it("is one piece of bodies that touch, and comes from Gmsh where they overlap", async () => {
    const joined = await mesh(await partOf(await generateTouchingTBarStep()));
    expect(joined.summary).toMatchObject({ mesher: { name: "openfea" }, warnings: ["The STEP file contains 2 solid bodies that touch. They were meshed as one piece."] });
    expect(payloads[0]!.ownMesher!.bodies).toEqual({ faceCounts: [7, 6], share: true });
    const overlapping = await mesh(await partOf(await generateOverlappingTBarStep()));
    expect(requests).toEqual(["openfea", "openfea", "gmsh"]);
    expect(overlapping.summary.mesher).toMatchObject({ name: "gmsh", reason: { code: "unsupported", message: expect.stringContaining("they overlap") } });
    expect(overlapping.log.filter((line) => GMSH_IS_NAMED.test(line))).toHaveLength(1);
  });

  it("says that longer elements change the results, where they do", async () => {
    answers.own = async (payload) => ({
      ...await runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, loadCadReaderFromDisk) as MeshWorkerResults["meshStepFile"],
      stretching: { factor: 6.2, across: 1, twist: 0.12, walls: 0.01, panel: 0, neededNodes: 400_000, maxNodes: 100_000 }
    });
    const { summary } = await mesh(block);
    expect(summary.density).toMatchObject({ isAtNodeBudget: true });
    expect(summary.warnings).toHaveLength(2);
    expect(summary.warnings[0]).toContain("about 400,000 nodes, more than the 100,000 that can be solved here");
    expect(summary.warnings[1]).toContain("up to 12% too stiff in twist");
  });
});
