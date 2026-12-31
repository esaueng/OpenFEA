// Whether the app would show and analyse the same part with Remus as with
// OpenCASCADE. Loaded only while the trial is on.
import type { OcctMesh } from "occt-import-js";
import { stepReaderDifference } from "@openfea/cad/agreement";
import { meshSizingForPart } from "@openfea/mesh-intake/meshSizing";
import { stepCurvedFaces, stepPartMeasure } from "./meshLocalSizing";
import { buildStepFaceRegistry, type StepFaceRecord, type StepFaceRegistry } from "./stepFaces";

/** The view slows down with the triangles. A few times more is fine, and so is any number up to the second one. */
const TRIANGLES_TIMES = 4;
const TRIANGLES_ALWAYS_FINE = 50_000;
const RADIUS_TOLERANCE = 0.01;
/** Radians. */
const AXIS_TOLERANCE = 0.01;
/** The element size comes from the triangles too. With OpenCASCADE alone it moves by up to a tenth between the two display meshes. */
const MESH_SIZE_TOLERANCE = 0.05;

/** Why Remus is not used for this part, or null when nothing the app derives from the bodies changes. */
export function stepReadersDiffer(reference: OcctMesh[], candidate: OcctMesh[]): string | null {
  const moved = stepReaderDifference(reference, candidate);
  if (moved) return `Remus and OpenCASCADE differ: ${moved}`;
  const [expected, found] = [trianglesOf(reference), trianglesOf(candidate)];
  if (found > TRIANGLES_ALWAYS_FINE && found > TRIANGLES_TIMES * expected) {
    return `Remus made ${found.toLocaleString("en-US")} triangles and OpenCASCADE ${expected.toLocaleString("en-US")}, which would slow down the view`;
  }
  const derived = derivedDifference(buildStepFaceRegistry(reference), buildStepFaceRegistry(candidate));
  return derived && `Remus and OpenCASCADE differ: ${derived}`;
}

function trianglesOf(meshes: OcctMesh[]): number {
  return meshes.reduce((total, mesh) => total + (mesh.index?.array.length ?? 0) / 3, 0);
}

function derivedDifference(reference: StepFaceRegistry, candidate: StepFaceRegistry): string | null {
  // Loads and supports on holes, and the warning about free motion, go by these.
  // The warning also goes by the rim of a round face, which both readers put
  // on the same curves (`partShape.ts` leaves out the corners inside the face).
  const face = reference.faces.findIndex((record, index) => !sameShape(record, candidate.faces[index]!));
  if (face >= 0) {
    const { meshIndex } = reference.faces[face]!;
    return `body ${meshIndex + 1}, face ${face - reference.faces.findIndex((record) => record.meshIndex === meshIndex) + 1} has another shape`;
  }
  if (!sameSizes(reference, candidate)) return "the size of the elements";
  // With a payload only one body is meshed, whichever the study names.
  const bodies = reference.meshes.length;
  const other = bodies > 1 ? reference.meshes.findIndex((_, body) => !sameSizes(reference, candidate, [body])) : -1;
  return other < 0 ? null : `the size of the elements of body ${other + 1}`;
}

/** Whether each preset gives these bodies elements of the same size, in any kind of study. */
function sameSizes(reference: StepFaceRegistry, candidate: StepFaceRegistry, bodies?: readonly number[]): boolean {
  const inputs = [reference, candidate].map((registry) => ({ part: stepPartMeasure(registry, bodies), curvedFaces: stepCurvedFaces(registry, bodies) })) as [SizeInput, SizeInput];
  // The search for a size is slow with many round faces.
  if (sameInput(...inputs)) return true;
  const sizes = inputs.map((input) => (["multigrid", "factorization"] as const).flatMap((solver) =>
    (["coarse", "medium", "fine", "ultra"] as const).map((preset) => meshSizingForPart({ ...input, solver, preset }).size)));
  return sizes[0]!.every((size, index) => Math.abs(sizes[1]![index]! - size) <= MESH_SIZE_TOLERANCE * size);
}

type SizeInput = { part: ReturnType<typeof stepPartMeasure>; curvedFaces: ReturnType<typeof stepCurvedFaces> };

/** Whether what the element size is made from is so close that the size can not differ by as much as is allowed. */
function sameInput(left: SizeInput, right: SizeInput): boolean {
  const close = (a = 0, b = 0) => Math.abs(a - b) <= 0.005 * Math.max(a, b);
  return close(left.part.volume, right.part.volume) && close(left.part.surfaceArea, right.part.surfaceArea)
    && close(left.part.diagonal, right.part.diagonal) && close(left.part.thinnestSection, right.part.thinnestSection)
    && left.curvedFaces.length === right.curvedFaces.length
    && left.curvedFaces.every((face, index) => face.faceId === right.curvedFaces[index]!.faceId && close(face.radius, right.curvedFaces[index]!.radius));
}

/** Remus knows the exact surface, so it may tell more about a face than the triangles of OpenCASCADE do. It may not tell less. */
function sameShape(reference: StepFaceRecord, candidate: StepFaceRecord): boolean {
  const [expected, found] = [reference.cylinder ?? reference.partialCylinder, candidate.cylinder ?? candidate.partialCylinder];
  if (!expected) return reference.surfaceType === "curved" || reference.surfaceType === candidate.surfaceType;
  return found !== undefined
    && reference.surfaceType === candidate.surfaceType
    && expected.interior === found.interior
    && Math.abs(expected.radius - found.radius) <= RADIUS_TOLERANCE * expected.radius
    // The two ends of an axis are not told apart.
    && Math.abs(expected.axis.reduce((sum, value, axis) => sum + value * found.axis[axis]!, 0)) >= Math.cos(AXIS_TOLERANCE);
}
