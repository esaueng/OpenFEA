// What the app derives from the bodies: hole axes, element sizes, and a view
// that stays quick. With both readers on parts of this repository.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import occtimportjs, { type OcctImporter, type OcctMesh } from "occt-import-js";
import { createCadReader, type CadReader } from "@openfea/cad";
import { displayMeshOf } from "@openfea/cad/agreement";
import { generateSplitBorePlateStep } from "../../../libs/openfea-mesh-intake/src/stepFixtures";
import { loadGmshWasm } from "../../../libs/openfea-mesh-intake/src/wasmMesher";
import { freeMotionOf, freeMotionText } from "./freeMotion";
import { fixed, pressure, studyOf, type Part } from "./freeMotion.testSupport";
import { partShape } from "./partShape";
import { buildStepFaceRegistry } from "./stepFaces";
import { stepReadersDiffer } from "./stepReaderCheck";

const file = (path: string) => new Uint8Array(readFileSync(new URL(path, import.meta.url)));
const fixture = (name: string) => file(`../../../libs/openfea-mesh-intake/fixtures/${name}.step`);

let remus: CadReader;
let openCascade: OcctImporter;
beforeAll(async () => {
  remus = await createCadReader(file("../../../libs/openfea-cad/src/generated/cad.wasm"));
  openCascade = await occtimportjs();
}, 60_000);

function read(step: Uint8Array): { reference: OcctMesh[]; found: OcctMesh[] } {
  const reference = openCascade.ReadStepFile(step, { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.0001, angularDeflection: 0.12 });
  return { reference: reference.meshes!, found: remus.readStep(step, { chordRatio: 0.0001, angle: 0.12 }).map(displayMeshOf) };
}

async function partOf(build: (occ: Awaited<ReturnType<typeof loadGmshWasm>>["model"]["occ"]) => void): Promise<Uint8Array> {
  const gmsh = await loadGmshWasm();
  gmsh.initialize();
  gmsh.option.setNumber("General.Verbosity", 0);
  build(gmsh.model.occ);
  gmsh.model.occ.synchronize();
  gmsh.write("/part.step");
  return gmsh.FS.readFile("/part.step") as Uint8Array;
}

function appPart(meshes: OcctMesh[]): Part {
  const registry = buildStepFaceRegistry(meshes);
  return { registry, meshSizeMm: 5, displayModel: { id: "display-uploaded", name: "part.step", bodyCount: meshes.length, faces: registry.displayFaces, nativeCad: { format: "step", filename: "part.step", contentBase64: "" } } };
}

/** Without what Remus knows of the surfaces. */
const onlyTriangles = (meshes: OcctMesh[]) => meshes.map((mesh) => ({ ...mesh, brep_faces: mesh.brep_faces!.map(({ first, last, color }) => ({ first, last, color })) }));

describe("what the app derives with either reader", () => {
  it.each(["filleted-block", "multi-hole-plate", "l-bracket-gusset"])("is the same for %s", (name) => {
    const { reference, found } = read(fixture(name));
    expect(stepReadersDiffer(reference, found)).toBeNull();
  });

  it("keeps the axis and the radius of half a hole", async () => {
    const { reference, found } = read(new TextEncoder().encode(await generateSplitBorePlateStep()));
    const [expected, faces] = [reference, found].map((meshes) => buildStepFaceRegistry(meshes).faces) as [ReturnType<typeof buildStepFaceRegistry>["faces"], ReturnType<typeof buildStepFaceRegistry>["faces"]];
    const holes = expected.flatMap((face, index) => (face.cylinder ?? face.partialCylinder ? [index] : []));
    expect(holes).toHaveLength(3);
    for (const index of holes) {
      const [left, right] = [expected[index]!, faces[index]!];
      expect(right.surfaceType).toBe(left.surfaceType);
      const [hole, exact] = [left.cylinder ?? left.partialCylinder!, right.cylinder ?? right.partialCylinder!];
      expect(exact.interior).toBe(true);
      expect(exact.radius).toBeCloseTo(hole.radius, 2);
      expect(exact.length).toBeCloseTo(hole.length, 1);
      expect(Math.abs(exact.axis.reduce((sum, value, axis) => sum + value * hole.axis[axis]!, 0))).toBeCloseTo(1, 6);
    }
  });

  it("sees a rounded side that lost its axis", () => {
    const { reference, found } = read(fixture("filleted-block"));
    expect(stepReadersDiffer(reference, onlyTriangles(found))).toMatch(/^Remus and OpenCASCADE differ: body 1, face \d+ has another shape$/);
  });

  it("does not take a part with far more triangles", () => {
    const { reference, found } = read(fixture("multi-hole-plate"));
    // The last triangle many times over, without area. The shape stays the same.
    const heavy = found.map((mesh) => {
      const indices = Array.from(mesh.index!.array);
      const corner = indices.at(-1)!;
      const extra = 60_000 - indices.length / 3;
      const faces = mesh.brep_faces!;
      return { ...mesh, index: { array: [...indices, ...new Array<number>(3 * extra).fill(corner)] }, brep_faces: [...faces.slice(0, -1), { ...faces.at(-1)!, last: 59_999 }] };
    });
    expect(stepReadersDiffer(reference, heavy)).toBe("Remus made 60,000 triangles and OpenCASCADE 2,188, which would slow down the view");
  });

  it("does not take a part that would get elements of another size", async () => {
    const { reference, found } = read(await partOf((occ) => { occ.addCone(0, 0, 0, 0, 0, 40, 20, 10); }));
    expect(stepReadersDiffer(reference, found)).toBeNull();
    // A cone has no single radius. A tight one only shows in the size of the elements.
    const tight = { kind: "cylinder" as const, origin: [0, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number], radius: 0.5 };
    const other = found.map((mesh) => ({ ...mesh, brep_faces: mesh.brep_faces!.map((face) => (face.surface ? face : { ...face, surface: tight })) }));
    expect(stepReadersDiffer(reference, other)).toBe("Remus and OpenCASCADE differ: the size of the elements");
  });

  it("does not take a part of which one body would get elements of another size", async () => {
    // As a payload the block is not meshed, and the cone under it sets the size.
    const { reference, found } = read(await partOf((occ) => { occ.addCone(0, 0, 0, 0, 0, 8, 30, 25); occ.addBox(-50, -50, 8, 100, 100, 40); }));
    expect(stepReadersDiffer(reference, found)).toBe("Remus and OpenCASCADE differ: the size of the elements of body 1");
  });

  it("warns about the same free motion under a pressure on a rounded side", () => {
    const { reference, found } = read(fixture("filleted-block"));
    // Remus puts corners inside these faces too.
    const parts = [reference, found].map(appPart) as [Part, Part];
    const rounded = parts[0].registry!.faces.filter((face) => face.partialCylinder);
    expect(rounded).toHaveLength(12);
    const flat = parts[0].registry!.faces.find((face) => face.surfaceType === "planar")!;
    for (const { faceId, partialCylinder } of rounded) {
      const held = ["x", "y", "z"].filter((_, axis) => Math.abs(partialCylinder!.axis[axis]!) < 0.5);
      const texts = parts.map((part) => {
        expect(partShape(part.displayModel, part.registry)!.face(faceId)!.round!.hasFlatEnds).toBe(true);
        const motion = freeMotionOf({ study: studyOf(part, { supports: [fixed(flat.faceId, ...held)], loads: [pressure(faceId)] }), displayModel: part.displayModel, registry: part.registry });
        return motion && freeMotionText(motion, "static_stress");
      });
      expect(texts[1]).toEqual(texts[0]);
      expect(texts[0]!.title).toContain("can slide along");
    }
  });
});
