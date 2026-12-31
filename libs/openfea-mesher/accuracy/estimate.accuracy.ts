/**
 * Before it meshes, the app estimates the nodes from the same rule for sizes on
 * faces (`localSizing.ts`), fitted to meshes of Gmsh. What it says that these sizes add has to hold for ours.
 */
import { afterAll, expect, test } from "vitest";
import { estimateMeshSize, type LocalSizeEstimateFace } from "@openfea/mesh-intake/localSizing";
import { meshArena } from "./mesher";
import { bodyNamed } from "./solve";

type Refined = { name: string; size: number; faces: { face: number; size: number; cylinder?: LocalSizeEstimateFace["cylinder"] }[] };

const hole = (face: number, size: number, radius: number) => ({ face, size, cylinder: { radius, interior: true } });

/** Largest sizes from half to three times the thickness of the walls, and sizes on faces from a half to a tenth of them. */
const CASES: Refined[] = [
  { name: "validation-plate", size: 6, faces: [hole(5, 1.5, 7.5)] },
  { name: "validation-plate", size: 6, faces: [hole(5, 0.75, 7.5)] },
  { name: "validation-plate", size: 4, faces: [{ face: 4, size: 1 }] },
  { name: "validation-cantilever", size: 9.16, faces: [{ face: 2, size: 3 }] },
  { name: "validation-cantilever", size: 9.16, faces: [{ face: 4, size: 1 }] },
  { name: "beam-mm", size: 6, faces: [{ face: 0, size: 2 }] },
  { name: "demo-bracket", size: 4.89, faces: [hole(1, 1, 3), hole(2, 1, 3)] },
  { name: "thick-pipe", size: 4.12, faces: [hole(3, 1.5, 10)] },
  { name: "tiny-details", size: 18.1, faces: [{ face: 0, size: 6 }] }
];

/**
 * How many times more or fewer nodes the sizes on faces may add than the
 * estimate says. The estimate of the mesh without them is not judged: it knows
 * neither curvature nor walls nor details, and is far too low where those decide.
 */
const WITHIN = 2;

const rows: string[] = [];

test.each(CASES)("the app knows how many nodes sizes on faces add to $name at $size (case %#)", ({ name, size, faces }) => {
  const body = bodyNamed(name);
  const compared = (wanted: Refined["faces"]) => {
    const estimate = estimateMeshSize({
      volume: body.volume,
      surfaceArea: body.faces.reduce((sum, { area }) => sum + area, 0),
      globalSize: size,
      faces: wanted.map((rule) => ({ area: body.faces[rule.face]!.area, size: rule.size, cylinder: rule.cylinder }))
    }).tet10Nodes;
    const nodes = meshArena(name, { size, minSize: 0, elementsPerCircle: 0, faceSizes: wanted.map((rule) => ({ face: rule.face, size: rule.size })) }).coordinates.length / 3;
    return { estimate, nodes };
  };
  const [plain, refined] = [compared([]), compared(faces)];
  const added = (refined.nodes - plain.nodes) / (refined.estimate - plain.estimate);
  const shown = ({ nodes, estimate }: typeof plain) => `${nodes.toLocaleString("en-US")} | ${estimate.toLocaleString("en-US")}`;
  rows.push(`| \`${name}\` | ${size} | ${shown(plain)} | ${faces.map((rule) => `${rule.size} on face ${rule.face}`).join(", ")} | ${shown(refined)} | ${added.toFixed(2)} |`);
  expect(added).toBeLessThan(WITHIN);
  expect(added).toBeGreaterThan(1 / WITHIN);
});

afterAll(() => console.log(rows.join("\n")));
