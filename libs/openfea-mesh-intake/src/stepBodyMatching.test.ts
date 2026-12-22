import { describe, expect, it } from "vitest";
import { parseGmshMeshToCoreVolumeMesh } from "./gmshMeshParser";
import { enclosedVolume, matchStepBodies, StepBodyMatchError, type StepBodyShape } from "./stepBodyMatching";
import { generateDiagonalWedgesStep, generateSeriesBarsStep } from "./stepFixtures";
import { meshStepToMshV2 } from "./wasmMesher";

/** The two halves of a 40 x 40 x 10 mm square cut along its diagonal. */
const LOWER: StepBodyShape = { min: [0, 0, 0], max: [40, 40, 10], volume: 8000, centroid: [80 / 3, 40 / 3, 5] };
const UPPER: StepBodyShape = { ...LOWER, centroid: [40 / 3, 80 / 3, 5] };

describe("matchStepBodies", () => {
  it("tells bodies with the same bounding box apart by their centroid, in any order", () => {
    expect(matchStepBodies([LOWER, UPPER], [LOWER, UPPER])).toEqual([0, 1]);
    expect(matchStepBodies([LOWER, UPPER], [UPPER, LOWER])).toEqual([1, 0]);
  });

  it("tells concentric bodies apart by size", () => {
    const ring: StepBodyShape = { min: [-10, -10, 0], max: [10, 10, 5], volume: 900, centroid: [0, 0, 2.5] };
    const pin: StepBodyShape = { min: [-4, -4, 0], max: [4, 4, 5], volume: 250, centroid: [0, 0, 2.5] };
    expect(matchStepBodies([ring, pin], [pin, ring])).toEqual([1, 0]);
  });

  it("refuses to guess between bodies in the same place", () => {
    expect(() => matchStepBodies([LOWER, { ...LOWER }], [LOWER, { ...LOWER }])).toThrow(expect.objectContaining({ reason: "ambiguous", targetIndex: 0 }));
    // Bounds alone cannot separate the wedges.
    const boxOnly = ({ min, max }: StepBodyShape): StepBodyShape => ({ min, max });
    expect(() => matchStepBodies([boxOnly(LOWER)], [LOWER, UPPER])).toThrow(StepBodyMatchError);
  });

  it("never gives two bodies one volume, and reports a body with none", () => {
    expect(() => matchStepBodies([LOWER, LOWER], [LOWER])).toThrow(expect.objectContaining({ reason: "ambiguous", targetIndex: 1 }));
    expect(() => matchStepBodies([LOWER], [{ ...LOWER, volume: 9000 }])).toThrow(expect.objectContaining({ reason: "missing" }));
  });
});

describe("enclosedVolume", () => {
  // A right-angled tetrahedron with 6, 3 and 3 mm legs, far from the origin.
  const positions = [[0, 0, 0], [6, 0, 0], [0, 3, 0], [0, 0, 3]].flatMap(([x, y, z]) => [x! + 1000, y! - 2000, z! + 500]);
  const indices = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];

  it("measures a closed surface of either orientation", () => {
    for (const triangles of [indices, [...indices].reverse()]) {
      const body = enclosedVolume(positions, triangles)!;
      expect(body.volume).toBeCloseTo(9, 9);
      [1001.5, -1999.25, 500.75].forEach((value, axis) => expect(body.centroid[axis]).toBeCloseTo(value, 9));
    }
  });

  it("measures nothing on an open one", () => {
    expect(enclosedVolume(positions, indices.slice(0, 9))).toBeUndefined();
  });
});

describe("per-body meshing", { timeout: 240_000 }, () => {
  it("gives two bodies with one bounding box their own names", async () => {
    const step = await generateDiagonalWedgesStep();
    for (const order of [[LOWER, UPPER], [UPPER, LOWER]] as const) {
      const meshed = await meshStepToMshV2(step, {
        elementOrder: 1,
        meshSizeMm: 10,
        bodyIdentities: order.map((shape) => ({ name: shape === LOWER ? "body:lower" : "body:upper", shape }))
      });
      const artifact = parseGmshMeshToCoreVolumeMesh(meshed.msh, { units: "mm" });
      expect(artifact.metadata.connectedComponentCount).toBe(1);
      const { coordinates } = artifact.nodes;
      const counts = { "body:lower": 0, "body:upper": 0 };
      for (const element of artifact.elements) {
        const centre = [0, 1].map((axis) => element.connectivity.reduce((total, node) => total + coordinates[node * 3 + axis]!, 0) / 4);
        const expected = centre[0]! > centre[1]! ? "body:lower" : "body:upper";
        expect(element.physicalName).toBe(expected);
        counts[expected] += 1;
      }
      expect(Math.min(...Object.values(counts))).toBeGreaterThan(0);
    }
  });

  it("keeps the name of bodies a Boolean fuse joins", async () => {
    const bars = [{ min: [0, 0, 0], max: [60, 20, 20] }, { min: [60, 0, 0], max: [100, 20, 20] }] as StepBodyShape[];
    const meshed = await meshStepToMshV2(await generateSeriesBarsStep(), {
      elementOrder: 1,
      meshSizeMm: 10,
      fuseBodyGroups: [bars],
      bodyIdentities: bars.map((shape, index) => ({ name: `body:step-object-${index + 1}`, shape }))
    });
    expect(meshed.multiBodyFusion).toEqual({ inputVolumeCount: 2, fusedVolumeCount: 1 });
    const artifact = parseGmshMeshToCoreVolumeMesh(meshed.msh, { units: "mm" });
    expect(new Set(artifact.elements.map((element) => element.physicalName))).toEqual(new Set(["body:step-object-1"]));
    // Both bodies keep their own faces across the joint: four sides each, plus the ends.
    expect(artifact.surfaceSets).toHaveLength(10);
  });
});
