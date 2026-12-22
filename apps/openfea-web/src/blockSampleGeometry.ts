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
  volumeM3: 0.00018432
};

/** x is the length along X, y the height and z the width. */
export const BLOCK_SAMPLE_DIMENSIONS: Record<BlockSampleId, Dimensions> = {
  plate: { x: BEAM_LENGTH_MM, y: BEAM_LENGTH_MM * (0.28 / DRAWN_LENGTH), z: BEAM_LENGTH_MM * (0.36 / DRAWN_LENGTH), units: "mm" },
  cantilever: { x: 180, y: 24, z: 24, units: "mm" },
  column: { x: 15, y: 360, z: 30, units: "mm" }
};

/** The column as drawn: it stands on y = 0. */
export const COLUMN_DISPLAY_SIZE: [number, number, number] = [
  (DRAWN_LENGTH * BLOCK_SAMPLE_DIMENSIONS.column.x) / BLOCK_SAMPLE_DIMENSIONS.column.y,
  DRAWN_LENGTH,
  (DRAWN_LENGTH * BLOCK_SAMPLE_DIMENSIONS.column.z) / BLOCK_SAMPLE_DIMENSIONS.column.y
];

const FACES: Record<BlockSampleId, DisplayModel["faces"]> = {
  plate: [
    { id: "face-base-left", label: "Fixed end face", color: "#4da3ff", center: [-1.9, 0.14, 0], normal: [-1, 0, 0], stressValue: 82 },
    { id: "face-load-top", label: "End payload mass", color: "#f59e0b", center: BEAM_PAYLOAD.center, normal: [0, 1, 0], stressValue: 118 },
    { id: "face-web-front", label: "Beam top face", color: "#22c55e", center: [0.0, 0.28, 0], normal: [0, 1, 0], stressValue: 92 },
    { id: "face-base-bottom", label: "Beam body", color: "#8b949e", center: [0.0, 0.14, 0.0], normal: [0, 0, 1], stressValue: 58 }
  ],
  cantilever: [
    { id: "face-base-left", label: "Fixed end face", color: "#4da3ff", center: [-1.9, 0.18, 0], normal: [-1, 0, 0], stressValue: 132 },
    { id: "face-load-top", label: "Free end load face", color: "#f59e0b", center: [1.9, 0.18, 0], normal: [1, 0, 0], stressValue: 96 },
    { id: "face-web-front", label: "Top beam face", color: "#22c55e", center: [0.0, 0.4333, 0], normal: [0, 1, 0], stressValue: 74 },
    { id: "face-base-bottom", label: "Beam bottom face", color: "#8b949e", center: [0.0, -0.0733, 0], normal: [0, -1, 0], stressValue: 46 }
  ],
  column: [
    { id: "face-base-left", label: "Bottom face", color: "#4da3ff", center: [0, 0, 0], normal: [0, -1, 0], stressValue: 0 },
    { id: "face-load-top", label: "Top face", color: "#f59e0b", center: [0, DRAWN_LENGTH, 0], normal: [0, 1, 0], stressValue: 0 },
    { id: "face-web-front", label: "Wide side face", color: "#22c55e", center: [COLUMN_DISPLAY_SIZE[0] / 2, DRAWN_LENGTH / 2, 0], normal: [1, 0, 0], stressValue: 0 },
    { id: "face-base-bottom", label: "Narrow side face", color: "#8b949e", center: [0, DRAWN_LENGTH / 2, COLUMN_DISPLAY_SIZE[2] / 2], normal: [0, 0, 1], stressValue: 0 }
  ]
};

export const BLOCK_SAMPLE_FACES: Record<BlockSampleId, DisplayModel["faces"]> = {
  plate: withAreas("plate"),
  cantilever: withAreas("cantilever"),
  column: withAreas("column")
};

/** Every face with its area in mm²; the payload covers only part of the beam's top. */
function withAreas(sample: BlockSampleId): DisplayModel["faces"] {
  const { x, y, z } = BLOCK_SAMPLE_DIMENSIONS[sample];
  return FACES[sample].map((face) => {
    const [across, up] = [x, y, z].filter((_side, axis) => face.normal[axis] === 0) as [number, number];
    const [from, to] = beamPayloadContact();
    return { ...face, area: sample === "plate" && face.id === "face-load-top" ? (to - from) * z : across * up };
  });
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
