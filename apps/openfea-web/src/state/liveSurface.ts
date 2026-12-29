import type { ResultField } from "@openfea/schema";
import { columnOfResult, loadColumns } from "@openfea/study-core";
import type { PackedPreparedPlaybackCache } from "../resultPlaybackCache";
import { resultValueForUnits, type UnitSystem } from "../unitDisplay";
import type { WorkspaceRuntime } from "./runtime";
import type { LiveFigureReader } from "./liveFigures";
import type { LiveFields } from "./liveSetup";
import { createFrameChannel, type AnimationClock } from "./playbackController";
import type { ResultData } from "./resultSession";
import { shallowEqual, watch } from "./store";
import type { Study } from "@openfea/schema";

/** One picture of the part under the loads on screen, in the units and on the surface of the shown result. */
export interface LivePicture {
  cache: PackedPreparedPlaybackCache;
  /** From millimetres to the unit of the shown movement. */
  perMm: number;
  /** Overwrites the picture with that of another size of the pulled load. */
  draw: (size: number) => void;
}

interface PictureInput {
  data: ResultData | null;
  fields: readonly ResultField[];
  study: Study | null;
  live: LiveFields | null;
  figures: LiveFigureReader | null;
  unitSystem: UnitSystem;
}

const PER_MPA: Record<string, number> = { MPa: 1, Pa: 1e6 };
const PER_MM: Record<string, number> = { mm: 1, m: 1e-3 };

/** Null where the shown result is of no single load case, or on another mesh than the unit loads. */
export function livePictureFor({ data, fields, study, live, figures, unitSystem }: PictureInput): LivePicture | null {
  const surface = data?.surfaceMesh;
  if (!data || !study || !live || !figures || !surface?.nodeMap || surface.coordinateSpace !== "solver" || !isSameSurface(surface.nodeMap, live.part.surfaceMesh.nodeMap)) return null;
  const shown = data.variantRefs.find(({ id }) => id === data.activeVariantId);
  if (shown?.kind === "envelope") return null;
  const columns = loadColumns(study);
  const write = figures.surfaceOf((shown ? columnOfResult(columns, shown) : columns.find(({ enabled }) => enabled))?.id ?? "");
  const [stress, movement] = (["stress", "displacement"] as const).map((type) => fields.find((field) => field.type === type && field.location === "node" && field.surfaceMeshRef === surface.id && (type !== "stress" || (field.component ?? "von_mises") === "von_mises")));
  const [perMpa, perMm] = [stress && PER_MPA[stress.units], movement && PER_MM[movement.units]];
  if (!write || !stress || !movement || !perMpa || !perMm) return null;
  const inShownUnits = (field: ResultField, value: number) => resultValueForUnits(field, value, unitSystem);
  const scales = { stress: inShownUnits(stress, perMpa).value, length: inShownUnits(movement, perMm).value };
  const count = surface.nodes.length;
  const values = new Float32Array(2 * count);
  const vectors = new Float32Array(3 * count);
  const described = (field: ResultField) => ({ id: `live-${field.type}`, runId: field.runId, type: field.type, ...(field.component ? { component: field.component } : {}), location: field.location, units: inShownUnits(field, 1).units, surfaceMeshRef: surface.id });
  const none = new Float32Array(0);
  return {
    perMm: scales.length,
    cache: {
      frameCount: 1,
      fieldCount: 2,
      framePositions: Float32Array.of(0),
      frameIndexes: Int32Array.of(0),
      times: Float32Array.of(0),
      fieldDescriptors: [described(stress), described(movement)],
      fieldOffsets: Int32Array.of(0, count),
      fieldLengths: Int32Array.of(count, count),
      fieldMins: new Float32Array(2),
      fieldMaxes: new Float32Array(2),
      values,
      tensorOffsets: new Int32Array(2), tensorLengths: new Int32Array(2), tensorValues: none,
      vectorOffsets: new Int32Array(2), vectorLengths: Int32Array.of(0, count), vectors,
      sampleOffsets: new Int32Array(2), sampleLengths: new Int32Array(2), sampleValues: none, samplePoints: none, sampleNormals: none, sampleVectors: none,
      actualBytes: values.byteLength + vectors.byteLength
    },
    draw(size) {
      write(size, values, vectors, scales);
      for (let node = 0; node < count; node += 1) values[count + node] = Math.hypot(vectors[3 * node]!, vectors[3 * node + 1]!, vectors[3 * node + 2]!);
    }
  };
}

const isSameSurface = (left: readonly number[], right: readonly number[]) => left.length === right.length && left.every((node, index) => node === right[index]);

/** Colors the part as the load is pulled, one picture for each frame of the screen, past React as playback does. */
export function createLiveSurface({ store, select }: WorkspaceRuntime, clock: AnimationClock) {
  const frames = createFrameChannel();
  return {
    frames,
    start: (): (() => void) => {
      let shown: LivePicture | null = null;
      return watch(store, (state) => ({ picture: select.livePicture(state), size: select.openSize(state) }), ({ picture, size }) => {
        const show = () => {
          picture!.draw(size);
          frames.setPackedFrame(picture!.cache, 0);
        };
        const isNew = picture !== shown;
        shown = picture;
        if (!picture) return frames.clear();
        // The first one must be there when the view asks for it.
        if (isNew) return show();
        const handle = clock.request(show);
        return () => clock.cancel(handle);
      }, shallowEqual);
    }
  };
}
