// What the check says of parts that are closed solids and of parts that are not.
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import occtimportjs, { type OcctImporter } from "occt-import-js";
import { displayMeshOf, stepReaderDifference } from "./agreement";
import { CadRefusal, createCadReader, type CadBody, type CadReader } from "./index";

const FIXTURES = new URL("../../openfea-mesh-intake/fixtures/", import.meta.url);

let reader: CadReader;
let openCascade: OcctImporter;
beforeAll(async () => {
  reader = await createCadReader(readFileSync(new URL("./generated/cad.wasm", import.meta.url)));
  openCascade = await occtimportjs();
}, 60_000);

const fixture = (name: string) => readFileSync(new URL(name, FIXTURES), "utf8");
/** A block of 7 faces with a bore, each entity on one line. */
const block = fixture("box-with-bore.step").replace(/\n\s+/g, "");
const SHELL = /(CLOSED_SHELL\('',\()([^)]*)(\)\))/;

function changed(step: string, from: string | RegExp, to: string | ((...match: string[]) => string)): string {
  const result = typeof to === "string" ? step.replace(from, to) : step.replace(from, to);
  expect(result).not.toBe(step);
  return result;
}

const check = (step: string, triangles = false) => reader.checkStep!(new TextEncoder().encode(step), { triangles });
const counts = (step: string) => {
  const { solids, faces, looseFaces, openEdges, unreadFaces, hasSolidWithoutVolume } = check(step);
  return { solids, faces, looseFaces, openEdges, unreadFaces, hasSolidWithoutVolume };
};

function refusalOf(step: string): string {
  try {
    check(step);
  } catch (error) {
    if (error instanceof CadRefusal) return error.code;
    throw error;
  }
  return "none";
}

describe("the check of a STEP file with Remus", () => {
  it.each(readdirSync(FIXTURES).filter((name) => name.endsWith(".step")))("calls %s closed, with the faces of OpenCASCADE in its order", (name) => {
    const step = fixture(name);
    const shown = openCascade.ReadStepFile(new TextEncoder().encode(step), { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.0005, angularDeflection: 0.2 }).meshes!;
    const answer = check(step, true);
    expect(answer).toMatchObject({ solids: shown.length, faces: shown.flatMap(({ brep_faces }) => brep_faces!).length, looseFaces: 0, openEdges: 0, hasSolidWithoutVolume: false });
    const meshes = answer.bodies.map((body) => displayMeshOf({ ...body, name: "", normals: new Float32Array(), surfaces: [] } as CadBody));
    // The triangles are coarser than those the comparison is made for, so only what does not depend on them.
    expect(meshes.map(({ brep_faces }) => brep_faces!.length)).toEqual(shown.map(({ brep_faces }) => brep_faces!.length));
    if (name === "box-with-bore.step") expect(stepReaderDifference(shown, meshes)).toBeNull();
  });

  it("finds a missing face", () => {
    expect(counts(changed(block, SHELL, (_, head, faces, tail) => `${head!}${faces!.split(",").slice(1).join(",")}${tail!}`)))
      .toEqual({ solids: 0, faces: 6, looseFaces: 6, openEdges: 4, unreadFaces: 0, hasSolidWithoutVolume: false });
  });

  it("finds a face beside the solid", () => {
    const [, representation, solid] = /=\s*ADVANCED_BREP_SHAPE_REPRESENTATION\('',\((#\d+),(#\d+)\)/.exec(block)!;
    const face = SHELL.exec(block)![2]!.split(",")[0]!;
    const plane = new RegExp(`${face}\\s*=\\s*(ADVANCED_FACE[^;]*);`).exec(block)![1]!;
    const loose = changed(changed(block, `(${representation},${solid})`, `(${representation},${solid},#9002)`), /ENDSEC;\s*END-ISO/, (end) =>
      `#9000=${plane};\n#9001=OPEN_SHELL('',(#9000));\n#9002=SHELL_BASED_SURFACE_MODEL('',(#9001));\n${end}`);
    expect(counts(loose)).toMatchObject({ solids: 1, faces: 8, looseFaces: 1 });
    const { bodies } = check(loose, true);
    expect(bodies.map(({ faceOffsets }) => faceOffsets.length - 1)).toEqual([7, 1]);
  });

  it("counts a face that is not complete in the file, and calls the rest no solid", () => {
    const withoutSurface = changed(block, /(#\d+\s*=\s*ADVANCED_FACE\([^;]*),#\d+,(\.[TF]\.\);)/, (_, head, tail) => `${head!},#99999,${tail!}`);
    expect(counts(withoutSurface)).toMatchObject({ solids: 0, faces: 6, looseFaces: 6, unreadFaces: 1 });
    // The edges of the four faces around it name the plane too.
    expect(counts(changed(block, /#\d+\s*=\s*PLANE\([^;]*;/, ""))).toMatchObject({ solids: 0, faces: 2, looseFaces: 2, unreadFaces: 5 });
  });

  it("gives the triangles of each face only when asked, and every one of them once", () => {
    expect(check(block).bodies).toEqual([]);
    const [body] = check(block, true).bodies;
    const { positions, indices, faceOffsets } = body!;
    expect(faceOffsets).toHaveLength(8);
    expect(faceOffsets[0]).toBe(0);
    expect(faceOffsets.at(-1)).toBe(indices.length);
    faceOffsets.forEach((offset, face) => { if (face) expect(offset).toBeGreaterThan(faceOffsets[face - 1]!); });
    expect(Math.max(...indices)).toBeLessThan(positions.length / 3);
  });

  it.each([
    ["that is cut off", () => block.slice(0, block.length / 2), "damaged"],
    ["that is no STEP file", () => "not a STEP file", "damaged"],
    ["without the unit of its lengths", () => changed(block, /#\d+\s*=\s*\(\s*LENGTH_UNIT[^;]*;/, ""), "damaged"],
    ["with a body built from primitives", () => changed(block, /MANIFOLD_SOLID_BREP\('',#\d+\)/, "CSG_SOLID('',#16)"), "unsupported"]
  ])("does not say what is in a file %s", (_, make, code) => {
    expect(refusalOf(make())).toBe(code);
    // And reads the next one.
    expect(refusalOf(block)).toBe("none");
  });
});
