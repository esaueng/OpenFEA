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

const check = (step: string, triangles = false) => reader.checkStep(new TextEncoder().encode(step), { triangles });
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

  /** A plane with a 10 x 10 mm face 300 mm away, as #9000 to #9019. */
  const LOOSE = `#9000=CARTESIAN_POINT('',(300.,0.,0.));#9001=DIRECTION('',(0.,0.,1.));#9002=DIRECTION('',(1.,0.,0.));#9003=AXIS2_PLACEMENT_3D('',#9000,#9001,#9002);#9004=PLANE('',#9003);#9005=RECTANGULAR_TRIMMED_SURFACE('',#9004,0.,10.,0.,10.,.T.,.T.);#9006=CIRCLE('',#9003,5.);`;
  const [, axes, solid] = /=\s*ADVANCED_BREP_SHAPE_REPRESENTATION\('',\((#\d+),(#\d+)\)/.exec(block)!;
  /** The block, and beside it what `more` adds to the list of the file. */
  const beside = (listed: string, more = "") => changed(
    changed(block, /ADVANCED_BREP_SHAPE_REPRESENTATION\('',\([^)]*\)/, `SHAPE_REPRESENTATION('',(${axes!},${solid!},${listed})`),
    /ENDSEC;\s*END-ISO/, (end) => `${LOOSE}${more}\n${end}`
  );
  const reordered = changed(block, /(#19\s*=\s*EDGE_LOOP\('',\()#20,#55,#83,#111/, (_, head) => `${head!}#20,#83,#55,#111`);
  const turnedFace = changed(block, /(#17\s*=\s*ADVANCED_FACE\([^;]*)\.F\.\)/, (_, head) => `${head!}.T.)`);
  const otherPlane = changed(block, /(#17\s*=\s*ADVANCED_FACE\('',\(#18\),)#32/, (_, head) => `${head!}#44`);
  const openToo = (step: string) => changed(step, SHELL, (_, head, faces, tail) => `${head!}${faces!.split(",").slice(0, -1).join(",")}${tail!}`);

  it.each<[string, string, string]>([
    ["the edges of a face are out of order", reordered, "unsupported"],
    ["they are, and a face is missing", openToo(reordered), "unsupported"],
    ["a face lies on another plane than its edges", otherPlane, "unsupported"],
    ["it does, and a face is missing", openToo(otherPlane), "unsupported"],
    ["a trimmed surface lies beside the solid", beside("#9010", "#9010=GEOMETRIC_SET('',(#9005));"), "unsupported"],
    ["it is listed by itself", beside("#9005"), "unsupported"],
    ["it is in a set of curves", beside("#9010", "#9010=GEOMETRIC_CURVE_SET('',(#9005));"), "unsupported"],
    ["it is in a set of a set", beside("#9011", "#9010=GEOMETRIC_SET('',(#9005));#9011=GEOMETRIC_SET('',(#9010));"), "unsupported"],
    ["something of an unknown type is listed", beside("#9010", "#9010=SPHERE('',5.,#9000);"), "unsupported"]
  ])("does not answer when %s", (_, step, code) => {
    expect(refusalOf(step)).toBe(code);
    expect(() => check(step, true)).toThrowError(CadRefusal);
  });

  /** The block with the normals of all its faces the other way round. */
  const insideOut = block.replace(/(=\s*ADVANCED_FACE\([^;]*\.)([TF])(\.\))/g, (_, head: string, sense: string, tail: string) => `${head}${sense === "T" ? "F" : "T"}${tail}`);

  it("says that a solid is inside out, and shows it the right way round", () => {
    expect(insideOut.match(/=\s*ADVANCED_FACE\([^;]*\.F\.\)/g)?.length).not.toBe(block.match(/=\s*ADVANCED_FACE\([^;]*\.F\.\)/g)?.length);
    const { insideOutSolids, mixedSolids, bodies, ...others } = check(insideOut, true);
    expect({ insideOutSolids, mixedSolids }).toEqual({ insideOutSolids: 1, mixedSolids: 0 });
    expect(others).toMatchObject({ solids: 1, faces: 7, looseFaces: 0, openEdges: 0, hasSolidWithoutVolume: false });
    const volumeOf = ({ positions, indices }: { positions: Float32Array; indices: Uint32Array }) => {
      const corner = (at: number) => [0, 1, 2].map((axis) => positions[3 * indices[at]! + axis]!) as [number, number, number];
      let volume = 0;
      for (let at = 0; at < indices.length; at += 3) {
        const [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] = [corner(at), corner(at + 1), corner(at + 2)];
        volume += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
      }
      return volume;
    };
    expect(volumeOf(bodies[0]!)).toBeCloseTo(volumeOf(check(block, true).bodies[0]!), 3);
    // The display and the mesher take the file as it is, and say why not.
    expect(() => reader.readStep(new TextEncoder().encode(insideOut), { chordRatio: 2e-3, angle: 0.5 })).toThrowError(expect.objectContaining({ code: "inside-out" }));
  });

  it("says that only some faces are, which nothing can put right", () => {
    for (const step of [turnedFace, insideOut.replace(/(#17\s*=\s*ADVANCED_FACE\([^;]*)\.T\.\)/, "$1.F.)")]) {
      expect(check(step)).toMatchObject({ solids: 1, insideOutSolids: 0, mixedSolids: 1 });
      expect(() => reader.readStep(new TextEncoder().encode(step), { chordRatio: 2e-3, angle: 0.5 })).toThrowError(expect.objectContaining({ code: "mixed-sides" }));
      expect(() => reader.repairStep(new TextEncoder().encode(step))).toThrowError(CadRefusal);
    }
  });

  it("turns a solid that is inside out round, and then it is closed and can be meshed", () => {
    const healthy = reader.repairStep(new TextEncoder().encode(block));
    const repaired = reader.repairStep(new TextEncoder().encode(insideOut));
    expect(repaired).toMatchObject({ caps: 0, doubts: ["turned-solids"], before: { solids: 1 }, after: { solids: 1, faces: 7, looseFaces: 0 } });
    expect(repaired.after.volume).toBeCloseTo(healthy.after.volume!, 6);
    expect(counts(new TextDecoder().decode(repaired.step))).toMatchObject({ solids: 1, faces: 7, looseFaces: 0, hasSolidWithoutVolume: false });
    expect(reader.checkStep(repaired.step, { triangles: false })).toMatchObject({ insideOutSolids: 0, mixedSolids: 0 });
    expect(reader.meshStep(repaired.step, { size: 6, minSize: 1.2, elementsPerCircle: 10, maxNodes: 100_000 }).tets.length).toBeGreaterThan(0);
  });

  it("answers when two edges end in vertices of their own at one place", () => {
    const [edge, vertex] = /=\s*EDGE_CURVE\('',(#\d+)/.exec(block)!;
    const point = new RegExp(`${vertex!}\\s*=\\s*VERTEX_POINT\\('',(#\\d+)\\)`).exec(block)![1]!;
    const twin = changed(changed(block, edge, edge.replace(vertex!, "#9000")), "DATA;", `DATA;#9000=VERTEX_POINT('',${point});`);
    expect(counts(twin)).toMatchObject({ solids: 1, faces: 7, looseFaces: 0 });
  });

  it("answers when only points, curves and axes lie beside the solid", () => {
    expect(counts(beside("#9010,#9003,#9000", "#9010=GEOMETRIC_SET('',(#9006,#9000));"))).toMatchObject({ solids: 1, faces: 7, looseFaces: 0 });
  });

  it("judges the solid when notes of a drawing are listed beside it", () => {
    const notes = "#9010=TEXT_LITERAL('','R5',#9003,'baseline left',.RIGHT.,$);"
      + "#9011=(ANNOTATION_OCCURRENCE()ANNOTATION_TEXT_OCCURRENCE()DRAUGHTING_ANNOTATION_OCCURRENCE()GEOMETRIC_REPRESENTATION_ITEM()REPRESENTATION_ITEM('')STYLED_ITEM((),#9010));"
      + "#9012=LEADER_DIRECTED_CALLOUT('',(#9011));";
    expect(counts(beside("#9012,#9010,#9011", notes))).toMatchObject({ solids: 1, faces: 7, looseFaces: 0 });
    // And no more than the notes: a gap is still found, and a body of another kind is not passed over.
    expect(counts(openToo(beside("#9012", notes)))).toMatchObject({ solids: 0, looseFaces: 6 });
    expect(refusalOf(beside("#9012,#9013", `${notes}#9013=SPHERE('',5.,#9000);`))).toBe("unsupported");
  });

  it("judges the solid when the assembly places a part of points only beside it", () => {
    const [, representation, context] = /(#\d+)\s*=\s*ADVANCED_BREP_SHAPE_REPRESENTATION\('',\([^)]*\),(#\d+)\)/.exec(block)!;
    const contextOf = new RegExp(`${context!}\\s*=\\s*(\\([^;]*);`).exec(block)![1]!;
    const [, definition, design] = /(#\d+)\s*=\s*PRODUCT_DEFINITION\('[^']*','[^']*',#\d+,(#\d+)\)/.exec(block)!;
    const [, place] = /PRODUCT\('[^']*','[^']*','[^']*',\((#\d+)\)\)/.exec(block)!;
    /** A product with the shape `is`, as #n to #n+3, and its place in the assembly #9100. */
    const product = (n: number, is: string) => `#${n}=PRODUCT('p${n}','p${n}','',(${place!}));#${n + 1}=PRODUCT_DEFINITION_FORMATION('','',#${n});#${n + 2}=PRODUCT_DEFINITION('design','',#${n + 1},${design!});`
      + `#${n + 3}=PRODUCT_DEFINITION_SHAPE('','',#${n + 2});#${n + 4}=SHAPE_DEFINITION_REPRESENTATION(#${n + 3},${is});`;
    const placed = (n: number, part: string, shape: string) => `#${n}=NEXT_ASSEMBLY_USAGE_OCCURRENCE('${n}','','',#9102,${part},$);#${n + 1}=PRODUCT_DEFINITION_SHAPE('','',#${n});#${n + 2}=ITEM_DEFINED_TRANSFORMATION('','',${axes!},#9003);`
      + `#${n + 3}=(REPRESENTATION_RELATIONSHIP('','',${shape},#9110)REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#${n + 2})SHAPE_REPRESENTATION_RELATIONSHIP());#${n + 4}=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#${n + 3},#${n + 1});`;
    const assembly = changed(block, /ENDSEC;\s*END-ISO/, (end) => `${LOOSE}#9110=SHAPE_REPRESENTATION('',(${axes!},#9003),#9113);#9113=${contextOf};#9114=${contextOf};#9111=GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION('',(${axes!},#9112),#9114);#9112=GEOMETRIC_CURVE_SET('',(#9000,#9006));`
      + `${product(9100, "#9110")}${product(9120, "#9111")}${placed(9130, definition!, representation!)}${placed(9140, "#9122", "#9111")}\n${end}`);
    expect(counts(assembly)).toMatchObject({ solids: 1, faces: 7, looseFaces: 0 });
    expect(reader.readStep(new TextEncoder().encode(assembly), { chordRatio: 2e-3, angle: 0.5 })).toHaveLength(1);
  });

  /** The block, with `more` before everything else in the file. */
  const after = (more: string) => changed(block, /DATA;/, (data) => `${data}${LOOSE}${more}`);
  const many = (count: number, make: (index: number) => string) => Array.from({ length: count }, (_, index) => make(index)).join("");
  const secondsOf = (run: () => void) => {
    const start = performance.now();
    run();
    return (performance.now() - start) / 1000;
  };

  it("looks once at a set that thousands of representations list", () => {
    const COUNT = 30_000;
    const step = after(
      many(COUNT, (index) => `#${100_000 + index}=CARTESIAN_POINT('',(${index}.,0.,0.));`)
      + `#9010=GEOMETRIC_SET('',(${many(COUNT, (index) => `${index ? "," : ""}#${100_000 + index}`)}));`
      + many(COUNT, (index) => `#${200_000 + index}=SHAPE_REPRESENTATION('',(#9010),#9003);`)
    );
    // The app waits 30 seconds for the whole check. One look for each took longer.
    expect(secondsOf(() => expect(counts(step)).toMatchObject({ solids: 1, faces: 7, looseFaces: 0 }))).toBeLessThan(10);
    expect(secondsOf(() => expect(reader.readStep(new TextEncoder().encode(step), { chordRatio: 2e-3, angle: 0.5 })).toHaveLength(1))).toBeLessThan(5);
  }, 120_000);

  it.each<[string, string]>([
    ["a long chain of sets in sets", many(50_000, (index) => `#${100_000 + index}=GEOMETRIC_SET('',(#${100_001 + index},#${100_001 + index}));`) + "#150000=GEOMETRIC_SET('',(#9000));#9011=SHAPE_REPRESENTATION('',(#100000),#9003);"],
    ["sets that hold each other", "#9010=GEOMETRIC_SET('',(#9012));#9012=GEOMETRIC_SET('',(#9010));#9011=SHAPE_REPRESENTATION('',(#9010,#9012),#9003);"]
  ])("does not answer for %s, and reads the next file", (_, more) => {
    expect(secondsOf(() => expect(refusalOf(after(more))).toBe("unsupported"))).toBeLessThan(10);
    expect(refusalOf(block)).toBe("none");
  }, 60_000);

  it("calls closed only what the reader reads, with as many faces", () => {
    for (const step of [block, reordered, turnedFace, insideOut, otherPlane, beside("#9005"), openToo(block)]) {
      let closed = -1;
      try {
        const { solids, faces, looseFaces, insideOutSolids, mixedSolids } = check(step);
        closed = solids > 0 && looseFaces + insideOutSolids + mixedSolids === 0 ? faces : 0;
      } catch { /* It can not tell. */ }
      let read = 0;
      try { read = reader.readStep(new TextEncoder().encode(step), { chordRatio: 1e-4, angle: 0.12 }).flatMap(({ faceOffsets }) => [...faceOffsets.slice(1)]).length; } catch { /* Not closed. */ }
      if (closed >= 0) expect(closed).toBe(read);
    }
  });
});
