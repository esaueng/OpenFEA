/** The installed package against the app: the same meshes as from the file that the app ships. */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { repositoryFile } from "../../openfea-mesher/accuracy/mesher";
import { bodyNamed, mmPerUnit } from "../../openfea-mesher/accuracy/solve";
import type { LengthUnit } from "../src/api";
import { app, arenaOf, mesher } from "./installed";

type Part = { name: string; file?: string; sizes: Record<string, number>; maxNodes: number; faceSizes?: { face: number; size: number }[]; bodies?: unknown };
const read = (name: string) => JSON.parse(readFileSync(repositoryFile(`libs/openfea-mesher/qualification/${name}`), "utf8"));
const names = new Set((read("bodies/bodies.json") as { name: string }[]).map(({ name }) => name));
const single = (read("list.json") as { parts: Part[] }).parts.filter(({ name, file = name, bodies }) => names.has(file) && !bodies);

/** Every single body of the list with all its sizes, in `of` files that run side by side. */
export function compareMeshes(turn: number, of: number): void {
  test("there are as many parts as there were", () => {
    expect(single.length).toBeGreaterThanOrEqual(67);
  });

  describe("the mesh of the app", () => {
    test.each(single.filter((_, at) => at % of === turn).map((part) => [part.name, part] as const))("%s", (name, { file = name, sizes, maxNodes, faceSizes = [] }) => {
      const body = bodyNamed(file);
      const mm = mmPerUnit(body.units);
      for (const size of Object.values(sizes)) {
        const sizeMm = size * mm;
        const mesh = mesher.mesh({ arena: arenaOf(file), unit: body.units as LengthUnit }, { sizeMm, maxNodes, faceSizes: faceSizes.map((entry) => ({ face: entry.face, sizeMm: entry.size * mm })) });
        // Divided again, because a size that differs in its last digit is another size.
        const expected = app.meshArena(arenaOf(file), { size: sizeMm / mm, maxNodes, faceSizes: faceSizes.map((entry) => ({ face: entry.face, size: (entry.size * mm) / mm })) });
        expect(mesh.elements).toEqual(expected.tets);
        expect(mesh.triangles).toEqual(expected.triangles);
        expect(mesh.triangleFaces).toEqual(expected.faces);
        expect(mesh.nodesMm).toEqual(expected.coordinates.map((value) => value * mm));
        expect(mesh.faceCount).toBe(body.faces.length);
        expect(mesh.minSicn).toBe(expected.minSicn);
        expect(mesh.coarsened?.usedSizeMm).toBe(expected.coarsening ? expected.coarsening.usedSize * mm : undefined);
        expect(mesh.stretched?.twist).toBe(expected.stretching?.twist);
      }
    });
  });
}
