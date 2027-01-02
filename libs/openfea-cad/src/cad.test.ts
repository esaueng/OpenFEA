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

function read(step: string, fineness = FINENESS) {
  const bytes = new TextEncoder().encode(step);
  const reference = openCascade.ReadStepFile(bytes, { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: fineness.chordRatio, angularDeflection: fineness.angle });
  expect(reference.success).toBe(true);
  return { expected: reference.meshes!, found: remus.readStep(bytes, fineness).map(displayMeshOf) };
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

/** The same bodies as solids of one product, listed in `order`. Without the assembly that gave each its product. */
function inOneProduct(step: string, order: (solids: string[]) => string[]): string {
  const [head, data, tail] = onOneLine(step).split(/(?<=\bDATA;)|(?=ENDSEC;\s*END-ISO)/) as [string, string, string];
  let entities = [...data.matchAll(/(#\d+)\s*=\s*([^;]*);/g)].map(([, id, record]) => ({ id: id!, record: record! }));
  const idsOf = (name: string) => entities.filter(({ record }) => record.startsWith(name)).map(({ id }) => id);
  const solids = idsOf("MANIFOLD_SOLID_BREP");
  const [kept, ...others] = idsOf("ADVANCED_BREP_SHAPE_REPRESENTATION");
  const without = (gone: (record: string, id: string) => boolean) => { entities = entities.filter(({ id, record }) => !gone(record, id)); };
  without((record, id) => others.includes(id) || /^(NEXT_ASSEMBLY|CONTEXT_DEPENDENT_SHAPE|ITEM_DEFINED)|WITH_TRANSFORMATION/.test(record));
  without((record) => record.startsWith("SHAPE_DEFINITION_REPRESENTATION") && !record.endsWith(`${kept})`));
  const used = entities.filter(({ record }) => record.startsWith("SHAPE_DEFINITION_REPRESENTATION")).map(({ record }) => record);
  without((record, id) => record.startsWith("PRODUCT_DEFINITION_SHAPE") && !used.some((definition) => definition.includes(`(${id},`)));
  const listed = entities.map(({ id, record }) => `${id}=${id === kept ? record.replace(/(#\d+)(,#\d+)*\)(?=,#\d+\)$)/, `$1,${order(solids).join(",")})`) : record};`);
  return `${head}\n${listed.join("\n")}\n${tail}`;
}

/** A file that ends after what `data` says, which is seen before the bodies are read. */
const withData = (data: string) => `ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;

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
    ["a disc whose core has the area of its rim", (occ: GmshApi["model"]["occ"]) => { occ.cut([3, occ.addCylinder(0, 0, 0, 0, 0, 10, 25)], occ.cut([3, occ.addCylinder(0, 0, 5, 0, 0, 5, 20)], [3, occ.addCylinder(0, 0, 5, 0, 0, 5, 15)]).outDimTags); }, [7]],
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
    ["two steps that face the same way", (occ: GmshApi["model"]["occ"]) => { occ.fuse([3, occ.addBox(0, 0, 0, 1000, 10, 10)], [3, occ.addBox(500, 0, 10, 0.5, 10, 0.5), 3, occ.addBox(501, 0, 10, 0.5, 10, 0.5)]); }],
    ["a core and the rim around it, with the same area,", (occ: GmshApi["model"]["occ"]) => { occ.cut([3, occ.addBox(-50, -50, 0, 100, 100, 10)], occ.cut([3, occ.addBox(-40, -40, 5, 80, 80, 5)], [3, occ.addBox(-30, -30, 5, 60, 60, 5)]).outDimTags); }]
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

  it.each([
    ["two thin sheets", (occ: GmshApi["model"]["occ"]) => { occ.addBox(0, 0, 0, 1000, 500, 2); occ.addBox(0, 0, 2, 1000, 500, 2); }],
    ["two sheets of a tenth of a millimetre", (occ: GmshApi["model"]["occ"]) => { occ.addBox(0, 0, 0, 1000, 500, 0.1); occ.addBox(0, 0, 0.1, 1000, 500, 0.1); }],
    ["a pipe and its liner", (occ: GmshApi["model"]["occ"]) => {
      for (const radius of [200, 199]) occ.cut([3, occ.addCylinder(0, 0, 0, 0, 0, 500, radius)], [3, occ.addCylinder(0, 0, 0, 0, 0, 500, radius - 1)]);
    }]
  ])("sees when %s trade places", async (_, build) => {
    const step = await partOf(build);
    const { expected, found } = read(inOneProduct(step, (solids) => solids));
    expect(found).toHaveLength(2);
    expect(stepReaderDifference(expected, found)).toBeNull();
    // The name of the product would be the same for both.
    expect([...expected, ...found].map(({ name }) => name ?? "")).toEqual(["", "", "", ""]);
    expect(stepReaderDifference(expected, [found[1]!, found[0]!])).toMatch(/^body 1, face \d$/);
    // OpenCASCADE goes by the list and Remus by the numbers.
    expect(refusalOf(inOneProduct(step, (solids) => [...solids].reverse()))).toBe("unsupported");
  });

  it("knows the cylinders and the flat faces exactly", async () => {
    const [body] = remus.readStep(new TextEncoder().encode(await partOf((occ) => { occ.addCylinder(1, 2, 3, 0, 20, 0, 5); })), FINENESS);
    const [wall, ...ends] = [...body!.surfaces].sort((left) => (left?.kind === "cylinder" ? -1 : 1));
    if (wall?.kind !== "cylinder") throw new Error("no cylinder");
    expect(wall.radius).toBeCloseTo(5, 12);
    expect(wall.origin[0]).toBeCloseTo(1, 12);
    expect(wall.origin[2]).toBeCloseTo(3, 12);
    expect(Math.abs(wall.axis[1])).toBeCloseTo(1, 12);
    expect(ends).toEqual([{ kind: "plane" }, { kind: "plane" }]);
  });

  it("keeps a hollow of two half balls as two faces", async () => {
    const hollow = (occ: GmshApi["model"]["occ"]) => {
      const halves = [[0, Math.PI / 2], [-Math.PI / 2, 0]].map(([from, to]) => occ.addSphere(20, 15, 10, 6, -1, from!, to!, 2 * Math.PI));
      occ.cut([3, occ.addBox(0, 0, 0, 40, 30, 20)], halves.flatMap((half) => [3, half]));
    };
    const { expected, found } = read(await partOf(hollow));
    expect(stepReaderDifference(expected, found)).toBeNull();
    expect(found.map(({ brep_faces }) => brep_faces!.length)).toEqual([8]);
    // Beside a ball that Remus cuts in two, the halves of the file can not be told from its own.
    expect(refusalOf(await partOf((occ) => { hollow(occ); occ.addSphere(60, 15, 10, 5); }))).toBe("unsupported");
  });

  it("refuses a hollow it would fill", async () => {
    const step = onOneLine(await partOf((occ) => { occ.cut([3, occ.addBox(0, 0, 0, 40, 30, 20)], [3, occ.addBox(5, 10, 5, 10, 10, 10)]); }));
    expect(refusalOf(step)).toBe("none");
    const turned = step.replace(/(ORIENTED_CLOSED_SHELL\([^)]*),\.F\.\)/, "$1,.T.)");
    expect(turned).not.toBe(step);
    expect(refusalOf(turned)).toBe("unsupported");
    // With all its faces the other way round it is the same part, inside out.
    expect(refusalOf(step.replace(/(=\s*ADVANCED_FACE\([^;]*\.)([TF])(\.\))/g, (_, head: string, sense: string, tail: string) => `${head}${sense === "T" ? "F" : "T"}${tail}`))).toBe("inside-out");
  });

  /** What the reader says of a file with these entities and one representation of `items`. `unreadable` is what a file gets that passes the check. */
  const withItems = (items: string, data: string) => refusalOf(withData(`#90=SHAPE_REPRESENTATION('',(${items}),#91);${data}`));

  it.each([
    ["a faceted solid", "#1", "#1 = (BREP_WITH_VOIDS((#2)) FACETED_BREP ( ) SOLID_MODEL());", "unsupported"],
    ["a body that is no solid", "#1", "#1 = CSG_SOLID ('', #2);", "not-solid"],
    ["a loose face", "#7,#1", "#7=MANIFOLD_SOLID_BREP('',#2);#1=ADVANCED_FACE('',(#3),#4,.T.);", "not-solid"],
    ["a set of surfaces", "#1", "#1=GEOMETRIC_SET('',(#2,#3));#2=TRIMMED_CURVE('',#4,(#5),(#6),.T.,.CARTESIAN.);#3=RECTANGULAR_TRIMMED_SURFACE('',#4,0.,1.,0.,1.,.T.,.T.);", "not-solid"],
    ["a body of triangles alone", "#1", "#1=TESSELLATED_SOLID('',(#2),$);", "not-solid"],
    ["a second section", "#1", "ENDSEC;\nDATA('b',('AP214'));", "unsupported"],
    ["solids out of order", "#99,#12,#7", "#7=MANIFOLD_SOLID_BREP('',#1);#12=BREP_WITH_VOIDS('',#2,(#3));", "unsupported"]
  ])("refuses a file with %s", (_, items, data, code) => {
    expect(withItems(items, data)).toBe(code);
  });

  it.each([
    ["solids in order", "#99,#7,#12", "#7=MANIFOLD_SOLID_BREP('',#1);#12=BREP_WITH_VOIDS('',#2,(#3));"],
    ["a datum axis, as Pro/ENGINEER writes it", "#1", "#1=GEOMETRIC_SET('',(#2,#3));#2=TRIMMED_CURVE('A_1',#4,(#5),(#6),.T.,.CARTESIAN.);#3=CARTESIAN_POINT('',(0.,0.,0.));"],
    ["triangles that copy a solid", "#7,#1", "#7=MANIFOLD_SOLID_BREP('',#2);#1=TESSELLATED_SOLID('',(#3),#7);"],
    ["a face of the solid that is named again", "#7,#1", "#7=MANIFOLD_SOLID_BREP('',#2);#2=CLOSED_SHELL('',(#1,#3));#1=ADVANCED_FACE('',(#4),#5,.T.);"],
    ["a name and a comment like a body", "#1", "#1=CARTESIAN_POINT('it''s; #1=CSG_SOLID(#2)',(0.,0.,0.)); /* #1=CSG_SOLID('',#1); */"]
  ])("does not refuse a file for %s", (_, items, data) => {
    // These files have nothing to read, which is only seen after the check.
    expect(["unreadable", "no-solids"]).toContain(withItems(items, data));
  });

  it("reads a cone with a tip beside a ball of two halves", async () => {
    const { expected, found } = read(await partOf((occ) => {
      const halves = [[0, Math.PI / 2], [-Math.PI / 2, 0]].map(([from, to]) => occ.addSphere(40, 0, 0, 6, -1, from!, to!, 2 * Math.PI));
      occ.fuse([3, halves[0]!], [3, halves[1]!], -1, true, true);
      occ.addCone(0, 0, 0, 0, 0, 20, 8, 0);
    }));
    expect(stepReaderDifference(expected, found)).toBeNull();
  });

  it("gives the one piece of a solid that is a single face last, and refuses several", async () => {
    const step = onOneLine(await partOf((occ) => { occ.addTorus(0, 0, 0, 10, 2); occ.addBox(30, 0, 0, 5, 6, 7); occ.addBox(60, 0, 0, 5, 6, 7); occ.addTorus(90, 0, 0, 12, 2); }));
    const shells = [...step.matchAll(CLOSED_SHELL)].map(([, faces]) => faces!);
    expect(shells).toHaveLength(4);
    const joined = (order: number[]) => step.replace(`(${shells[0]!})`, `(${order.map((shell) => shells[shell]!).join(",")})`);
    for (const order of [[0, 1, 2], [2, 0, 1], [1, 2, 0]]) {
      const { expected, found } = read(joined(order), { chordRatio: 0.001, angle: 0.4 });
      expect(expected).toHaveLength(6);
      expect(stepReaderDifference(expected, found)).toBeNull();
    }
    expect(refusalOf(joined([0, 1, 3]))).toBe("unsupported");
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
