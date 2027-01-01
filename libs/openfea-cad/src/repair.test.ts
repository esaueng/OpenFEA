// How gaps are closed, with a build that has the feature `repair`. The
// committed cad.wasm is without it, so the file to test is named:
//   node libs/openfea-cad/scripts/build-wasm.mjs --repair libs/target/repair.wasm
//   CAD_REPAIR_WASM=libs/target/repair.wasm pnpm exec vitest run libs/openfea-cad/src/repair.test.ts
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import occtimportjs, { type OcctImporter } from "occt-import-js";
import { createCadReader, type CadReader } from "./index";

const compiled = process.env.CAD_REPAIR_WASM;

let reader: CadReader;
let openCascade: OcctImporter;
beforeAll(async () => {
  reader = await createCadReader(readFileSync(compiled ?? new URL("./generated/cad.wasm", import.meta.url)));
  openCascade = await occtimportjs();
}, 60_000);

it("offers the repair only when cad.wasm has it", () => {
  expect(typeof reader.repairStep).toBe(compiled ? "function" : "undefined");
});

describe.runIf(compiled)("closing the gaps of a STEP part with Remus", () => {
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
    const shell = add("OPEN_SHELL('',(@))");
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

  it.each<[string, string, number, number]>([
    ["joins faces that share no edges", boxOf(6), 0, 960],
    ["covers a missing side with one flat face", boxOf(5), 1, 960],
    ["joins a side that lies 0.015 mm away, and leaves it there", boxOf(6, 0.015), 0, 961.8]
  ])("%s", (_, step, caps, volume) => {
    const answer = repair(step);
    expect(answer).toMatchObject({ caps, doubts: [], before: { solids: 0, volume: null }, after: { solids: 1, faces: 6, looseFaces: 0, openEdges: 0, hasSolidWithoutVolume: false } });
    expect(answer.after.volume).toBeCloseTo(volume, 6);
    expect(answer.tolerance).toBeCloseTo(DIAGONAL / 1000, 4);
    // The file is exact, and both readers find a closed solid in it.
    const written = new TextDecoder().decode(answer.step);
    expect(written.match(/=\s*PLANE\b/g)).toHaveLength(6);
    expect(written).not.toMatch(/TESSELLATED|FACETED|POLY_LOOP/);
    expect(reader.checkStep!(answer.step, { triangles: false })).toMatchObject({ solids: 1, faces: 6, looseFaces: 0, openEdges: 0, unreadFaces: 0, hasSolidWithoutVolume: false });
    const shown = openCascade.ReadStepFile(answer.step, { linearUnit: "millimeter" }).meshes!;
    expect(shown.map(({ brep_faces }) => brep_faces!.length)).toEqual([6]);
  });

  it("says that two missing neighbours are a guess", () => {
    expect(repair(boxOf(4))).toMatchObject({ caps: 2, doubts: ["several-new-faces"], after: { solids: 1, faces: 6 } });
  });

  it("says that a face which is not complete in the file is a guess", () => {
    const step = boxOf(6).replace(/#\d+=PLANE\([^;]*;/, "");
    expect(repair(step)).toMatchObject({ caps: 1, doubts: ["unread-faces"], after: { solids: 1, faces: 6 } });
  });

  it("leaves a gap that is wider than the tolerance, and writes nothing", () => {
    const answer = repair(boxOf(6, 0.02));
    expect(answer).toMatchObject({ caps: 0, after: { solids: 0 } });
    expect(answer.step).toHaveLength(0);
  });

  it("refuses a part in which the edges of a face are out of order", () => {
    const step = boxOf(5).replace(/EDGE_LOOP\('',\((#\d+),(#\d+),(#\d+),/, "EDGE_LOOP('',($1,$3,$2,");
    expect(step).not.toBe(boxOf(5));
    expect(() => repair(step)).toThrowError(expect.objectContaining({ code: "unsupported" }));
  });

  it("looks at what the file lists before it tries a repair", () => {
    // An attempt would end at the missing unit.
    const step = boxOf(5).replace(/(SHAPE_REPRESENTATION\('[^']*',\()(#\d+)/, "$1#9000,$2").replace(/LENGTH_UNIT\(\)/, "").replace("DATA;", "DATA;#9000=SPHERE('',5.,#1);");
    expect(step).toContain("(#9000,#");
    expect(() => repair(step)).toThrowError(expect.objectContaining({ code: "unsupported", message: expect.stringContaining("of no known type") as string }));
  });

  it("refuses a file it can not read", () => {
    expect(() => repair("not a STEP file")).toThrowError(expect.objectContaining({ code: "damaged" }));
  });
});
