import type { DisplayModel } from "@openfea/schema";
import type { SampleModelId } from "./lib/api";

/**
 * The samples that are plain rectangular bars: the sizes that are solved and
 * the same bars as the setup view draws them, Y up, with the longest side
 * `DRAWN_LENGTH` units long. The bracket has its own description.
 */
export type BlockSampleId = Exclude<SampleModelId, "bracket">;

type Dimensions = NonNullable<DisplayModel["dimensions"]>;

const DRAWN_LENGTH = 3.8;
const BEAM_LENGTH_MM = 160;

/** The separate block that rests on the free end of the beam, in drawn units. Its mass is a load, not part of the beam. */
export const BEAM_PAYLOAD = {
  center: [1.48, 0.49, 0] as [number, number, number],
  length: 0.58,
  height: 0.42,
  width: 0.5,
  volumeM3: 0.00018432
};

/** x is the length along X, y the height and z the width. */
export const BLOCK_SAMPLE_DIMENSIONS: Record<BlockSampleId, Dimensions> = {
  plate: { x: BEAM_LENGTH_MM, y: BEAM_LENGTH_MM * (0.28 / DRAWN_LENGTH), z: BEAM_LENGTH_MM * (0.36 / DRAWN_LENGTH), units: "mm" },
  cantilever: { x: 180, y: 24, z: 24, units: "mm" },
  column: { x: 15, y: 360, z: 30, units: "mm" }
};

type Point = [number, number, number];

/** Each bar as drawn, centred on x = z = 0. */
export const BLOCK_SAMPLE_BOXES: Record<BlockSampleId, { size: Point; centerY: number }> = {
  plate: { size: drawnSize("plate"), centerY: drawnSize("plate")[1] / 2 },
  cantilever: { size: drawnSize("cantilever"), centerY: 0.18 },
  // It stands on y = 0.
  column: { size: drawnSize("column"), centerY: DRAWN_LENGTH / 2 }
};

function drawnSize(sample: BlockSampleId): Point {
  const { x, y, z } = BLOCK_SAMPLE_DIMENSIONS[sample];
  const longest = Math.max(x, y, z);
  return [(x * DRAWN_LENGTH) / longest, (y * DRAWN_LENGTH) / longest, (z * DRAWN_LENGTH) / longest];
}

type BlockFace = readonly [id: string, label: string, color: string, normal: Point, stressValue: number];

/** The payload's face comes first: it lies on the beam's top, which has a face of its own. */
export const PAYLOAD_FACE_ID = "face-load-top";

/** All six sides of each bar, with the words of the view cube. The first four ids are older than the others, whichever sides they stand for. */
const FACES: Record<BlockSampleId, readonly BlockFace[]> = {
  plate: [
    ["face-base-left", "Fixed end face", "#4da3ff", [-1, 0, 0], 82],
    ["face-web-front", "Beam top face", "#22c55e", [0, 1, 0], 92],
    ["face-base-bottom", "Beam back face", "#8b949e", [0, 0, 1], 58],
    ["face-side-back", "Beam front face", "#8b949e", [0, 0, -1], 0],
    ["face-side-bottom", "Beam bottom face", "#8b949e", [0, -1, 0], 0],
    ["face-end-free", "Free end face", "#8b949e", [1, 0, 0], 0]
  ],
  cantilever: [
    ["face-base-left", "Fixed end face", "#4da3ff", [-1, 0, 0], 132],
    ["face-load-top", "Free end load face", "#f59e0b", [1, 0, 0], 96],
    ["face-web-front", "Top beam face", "#22c55e", [0, 1, 0], 74],
    ["face-base-bottom", "Beam bottom face", "#8b949e", [0, -1, 0], 46],
    ["face-side-front", "Beam back face", "#8b949e", [0, 0, 1], 0],
    ["face-side-back", "Beam front face", "#8b949e", [0, 0, -1], 0]
  ],
  column: [
    ["face-base-left", "Bottom face", "#4da3ff", [0, -1, 0], 0],
    ["face-load-top", "Top face", "#f59e0b", [0, 1, 0], 0],
    ["face-web-front", "Wide left face", "#22c55e", [1, 0, 0], 0],
    ["face-side-wide-back", "Wide right face", "#22c55e", [-1, 0, 0], 0],
    ["face-base-bottom", "Narrow back face", "#8b949e", [0, 0, 1], 0],
    ["face-side-narrow-back", "Narrow front face", "#8b949e", [0, 0, -1], 0]
  ]
};

export const BLOCK_SAMPLE_FACES: Record<BlockSampleId, DisplayModel["faces"]> = {
  plate: [facesOf("plate")[0]!, payloadFace(), ...facesOf("plate").slice(1)],
  cantilever: facesOf("cantilever"),
  column: facesOf("column")
};

/** Every side with its middle, and its area in mm². */
function facesOf(sample: BlockSampleId): DisplayModel["faces"] {
  const { x, y, z } = BLOCK_SAMPLE_DIMENSIONS[sample];
  const { size, centerY } = BLOCK_SAMPLE_BOXES[sample];
  return FACES[sample].map(([id, label, color, normal, stressValue]) => {
    const [across, up] = [x, y, z].filter((_side, axis) => normal[axis] === 0) as [number, number];
    const center: Point = [(normal[0] * size[0]) / 2, centerY + (normal[1] * size[1]) / 2, (normal[2] * size[2]) / 2];
    return { id, label, color, center, normal: [...normal], stressValue, area: across * up, surfaceType: "planar" };
  });
}

/** Where the payload rests: part of the beam's top. */
function payloadFace(): DisplayModel["faces"][number] {
  const [from, to] = beamPayloadContact();
  return { id: PAYLOAD_FACE_ID, label: "End payload mass", color: "#f59e0b", center: BEAM_PAYLOAD.center, normal: [0, 1, 0], stressValue: 118, area: (to - from) * BLOCK_SAMPLE_DIMENSIONS.plate.z, surfaceType: "planar" };
}

/** The side of the bar that a point of the drawn surface lies on; the payload, which is wider than its beam, counts as the face it rests on. */
export function blockFaceIdAt(sample: BlockSampleId, point: { x: number; y: number; z: number }): string {
  const { size, centerY } = BLOCK_SAMPLE_BOXES[sample];
  const offsets = [point.x, point.y - centerY, point.z].map((value, axis) => value / (size[axis]! / 2));
  if (sample === "plate" && Math.max(offsets[1]!, Math.abs(offsets[2]!)) > 1 + 1e-3) return PAYLOAD_FACE_ID;
  const axis = offsets.reduce((best, value, index) => (Math.abs(value) > Math.abs(offsets[best]!) ? index : best), 0);
  return FACES[sample].find(([, , , normal]) => normal[axis] === Math.sign(offsets[axis]!))![0];
}

/** What the solver meshes: a grid over the block, with the held and the loaded face named. */
export function blockSampleGeometry(sample: BlockSampleId): NonNullable<DisplayModel["coreCloudGeometry"]> {
  const { x, y, z } = BLOCK_SAMPLE_DIMENSIONS[sample];
  return {
    kind: "structured_block",
    ...(sample === "column" ? {} : { sampleId: sample === "plate" ? "beam" as const : sample }),
    units: "mm",
    descriptor: {
      length: x,
      width: z,
      height: y,
      surfaces: {
        fixedSupport: { selectionRef: "selection-fixed-face", sourceFaceId: "face-base-left", name: "fixed_support" },
        loadSurface: {
          selectionRef: "selection-load-face",
          sourceFaceId: "face-load-top",
          name: "load_surface",
          ...(sample === "plate" ? { contactLength: beamPayloadContact() } : {})
        }
      }
    }
  };
}

/** Where the payload touches the beam, in mm from the held end. */
function beamPayloadContact(): [number, number] {
  const alongMm = (x: number) => ((x + DRAWN_LENGTH / 2) / DRAWN_LENGTH) * BEAM_LENGTH_MM;
  return [alongMm(BEAM_PAYLOAD.center[0] - BEAM_PAYLOAD.length / 2), alongMm(BEAM_PAYLOAD.center[0] + BEAM_PAYLOAD.length / 2)];
}
