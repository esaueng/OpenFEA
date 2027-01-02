// The public types of `@openfea/engine`. This file imports nothing, so that the
// package can ship its declarations as they are: `packages/engine/README.md`
// says how they are used and what counts as a break.

/** A whole number from 0. Faces have the order of the kernel: `solidFaces(solid)[face]`. */
export type FaceNumber = number;
export type Vector = readonly [x: number, y: number, z: number];
export type Axis = "x" | "y" | "z";
/** The unit that the numbers in an arena document are in. */
export type LengthUnit = "mm" | "cm" | "m" | "inch";

// ---------------------------------------------------------------- Identity

export type EngineInfo = {
  /** Version of the package. */
  version: string;
  /**
   * SHA-256 of the three files that compute, in hex. For the same id and input a
   * mesh has the same bytes everywhere, and a result the same numbers up to rounding.
   */
  id: string;
  /** Commit of Remus whose reader of arena documents is in `mesher.wasm`. */
  remusCommit: string;
};
export declare const engineInfo: EngineInfo;

// ------------------------------------------------------------------ Errors

export type EngineErrorCode =
  /** The bytes or the module are not the `mesher.wasm` or `solver.wasm` of this version. */
  | "wrong-wasm"
  // The body and its mesh
  | "invalid-mesh-options"
  /** The arena document can not be read. */
  | "unreadable-body"
  /** Not one closed solid, or a shape that the mesher does not take. */
  | "unsupported-body"
  /** No usable mesh at this size. */
  | "mesh-failed"
  /** No mesh within `maxNodes`, also not with larger elements. */
  | "mesh-too-large"
  /** The worst element is below the least quality that the solver takes. */
  | "mesh-quality"
  /** A face of the body has no triangle, so nothing could be held or loaded there. */
  | "face-not-meshed"
  /** The mesher broke down. It starts afresh with the next call. */
  | "mesher-fault"
  // The study
  /** Not a mesh of this version of the package, or not as it was made. Make it again. */
  | "wrong-mesh"
  | "invalid-study"
  | "missing-material-value"
  | "unknown-face"
  | "no-support"
  | "no-load"
  /** The supports leave the body free to move, and the loads push it that way. */
  | "unheld"
  // The solve
  | "invalid-solve-options"
  /** More unknowns than allowed. `details.limit` says what would fit. */
  | "too-many-unknowns"
  /** More memory than allowed, or than the browser gave. */
  | "not-enough-memory"
  /** `shouldStop` returned true. */
  | "stopped"
  /** The solver did not reach its accuracy. There is no result. */
  | "not-converged"
  /** The solver broke down, or its result did not pass its checks. */
  | "solver-fault";

/** What is known about an error. Each code has the fields that the README lists for it. */
export type EngineErrorDetails = {
  /** Where the fault is in what was passed in, such as `loads[1].faces[0]`. */
  path?: string;
  faces?: FaceNumber[];
  /** Name of the missing value, such as `densityKgPerM3`. */
  property?: string;
  minSicn?: number;
  leastSicn?: number;
  unknowns?: number;
  memoryBytes?: number;
  limit?: SolveLimit;
  /** What the code below said, for a bug report. Not for users, and free to change. */
  cause?: string;
};

/**
 * Everything that goes wrong is thrown as one of these. `message` is a sentence
 * for the user. Across a worker, post `code`, `message` and `details`: a
 * structured clone of an error loses the fields of its class.
 */
export declare class EngineError extends Error {
  readonly name: "EngineError";
  readonly code: EngineErrorCode;
  readonly details: EngineErrorDetails;
  /** For an app that makes the error again from what a worker posted. */
  constructor(code: EngineErrorCode, message: string, details?: EngineErrorDetails);
}

/** Something the user should know about a mesh or a result that is usable. */
export type EngineWarning = {
  code:
    /** Elements between the least quality and 0.2. */
    | "low-quality"
    /** Elements are larger than asked for, to keep to `maxNodes`. See `coarsened`. */
    | "coarsened"
    /** Long elements make the part 5% or more too stiff. See `stretched`. */
    | "stiff-mesh"
    /** Some edges on curved faces stayed straight. See `straightEdges`. */
    | "straight-edges"
    /** A size on a face had no effect. See `faceSizes`. */
    | "face-size-unused"
    /** The body can move freely, but the loads do not push it that way. Stresses are right, displacements hold up to that motion. */
    | "free-motion"
    /** A note of the solver. */
    | "solver";
  message: string;
  faces?: FaceNumber[];
};

// -------------------------------------------------------------------- Mesh

export type Body = {
  /** What `serializeSolids` of Remus returns for one solid. It is read and not changed. */
  arena: Uint8Array;
  /** The body is meshed in this unit as it is. Only the nodes of the finished mesh are converted. */
  unit: LengthUnit;
};

export type MeshOptions = {
  /** Length of an element's edge. */
  sizeMm: number;
  /** Least length around small radii and in thin walls. Default: a fifth of `sizeMm`. */
  minSizeMm?: number;
  /** Elements around a full circle, at least 3. Default 12. */
  elementsPerCircle?: number;
  /** Smaller sizes on single faces. The mesh says what became of each. */
  faceSizes?: readonly { face: FaceNumber; sizeMm: number }[];
  /** Most nodes. A mesh that needs more gets longer or larger elements, and says so. Default 100,000. */
  maxNodes?: number;
};

/**
 * Ten-node tetrahedra with curved edges. Plain data: it can be cloned, posted
 * and stored, and `solve` takes it back as long as `engine` is the same.
 */
export type Mesh = {
  format: 1;
  /** `engineInfo.id` of the package that made it. */
  engine: string;
  /** x, y, z of each node. */
  nodesMm: Float64Array;
  /** Ten nodes of each element: four corners, then the middles of the edges 01, 12, 02, 03, 13, 23. */
  elements: Uint32Array;
  /** Six nodes of each boundary triangle: three corners, counter-clockwise from outside, then the middles of 01, 12, 20. */
  triangles: Uint32Array;
  /** The face of each boundary triangle. */
  triangleFaces: Uint32Array;
  /** How many faces the body has. Each has at least one triangle. */
  faceCount: number;
  /** Shape of the worst element with its curved edges: 1 is the best. Below 0.05 there is no mesh. */
  minSicn: number;
  /** Set if all elements had to be larger. */
  coarsened: { requestedSizeMm: number; usedSizeMm: number } | null;
  /** Set if elements had to be longer along the straight pieces of a long part. */
  stretched: Stretched | null;
  straightEdges: { faces: [FaceNumber, FaceNumber]; atMm: [number, number, number]; offByMm: number }[];
  /** One for each of `faceSizes`, in the same order. */
  faceSizes: FaceSizeMade[];
  warnings: EngineWarning[];
  /** Of all fields above. `solve` refuses a mesh that was changed since it was made. */
  checksum: string;
};

/** What longer elements cost. 0.02 is 2%. Show these with a result. */
export type Stretched = {
  /** Longest element as a multiple of its width. */
  factor: number;
  /** How much too stiff the part is in twist. */
  twist: number;
  /** How much too stiff its walls are where they bend across it. Matters where something presses on a wall. */
  walls: number;
  /** Longest element as a part of the width of the widest thin flat wall. Only matters for buckling. */
  panel: number;
};

export type FaceSizeMade = {
  face: FaceNumber;
  requestedSizeMm: number;
  /** Null if the size had no effect. */
  usedSizeMm: number | null;
  /** Why it had none. */
  unused: "not-finer" | "no-such-face" | "finer-rule" | null;
};

export type Mesher = {
  /** Blocks until the mesh is there. Throws an `EngineError`. */
  mesh(body: Body, options: MeshOptions): Mesh;
};
/** `wasm` is `mesher.wasm`: its bytes, or the module made of them. */
export declare function createMesher(wasm: BufferSource | WebAssembly.Module): Promise<Mesher>;

// ------------------------------------------------------------------- Study

/** Later kinds of study get a `type` of their own. */
export type Study = StaticStudy;

/** Linear static stress of one body of one material. */
export type StaticStudy = {
  type: "static";
  material: Material;
  /** At least one. */
  supports: readonly Support[];
  /** They act together. At least one, unless a support moves the body by a distance. */
  loads: readonly Load[];
};

/** Nothing is filled in: a value that is missing and needed is an error. */
export type Material = {
  youngsModulusMPa: number;
  /** From 0 to below 0.5. */
  poissonsRatio: number;
  /** For the safety factor. */
  yieldStrengthMPa: number;
  /** Needed by the load `weight`. */
  densityKgPerM3?: number;
};

/** Each acts on all of its `faces`. */
export type Support =
  /** Holds the faces in the directions given, or in all. */
  | { type: "fixed"; faces: readonly FaceNumber[]; directions?: readonly Axis[] }
  /** Moves the faces by a distance along an axis. They stay free in the other two. */
  | { type: "displacement"; faces: readonly FaceNumber[]; direction: Axis; distanceMm: number }
  /** Holds flat faces along their normal, which has to be an axis. Also a roller. */
  | { type: "symmetry"; faces: readonly FaceNumber[] }
  /** Springs over the whole face, against its normal and along it. */
  | { type: "elastic"; faces: readonly FaceNumber[]; normalStiffnessNPerMm3: number; tangentialStiffnessNPerMm3: number };

export type Load =
  /** One force in total, spread evenly over the area of all its faces. */
  | { type: "force"; faces: readonly FaceNumber[]; forceN: Vector }
  /** At right angles to the faces. Above 0 it pushes into the body, below 0 it pulls. */
  | { type: "pressure"; faces: readonly FaceNumber[]; pressureMPa: number }
  /** The weight of something that rests on the faces: mass times 9.80665 m/s², spread like a force. */
  | { type: "payload"; faces: readonly FaceNumber[]; massKg: number; direction: Vector }
  /** The body's own weight, along `direction`. */
  | { type: "weight"; direction: Vector };

// ------------------------------------------------------------------- Solve

export type SolveLimits = {
  /** Three unknowns per node. Default 300,000, never more than 1,000,000. */
  maxUnknowns?: number;
  /** Most memory for the solve, by the estimate. Default 2 GiB. */
  maxMemoryBytes?: number;
};

/** What would fit into the limits. */
export type SolveLimit = {
  maxUnknowns: number;
  maxMemoryBytes: number;
  /** Pass this as `maxNodes` of the mesh, and the mesh fits. 0 if not even one element would. */
  maxNodes: number;
  /** A multiple of the size of this mesh that should fit. An estimate. */
  sizeFactor: number;
};

export type SolveEstimate = {
  unknowns: number;
  /** Peak for the whole solve, without the mesh that was passed in. An estimate. */
  memoryBytes: number;
  fits: boolean;
  limit: SolveLimit;
};
/** Takes no time and needs no WebAssembly. `solve` makes the same check before it starts. */
export declare function estimateSolve(mesh: Mesh, limits?: SolveLimits): SolveEstimate;

export type SolveProgress = {
  phase: "assemble" | "solve" | "recover";
  /** Share of this phase that is done, from 0 to 1. */
  done: number;
};

export type SolveOptions = SolveLimits & {
  /** Called during the solve, in the same thread. */
  onProgress?: (progress: SolveProgress) => void;
  /** Asked wherever progress can be told. True ends the solve with the error `stopped`. */
  shouldStop?: () => boolean;
};

export type Solver = {
  /** Blocks until the result is there. Throws an `EngineError`. */
  solve(mesh: Mesh, study: StaticStudy, options?: SolveOptions): StaticResult;
};
/** `wasm` is `solver.wasm`: its bytes, or the module made of them. */
export declare function createSolver(wasm: BufferSource | WebAssembly.Module): Promise<Solver>;

// ------------------------------------------------------------------ Result

/** Later kinds of study get a result with their own `type`. */
export type Result = StaticResult;

/**
 * Plain data, like a mesh. It holds no time and no date: the same input gives
 * the same bytes in the same browser. No number is NaN or infinite.
 */
export type StaticResult = {
  type: "static";
  format: 1;
  engine: string;
  surface: ResultSurface;
  /** x, y, z for each node of `surface`. */
  displacementMm: Float64Array;
  /** xx, yy, zz, xy, yz, xz for each node of `surface`, the mean of the elements around it. */
  stressMPa: Float64Array;
  /** One for each node of `surface`. */
  vonMisesMPa: Float64Array;
  /** Yield strength by von Mises stress, one for each node of `surface`. From 0.01 to 10,000, and 10,000 where there is no stress. */
  safetyFactor: Float64Array;
  summary: StaticSummary;
  /** Those of the mesh too. */
  warnings: EngineWarning[];
};

/** The outside of the mesh, in flat triangles to draw: four for each triangle of the mesh. */
export type ResultSurface = {
  /** x, y, z of each node, without the displacement. */
  nodesMm: Float64Array;
  /** Three nodes of this surface for each triangle, counter-clockwise from outside. */
  triangles: Uint32Array;
  /** The face of each triangle. */
  triangleFaces: Uint32Array;
  /** The node of the mesh that each node of this surface is. */
  meshNodes: Uint32Array;
};

export type Peak = {
  value: number;
  atMm: [number, number, number];
  /** A face that the place lies on. Null inside the body, where `atMm` is the middle of an element or a node. */
  face: FaceNumber | null;
};

export type StaticSummary = {
  maxDisplacementMm: Peak;
  /**
   * The highest von Mises stress in any element, before the mean is taken at
   * the nodes. So it is a little above the highest of `vonMisesMPa`. At a sharp
   * inner corner and at the rim of a fixed face it grows with a finer mesh.
   */
  maxVonMisesMPa: Peak;
  /** Yield strength by `maxVonMisesMPa`. From 0.01 to 10,000, and 10,000 without stress. */
  minSafetyFactor: number;
  /** Sum of all loads. */
  appliedForceN: [number, number, number];
  /** Sum of all supports. It is the opposite of the loads. */
  reactionForceN: [number, number, number];
  unknowns: number;
  /** Estimated error of the stresses by Zienkiewicz and Zhu, as a share of the whole: 0.03 is 3%. */
  stressError: number;
  /** Of the mesh, repeated because they belong to the result. */
  minSicn: number;
  stretched: Stretched | null;
};

/** The buffers of a mesh or a result, for the second argument of `postMessage`. They are gone here after that. */
export declare function transferables(data: Mesh | Result): ArrayBuffer[];
