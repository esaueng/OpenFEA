import type { NormalizedOpenFEAModel } from "@openfea/core";
import { InvalidElementError, type Kernel, type SolidElementBlock, type SolidMesh, type SolidOperators } from "@openfea/kernel";
import { computeTet10ElementStiffness } from "./element-tet10";
import { computeTet4Geometry } from "./geometry";
import { sharedKernel } from "./linear-system";
import { computeLinearElasticDMatrix } from "./material";
import { interruptionError } from "./memory";
import type { CsrMatrix } from "./sparse";
import type { CpuSolverError } from "./types";

type SolidMeshResult = { ok: true; mesh: SolidMesh } | { ok: false; error: CpuSolverError };

/** The model's elements in the kernel's input form. */
export function solidMeshForKernel(model: NormalizedOpenFEAModel): SolidMeshResult {
  const blocks: SolidElementBlock[] = [];
  for (const block of model.elementBlocks) {
    if (block.type !== "Tet4" && block.type !== "Tet10") {
      return { ok: false, error: { code: "unsupported-element-type", message: "CPU solver supports Tet4 and Tet10 element blocks." } };
    }
    const material = model.materials[block.materialIndex];
    if (!material || material.type !== "isotropicLinearElastic") {
      return { ok: false, error: { code: "unsupported-model", message: "CPU reference solver supports isotropicLinearElastic materials." } };
    }
    blocks.push({
      nodesPerElement: block.type === "Tet10" ? 10 : 4,
      connectivity: block.connectivity,
      elasticity: computeLinearElasticDMatrix(material),
      thermalExpansion: material.thermalExpansion,
      hardening: material.hardening
    });
  }
  return { ok: true, mesh: { coordinates: model.nodes.coordinates, blocks } };
}

/**
 * Element stiffness of the whole model, without connections or elastic
 * supports. Its pattern depends only on the mesh: entries that cancel to zero
 * stay.
 */
export function assembleElementStiffness(model: NormalizedOpenFEAModel, kernel: Kernel = sharedKernel()):
  | { ok: true; stiffness: CsrMatrix }
  | { ok: false; error: CpuSolverError } {
  const solidMesh = solidMeshForKernel(model);
  if (!solidMesh.ok) return solidMesh;
  let solid: SolidOperators | undefined;
  try {
    solid = kernel.createSolid(solidMesh.mesh);
    const { rowCount, rowPtr, colInd, values } = solid.stiffness();
    return { ok: true, stiffness: { rowCount, colCount: rowCount, rowPtr, colInd, values } };
  } catch (error) {
    return { ok: false, error: assemblyError(error, solidMesh.mesh) };
  } finally {
    solid?.dispose();
  }
}

/** The failure behind an error of a kernel assembly. Throws what is neither a bad element nor the kernel's own failure. */
export function assemblyError(error: unknown, mesh: SolidMesh): CpuSolverError {
  if (error instanceof InvalidElementError) return explainInvalidElement(mesh, error.elementIndex);
  const interrupted = interruptionError(error);
  if (!interrupted) throw error;
  return interrupted;
}

/** Runs the reference element routine on a rejected element for its reason. */
function explainInvalidElement(mesh: SolidMesh, elementIndex: number): CpuSolverError {
  let remaining = elementIndex;
  for (const block of mesh.blocks) {
    const count = block.connectivity.length / block.nodesPerElement;
    if (remaining >= count) {
      remaining -= count;
      continue;
    }
    const start = remaining * block.nodesPerElement;
    const coordinates = new Float64Array(block.nodesPerElement * 3);
    block.connectivity.subarray(start, start + block.nodesPerElement).forEach((node, local) => {
      coordinates.set(mesh.coordinates.subarray(node * 3, node * 3 + 3), local * 3);
    });
    const checked = block.nodesPerElement === 10
      ? computeTet10ElementStiffness(coordinates, Float64Array.from(block.elasticity))
      : computeTet4Geometry(coordinates);
    if (!checked.ok) return { ...checked.error, message: `${checked.error.message} (element ${elementIndex})` };
    break;
  }
  return { code: "degenerate-element", message: `Element ${elementIndex} is inverted or has no volume.` };
}

/** Sum of two CSR matrices of the same size with ascending columns. */
export function addCsrMatrices(left: CsrMatrix, right: CsrMatrix): CsrMatrix {
  const rowPtr = new Int32Array(left.rowCount + 1);
  const capacity = left.values.length + right.values.length;
  const colInd = new Int32Array(capacity);
  const values = new Float64Array(capacity);
  let used = 0;
  for (let row = 0; row < left.rowCount; row += 1) {
    let a = left.rowPtr[row];
    let b = right.rowPtr[row];
    const aEnd = left.rowPtr[row + 1];
    const bEnd = right.rowPtr[row + 1];
    while (a < aEnd || b < bEnd) {
      const aColumn = a < aEnd ? left.colInd[a] : left.colCount;
      const bColumn = b < bEnd ? right.colInd[b] : left.colCount;
      colInd[used] = Math.min(aColumn, bColumn);
      if (aColumn <= bColumn) values[used] += left.values[a++];
      if (bColumn <= aColumn) values[used] += right.values[b++];
      used += 1;
    }
    rowPtr[row + 1] = used;
  }
  return { rowCount: left.rowCount, colCount: left.colCount, rowPtr, colInd: colInd.slice(0, used), values: values.slice(0, used) };
}
