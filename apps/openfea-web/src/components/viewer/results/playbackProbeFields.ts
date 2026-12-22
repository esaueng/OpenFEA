import type { ResultField } from "@openfea/schema";
import { useEffect, useMemo, useState } from "react";
import { type PackedPreparedPlaybackCache, packedPreparedPlaybackFrameOrdinal } from "../../../resultPlaybackCache";
import type { ResultPlaybackFrameController, ResultPlaybackFrameSnapshot } from "../../../workspaceViewTypes";

function resultFieldsForPackedPreparedFrame(cache: PackedPreparedPlaybackCache, frameOrdinal: number): ResultField[] {
  const clampedFrameOrdinal = Math.max(0, Math.min(cache.frameCount - 1, Math.floor(frameOrdinal)));
  const frameIndex = cache.frameIndexes[clampedFrameOrdinal] ?? clampedFrameOrdinal;
  const timeSeconds = cache.times[clampedFrameOrdinal] ?? 0;
  return cache.fieldDescriptors.map((descriptor, fieldOrdinal): ResultField => {
    const slot = clampedFrameOrdinal * cache.fieldCount + fieldOrdinal;
    const offset = cache.fieldOffsets[slot] ?? 0;
    const length = cache.fieldLengths[slot] ?? 0;
    const sampleOffset = cache.sampleOffsets[slot] ?? 0;
    const sampleLength = cache.sampleLengths[slot] ?? 0;
    const tensorOffset = cache.tensorOffsets[slot] ?? 0;
    const tensorLength = cache.tensorLengths[slot] ?? 0;
    return {
      ...descriptor,
      id: `${descriptor.id}-packed-${frameIndex}`,
      values: Array.from(cache.values.slice(offset, offset + length)),
      tensorValues: Array.from(cache.tensorValues.slice(tensorOffset, tensorOffset + tensorLength)),
      min: cache.fieldMins[slot] ?? 0,
      max: cache.fieldMaxes[slot] ?? 0,
      frameIndex,
      timeSeconds,
      vectors: vectorsForPackedPreparedCacheSlot(cache, slot),
      samples: Array.from({ length: sampleLength }, (_, index) => {
        const packedIndex = sampleOffset + index;
        const pointOffset = packedIndex * 3;
        return {
          point: [
            cache.samplePoints[pointOffset] ?? 0,
            cache.samplePoints[pointOffset + 1] ?? 0,
            cache.samplePoints[pointOffset + 2] ?? 0
          ] as [number, number, number],
          normal: [
            cache.sampleNormals[pointOffset] ?? 0,
            cache.sampleNormals[pointOffset + 1] ?? 0,
            cache.sampleNormals[pointOffset + 2] ?? 0
          ] as [number, number, number],
          value: cache.sampleValues[packedIndex] ?? 0,
          vector: [
            cache.sampleVectors[pointOffset] ?? 0,
            cache.sampleVectors[pointOffset + 1] ?? 0,
            cache.sampleVectors[pointOffset + 2] ?? 0
          ] as [number, number, number]
        };
      })
    };
  });
}

export function usePlaybackProbeFields(
  fallbackFields: ResultField[],
  controller?: ResultPlaybackFrameController
): ResultField[] {
  const [snapshot, setSnapshot] = useState<ResultPlaybackFrameSnapshot | null>(() => controller?.getSnapshot() ?? null);
  useEffect(() => {
    setSnapshot(controller?.getSnapshot() ?? null);
    if (!controller) return undefined;
    // Probe markers update on the 250 ms UI cadence, not the per-frame viewer
    // cadence: throttle the subscription so playback at 30-60 fps does not
    // re-render probe subtrees and inflate packed fields every tick.
    let pending: ResultPlaybackFrameSnapshot | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      if (pending) {
        const next = pending;
        pending = null;
        setSnapshot(next);
      }
    };
    return controller.subscribe((next) => {
      pending = next;
      if (timer === null) timer = setTimeout(flush, 250);
    });
  }, [controller]);
  return useMemo(() => {
    if (!snapshot) return fallbackFields;
    const frameOrdinal = packedPreparedPlaybackFrameOrdinal(snapshot.cache, snapshot.framePosition);
    return resultFieldsForPackedPreparedFrame(snapshot.cache, frameOrdinal);
  }, [fallbackFields, snapshot]);
}

function vectorsForPackedPreparedCacheSlot(cache: PackedPreparedPlaybackCache, slot: number): NonNullable<ResultField["vectors"]> | undefined {
  const vectorOffset = cache.vectorOffsets[slot] ?? 0;
  const vectorLength = cache.vectorLengths[slot] ?? 0;
  const vectors = Array.from({ length: vectorLength }, (_, index) => {
    const componentOffset = (vectorOffset + index) * 3;
    return [
      cache.vectors[componentOffset] ?? 0,
      cache.vectors[componentOffset + 1] ?? 0,
      cache.vectors[componentOffset + 2] ?? 0
    ] as [number, number, number];
  });
  return vectors.length ? vectors : undefined;
}
