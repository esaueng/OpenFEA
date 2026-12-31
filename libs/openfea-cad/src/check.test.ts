// What the check says of parts that are closed solids and of parts that are
// not, and how gaps are closed. It needs a cad.wasm with the feature `solids`.
// The committed one is without it, and then only the first test runs.
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import occtimportjs, { type OcctImporter } from "occt-import-js";
import { displayMeshOf, stepReaderDifference } from "./agreement";
import { CadRefusal, createCadReader, type CadBody, type CadReader } from "./index";

const FIXTURES = new URL("../../openfea-mesh-intake/fixtures/", import.meta.url);
const wasm = await WebAssembly.compile(readFileSync(new URL("./generated/cad.wasm", import.meta.url)));
const canCheck = WebAssembly.Module.exports(wasm).some(({ name }) => name === "cad_check_step");

let reader: CadReader;
let openCascade: OcctImporter;
beforeAll(async () => {
  reader = await createCadReader(wasm);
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
  const { solids, faces, looseFaces, openEdges, hasSolidWithoutVolume } = check(step);
  return { solids, faces, looseFaces, openEdges, hasSolidWithoutVolume };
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

it("offers the check and the repair only when cad.wasm has them", () => {
  for (const call of [reader.checkStep, reader.repairStep]) expect(typeof call).toBe(canCheck ? "function" : "undefined");
});

describe.runIf(canCheck)("the check of a STEP file with Remus", () => {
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
      .toEqual({ solids: 0, faces: 6, looseFaces: 6, openEdges: 4, hasSolidWithoutVolume: false });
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
    ["with a statement missing", () => changed(block, /#\d+\s*=\s*PLANE\([^;]*;/, ""), "damaged"],
    ["with a body built from primitives", () => changed(block, /MANIFOLD_SOLID_BREP\('',#\d+\)/, "CSG_SOLID('',#16)"), "unsupported"]
  ])("does not say what is in a file %s", (_, make, code) => {
    expect(refusalOf(make())).toBe(code);
    // And reads the next one.
    expect(refusalOf(block)).toBe("none");
  });
});

describe.runIf(canCheck)("closing the gaps of a STEP part with Remus", () => {
  const repair = (step: string) => reader.repairStep!(new TextEncoder().encode(step));
  /** A block of 12 x 10 x 8 mm of which the last face, the top, is moved up by `gap`. Every face has its own edges. */
  const BOX: Array<[origin: number[], normal: number[], corners: number[][]]> = [
    [[0, 0, 0], [0, 0, -1], [[0, 0, 0], [0, 10, 0], [12, 10, 0], [12, 0, 0]]],
    [[0, 0, 0], [0, -1, 0], [[0, 0, 0], [12, 0, 0], [12, 0, 8], [0, 0, 8]]],
    [[12, 0, 0], [1, 0, 0], [[12, 0, 0], [12, 10, 0], [12, 10, 8], [12, 0, 8]]],
    [[0, 10, 0], [0, 1, 0], [[12, 10, 0], [0, 10, 0], [0, 10, 8], [12, 10, 8]]],
    [[0, 0, 0], [-1, 0, 0], [[0, 10, 0], [0, 0, 0], [0, 0, 8], [0, 10, 8]]],
    [[0, 0, 8], [0, 0, 1], [[0, 0, 8], [12, 0, 8], [12, 10, 8], [0, 10, 8]]]
  ];
  function boxOf(faces: number, gap = 0): string {
    const lines: string[] = [];
    const add = (record: string) => `#${lines.push(`#${lines.length + 1}=${record};`)}`;
    const real = (value: number) => (Number.isInteger(value) ? `${value}.` : String(value));
    const point = (at: number[]) => add(`CARTESIAN_POINT('',(${at.map(real).join(",")}))`);
    const direction = (to: number[]) => add(`DIRECTION('',(${to.map(real).join(",")}))`);
    const shell = add(`OPEN_SHELL('',(${"@"}))`);
    const list = BOX.slice(0, faces).map(([origin, normal, corners], index) => {
      const lift = (at: number[]) => (index === 5 ? [at[0]!, at[1]!, at[2]! + gap] : at);
      const vertices = corners.map((corner) => add(`VERTEX_POINT('',${point(lift(corner))})`));
      const edges = corners.map((corner, at) => {
        const next = (at + 1) % 4;
        const along = corners[next]!.map((value, axis) => value - corner[axis]!);
        const length = Math.hypot(...along);
        const line = add(`LINE('',${point(lift(corner))},${add(`VECTOR('',${direction(along.map((value) => value / length))},1.)`)})`);
        return add(`ORIENTED_EDGE('',*,*,${add(`EDGE_CURVE('',${vertices[at]!},${vertices[next]!},${line},.T.)`)},.T.)`);
      });
      const place = add(`AXIS2_PLACEMENT_3D('',${point(lift(origin))},${direction(normal)},${direction(normal[0] ? [0, 1, 0] : [1, 0, 0])})`);
      return add(`ADVANCED_FACE('',(${add(`FACE_OUTER_BOUND('',${add(`EDGE_LOOP('',(${edges.join(",")}))`)},.T.)`)}),${add(`PLANE('',${place})`)},.T.)`);
    });
    lines[0] = lines[0]!.replace("@", list.join(","));
    const model = add(`SHELL_BASED_SURFACE_MODEL('',(${shell}))`);
    const [length, angle, solid] = [add("(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))"), add("(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))"), add("(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())")];
    const accuracy = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),${length},'distance_accuracy_value','')`);
    const context = add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${accuracy}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${length},${angle},${solid}))REPRESENTATION_CONTEXT('',''))`);
    add(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(${model}),${context})`);
    return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n${lines.join("\n")}\nENDSEC;\nEND-ISO-10303-21;\n`;
  }
  const DIAGONAL = Math.hypot(12, 10, 8);

  it.each([
    ["joins faces that share no edges", boxOf(6), 0, 960],
    ["covers a missing side with one flat face", boxOf(5), 1, 960],
    ["joins a side that lies 0.015 mm away, and leaves it there", boxOf(6, 0.015), 0, 961.8]
  ])("%s", (_, step, caps, volume) => {
    const answer = repair(step);
    expect(answer).toMatchObject({ caps, before: { solids: 0, volume: null }, after: { solids: 1, faces: 6, looseFaces: 0, openEdges: 0, hasSolidWithoutVolume: false } });
    expect(answer.after.volume).toBeCloseTo(volume, 6);
    expect(answer.tolerance).toBeCloseTo(DIAGONAL / 1000, 4);
    // The file is exact, and both readers find a closed solid in it.
    const written = new TextDecoder().decode(answer.step);
    expect(written.match(/=\s*PLANE\b/g)).toHaveLength(6);
    expect(written).not.toMatch(/TESSELLATED|FACETED|POLY_LOOP/);
    expect(counts(written)).toEqual({ solids: 1, faces: 6, looseFaces: 0, openEdges: 0, hasSolidWithoutVolume: false });
    const shown = openCascade.ReadStepFile(answer.step, { linearUnit: "millimeter" }).meshes!;
    expect(shown.map(({ brep_faces }) => brep_faces!.length)).toEqual([6]);
  });

  it("leaves a gap that is wider than the tolerance, and writes nothing", () => {
    const answer = repair(boxOf(6, 0.02));
    expect(answer).toMatchObject({ caps: 0, after: { solids: 0 } });
    expect(answer.step).toHaveLength(0);
  });

  it("refuses a file it can not read", () => {
    expect(() => repair("not a STEP file")).toThrowError(expect.objectContaining({ code: "damaged" }));
  });
});
