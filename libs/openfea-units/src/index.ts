import { NEWTONS_PER_LBF } from "./unitKinds";
export * from "./unitKinds";
export { parseQuantity, type ParsedQuantity } from "./parseQuantity";

export type UnitSystem = "SI" | "US";

export interface ModelDimensions {
  x: number;
  y: number;
  z: number;
  units: "mm";
}

export type Triangle = [[number, number, number], [number, number, number], [number, number, number]];

export function formatEngineeringValue(value: number, units: string): string {
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 3 })} ${units}`.trim();
}

/**
 * Solver mass unit: kg for m-N-s-Pa, and the tonne (N·s²/mm = 1000 kg) for
 * mm-N-s-MPa, where density is stored in t/mm³.
 */
export type SolverMassUnits = "kg" | "t";

const KILOGRAMS_PER_SOLVER_MASS_UNIT: Record<SolverMassUnits, number> = { kg: 1, t: 1_000 };

export function solverMassToKilograms(value: number, units: SolverMassUnits): number {
  return value * KILOGRAMS_PER_SOLVER_MASS_UNIT[units];
}

/** Standard gravity in m/s^2 (CGPM 1901, exact). */
export const STANDARD_GRAVITY = 9.80665;

/** Consistent solver unit systems accepted by Core models (`coordinateSystem.solverUnits`). */
export type SolverUnitSystem = "m-N-s-Pa" | "mm-N-s-MPa";

/** Pascals per international pound-force per square inch (exact by definition). */
export const PASCALS_PER_PSI = 6894.757293168;

const PASCALS_PER_PRESSURE_UNIT: ReadonlyMap<string, number> = new Map([
  ["pa", 1],
  ["kpa", 1_000],
  ["mpa", 1_000_000],
  ["psi", PASCALS_PER_PSI]
]);

/** Pascals per solver stress unit: Pa for m-N-s-Pa, MPa (N/mm^2) for mm-N-s-MPa. */
const PASCALS_PER_SOLVER_STRESS_UNIT: Record<SolverUnitSystem, number> = {
  "m-N-s-Pa": 1,
  "mm-N-s-MPa": 1_000_000
};

/**
 * Factor from a study pressure/stress unit label (Pa, kPa, MPa, psi; matched
 * case-insensitively) to Pa. Missing, non-string, and unrecognised labels are
 * read as Pa, matching how stored projects have always been interpreted.
 */
function pascalsPerPressureUnit(units: unknown): number {
  if (typeof units !== "string") return 1;
  return PASCALS_PER_PRESSURE_UNIT.get(units.toLowerCase()) ?? 1;
}

/** Converts a pressure/stress/traction magnitude in a study unit label to Pa. */
export function pressureToPascals(value: number, units: unknown): number {
  return value * pascalsPerPressureUnit(units);
}

/**
 * Converts a pressure/stress/traction magnitude in a study unit label to the
 * stress unit of the given solver system (Pa for m-N-s-Pa, MPa for
 * mm-N-s-MPa). Unit labels are interpreted as in {@link pressureToPascals}.
 */
export function pressureToSolverStress(value: number, units: unknown, solverUnits: SolverUnitSystem): number {
  return value * (pascalsPerPressureUnit(units) / PASCALS_PER_SOLVER_STRESS_UNIT[solverUnits]);
}

/**
 * Foundation modulus (elastic-support stiffness per unit area per unit
 * displacement, plan 036 R1.5). Studies store it in N/m^3; Core models use
 * N/m^3 for m-N-s-Pa and N/mm^3 for mm-N-s-MPa.
 */
export type FoundationModulusUnit = "N/m^3" | "N/mm^3" | "lbf/in^3";

/** Newtons per international pound-force (exact by definition). */
export const NEWTONS_PER_POUND_FORCE = NEWTONS_PER_LBF;

const NEWTONS_PER_CUBIC_METRE_PER_FOUNDATION_UNIT: Record<FoundationModulusUnit, number> = {
  "N/m^3": 1,
  "N/mm^3": 1e9,
  "lbf/in^3": NEWTONS_PER_POUND_FORCE / 0.0254 ** 3
};

/** N/m^3 per solver foundation-modulus unit: N/m^3 for m-N-s-Pa, N/mm^3 for mm-N-s-MPa. */
const NEWTONS_PER_CUBIC_METRE_PER_SOLVER_FOUNDATION_UNIT: Record<SolverUnitSystem, number> = {
  "m-N-s-Pa": 1,
  "mm-N-s-MPa": 1e9
};

export function foundationModulusToNewtonsPerCubicMetre(value: number, units: FoundationModulusUnit): number {
  return value * NEWTONS_PER_CUBIC_METRE_PER_FOUNDATION_UNIT[units];
}

export function foundationModulusFromNewtonsPerCubicMetre(valueNPerM3: number, units: FoundationModulusUnit): number {
  return valueNPerM3 / NEWTONS_PER_CUBIC_METRE_PER_FOUNDATION_UNIT[units];
}

/** Converts a study foundation modulus in N/m^3 to the solver unit of a Core model. */
export function foundationModulusToSolverUnits(valueNPerM3: number, solverUnits: SolverUnitSystem): number {
  return valueNPerM3 / NEWTONS_PER_CUBIC_METRE_PER_SOLVER_FOUNDATION_UNIT[solverUnits];
}

export function stlDimensionsFromBase64(contentBase64?: string): ModelDimensions | undefined {
  if (!contentBase64) return undefined;
  return stlDimensionsFromBytes(base64ToBytes(contentBase64));
}

export function stlDimensionsFromBytes(bytes: Uint8Array): ModelDimensions | undefined {
  const bounds = isExactBinaryStl(bytes) ? binaryStlBounds(bytes) : asciiStlBounds(bytes);
  if (!bounds) return undefined;
  const size = bounds.max.map((max, index) => max - bounds.min[index]!) as [number, number, number];
  if (!size.every((value) => Number.isFinite(value) && value > 0)) return undefined;
  return {
    x: roundDimension(size[0]),
    y: roundDimension(size[2]),
    z: roundDimension(size[1]),
    units: "mm"
  };
}

export function stlVolumeM3FromBase64(contentBase64?: string): number | undefined {
  if (!contentBase64) return undefined;
  return stlVolumeM3FromBytes(base64ToBytes(contentBase64));
}

export function stlVolumeM3FromBytes(bytes: Uint8Array): number | undefined {
  if (isExactBinaryStl(bytes)) return binaryStlVolumeM3(bytes);
  const vertices = asciiStlVertices(bytes);
  return meshVolumeM3FromTriangleSource(Math.floor(vertices.length / 3), (index) => {
    const offset = index * 3;
    const a = vertices[offset];
    const b = vertices[offset + 1];
    const c = vertices[offset + 2];
    return a && b && c ? [a, b, c] : undefined;
  });
}

export function meshVolumeM3FromTriangles(triangles: Triangle[]): number | undefined {
  return meshVolumeM3FromTriangleSource(triangles.length, (index) => triangles[index]);
}

export function meshVolumeM3FromTriangleSource(triangleCount: number, triangleAt: (index: number) => Triangle | undefined): number | undefined {
  if (!Number.isSafeInteger(triangleCount) || triangleCount <= 0) return undefined;
  let volumeMm3 = 0;
  for (let index = 0; index < triangleCount; index += 1) {
    const triangle = triangleAt(index);
    if (!triangle) return undefined;
    const [a, b, c] = triangle;
    volumeMm3 += dot(a, cross(b, c)) / 6;
  }
  const volume = Math.abs(volumeMm3) / 1_000_000_000;
  return Number.isFinite(volume) && volume > 0 ? volume : undefined;
}

function binaryStlVolumeM3(bytes: Uint8Array): number | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triangleCount = view.getUint32(80, true);
  return meshVolumeM3FromTriangleSource(triangleCount, (triangleIndex) => {
    const triangleOffset = 84 + triangleIndex * 50 + 12;
    const triangle: Triangle = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let vertexIndex = 0; vertexIndex < 3; vertexIndex += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = view.getFloat32(triangleOffset + vertexIndex * 12 + axis * 4, true);
        if (!Number.isFinite(value)) return undefined;
        triangle[vertexIndex]![axis] = value;
      }
    }
    return triangle;
  });
}

function binaryStlBounds(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triangleCount = view.getUint32(80, true);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex += 1) {
    const triangleOffset = 84 + triangleIndex * 50 + 12;
    for (let vertexIndex = 0; vertexIndex < 3; vertexIndex += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = view.getFloat32(triangleOffset + vertexIndex * 12 + axis * 4, true);
        if (!Number.isFinite(value)) return undefined;
        min[axis] = Math.min(min[axis]!, value);
        max[axis] = Math.max(max[axis]!, value);
      }
    }
  }
  return { min, max };
}

function asciiStlBounds(bytes: Uint8Array) {
  const vertices = asciiStlVertices(bytes);
  if (!vertices.length) return undefined;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const vertex of vertices) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = vertex[axis]!;
      min[axis] = Math.min(min[axis]!, value);
      max[axis] = Math.max(max[axis]!, value);
    }
  }
  return { min, max };
}

function asciiStlVertices(bytes: Uint8Array): Array<[number, number, number]> {
  const text = new TextDecoder().decode(bytes);
  const vertices: Array<[number, number, number]> = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("vertex ")) continue;
    const parts = splitAsciiWhitespace(trimmed);
    if (parts.length !== 4) return [];
    const vertex = [Number(parts[1]), Number(parts[2]), Number(parts[3])] as [number, number, number];
    if (!vertex.every((value) => Number.isFinite(value))) return [];
    vertices.push(vertex);
  }
  return vertices;
}

function splitAsciiWhitespace(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  for (const char of value) {
    if (char === " " || char === "\t" || char === "\r" || char === "\n" || char === "\f") {
      if (current) {
        parts.push(current);
        current = "";
      }
    } else {
      current += char;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function dot(a: [number, number, number], b: [number, number, number]) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}

function isExactBinaryStl(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 84) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triangles = view.getUint32(80, true);
  return 84 + triangles * 50 === bytes.byteLength;
}

function base64ToBytes(value: string): Uint8Array {
  const bufferCtor = (globalThis as { Buffer?: { from: (value: string, encoding: "base64") => Uint8Array } }).Buffer;
  if (bufferCtor) return new Uint8Array(bufferCtor.from(value, "base64"));
  const binary = globalThis.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function roundDimension(value: number) {
  return Math.round(value * 10) / 10;
}
