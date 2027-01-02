import { symmetrySupportAxisForFacets, type OpenFEAModelJson, type SolverSurfaceMesh } from "@openfea/core";
import { outOfMemoryError, trySolveOpenFeaCoreStudy, type LocalSolveResult } from "@openfea/core-adapter/solve";
import { setKernelModule } from "@openfea/kernel";
import { setKernelMemoryBudget } from "@openfea/kernel/memory";
import { coreMeshModelFromVolumeMesh, enforceWasmMeshQualityGate, intakeOwnMesh, MESH_QUALITY_REJECT_MIN_SICN, MeshQualityError } from "@openfea/mesh-intake";
import type { ResultField, StructuralResultSummary, Study as AppStudy } from "@openfea/schema";
import type { SolverHooks } from "@openfea/solve-pipeline";
import type { EngineErrorCode, EngineWarning, FaceNumber, Mesh, Peak, ResultSurface, SolveEstimate, SolveOptions, Solver, SolveProgress, StaticResult, StaticStudy } from "./api";
import { EngineError, messageOf } from "./errors";
import { estimateSolve } from "./estimate";
import { engineInfo } from "./info";
import { DISPLAY_MODEL, faceId, readStudy, type ReadStudy } from "./study";
import { moduleOf } from "./wasm";

export async function createSolver(wasm: BufferSource | WebAssembly.Module): Promise<Solver> {
  setKernelModule(await moduleOf(wasm, "solver"));
  return { solve: (mesh, study, options) => solveStudy(trySolveOpenFeaCoreStudy, mesh, study, options) };
}

/** `run` is the solve of the app. A test puts one in its place that fails as the real one hardly ever does. */
export function solveStudy(run: typeof trySolveOpenFeaCoreStudy, mesh: Mesh, study: StaticStudy, options: SolveOptions = {}): StaticResult {
  checkMesh(mesh);
  const read = readStudy(study, mesh.faceCount);
  const estimate = estimateSolve(mesh, options);
  if (!estimate.fits) throw tooLarge(estimate);
  // The estimate looks at the whole solve. This keeps the kernel, which takes most of it at the peak, within the same limit.
  setKernelMemoryBudget(estimate.limit.maxMemoryBytes);
  try {
    return solveWithin(run, mesh, study, read, estimate, options);
  } catch (error) {
    if (error instanceof EngineError || error instanceof CallbackError) throw error instanceof CallbackError ? error.thrown : error;
    if (outOfMemoryError(error)) throw noMemory(estimate, messageOf(error));
    throw new EngineError("solver-fault", BROKE_DOWN, { cause: messageOf(error) });
  }
}

const BROKE_DOWN = "The solver broke down. This is a fault in OpenFEA and not in the study.";

function solveWithin(run: typeof trySolveOpenFeaCoreStudy, mesh: Mesh, asked: StaticStudy, { study, materials, supports }: ReadStudy, estimate: SolveEstimate, options: SolveOptions): StaticResult {
  const calls = new Calls(options);
  if (calls.hooks.shouldCancel!()) throw calls.ending();
  const model = modelOf(mesh);
  supports.forEach((support, at) => {
    if (support.type === "symmetry") checkSymmetry(model, support.faces, `supports[${at}].faces`);
  });
  const outcome = run({
    study: withModel(study, mesh, model),
    runId: "run",
    displayModel: DISPLAY_MODEL,
    customMaterials: materials,
    hooks: calls.hooks
  });
  calls.rethrow();
  if (!outcome.ok) throw failure(outcome.code, outcome.reason, calls, estimate);
  const result = resultOf(mesh, asked, outcome.result as LocalSolveResult, estimate.unknowns);
  calls.tell({ phase: "recover", done: 1 });
  calls.rethrow();
  return result;
}

// ------------------------------------------------------------------ The mesh

/** A mesh can come from a store, so what reads its numbers as places in an array checks them first. */
function checkMesh(mesh: Mesh): void {
  const wrong = (cause: string) => new EngineError("wrong-mesh", "This mesh was not made by this version of the package, or it is damaged. Mesh the part again.", { cause });
  if (mesh?.format !== 1 || mesh.engine !== engineInfo.id) throw wrong(`made by ${mesh?.engine}`);
  const { nodesMm, elements, triangles, triangleFaces, faceCount, minSicn } = mesh;
  if (!(nodesMm instanceof Float64Array) || ![elements, triangles, triangleFaces].every((list) => list instanceof Uint32Array)) throw wrong("no typed arrays");
  const nodes = nodesMm.length / 3;
  if (!nodes || !elements.length || nodesMm.length % 3 || elements.length % 10 || triangles.length % 6 || triangleFaces.length * 6 !== triangles.length) throw wrong("lengths of the arrays");
  if (!(elements.every((node) => node < nodes) && triangles.every((node) => node < nodes) && triangleFaces.every((face) => face < faceCount))) throw wrong("a number out of range");
  if (!nodesMm.every(Number.isFinite)) throw wrong("a node without a place");
  if (!(minSicn >= MESH_QUALITY_REJECT_MIN_SICN)) throw new EngineError("mesh-quality", "The worst element of the mesh is almost flat. Mesh the part again with another size.", { minSicn, leastSicn: MESH_QUALITY_REJECT_MIN_SICN });
}

/** The same way that the app takes from the mesher to its model. */
function modelOf(mesh: Mesh): OpenFEAModelJson {
  const triangles: number[][] = Array.from({ length: mesh.faceCount }, () => []);
  mesh.triangleFaces.forEach((face, triangle) => {
    for (let at = 6 * triangle; at < 6 * triangle + 6; at += 1) triangles[face]!.push(mesh.triangles[at]!);
  });
  const artifact = intakeOwnMesh({
    nodeTags: Uint32Array.from({ length: mesh.nodesMm.length / 3 }, (_, node) => node),
    coordinates: mesh.nodesMm,
    nodesPerElement: 10,
    bodies: [{ elements: mesh.elements }],
    faces: triangles.map((nodes, face) => ({ number: face, id: faceId(face), triangles: nodes }))
  });
  if (artifact.surfaceFacets.length !== mesh.triangleFaces.length) throw new EngineError("wrong-mesh", "Some triangles of the mesh are not on the outside of an element. Mesh the part again.");
  try {
    enforceWasmMeshQualityGate(artifact, mesh.minSicn);
  } catch (error) {
    if (error instanceof MeshQualityError) throw new EngineError("mesh-quality", error.message, { minSicn: mesh.minSicn, leastSicn: MESH_QUALITY_REJECT_MIN_SICN });
    throw error;
  }
  return coreMeshModelFromVolumeMesh(artifact);
}

function withModel(study: AppStudy, mesh: Mesh, model: OpenFEAModelJson): AppStudy {
  const summary = {
    nodes: mesh.nodesMm.length / 3,
    elements: mesh.elements.length / 10,
    artifacts: { actualCoreModel: { model }, meshConnectivity: { connectedComponents: 1 } }
  };
  return { ...study, meshSettings: { ...study.meshSettings, summary } } as unknown as AppStudy;
}

/** The adapter asks the same later, but its error does not say which support it is about. */
function checkSymmetry(model: OpenFEAModelJson, faces: readonly FaceNumber[], path: string): void {
  const ids = new Set(faces.map(faceId));
  const axis = symmetrySupportAxisForFacets(model.nodes.coordinates, (model.surfaceFacets ?? []).filter(({ sourceFaceId }) => sourceFaceId !== undefined && ids.has(sourceFaceId)));
  if (!axis.ok) throw new EngineError("invalid-study", axis.message, { path, faces: [...faces] });
}

// ------------------------------------------------------------ While it solves

/** What a function of the caller threw. It goes back to the caller as it is. */
class CallbackError extends Error {
  constructor(readonly thrown: unknown) {
    super("A callback threw.");
  }
}

/** The functions of the caller. What they throw would otherwise be taken for a fault of the solver. */
class Calls {
  #threw: CallbackError | undefined;
  #stopped = false;

  constructor(private readonly options: SolveOptions) {}

  readonly hooks: SolverHooks = {
    onProgress: ({ phase, completed, total }) => {
      if (phase !== "assemble" && phase !== "solve") return;
      const done = total > 0 ? Math.min(completed / total, 1) : 0;
      this.tell({ phase, done });
      // Nothing is told while the stresses are worked out, only that it begins.
      if (phase === "solve" && done === 1) this.tell({ phase: "recover", done: 0 });
    },
    shouldCancel: () => {
      if (!this.#threw && !this.#stopped) this.#guard(() => (this.#stopped = this.options.shouldStop?.() === true));
      return this.#stopped || this.#threw !== undefined;
    }
  };

  tell(progress: SolveProgress): void {
    if (!this.#threw) this.#guard(() => this.options.onProgress?.(progress));
  }

  rethrow(): void {
    if (this.#threw) throw this.#threw;
  }

  ending(): Error {
    return this.#threw ?? new EngineError("stopped", "The solve was stopped.");
  }

  #guard(call: () => void): void {
    try {
      call();
    } catch (error) {
      this.#threw = new CallbackError(error);
    }
  }
}

// -------------------------------------------------------------- What goes wrong

const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

function tooLarge({ unknowns, memoryBytes, limit }: SolveEstimate): EngineError {
  const details = { unknowns, memoryBytes, limit };
  const advice = `Use elements about ${limit.sizeFactor.toFixed(1)} times as large.`;
  return unknowns > limit.maxUnknowns
    ? new EngineError("too-many-unknowns", `The mesh has ${unknowns.toLocaleString("en-US")} unknowns, more than the ${limit.maxUnknowns.toLocaleString("en-US")} that are allowed. ${advice}`, details)
    : new EngineError("not-enough-memory", `The solve would need about ${gigabytes(memoryBytes)} of memory, more than the ${gigabytes(limit.maxMemoryBytes)} that are allowed. ${advice}`, details);
}

const noMemory = ({ unknowns, memoryBytes, limit }: SolveEstimate, cause: string) =>
  new EngineError("not-enough-memory", `The browser did not give the memory that the solve needs, about ${gigabytes(memoryBytes)}. Close other tabs, or use larger elements.`, { unknowns, memoryBytes, limit, cause });

/** Codes of the solver. All others are faults. */
const FAILURES: Partial<Record<string, [EngineErrorCode, string]>> = {
  "singular-system": ["unheld", "The supports leave the part free to move, and the loads push it that way. Hold it in every direction."],
  "conflicting-prescribed-displacement": ["invalid-study", "Two supports move the same place by different distances. Faces that meet at an edge share the nodes there."],
  "cg-not-converged": ["not-converged", "The solver did not reach its accuracy, so there is no result. Another element size may help."],
  "not-converged": ["not-converged", "The solver did not reach its accuracy, so there is no result. Another element size may help."]
};

function failure(code: string | undefined, reason: string, calls: Calls, estimate: SolveEstimate): Error {
  const cause = code ? `${code}: ${reason}` : reason;
  if (code === "cancelled") return calls.ending();
  if (code === "out-of-memory" || code === "factor-exceeds-memory") return noMemory(estimate, cause);
  const [own, message] = (code && Object.hasOwn(FAILURES, code) && FAILURES[code]) || (["solver-fault", BROKE_DOWN] as const);
  return new EngineError(own, message, { ...(own === "invalid-study" ? { path: "supports" } : {}), cause });
}

/** What the app warns of. A result that did not converge is one here as little as no result is. */
function warningsOf(summary: StructuralResultSummary): EngineWarning[] {
  return (summary.diagnostics ?? []).map(({ id, message }): EngineWarning => {
    if (id === "partial-convergence") throw new EngineError(...FAILURES["not-converged"]!, { cause: message });
    return id === "unconstrained-motion"
      ? { code: "free-motion", message: "The supports leave the part free to move, but the loads do not push it that way. The stresses are right. The displacements are only right up to that motion." }
      : { code: "solver", message };
  });
}

// ------------------------------------------------------------------ The result

/** The app shows no safety factor above this. It stands for "no stress worth a number". */
export const MAX_SAFETY_FACTOR = 10_000;
const MIN_SAFETY_FACTOR = 0.01;

type Balance = { appliedLoad: [number, number, number]; reaction: [number, number, number] };
type SolveDiagnostics = { reactionBalance?: Balance; stressErrorEstimate?: { relativeErrorPercent: number } };

function resultOf(mesh: Mesh, { material }: StaticStudy, { summary: anySummary, fields, surfaceMesh, volumeMesh, volumeStates, diagnostics = [] }: LocalSolveResult, unknowns: number): StaticResult {
  const summary = anySummary as StructuralResultSummary;
  const warnings = warningsOf(summary);
  const surface = surfaceOf(mesh, surfaceMesh as SolverSurfaceMesh);
  const count = surface.meshNodes.length;
  const field = (type: ResultField["type"], location: ResultField["location"], component?: ResultField["component"]) =>
    found(fields.find((candidate) => candidate.type === type && candidate.location === location && candidate.component === component), `${type} by ${location}`);
  const displacement = field("displacement", "node");
  const stress = field("stress", "node", "von_mises");
  const displacementMm = numbers("displacement", 3 * count, found(displacement.vectors, "displacement").flat());
  const vonMisesMPa = numbers("von Mises stress", count, stress.values);
  const { reactionBalance, stressErrorEstimate } = found((diagnostics as SolveDiagnostics[]).find((entry) => entry.reactionBalance), "reaction");

  const onSurface = (value: number, node: number): Peak => ({ value, atMm: pointOf(surface.nodesMm, node), face: surface.triangleFaces[Math.floor(surface.triangles.indexOf(node) / 3)]! });
  const { stress: stressPeak, displacement: displacementPeak } = summary.peakLocations ?? {};
  const elementStress = () => {
    const values = field("stress", "element", "von_mises").values;
    const nodes = mesh.elements.subarray(10 * highest(values), 10 * highest(values) + 4);
    return pointOf(mean([...nodes].map((node) => pointOf(mesh.nodesMm, node))), 0);
  };
  const innerDisplacement = () => {
    const moved = found(volumeStates?.[0]?.displacement, "displacement inside");
    const node = highest(Float64Array.from({ length: moved.length / 3 }, (_, at) => Math.hypot(moved[3 * at]!, moved[3 * at + 1]!, moved[3 * at + 2]!)));
    return pointOf(Float64Array.from(found(volumeMesh, "mesh inside").nodePositions, (metres) => metres * 1000), node);
  };
  const maxVonMisesMPa: Peak = stressPeak || summary.maxStress === 0
    ? onSurface(summary.maxStress, stressPeak?.surfaceNodeIndex ?? 0)
    : { value: summary.maxStress, atMm: elementStress(), face: null };
  const maxDisplacementMm: Peak = displacementPeak || summary.maxDisplacement === 0
    ? onSurface(summary.maxDisplacement, displacementPeak?.surfaceNodeIndex ?? 0)
    : { value: summary.maxDisplacement, atMm: innerDisplacement(), face: null };

  return {
    type: "static",
    format: 1,
    engine: engineInfo.id,
    surface,
    displacementMm,
    stressMPa: numbers("stress", 6 * count, found(stress.tensorValues, "stress")),
    vonMisesMPa,
    safetyFactor: numbers("safety factor", count, field("safety_factor", "node").values),
    summary: {
      maxDisplacementMm,
      maxVonMisesMPa,
      minSafetyFactor: Math.min(MAX_SAFETY_FACTOR, Math.max(MIN_SAFETY_FACTOR, material.yieldStrengthMPa / summary.maxStress)),
      appliedForceN: [...reactionBalance!.appliedLoad],
      reactionForceN: [...reactionBalance!.reaction],
      unknowns,
      stressError: found(stressErrorEstimate, "estimate of the error").relativeErrorPercent / 100,
      minSicn: mesh.minSicn,
      stretched: mesh.stretched && { ...mesh.stretched }
    },
    warnings: [...mesh.warnings, ...warnings]
  };
}

/**
 * The solver finds the outside of the mesh by itself and draws each triangle
 * there as four: one at each corner, then the one in the middle. The corners
 * tell which triangle of the mesh, and so which face, the four are.
 */
function surfaceOf(mesh: Mesh, { triangles, nodeMap }: SolverSurfaceMesh): ResultSurface {
  const keyOf = (corners: ArrayLike<number>) => Array.from(corners).sort((left, right) => left - right).join();
  const faces = new Map<string, FaceNumber>();
  mesh.triangleFaces.forEach((face, triangle) => faces.set(keyOf(mesh.triangles.subarray(6 * triangle, 6 * triangle + 3)), face));
  const triangleFaces = new Uint32Array(triangles.length);
  for (let first = 0; first < triangles.length; first += 4) {
    const face = faces.get(keyOf([0, 1, 2].map((corner) => nodeMap[triangles[first + corner]![corner]!]!)));
    if (face === undefined) throw new EngineError("solver-fault", BROKE_DOWN, { cause: "a triangle of the result is on no face" });
    triangleFaces.fill(face, first, first + 4);
  }
  if (triangles.length !== 4 * mesh.triangleFaces.length) throw new EngineError("solver-fault", BROKE_DOWN, { cause: "the surface of the result is not that of the mesh" });
  const meshNodes = Uint32Array.from(nodeMap);
  const nodesMm = new Float64Array(3 * meshNodes.length);
  meshNodes.forEach((node, at) => nodesMm.set(mesh.nodesMm.subarray(3 * node, 3 * node + 3), 3 * at));
  return { nodesMm, triangles: Uint32Array.from(triangles.flat()), triangleFaces, meshNodes };
}

function found<Value>(value: Value | undefined, what: string): Value {
  if (value === undefined) throw new EngineError("solver-fault", BROKE_DOWN, { cause: `the result has no ${what}` });
  return value;
}

function numbers(what: string, length: number, values: ArrayLike<number>): Float64Array {
  const own = Float64Array.from(values);
  if (own.length !== length || !own.every(Number.isFinite)) throw new EngineError("solver-fault", BROKE_DOWN, { cause: `the ${what} is not a number everywhere` });
  return own;
}

const pointOf = (coordinates: ArrayLike<number>, node: number): [number, number, number] => [coordinates[3 * node]!, coordinates[3 * node + 1]!, coordinates[3 * node + 2]!];

const mean = (points: ReadonlyArray<readonly [number, number, number]>): [number, number, number] =>
  [0, 1, 2].map((axis) => points.reduce((sum, point) => sum + point[axis]!, 0) / points.length) as [number, number, number];

function highest(values: ArrayLike<number>): number {
  let best = 0;
  for (let at = 1; at < values.length; at += 1) if (values[at]! > values[best]!) best = at;
  return best;
}
