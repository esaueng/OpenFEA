// Remus against OpenCASCADE on every STEP part of this repository: the same
// bodies, the same faces, in the same order. Projects keep faces by number.
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import occtimportjs, { type OcctImporter } from "occt-import-js";
import { displayMeshOf, stepReaderDifference } from "./agreement";
import * as generated from "../../openfea-mesh-intake/src/stepFixtures";
import { loadGmshWasm, type GmshApi } from "../../openfea-mesh-intake/src/wasmMesher";
import { CadRefusal, createCadReader, type CadReader } from "./index";

const FINENESS = { chordRatio: 0.0001, angle: 0.12 };
const FIXTURES = new URL("../../openfea-mesh-intake/fixtures/", import.meta.url);

let remus: CadReader;
let openCascade: OcctImporter;

beforeAll(async () => {
  remus = await createCadReader(readFileSync(new URL("./generated/cad.wasm", import.meta.url)));
  openCascade = await occtimportjs();
}, 60_000);

const parts: Array<[string, () => Promise<string>]> = [
  ...readdirSync(FIXTURES).filter((name) => name.endsWith(".step")).map((name): [string, () => Promise<string>] => [name, async () => readFileSync(new URL(name, FIXTURES), "utf8")]),
  ...Object.entries(generated).filter(([name]) => name.startsWith("generate")).map(([name, make]): [string, () => Promise<string>] => [
    name.slice(8, -4),
    () => name === "generateBoltedBracketStep" ? generated.generateBoltedBracketStep(120) : name === "generateLappedPlatesStep" ? generated.generateLappedPlatesStep(5) : (make as () => Promise<string>)()
  ])
];

function read(step: string) {
  const bytes = new TextEncoder().encode(step);
  const reference = openCascade.ReadStepFile(bytes, { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: FINENESS.chordRatio, angularDeflection: FINENESS.angle });
  expect(reference.success).toBe(true);
  return { expected: reference.meshes!, found: remus.readStep(bytes, FINENESS).map(displayMeshOf) };
}

function refusalOf(step: string, limits = {}): string {
  try {
    remus.readStep(new TextEncoder().encode(step), { ...FINENESS, ...limits });
  } catch (error) {
    if (error instanceof CadRefusal) return error.code;
    throw error;
  }
  return "none";
}

async function partOf(build: (occ: GmshApi["model"]["occ"]) => void): Promise<string> {
  const gmsh = await loadGmshWasm();
  gmsh.initialize();
  gmsh.option.setNumber("General.Verbosity", 0);
  build(gmsh.model.occ);
  gmsh.model.occ.synchronize();
  gmsh.write("/part.step");
  return gmsh.FS.readFile("/part.step", { encoding: "utf8" }) as string;
}

const onOneLine = (step: string) => step.replace(/\n\s*/g, "");
const CLOSED_SHELL = /CLOSED_SHELL\('[^']*',\(([^)]*)\)\)/g;

describe("STEP import with Remus", () => {
  it.each(parts)("finds the bodies and faces of %s in the order of OpenCASCADE", async (_, content) => {
    const { expected, found } = read(await content());
    expect(stepReaderDifference(expected, found)).toBeNull();
    expect(found.map(({ name }) => name)).toEqual(expected.map(({ name }) => name));
  });

  it.each([
    ["a ball, which is one face", (occ: GmshApi["model"]["occ"]) => { occ.addSphere(3, 4, 5, 10); }, [1]],
    ["a cone with a tip", (occ: GmshApi["model"]["occ"]) => { occ.addCone(0, 0, 0, 0, 0, 20, 8, 0); }, [2]],
    ["a ring", (occ: GmshApi["model"]["occ"]) => { occ.addTorus(0, 0, 0, 20, 5); }, [1]],
    ["a box around two hollows", (occ: GmshApi["model"]["occ"]) => { occ.cut([3, occ.addBox(0, 0, 0, 40, 30, 20)], [3, occ.addBox(5, 10, 5, 10, 10, 10), 3, occ.addSphere(28, 15, 10, 6)]); }, [13]]
  ])("reads %s", async (_, build, faces) => {
    const { expected, found } = read(await partOf(build));
    expect(stepReaderDifference(expected, found)).toBeNull();
    expect(found.map(({ brep_faces }) => brep_faces!.length)).toEqual(faces);
  });

  it.each([
    ["in the order of the file", (faces: string[]) => faces],
    ["in reverse", (faces: string[]) => [...faces].reverse()],
    ["mixed", (faces: string[]) => faces.map((_, at) => faces[(at * 5 + 3) % faces.length]!)]
  ])("gives one body for each piece of a solid that does not hang together, %s", async (_, arrange) => {
    const step = onOneLine(await generated.generateDisjointBarsStep());
    const [first, second] = [...step.matchAll(CLOSED_SHELL)].map(([, faces]) => faces!);
    const { expected, found } = read(step.replace(first!, arrange(`${first},${second}`.split(",")).join(",")));
    expect(expected).toHaveLength(3);
    expect(stepReaderDifference(expected, found)).toBeNull();
  });

  it.each([
    ["the two walls of a thin tube", (occ: GmshApi["model"]["occ"]) => { occ.cut([3, occ.addCylinder(0, 0, 0, 0, 0, 40, 20)], [3, occ.addCylinder(0, 0, 0, 0, 0, 40, 19.95)]); }],
    ["the two sides of a thin sheet", (occ: GmshApi["model"]["occ"]) => { occ.addBox(0, 0, 0, 200, 100, 0.2); }],
    ["two steps that face the same way", (occ: GmshApi["model"]["occ"]) => { occ.fuse([3, occ.addBox(0, 0, 0, 1000, 10, 10)], [3, occ.addBox(500, 0, 10, 0.5, 10, 0.5), 3, occ.addBox(501, 0, 10, 0.5, 10, 0.5)]); }]
  ])("sees when %s trade places", async (_, build) => {
    const { expected, found } = read(await partOf(build));
    expect(stepReaderDifference(expected, found)).toBeNull();
    const faces = found[0]!.brep_faces!;
    for (let left = 0; left < faces.length; left += 1) {
      for (let right = left + 1; right < faces.length; right += 1) {
        const swapped = [...faces];
        [swapped[left], swapped[right]] = [faces[right]!, faces[left]!];
        expect(stepReaderDifference(expected, [{ ...found[0]!, brep_faces: swapped }])).toBe(`body 1, face ${left + 1}`);
      }
    }
  });

  it("puts a part where its assembly has it, in millimetres", async () => {
    const step = onOneLine(await generated.generateDisjointBarsStep());
    const [, placement] = /ITEM_DEFINED_TRANSFORMATION\('[^']*','[^']*',#\d+,(#\d+)\)/.exec(step)!;
    const entity = (id: string, rest: string) => new RegExp(`(?<=;${id}\\s*=\\s*)${rest}`);
    const origin = entity(placement!, "[^;]*").exec(step)![0].match(/#\d+/)![0];
    const moved = step.replace(entity(origin, "[^;]*"), "CARTESIAN_POINT('',(7.,-11.,13.))").replaceAll(/SI_UNIT\s*\(\s*\.MILLI\.\s*,\s*\.METRE\.\s*\)/g, "SI_UNIT(.CENTI.,.METRE.)");
    expect(moved).toContain(".CENTI.");
    expect(moved).toContain("(7.,-11.,13.)");
    const [before, { expected, found }] = [read(step), read(moved)];
    expect(stepReaderDifference(expected, found)).toBeNull();
    expect(stepReaderDifference(before.found, found)).not.toBeNull();
  });

  it("gives every point of an edge the normal of its own face", async () => {
    const [body] = remus.readStep(new TextEncoder().encode(await partOf((occ) => { occ.addCylinder(0, 0, 0, 0, 0, 20, 5); })), FINENESS);
    for (let at = 0; at < body!.positions.length; at += 3) {
      const [x, y, nx, ny, nz] = [body!.positions[at]!, body!.positions[at + 1]!, body!.normals[at]!, body!.normals[at + 1]!, body!.normals[at + 2]!];
      const onEnd = Math.abs(nz) > 0.5;
      expect(onEnd ? Math.abs(nz) : (x * nx + y * ny) / 5).toBeCloseTo(1, 5);
    }
  });

  it("refuses a file it can not read all of", async () => {
    const step = onOneLine(await generated.generateDisjointBarsStep());
    expect(refusalOf(step)).toBe("none");
    expect(refusalOf("not a STEP file")).toBe("unreadable");
    expect(refusalOf("")).toBe("unreadable");
    expect(refusalOf(step.slice(0, step.length / 2))).toBe("unreadable");
    expect(refusalOf(step.replace(CLOSED_SHELL, (shell) => shell.replace(/,#\d+\)\)$/, "))")))).toBe("not-closed");
    expect(refusalOf(step.replace(/MANIFOLD_SOLID_BREP/g, "SHELL_BASED_SURFACE_MODEL"))).toBe("not-solid");
    expect(refusalOf(step, { maxFaces: 11 })).toBe("too-large");
    expect(refusalOf(step, { maxBodies: 1 })).toBe("too-large");
    // And reads the next one.
    expect(refusalOf(step)).toBe("none");
  });
});
