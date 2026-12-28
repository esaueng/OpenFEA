import type { OpenFEAModelJson } from "@openfea/core";
import { buildOpenFeaCoreModelForStudy } from "@openfea/core-adapter";
import { needsNonlinearSolve, UnitLoads, type CpuSolverOptions } from "@openfea/solver-cpu";
import { structuralDofCount } from "@openfea/solver-cpu/limits";
import { mapStressRegions } from "../stressRegions";
import { nodesPerElement } from "../peakStressSite";
import { LIVE_REGIONS, type LiveOutcome, type LivePart, type LiveRequest } from "./liveProtocol";

/** Solves unit loads and keeps the factorization for the next ones of the same part. Only the live worker loads this. */
export function createLiveSolver(options: () => Promise<Pick<CpuSolverOptions, "kernel">>) {
  let held: { key: string; loads: UnitLoads } | null = null;

  const drop = () => {
    held?.loads.dispose();
    held = null;
  };

  async function solve({ stiffnessKey, study, loadedAs, displayModel, customMaterials, maxUnknowns }: Omit<LiveRequest, "id">): Promise<LiveOutcome> {
    if (held && held.key !== stiffnessKey) drop();
    const { model, coreLoadNameByStudyLoadId } = buildOpenFeaCoreModelForStudy(study, displayModel, customMaterials, undefined, loadedAs);
    if (needsNonlinearSolve(model)) return { ok: false, refusal: "nonlinear", message: "Its parts can separate or its material can yield." };
    const unknowns = structuralDofCount(model);
    if (unknowns > maxUnknowns) return { ok: false, refusal: "too_large", message: `The mesh has ${(unknowns / 3).toLocaleString("en-US")} nodes.` };
    const isNew = held === null;
    if (!held) {
      const created = UnitLoads.create(model, model.boundaryConditions.map(({ name }) => name), await options());
      if (!created.ok) return { ok: false, refusal: "failed", message: created.error.message };
      held = { key: stiffnessKey, loads: created.loads };
    }
    const { loads } = held;
    const solved = [...study.loads.map(({ id }) => loads.solve([coreLoadNameByStudyLoadId.get(id)!], model)), ...(isNew ? [loads.base()] : [])];
    const fields = [];
    for (const result of solved) {
      if (result && !result.ok) {
        drop();
        return { ok: false, refusal: "failed", message: result.error.message };
      }
      if (result) fields.push(result.field);
    }
    const base = fields[study.loads.length];
    return { ok: true, fields: fields.slice(0, study.loads.length), ...(isNew ? { part: partOf(model, loads, unknowns), ...(base ? { base } : {}) } : {}) };
  }

  return { solve, drop };
}

function partOf(model: OpenFEAModelJson, { surfaceMesh: { nodes, nodeMap } }: UnitLoads, unknowns: number): LivePart {
  const { edges, edgeOfElement, distances } = mapStressRegions(model);
  const toMpa = model.coordinateSystem?.solverUnits === "mm-N-s-MPa" ? 1 : 1e-6;
  const strengthOf = new Map(model.materials.map(({ name, yieldStrength }) => [name, (yieldStrength ?? 0) * toMpa]));
  const blocks = model.elementBlocks.map(({ connectivity, type, material }) => ({ count: connectivity.length / nodesPerElement(type), corners: type === "Tet10" ? 4 : 1, strength: strengthOf.get(material) ?? 0 }));
  const elementOfCorner = new Uint32Array(blocks.reduce((sum, { count, corners }) => sum + count * corners, 0));
  const strengths = new Float64Array(edgeOfElement.length);
  let [element, corner] = [0, 0];
  for (const { count, corners, strength } of blocks) {
    strengths.fill(strength, element, element + count);
    for (const end = element + count; element < end; element += 1) {
      elementOfCorner.fill(element, corner, corner + corners);
      corner += corners;
    }
  }
  return {
    surfaceMesh: { nodes, nodeMap },
    unknowns,
    elementOfCorner,
    strengths,
    regions: Uint8Array.from(edgeOfElement, (edge) => LIVE_REGIONS.indexOf(edges[edge]?.region ?? "rest")),
    distances: Object.fromEntries(Object.entries(distances).map(([region, { usualMm, fromMm, judgedSteps }]) => [region, { usualMm, fromMm, judgedSteps }]))
  };
}

/** The arrays of an answer, which move to the page instead of being copied. */
export function transferablesOf(outcome: LiveOutcome): Transferable[] {
  if (!outcome.ok) return [];
  const { fields, base, part } = outcome;
  return [...fields, ...(base ? [base] : [])]
    .flatMap(({ displacement, cornerStress, surfaceStress }): ArrayLike<number>[] => [displacement, cornerStress, surfaceStress])
    .concat(part ? [part.elementOfCorner, part.strengths, part.regions] : [])
    .map((values) => (values as Float64Array<ArrayBuffer>).buffer);
}

