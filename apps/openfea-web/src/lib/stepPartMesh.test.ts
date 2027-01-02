// The mesh of a STEP part: what is asked of the mesher, and what is kept and said
// about the mesh, or about why there is none.
// The worker is replaced: its answers are what the test gives, or a real mesh.
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CadRefusal } from "@openfea/cad";
import * as intake from "@openfea/mesh-intake";
import { generateBoxWithBoreStep } from "@openfea/mesh-intake/gmsh";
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

const { answers, payloads, makers } = vi.hoisted(() => ({ answers: { own: null as Answer | null }, payloads: [] as StepPayload[], makers: [] as MeshMaker[] }));

vi.stubGlobal("Worker", class {});
vi.mock("../analytics", () => ({ countMeshMaker: (maker: MeshMaker) => makers.push(maker) }));
vi.mock("../workers/meshWorkerClient", () => ({
  meshStepFileInWorker: (payload: StepPayload, onProgress?: (progress: { phase: MeshWorkerPhase }) => void) => {
    payloads.push(payload);
    if (answers.own) return answers.own(payload);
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

/** The size asked of the mesher, at most so large and no smaller than that. */
const sizesAsked = () => payloads.map(({ ownMesher: { sizeMm, minSizeMm } }) => [sizeMm, minSizeMm]);

beforeAll(async () => {
  block = await partOf(readFileSync(new URL("../../../../libs/openfea-mesh-intake/fixtures/box-with-bore.step", import.meta.url), "utf8"));
}, 60_000);
beforeEach(() => {
  answers.own = null;
  payloads.length = 0;
  makers.length = 0;
});

describe("the mesh of a STEP part", { timeout: 120_000 }, () => {
  it("comes from our own mesher, which says what it is doing", async () => {
    const { summary, meshRef, log, phases } = await mesh(block);
    expect(summary).toMatchObject({ source: "wasm_openfea", mesher: { name: "openfea" }, warnings: [] });
    expect(summary.mesher).not.toHaveProperty("reason");
    expect(makers).toEqual([{ name: "openfea" }]);
    expect(meshRef).toBe("project-1/mesh/wasm-gmsh-mesh.json");
    expect(log).toEqual(["Loading the mesher.", "Reading the part.", "Meshing the part.", "Preparing the mesh for the solver."]);
    expect(phases.map(({ phaseIndex, phaseCount }) => `${phaseIndex + 1}/${phaseCount}`)).toEqual(["1/4", "2/4", "3/4", "4/4"]);
  });

  it.each<[string, () => unknown, object]>([
    ["refuses the part", () => new CadRefusal("unmeshed", "face 3 has no mesh."), { code: "unmeshed", message: "The part could not be meshed: face 3 has no mesh. Try a finer or a coarser mesh, or take small details off the part." }],
    ["makes almost flat elements", () => new intake.MeshQualityError("The worst element is almost flat."), { name: "MeshQualityError", message: "The worst element is almost flat." }],
    ["runs out of time", () => Object.assign(new Error("It took too long."), { name: "AbortError", code: "timeout" }), { code: "timeout", message: "It took too long." }],
    ["breaks down", () => new WebAssembly.RuntimeError("unreachable"), { code: "stopped", message: "The mesher broke down on this part. Try a finer or a coarser mesh." }]
  ])("is none when the mesher %s, and the user is told why", async (_, error, told) => {
    answers.own = () => Promise.reject(error());
    await expect(mesh(block)).rejects.toMatchObject(told);
    expect(payloads).toHaveLength(1);
    expect(makers).toEqual([]);
  });

  it("is made at nine tenths of the size of the preset, and says which size that was", async () => {
    const { summary } = await mesh(block, { meshSettings: { preset: "medium", status: "not_started" } });
    // The part is 60x40x20 mm: a twentieth of its diagonal, and nine tenths of that.
    expect(sizesAsked()).toEqual([[3.37, expect.closeTo(0.2 * 3.74, 12)]]);
    expect(summary.density).toMatchObject({ requestedMeshSizeMm: 3.37, actualMeshSizeMm: 3.37 });
  });

  it("is made at the size that was typed, up to the largest one, and says which it was", async () => {
    const at = async (targetSizeMm: number) => (await mesh(block, { meshSettings: { preset: "medium", status: "not_started", targetSizeMm } })).summary.density;
    // The field takes this one: 7.48 is the largest size it shows, rounded from 7.483.
    expect(await at(7.485)).toMatchObject({ requestedMeshSizeMm: 7.485, actualMeshSizeMm: 7.485 });
    expect(payloads[0]!.ownMesher).toMatchObject({ sizeMm: 7.485, minSizeMm: expect.closeTo(1.497, 12) });
    // A project can hold a larger one.
    expect(await at(8)).toMatchObject({ requestedMeshSizeMm: 8, actualMeshSizeMm: 7.48 });
    expect(payloads[1]!.ownMesher).toMatchObject({ sizeMm: 7.48, minSizeMm: expect.closeTo(1.496, 12) });
  });

  it("says when the elements are as large as the thinnest wall is thick", async () => {
    const plate = await partOf(await generateBoxWithBoreStep({ x: 60, y: 40, z: 4, boreDiameter: 10 }));
    const notesAt = async (targetSizeMm: number) => (await mesh(plate, { meshSettings: { preset: "medium", status: "not_started", targetSizeMm } })).summary.warnings;
    expect(await notesAt(4)).toEqual(["The thinnest walls (about 4 mm) get one layer of 4 mm elements. Use a finer preset or local sizes where a load or support acts on them or their bending stress matters."]);
    expect(await notesAt(3)).toEqual([]);
  });

  it("is the same one to the results when it is made again at the same settings", async () => {
    const project = { studies: [], geometryFiles: [] } as Pick<Project, "studies" | "geometryFiles">;
    const signatureOf = async (targetSizeMm: number) => runInputsSignature(project, (await meshStudy(block, { meshSettings: { preset: "medium", status: "not_started", targetSizeMm } })).study, block.displayModel);
    const solved = await signatureOf(7);
    expect(await signatureOf(7)).toBe(solved);
    expect(await signatureOf(6)).not.toBe(solved);
  });

  it("is the same one for a project in metres as for one in millimetres", async () => {
    const settings = { meshSettings: { preset: "medium", status: "not_started" } } as const;
    const inUnits = async (units: "mm" | "m") => (await mesh({ ...block, displayModel: { ...block.displayModel, dimensions: { x: 60, y: 40, z: 20, units } } }, settings)).summary;
    const [inMillimetres, inMetres] = [await inUnits("mm"), await inUnits("m")];
    expect(inMetres).toEqual(inMillimetres);
  });

  it("is a coarser one when none has few enough nodes, and says so", async () => {
    const settings = { meshSettings: { preset: "fine", status: "not_started" } } as const;
    const noMesh = () => Promise.reject(new CadRefusal("too-large", "no element size was found that needs at most 166666 nodes."));
    const made = (payload: StepPayload) => runMeshOperation(intake, { id: "1", operation: "meshStepFile", payload }, () => {}, loadCadReaderFromDisk) as Promise<MeshWorkerResults["meshStepFile"]>;
    answers.own = (payload) => (payloads.length === 1 ? noMesh() : made(payload));
    const { summary, log } = await mesh(block, settings);
    expect(payloads).toHaveLength(2);
    const [asked, next] = payloads.map(({ ownMesher, curvatureSegments }) => ({ ...ownMesher, curvatureSegments }));
    expect(next!.sizeMm).toBeGreaterThan(asked!.sizeMm);
    expect([next!.maxNodes, next!.curvatureSegments]).toEqual([Math.floor(0.8 * asked!.maxNodes), 10]);
    expect(summary.quality).toBe("fine");
    expect(summary.density).toMatchObject({ requestedMeshSizeMm: asked!.sizeMm, actualMeshSizeMm: next!.sizeMm, isAtNodeBudget: true });
    expect(summary.warnings).toEqual([`No mesh was found for the fine preset with at most ${asked!.maxNodes.toLocaleString("en-US")} nodes, which is what can be solved here. This one is coarser, with elements up to ${next!.sizeMm} mm large. It shows the stress in less detail. The elements stay quadratic.`]);
    expect(log).toContain("No mesh with few enough nodes was found. Trying a coarser one.");

    // The last one has half of the nodes. What is said then is about the mesh that was asked for.
    payloads.length = 0;
    answers.own = (payload) => (payload.ownMesher.maxNodes > 0.6 * asked!.maxNodes ? noMesh() : Promise.reject(new CadRefusal("unmeshed", "face 3 has no mesh.")));
    await expect(mesh(block, settings)).rejects.toMatchObject({ code: "too-large", message: expect.stringContaining("no element size was found that needs at most 166666 nodes") });
    expect(payloads.map(({ ownMesher }) => ownMesher.maxNodes / asked!.maxNodes)).toEqual([1, expect.closeTo(0.8, 4), expect.closeTo(0.5, 4)]);

    // Other faults do not go away with larger elements.
    payloads.length = 0;
    answers.own = () => Promise.reject(new CadRefusal("unmeshed", "face 3 has no mesh."));
    await expect(mesh(block, settings)).rejects.toMatchObject({ code: "unmeshed" });
    expect(payloads).toHaveLength(1);
  });

  it("is none once the user has stopped it", async () => {
    answers.own = () => Promise.reject(Object.assign(new Error("Mesh generation stopped."), { name: "AbortError" }));
    await expect(mesh(block)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("is stopped, not refused, when the user stopped it just as the mesher refused", async () => {
    answers.own = () => {
      cancelWasmMeshing();
      return Promise.reject(new CadRefusal("unmeshed", "face 3 has no mesh."));
    };
    await expect(mesh(block)).rejects.toMatchObject({ name: "AbortError", message: "Mesh generation stopped." });
  });

  it("has the sizes on faces that were asked for, and says which it could not use", async () => {
    const { meshLocalSizeForFace } = await import("../meshLocalSizing");
    const bore = block.registry.faces.find(({ cylinder }) => cylinder?.interior)!;
    const end = block.registry.faces.find(({ centroid }) => centroid[0] === 0)!;
    const rules = [meshLocalSizeForFace({ id: bore.faceId, label: "Bore" }, 2, block.registry, "size-1"), meshLocalSizeForFace({ id: end.faceId, label: "End" }, 9, block.registry, "size-2"), { ...meshLocalSizeForFace({ id: end.faceId, label: "Lost" }, 2, block.registry, "size-3"), faceId: "step-face-99", fingerprint: "" }];
    const plain = await mesh(block);
    const { summary } = await mesh(block, { meshSettings: { preset: "medium", status: "not_started", targetSizeMm: 7, localSizing: rules } });
    expect(summary.nodes).toBeGreaterThan(1.5 * plain.summary.nodes!);
    expect(summary.density!.localSizing).toMatchObject({ requested: 3, applied: [{ id: "size-1", faceId: bore.faceId, sizeMm: 2 }] });
    expect(summary.warnings).toEqual([
      "Local size on Lost was not applied: the face is not on this part. Pick the face again.",
      "Local size on End was not applied: it is not finer than the element size of the rest of the part."
    ]);
  });

  it("is one piece of bodies that touch or overlap", async () => {
    const joined = await mesh(await partOf(await generateTouchingTBarStep()));
    expect(joined.summary).toMatchObject({ mesher: { name: "openfea" }, warnings: ["The STEP file contains 2 solid bodies that touch. They were meshed as one piece."] });
    expect(payloads[0]!.ownMesher!.bodies).toEqual({ faceCounts: [7, 6], share: true });
    const overlapping = await mesh(await partOf(await generateOverlappingTBarStep()));
    expect(overlapping.summary.warnings).toEqual([expect.stringMatching(/^Bodies 1 and 2 overlap at .* They were joined into one body for the mesh\./)]);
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
