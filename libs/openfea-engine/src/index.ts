// What the package exports. `api.ts` is its declaration, and the last line makes sure that it is true.
import type * as Api from "./api";
import { EngineError } from "./errors";
import { estimateSolve } from "./estimate";
import { engineInfo } from "./info";
import { createMesher } from "./mesher";
import { createSolver } from "./solver";

export { createMesher, createSolver, engineInfo, EngineError, estimateSolve, transferables };

const transferables: typeof Api.transferables = (data) => {
  const arrays = "surface" in data
    ? [data.surface.nodesMm, data.surface.triangles, data.surface.triangleFaces, data.surface.meshNodes, data.displacementMm, data.stressMPa, data.vonMisesMPa, data.safetyFactor]
    : [data.nodesMm, data.elements, data.triangles, data.triangleFaces];
  return arrays.map(({ buffer }) => buffer as ArrayBuffer);
};

({ createMesher, createSolver, engineInfo, EngineError, estimateSolve, transferables }) satisfies typeof Api;
