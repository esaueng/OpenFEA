import { finiteExtrema, type FiniteExtrema } from "@openfea/core";
import { isStructuralResultSummary, studyTypeOfResult } from "@openfea/schema/resultKinds";
import { STUDY_TYPES } from "@openfea/study-core";
import type { ResultField, ResultSummary, StructuralResultSummary } from "@openfea/schema";
import { averagingFor, DIRECT_AVERAGING, type ResultAveraging } from "./resultAveraging";
import { semanticResultFieldKey, stressComponentForField } from "./resultSelection";
import { formatDisplayNumber } from "./formatDisplayNumber";
import type { ResultMode } from "./workspaceViewTypes";

export function compatibleResultModeForSummary(summary: ResultSummary | null | undefined, currentMode: ResultMode): ResultMode {
  if (!summary) return currentMode;
  const modes = resultModesForSummary(summary);
  return modes.includes(currentMode) ? currentMode : modes[0]!;
}

/** The plots a result has, the one a finished run opens on first. */
export function resultModesForSummary(summary: ResultSummary): readonly ResultMode[] {
  const modes: readonly ResultMode[] = STUDY_TYPES[studyTypeOfResult(summary)].resultFields;
  if (!isStructuralResultSummary(summary)) return modes;
  return modes.filter((mode) => {
    if (mode === "contact_pressure") return Boolean(summary.nonlinear?.contacts?.length);
    if (mode === "plastic_strain") return Boolean(summary.nonlinear?.plasticity);
    return true;
  });
}

export function resultFrameIndexes(fields: ResultField[]): number[] {
  return [...new Set(fields.map((field) => field.frameIndex ?? 0))].sort((left, right) => left - right);
}

export interface DynamicPlaybackFrame {
  frameIndex: number;
  timeSeconds: number;
}

export function dynamicPlaybackFrames(fields: ResultField[]): DynamicPlaybackFrame[] {
  const frames = new Map<number, number>();
  for (const field of fields) {
    if (typeof field.frameIndex !== "number" || !Number.isFinite(field.frameIndex)) continue;
    if (typeof field.timeSeconds !== "number" || !Number.isFinite(field.timeSeconds)) continue;
    frames.set(field.frameIndex, field.timeSeconds);
  }
  return [...frames.entries()]
    .map(([frameIndex, timeSeconds]) => ({ frameIndex, timeSeconds }))
    .sort((left, right) => left.frameIndex - right.frameIndex);
}

/**
 * Frame a finished run opens on. A transient starts at rest, so its first frame is
 * an empty contour; the frame with the highest stress is the one it was run for.
 */
export function openingResultFrameIndex(summary: ResultSummary, fields: readonly ResultField[]): number {
  if (!isStructuralResultSummary(summary) || !summary.transient) return 0;
  let peak = { frameIndex: 0, value: 0 };
  for (const { type, frameIndex, values } of fields) {
    if (type !== "stress" || typeof frameIndex !== "number") continue;
    // A field's own max can hold the whole run's range, so it is read from the values.
    const value = finiteExtrema(values)?.max ?? 0;
    if (value > peak.value) peak = { frameIndex, value };
  }
  return peak.frameIndex;
}

export function hasDynamicPlaybackFrames(summary: Pick<StructuralResultSummary, "transient">, fields: ResultField[]): boolean {
  if (!summary.transient || !Number.isFinite(summary.transient.frameCount) || summary.transient.frameCount <= 1) return false;
  const framedFields = fields.filter((field) => typeof field.frameIndex === "number");
  if (!framedFields.length) return false;
  const frameIndexes = new Set<number>();
  for (const field of framedFields) {
    const frameIndex = field.frameIndex;
    if (typeof frameIndex !== "number" || !Number.isFinite(frameIndex)) return false;
    if (typeof field.timeSeconds !== "number" || !Number.isFinite(field.timeSeconds)) return false;
    frameIndexes.add(frameIndex);
  }
  return frameIndexes.size > 1 && dynamicPlaybackFrames(fields).length > 1;
}

const MODAL_PHASE_FRAMES = 24;

/** Share of a mode shape's amplitude at one frame of its cycle, from 1 to -1. */
export function modalPhaseFactor(frameIndex: number, frameCount = MODAL_PHASE_FRAMES): number {
  return Math.cos(2 * Math.PI * frameIndex / frameCount);
}

export function synthesizeModalPhaseFields(fields: ResultField[], modeIndex: number, frameCount = MODAL_PHASE_FRAMES): ResultField[] {
  const modeFields = fields.filter((field) => field.type === "mode_shape" && field.modeIndex === modeIndex);
  if (!modeFields.length) return [];
  const count = Math.max(2, Math.floor(frameCount));
  return Array.from({ length: count }, (_, frameIndex) => {
    const factor = modalPhaseFactor(frameIndex, count);
    const magnitudeFactor = Math.abs(factor);
    return modeFields.map((field) => ({
      ...field,
      id: `${field.id}-phase-${frameIndex}`,
      frameIndex,
      timeSeconds: frameIndex / count,
      values: field.values.map((value) => Math.abs(value) * magnitudeFactor),
      vectors: field.vectors?.map((vector) => [
        vector[0] * factor,
        vector[1] * factor,
        vector[2] * factor
      ] as [number, number, number]),
      min: 0,
      max: Math.max(0, field.max)
    }));
  }).flat();
}

export interface ResultFrameCache {
  frameIndexes: number[];
  fieldsForFrame: (frameIndex: number) => ResultField[];
  fieldsForFramePosition: (framePosition: number) => ResultField[];
  timeForFramePosition: (framePosition: number) => number;
}

export interface PackedResultPlaybackFieldDescriptor {
  id: string;
  runId: string;
  variantId?: string;
  type: ResultField["type"];
  component?: ResultField["component"];
  modeIndex?: number;
  frequencyHz?: number;
  eigenvalue?: number;
  scaledResidual?: number;
  location: ResultField["location"];
  units: string;
  surfaceMeshRef?: string;
  visualizationSource?: string;
  engineeringSource?: string;
  provenance?: ResultField["provenance"];
}

export interface PackedResultPlaybackCache {
  frameCount: number;
  fieldCount: number;
  valueCount: number;
  tensorCount: number;
  sampleCount: number;
  frameIndexes: Int32Array;
  times: Float32Array;
  fieldDescriptors: PackedResultPlaybackFieldDescriptor[];
  fieldOffsets: Int32Array;
  fieldLengths: Int32Array;
  fieldMins: Float32Array;
  fieldMaxes: Float32Array;
  values: Float32Array;
  tensorOffsets: Int32Array;
  tensorLengths: Int32Array;
  tensorValues: Float32Array;
  vectorOffsets: Int32Array;
  vectorLengths: Int32Array;
  vectors: Float32Array;
  sampleOffsets: Int32Array;
  sampleLengths: Int32Array;
  sampleValues: Float32Array;
  samplePoints: Float32Array;
  sampleNormals: Float32Array;
  sampleVectors: Float32Array;
  estimatedBytes: number;
  fieldsForFrame: (frameIndex: number) => ResultField[];
  fieldsForFramePosition: (framePosition: number) => ResultField[];
  timeForFramePosition: (framePosition: number) => number;
}

export function createResultFrameCache(fields: ResultField[]): ResultFrameCache {
  const normalizedFields = normalizeTransientFieldRanges(fields);
  const frameIndexes = resultFrameIndexes(normalizedFields);
  const hasFrames = normalizedFields.some((field) => typeof field.frameIndex === "number");
  const fieldsByFrame = new Map<number, ResultField[]>();
  const fieldMapsByFrame = new Map<number, Map<string, ResultField>>();
  const frameTimes = new Map<number, number>();
  if (!hasFrames) {
    const visible = normalizedFields.map((field) => fieldWithOwnValueRange(field));
    return {
      frameIndexes,
      fieldsForFrame: () => visible,
      fieldsForFramePosition: () => visible,
      timeForFramePosition: () => 0
    };
  }
  for (const field of normalizedFields) {
    const frameIndex = field.frameIndex ?? 0;
    const visibleField = fieldWithOwnValueRange(field);
    const frameFields = fieldsByFrame.get(frameIndex) ?? [];
    frameFields.push(visibleField);
    fieldsByFrame.set(frameIndex, frameFields);
    const frameFieldMap = fieldMapsByFrame.get(frameIndex) ?? new Map<string, ResultField>();
    frameFieldMap.set(fieldSeriesKey(visibleField), visibleField);
    fieldMapsByFrame.set(frameIndex, frameFieldMap);
    if (typeof field.timeSeconds === "number" && Number.isFinite(field.timeSeconds)) {
      frameTimes.set(frameIndex, field.timeSeconds);
    }
  }
  const fallbackFrame = frameIndexes[0] ?? 0;
  const fieldsForFrame = (frameIndex: number) => fieldsByFrame.get(frameIndex) ?? fieldsByFrame.get(fallbackFrame) ?? [];
  return {
    frameIndexes,
    fieldsForFrame,
    fieldsForFramePosition: (framePosition) => interpolatedFieldsForCachedFramePosition(frameIndexes, fieldsForFrame, fieldMapsByFrame, framePosition),
    timeForFramePosition: (framePosition) => interpolatedTimeForFramePosition(frameIndexes, frameTimes, framePosition)
  };
}

export function createPackedResultPlaybackCache(fields: ResultField[]): PackedResultPlaybackCache | null {
  const normalizedFields = normalizeTransientFieldRanges(fields);
  const frameIndexes = resultFrameIndexes(normalizedFields);
  if (frameIndexes.length < 2 || !normalizedFields.some((field) => typeof field.frameIndex === "number")) return null;

  const fieldsByFrame = new Map<number, ResultField[]>();
  const fieldMapsByFrame = new Map<number, Map<string, ResultField>>();
  const frameTimes = new Map<number, number>();
  const descriptorKeys: string[] = [];
  const descriptorKeySet = new Set<string>();
  for (const field of normalizedFields) {
    const frameIndex = field.frameIndex ?? 0;
    const frameFields = fieldsByFrame.get(frameIndex) ?? [];
    frameFields.push(field);
    fieldsByFrame.set(frameIndex, frameFields);
    const frameFieldMap = fieldMapsByFrame.get(frameIndex) ?? new Map<string, ResultField>();
    const key = fieldSeriesKey(field);
    frameFieldMap.set(key, field);
    fieldMapsByFrame.set(frameIndex, frameFieldMap);
    if (!descriptorKeySet.has(key)) {
      descriptorKeySet.add(key);
      descriptorKeys.push(key);
    }
    if (typeof field.timeSeconds === "number" && Number.isFinite(field.timeSeconds)) {
      frameTimes.set(frameIndex, field.timeSeconds);
    }
  }
  if (!descriptorKeys.length) return null;

  const frameCount = frameIndexes.length;
  const fieldCount = descriptorKeys.length;
  const slotCount = frameCount * fieldCount;
  if (!Number.isSafeInteger(slotCount) || slotCount > 10_000_000) return null;
  let valueCount = 0;
  let tensorCount = 0;
  let vectorCount = 0;
  let sampleCount = 0;
  for (const frameIndex of frameIndexes) {
    const frameFieldMap = fieldMapsByFrame.get(frameIndex);
    for (const key of descriptorKeys) {
      const field = frameFieldMap?.get(key);
      valueCount += field?.values.length ?? 0;
      tensorCount += field?.tensorValues?.length ?? 0;
      vectorCount += field?.vectors?.length ?? 0;
      sampleCount += field?.samples?.length ?? 0;
    }
  }
  const estimatedPackedBytes = frameCount * 2 * Int32Array.BYTES_PER_ELEMENT
    + slotCount * 12 * Int32Array.BYTES_PER_ELEMENT
    + (valueCount + tensorCount + vectorCount * 3 + sampleCount * 10) * Float32Array.BYTES_PER_ELEMENT;
  if (!Number.isSafeInteger(estimatedPackedBytes) || estimatedPackedBytes > 192 * 1024 * 1024) return null;
  const frameIndexArray = new Int32Array(frameIndexes);
  const times = new Float32Array(frameCount);
  const fieldOffsets = new Int32Array(frameCount * fieldCount);
  const fieldLengths = new Int32Array(frameCount * fieldCount);
  const fieldMins = new Float32Array(frameCount * fieldCount);
  const fieldMaxes = new Float32Array(frameCount * fieldCount);
  const tensorOffsets = new Int32Array(frameCount * fieldCount);
  const tensorLengths = new Int32Array(frameCount * fieldCount);
  const vectorOffsets = new Int32Array(frameCount * fieldCount);
  const vectorLengths = new Int32Array(frameCount * fieldCount);
  const sampleOffsets = new Int32Array(frameCount * fieldCount);
  const sampleLengths = new Int32Array(frameCount * fieldCount);
  const descriptors: PackedResultPlaybackFieldDescriptor[] = [];
  let valueOffset = 0;
  let tensorOffset = 0;
  let vectorOffset = 0;
  let sampleOffset = 0;

  for (let frameOrdinal = 0; frameOrdinal < frameCount; frameOrdinal += 1) {
    const frameIndex = frameIndexes[frameOrdinal] ?? 0;
    times[frameOrdinal] = frameTimes.get(frameIndex) ?? 0;
    const frameFieldMap = fieldMapsByFrame.get(frameIndex);
    for (let fieldOrdinal = 0; fieldOrdinal < fieldCount; fieldOrdinal += 1) {
      const field = frameFieldMap?.get(descriptorKeys[fieldOrdinal]!);
      const slot = frameOrdinal * fieldCount + fieldOrdinal;
      fieldOffsets[slot] = valueOffset;
      fieldLengths[slot] = field?.values.length ?? 0;
      fieldMins[slot] = field ? Number(field.min) : 0;
      fieldMaxes[slot] = field ? Number(field.max) : 0;
      vectorOffsets[slot] = vectorOffset;
      tensorOffsets[slot] = tensorOffset;
      tensorLengths[slot] = field?.tensorValues?.length ?? 0;
      vectorLengths[slot] = field?.vectors?.length ?? 0;
      sampleOffsets[slot] = sampleOffset;
      sampleLengths[slot] = field?.samples?.length ?? 0;
      valueOffset += field?.values.length ?? 0;
      tensorOffset += field?.tensorValues?.length ?? 0;
      vectorOffset += field?.vectors?.length ?? 0;
      sampleOffset += field?.samples?.length ?? 0;
      if (frameOrdinal === 0) {
        const descriptorField = field ?? firstFieldForSeries(fieldMapsByFrame, descriptorKeys[fieldOrdinal]!);
        if (descriptorField) {
          descriptors[fieldOrdinal] = descriptorForPackedResultField(descriptorField);
        }
      }
    }
  }

  const values = new Float32Array(valueCount);
  const tensorValues = new Float32Array(tensorCount);
  const vectors = new Float32Array(vectorCount * 3);
  const sampleValues = new Float32Array(sampleCount);
  const samplePoints = new Float32Array(sampleCount * 3);
  const sampleNormals = new Float32Array(sampleCount * 3);
  const sampleVectors = new Float32Array(sampleCount * 3);
  for (let frameOrdinal = 0; frameOrdinal < frameCount; frameOrdinal += 1) {
    const frameIndex = frameIndexes[frameOrdinal] ?? 0;
    const frameFieldMap = fieldMapsByFrame.get(frameIndex);
    for (let fieldOrdinal = 0; fieldOrdinal < fieldCount; fieldOrdinal += 1) {
      const field = frameFieldMap?.get(descriptorKeys[fieldOrdinal]!);
      if (!field) continue;
      const slot = frameOrdinal * fieldCount + fieldOrdinal;
      values.set(field.values, fieldOffsets[slot]);
      if (field.tensorValues) tensorValues.set(field.tensorValues, tensorOffsets[slot]);
      const fieldVectors = field.vectors ?? [];
      const vectorOffset = vectorOffsets[slot] ?? 0;
      for (let vectorIndex = 0; vectorIndex < fieldVectors.length; vectorIndex += 1) {
        vectors.set(fieldVectors[vectorIndex] ?? [0, 0, 0], (vectorOffset + vectorIndex) * 3);
      }
      const samples = field.samples ?? [];
      const sampleOffset = sampleOffsets[slot] ?? 0;
      for (let sampleIndex = 0; sampleIndex < samples.length; sampleIndex += 1) {
        const sample = samples[sampleIndex]!;
        const targetIndex = sampleOffset + sampleIndex;
        sampleValues[targetIndex] = sample.value;
        samplePoints.set(sample.point, targetIndex * 3);
        sampleNormals.set(sample.normal, targetIndex * 3);
        sampleVectors.set(sample.vector ?? [0, 0, 0], targetIndex * 3);
      }
    }
  }

  const fieldsForFrameOrdinal = (frameOrdinal: number): ResultField[] => {
    const clampedOrdinal = Math.max(0, Math.min(frameCount - 1, frameOrdinal));
    const frameIndex = frameIndexArray[clampedOrdinal] ?? 0;
    return descriptors.map((descriptor, fieldOrdinal) => unpackFieldForSlot(
      descriptor,
      frameIndex,
      times[clampedOrdinal] ?? 0,
      clampedOrdinal * fieldCount + fieldOrdinal,
      fieldOffsets,
      fieldLengths,
      fieldMins,
      fieldMaxes,
      values,
      tensorOffsets,
      tensorLengths,
      tensorValues,
      vectorOffsets,
      vectorLengths,
      vectors,
      sampleOffsets,
      sampleLengths,
      sampleValues,
      samplePoints,
      sampleNormals,
      sampleVectors
    ));
  };

  const fieldsForFramePosition = (framePosition: number): ResultField[] => {
    if (frameCount < 2) return fieldsForFrameOrdinal(0);
    const { lowerOrdinal, upperOrdinal, blend } = interpolationOrdinalsForFramePosition(frameIndexArray, framePosition);
    if (lowerOrdinal === upperOrdinal) return fieldsForFrameOrdinal(lowerOrdinal);
    const frameIndex = framePosition;
    const timeSeconds = lerp(times[lowerOrdinal] ?? 0, times[upperOrdinal] ?? times[lowerOrdinal] ?? 0, blend);
    return descriptors.map((descriptor, fieldOrdinal) => {
      const lowerSlot = lowerOrdinal * fieldCount + fieldOrdinal;
      const upperSlot = upperOrdinal * fieldCount + fieldOrdinal;
      return unpackInterpolatedFieldForSlots(
        descriptor,
        frameIndex,
        timeSeconds,
        lowerSlot,
        upperSlot,
        blend,
        fieldOffsets,
        fieldLengths,
        fieldMins,
        fieldMaxes,
        values,
        tensorOffsets,
        tensorLengths,
        tensorValues,
        vectorOffsets,
        vectorLengths,
        vectors,
        sampleOffsets,
        sampleLengths,
        sampleValues,
        samplePoints,
        sampleNormals,
        sampleVectors
      );
    });
  };

  return {
    frameCount,
    fieldCount,
    valueCount,
    tensorCount,
    sampleCount,
    frameIndexes: frameIndexArray,
    times,
    fieldDescriptors: descriptors,
    fieldOffsets,
    fieldLengths,
    fieldMins,
    fieldMaxes,
    values,
    tensorOffsets,
    tensorLengths,
    tensorValues,
    vectorOffsets,
    vectorLengths,
    vectors,
    sampleOffsets,
    sampleLengths,
    sampleValues,
    samplePoints,
    sampleNormals,
    sampleVectors,
    estimatedBytes: frameIndexArray.byteLength + times.byteLength + fieldOffsets.byteLength + fieldLengths.byteLength + fieldMins.byteLength + fieldMaxes.byteLength + values.byteLength + tensorOffsets.byteLength + tensorLengths.byteLength + tensorValues.byteLength + vectorOffsets.byteLength + vectorLengths.byteLength + vectors.byteLength + sampleOffsets.byteLength + sampleLengths.byteLength + sampleValues.byteLength + samplePoints.byteLength + sampleNormals.byteLength + sampleVectors.byteLength,
    fieldsForFrame: (frameIndex) => {
      const ordinal = indexOfFrame(frameIndexArray, frameIndex);
      return fieldsForFrameOrdinal(ordinal >= 0 ? ordinal : 0);
    },
    fieldsForFramePosition,
    timeForFramePosition: (framePosition) => {
      const { lowerOrdinal, upperOrdinal, blend } = interpolationOrdinalsForFramePosition(frameIndexArray, framePosition);
      return lerp(times[lowerOrdinal] ?? 0, times[upperOrdinal] ?? times[lowerOrdinal] ?? 0, blend);
    }
  };
}

export function packedResultPlaybackTransferables(cache: PackedResultPlaybackCache): Transferable[] {
  return [
    cache.frameIndexes.buffer,
    cache.times.buffer,
    cache.fieldOffsets.buffer,
    cache.fieldLengths.buffer,
    cache.fieldMins.buffer,
    cache.fieldMaxes.buffer,
    cache.values.buffer,
    cache.tensorOffsets.buffer,
    cache.tensorLengths.buffer,
    cache.tensorValues.buffer,
    cache.vectorOffsets.buffer,
    cache.vectorLengths.buffer,
    cache.vectors.buffer,
    cache.sampleOffsets.buffer,
    cache.sampleLengths.buffer,
    cache.sampleValues.buffer,
    cache.samplePoints.buffer,
    cache.sampleNormals.buffer,
    cache.sampleVectors.buffer
  ];
}

export function nextLoopedResultFrameIndex(frameIndexes: number[], currentFrameIndex: number): number {
  if (!frameIndexes.length) return 0;
  const currentIndex = frameIndexes.indexOf(currentFrameIndex);
  if (currentIndex < 0) return frameIndexes[0] ?? 0;
  return frameIndexes[(currentIndex + 1) % frameIndexes.length] ?? 0;
}

export function fieldsForResultFrame(fields: ResultField[], frameIndex: number): ResultField[] {
  const normalizedFields = normalizeTransientFieldRanges(fields);
  const hasFrames = normalizedFields.some((field) => typeof field.frameIndex === "number");
  if (!hasFrames) return normalizedFields;
  return normalizedFields
    .filter((field) => (field.frameIndex ?? 0) === frameIndex)
    .map((field) => fieldWithOwnValueRange(field));
}

export function interpolatedFieldsForFramePosition(fields: ResultField[], framePosition: number): ResultField[] {
  return createResultFrameCache(fields).fieldsForFramePosition(framePosition);
}

export function normalizeTransientFieldRanges(fields: ResultField[]): ResultField[] {
  const rangesByGroup = new Map<string, { min: number; max: number; transient: boolean; type: ResultField["type"]; component?: ResultField["component"] }>();
  for (const field of fields) {
    const transient = isTransientField(field);
    if (!transient) continue;
    const key = transientFieldRangeKey(field);
    const existing = rangesByGroup.get(key) ?? { min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY, transient, type: field.type, component: field.component };
    const extent = finiteFieldExtrema(field);
    if (extent) {
      existing.min = Math.min(existing.min, extent.min);
      existing.max = Math.max(existing.max, extent.max);
    }
    rangesByGroup.set(key, existing);
  }
  return fields.map((field) => {
    if (!isTransientField(field)) return field;
    const range = rangesByGroup.get(transientFieldRangeKey(field));
    if (!range?.transient || !Number.isFinite(range.min) || !Number.isFinite(range.max)) return field;
    const normalizedRange = normalizedRangeForFieldType(range.type, range.min, range.max, range.component);
    if (field.min === normalizedRange.min && field.max === normalizedRange.max) return field;
    return {
      ...field,
      min: normalizedRange.min,
      max: normalizedRange.max
    };
  });
}

function interpolatedFieldsForCachedFramePosition(
  frameIndexes: number[],
  fieldsForFrame: (frameIndex: number) => ResultField[],
  fieldMapsByFrame: Map<number, Map<string, ResultField>>,
  framePosition: number
): ResultField[] {
  if (frameIndexes.length < 2) return fieldsForFrame(Math.round(framePosition));
  const { lowerFrame, upperFrame, blend } = interpolationBoundsForFramePosition(frameIndexes, framePosition);
  if (lowerFrame === upperFrame) return fieldsForFrame(lowerFrame);
  const lowerFields = fieldsForFrame(lowerFrame);
  const upperFieldMap = fieldMapsByFrame.get(upperFrame);
  return lowerFields.map((lowerField) => {
    const upperField = upperFieldMap?.get(fieldSeriesKey(lowerField));
    if (!upperField) return lowerField;
    return fieldWithOwnValueRange(interpolateField(lowerField, upperField, blend, framePosition));
  });
}

function interpolatedTimeForFramePosition(frameIndexes: number[], frameTimes: Map<number, number>, framePosition: number): number {
  if (!frameIndexes.length) return 0;
  if (frameIndexes.length < 2) return frameTimes.get(frameIndexes[0] ?? 0) ?? 0;
  const { lowerFrame, upperFrame, blend } = interpolationBoundsForFramePosition(frameIndexes, framePosition);
  const lowerTime = frameTimes.get(lowerFrame) ?? 0;
  const upperTime = frameTimes.get(upperFrame) ?? lowerTime;
  return lerp(lowerTime, upperTime, blend);
}

function firstFieldForSeries(fieldMapsByFrame: Map<number, Map<string, ResultField>>, key: string): ResultField | undefined {
  for (const fieldMap of fieldMapsByFrame.values()) {
    const field = fieldMap.get(key);
    if (field) return field;
  }
  return undefined;
}

function descriptorForPackedResultField(field: ResultField): PackedResultPlaybackFieldDescriptor {
  return {
    id: field.id,
    runId: field.runId,
    ...(field.variantId ? { variantId: field.variantId } : {}),
    type: field.type,
    ...(field.component ? { component: field.component } : {}),
    ...(field.modeIndex !== undefined ? { modeIndex: field.modeIndex } : {}),
    ...(field.frequencyHz !== undefined ? { frequencyHz: field.frequencyHz } : {}),
    ...(field.eigenvalue !== undefined ? { eigenvalue: field.eigenvalue } : {}),
    ...(field.scaledResidual !== undefined ? { scaledResidual: field.scaledResidual } : {}),
    location: field.location,
    units: field.units,
    ...(field.surfaceMeshRef ? { surfaceMeshRef: field.surfaceMeshRef } : {}),
    ...(field.visualizationSource ? { visualizationSource: field.visualizationSource } : {}),
    ...(field.engineeringSource ? { engineeringSource: field.engineeringSource } : {}),
    ...(field.provenance ? { provenance: field.provenance } : {})
  };
}

function indexOfFrame(frameIndexes: Int32Array, frameIndex: number): number {
  for (let index = 0; index < frameIndexes.length; index += 1) {
    if (frameIndexes[index] === frameIndex) return index;
  }
  return -1;
}

function interpolationOrdinalsForFramePosition(frameIndexes: Int32Array, framePosition: number) {
  let lowerOrdinal = 0;
  let upperOrdinal = frameIndexes.length - 1;
  for (let ordinal = 0; ordinal < frameIndexes.length; ordinal += 1) {
    const frameIndex = frameIndexes[ordinal] ?? 0;
    if (frameIndex <= framePosition) lowerOrdinal = ordinal;
    if (frameIndex >= framePosition) {
      upperOrdinal = ordinal;
      break;
    }
  }
  const lowerFrame = frameIndexes[lowerOrdinal] ?? 0;
  const upperFrame = frameIndexes[upperOrdinal] ?? lowerFrame;
  const blend = lowerFrame === upperFrame ? 0 : (framePosition - lowerFrame) / (upperFrame - lowerFrame);
  return { lowerOrdinal, upperOrdinal, blend };
}

function unpackFieldForSlot(
  descriptor: PackedResultPlaybackFieldDescriptor,
  frameIndex: number,
  timeSeconds: number,
  slot: number,
  fieldOffsets: Int32Array,
  fieldLengths: Int32Array,
  fieldMins: Float32Array,
  fieldMaxes: Float32Array,
  values: Float32Array,
  tensorOffsets: Int32Array,
  tensorLengths: Int32Array,
  tensorValues: Float32Array,
  vectorOffsets: Int32Array,
  vectorLengths: Int32Array,
  vectors: Float32Array,
  sampleOffsets: Int32Array,
  sampleLengths: Int32Array,
  sampleValues: Float32Array,
  samplePoints: Float32Array,
  sampleNormals: Float32Array,
  sampleVectors: Float32Array
): ResultField {
  const length = fieldLengths[slot] ?? 0;
  const offset = fieldOffsets[slot] ?? 0;
  const fieldValues = new Array<number>(length);
  for (let index = 0; index < length; index += 1) {
    fieldValues[index] = values[offset + index] ?? 0;
  }
  const fieldVectors = unpackVectorsForSlot(slot, vectorOffsets, vectorLengths, vectors);
  const fieldTensors = unpackFlatValuesForSlot(slot, tensorOffsets, tensorLengths, tensorValues);
  const samples = unpackSamplesForSlot(slot, sampleOffsets, sampleLengths, sampleValues, samplePoints, sampleNormals, sampleVectors);
  return {
    ...descriptor,
    id: `${descriptor.id}-frame-${frameIndex}`,
    values: fieldValues,
    min: fieldMins[slot] ?? 0,
    max: fieldMaxes[slot] ?? 0,
    frameIndex,
    timeSeconds,
    ...(fieldTensors.length ? { tensorValues: fieldTensors } : {}),
    ...(fieldVectors.length ? { vectors: fieldVectors } : {}),
    ...(samples.length ? { samples } : {})
  };
}

function unpackInterpolatedFieldForSlots(
  descriptor: PackedResultPlaybackFieldDescriptor,
  frameIndex: number,
  timeSeconds: number,
  lowerSlot: number,
  upperSlot: number,
  blend: number,
  fieldOffsets: Int32Array,
  fieldLengths: Int32Array,
  fieldMins: Float32Array,
  fieldMaxes: Float32Array,
  values: Float32Array,
  tensorOffsets: Int32Array,
  tensorLengths: Int32Array,
  tensorValues: Float32Array,
  vectorOffsets: Int32Array,
  vectorLengths: Int32Array,
  vectors: Float32Array,
  sampleOffsets: Int32Array,
  sampleLengths: Int32Array,
  sampleValues: Float32Array,
  samplePoints: Float32Array,
  sampleNormals: Float32Array,
  sampleVectors: Float32Array
): ResultField {
  const lowerLength = fieldLengths[lowerSlot] ?? 0;
  const upperLength = fieldLengths[upperSlot] ?? 0;
  // Surface-node fields must stay aligned 1:1 with surfaceMesh.nodes; pin the blended array
  // to the lower frame's node count instead of max(lower, upper) (see interpolateField).
  const count = descriptor.surfaceMeshRef ? lowerLength : Math.max(lowerLength, upperLength);
  const lowerOffset = fieldOffsets[lowerSlot] ?? 0;
  const upperOffset = fieldOffsets[upperSlot] ?? 0;
  const averaging = averagingFor(descriptor);
  const fieldValues = new Array<number>(count);
  for (let index = 0; index < count; index += 1) {
    const lowerValue = index < lowerLength ? values[lowerOffset + index] ?? 0 : values[upperOffset + index] ?? 0;
    const upperValue = index < upperLength ? values[upperOffset + index] ?? 0 : values[lowerOffset + index] ?? 0;
    fieldValues[index] = blendValues(averaging, lowerValue, upperValue, blend);
  }
  const lowerVectors = unpackVectorsForSlot(lowerSlot, vectorOffsets, vectorLengths, vectors);
  const upperVectors = unpackVectorsForSlot(upperSlot, vectorOffsets, vectorLengths, vectors);
  const fieldVectors = interpolatedVectorsForFields(lowerVectors, upperVectors, blend, descriptor.surfaceMeshRef ? lowerVectors.length : undefined);
  const lowerTensors = unpackFlatValuesForSlot(lowerSlot, tensorOffsets, tensorLengths, tensorValues);
  const upperTensors = unpackFlatValuesForSlot(upperSlot, tensorOffsets, tensorLengths, tensorValues);
  const fieldTensors = interpolateFlatValues(lowerTensors, upperTensors, blend, descriptor.surfaceMeshRef ? lowerTensors.length : undefined);
  const lowerSamples = unpackSamplesForSlot(lowerSlot, sampleOffsets, sampleLengths, sampleValues, samplePoints, sampleNormals, sampleVectors);
  const upperSamples = unpackSamplesForSlot(upperSlot, sampleOffsets, sampleLengths, sampleValues, samplePoints, sampleNormals, sampleVectors);
  const samples = lowerSamples.length && upperSamples.length ? interpolateSamples(lowerSamples, upperSamples, blend, averaging) : lowerSamples;
  return {
    ...descriptor,
    id: `${descriptor.id}-visual-${framePositionId(frameIndex)}`,
    values: fieldValues,
    min: lerp(fieldMins[lowerSlot] ?? 0, fieldMins[upperSlot] ?? fieldMins[lowerSlot] ?? 0, blend),
    max: lerp(fieldMaxes[lowerSlot] ?? 0, fieldMaxes[upperSlot] ?? fieldMaxes[lowerSlot] ?? 0, blend),
    frameIndex,
    timeSeconds,
    ...(fieldTensors.length ? { tensorValues: fieldTensors } : {}),
    ...(fieldVectors.length ? { vectors: fieldVectors } : {}),
    ...(samples.length ? { samples } : {})
  };
}

function unpackFlatValuesForSlot(slot: number, offsets: Int32Array, lengths: Int32Array, packed: Float32Array): number[] {
  const length = lengths[slot] ?? 0;
  const offset = offsets[slot] ?? 0;
  return Array.from(packed.subarray(offset, offset + length));
}

function interpolateFlatValues(lower: number[], upper: number[], blend: number, fixedLength?: number): number[] {
  const count = fixedLength ?? Math.max(lower.length, upper.length);
  const values = new Array<number>(count);
  for (let index = 0; index < count; index += 1) {
    values[index] = lerp(lower[index] ?? upper[index] ?? 0, upper[index] ?? lower[index] ?? 0, blend);
  }
  return values;
}

function unpackVectorsForSlot(
  slot: number,
  vectorOffsets: Int32Array,
  vectorLengths: Int32Array,
  vectors: Float32Array
): NonNullable<ResultField["vectors"]> {
  const length = vectorLengths[slot] ?? 0;
  const offset = vectorOffsets[slot] ?? 0;
  const fieldVectors: NonNullable<ResultField["vectors"]> = [];
  for (let index = 0; index < length; index += 1) {
    const vectorOffset = (offset + index) * 3;
    fieldVectors.push([
      vectors[vectorOffset] ?? 0,
      vectors[vectorOffset + 1] ?? 0,
      vectors[vectorOffset + 2] ?? 0
    ]);
  }
  return fieldVectors;
}

function unpackSamplesForSlot(
  slot: number,
  sampleOffsets: Int32Array,
  sampleLengths: Int32Array,
  sampleValues: Float32Array,
  samplePoints: Float32Array,
  sampleNormals: Float32Array,
  sampleVectors: Float32Array
): NonNullable<ResultField["samples"]> {
  const length = sampleLengths[slot] ?? 0;
  const offset = sampleOffsets[slot] ?? 0;
  const samples: NonNullable<ResultField["samples"]> = [];
  for (let index = 0; index < length; index += 1) {
    const sampleIndex = offset + index;
    const pointOffset = sampleIndex * 3;
    const vector: [number, number, number] = [
      sampleVectors[pointOffset] ?? 0,
      sampleVectors[pointOffset + 1] ?? 0,
      sampleVectors[pointOffset + 2] ?? 0
    ];
    samples.push({
      point: [
        samplePoints[pointOffset] ?? 0,
        samplePoints[pointOffset + 1] ?? 0,
        samplePoints[pointOffset + 2] ?? 0
      ],
      normal: [
        sampleNormals[pointOffset] ?? 0,
        sampleNormals[pointOffset + 1] ?? 0,
        sampleNormals[pointOffset + 2] ?? 0
      ],
      value: sampleValues[sampleIndex] ?? 0,
      vector
    });
  }
  return samples;
}

function framePositionId(framePosition: number): string {
  return Number.isInteger(framePosition) ? String(framePosition) : framePosition.toFixed(3);
}

function interpolationBoundsForFramePosition(frameIndexes: number[], framePosition: number) {
  let lowerFrame = frameIndexes[0]!;
  let upperFrame = frameIndexes[frameIndexes.length - 1]!;
  for (const frameIndex of frameIndexes) {
    if (frameIndex <= framePosition) lowerFrame = frameIndex;
    if (frameIndex >= framePosition) {
      upperFrame = frameIndex;
      break;
    }
  }
  const blend = lowerFrame === upperFrame ? 0 : (framePosition - lowerFrame) / (upperFrame - lowerFrame);
  return { lowerFrame, upperFrame, blend };
}

export function fieldWithOwnValueRange(field: ResultField): ResultField {
  if (typeof field.frameIndex === "number") return field;
  const valueExtent = finiteExtrema(field.values);
  const sampleExtent = finiteExtrema(field.samples ?? [], (sample) => sample.value);
  if (!valueExtent && !sampleExtent) return field;
  const min = Math.min(valueExtent?.min ?? Number.POSITIVE_INFINITY, sampleExtent?.min ?? Number.POSITIVE_INFINITY);
  const max = Math.max(valueExtent?.max ?? Number.NEGATIVE_INFINITY, sampleExtent?.max ?? Number.NEGATIVE_INFINITY);
  return {
    ...field,
    min,
    max
  };
}

function transientFieldRangeKey(field: ResultField): string {
  return semanticResultFieldKey(field);
}

function isTransientField(field: ResultField): boolean {
  return typeof field.frameIndex === "number" && typeof field.timeSeconds === "number";
}

function finiteFieldExtrema(field: ResultField): FiniteExtrema | null {
  const valueExtent = finiteExtrema(field.values);
  const sampleExtent = finiteExtrema(field.samples ?? [], (sample) => sample.value);
  const storedExtent = finiteExtrema([field.min, field.max]);
  if (!valueExtent && !sampleExtent && !storedExtent) return null;
  return {
    min: Math.min(valueExtent?.min ?? Number.POSITIVE_INFINITY, sampleExtent?.min ?? Number.POSITIVE_INFINITY, storedExtent?.min ?? Number.POSITIVE_INFINITY),
    max: Math.max(valueExtent?.max ?? Number.NEGATIVE_INFINITY, sampleExtent?.max ?? Number.NEGATIVE_INFINITY, storedExtent?.max ?? Number.NEGATIVE_INFINITY)
  };
}

function normalizedRangeForFieldType(type: ResultField["type"], min: number, max: number, component?: ResultField["component"]): { min: number; max: number } {
  if (type === "velocity" || type === "acceleration") {
    const bound = Math.max(Math.abs(min), Math.abs(max));
    return { min: -bound, max: bound };
  }
  if ((type === "stress" && component !== "principal_max" && component !== "principal_min") || (type === "displacement" && min >= 0)) {
    return { min: 0, max };
  }
  return { min, max };
}

function fieldSeriesKey(field: ResultField): string {
  return semanticResultFieldKey(field);
}

function interpolateField(lowerField: ResultField, upperField: ResultField, blend: number, framePosition: number): ResultField {
  // Surface-node fields must stay aligned 1:1 with surfaceMesh.nodes. Interpolating to
  // max(lower, upper) length would break that alignment if one frame ever carried a
  // mismatched array, so pin the blended arrays to the lower frame's node count.
  const targetLength = lowerField.surfaceMeshRef ? lowerField.values.length : undefined;
  const averaging = averagingFor(lowerField);
  const vectors = interpolatedVectorsForFields(lowerField.vectors ?? [], upperField.vectors ?? [], blend, lowerField.surfaceMeshRef ? lowerField.vectors?.length ?? 0 : undefined);
  const tensorValues = lowerField.tensorValues?.length && upperField.tensorValues?.length
    ? interpolateNumbers(lowerField.tensorValues, upperField.tensorValues, blend, lowerField.surfaceMeshRef ? lowerField.tensorValues.length : undefined)
    : lowerField.tensorValues;
  return {
    ...lowerField,
    id: `${lowerField.id}-visual-${framePosition.toFixed(3)}`,
    values: interpolateNumbers(lowerField.values, upperField.values, blend, targetLength, averaging),
    min: lerp(lowerField.min, upperField.min, blend),
    max: lerp(lowerField.max, upperField.max, blend),
    frameIndex: framePosition,
    timeSeconds: lerp(lowerField.timeSeconds ?? 0, upperField.timeSeconds ?? lowerField.timeSeconds ?? 0, blend),
    ...(tensorValues?.length ? { tensorValues } : {}),
    ...(vectors.length ? { vectors } : {}),
    ...(lowerField.samples?.length && upperField.samples?.length
      ? { samples: interpolateSamples(lowerField.samples, upperField.samples, blend, averaging) }
      : {})
  };
}

function interpolateNumbers(lowerValues: number[], upperValues: number[], blend: number, targetLength?: number, averaging = DIRECT_AVERAGING): number[] {
  const count = targetLength ?? Math.max(lowerValues.length, upperValues.length);
  return Array.from({ length: count }, (_, index) => blendValues(averaging, lowerValues[index] ?? upperValues[index] ?? 0, upperValues[index] ?? lowerValues[index] ?? 0, blend));
}

function interpolateSamples(lowerSamples: NonNullable<ResultField["samples"]>, upperSamples: NonNullable<ResultField["samples"]>, blend: number, averaging: ResultAveraging): NonNullable<ResultField["samples"]> {
  return lowerSamples.map((lowerSample, index) => {
    const upperSample = upperSamples[index];
    if (!upperSample) return lowerSample;
    return {
      ...lowerSample,
      value: blendValues(averaging, lowerSample.value, upperSample.value, blend),
      vector: interpolateVector(lowerSample.vector, upperSample.vector, blend)
    };
  });
}

function interpolatedVectorsForFields(
  lowerVectors: NonNullable<ResultField["vectors"]>,
  upperVectors: NonNullable<ResultField["vectors"]>,
  blend: number,
  targetLength?: number
): NonNullable<ResultField["vectors"]> {
  if (!lowerVectors.length && !upperVectors.length) return [];
  const count = targetLength ?? Math.max(lowerVectors.length, upperVectors.length);
  return Array.from({ length: count }, (_, index) => interpolateVector(
    lowerVectors[index] ?? upperVectors[index],
    upperVectors[index] ?? lowerVectors[index],
    blend
  ));
}

function interpolateVector(lowerVector: [number, number, number] | undefined, upperVector: [number, number, number] | undefined, blend: number): [number, number, number] {
  const lower = lowerVector ?? [0, 0, 0];
  const upper = upperVector ?? [0, 0, 0];
  return [
    lerp(lower[0], upper[0], blend),
    lerp(lower[1], upper[1], blend),
    lerp(lower[2], upper[2], blend)
  ];
}

/** This runs for every value of every frame that is played, so fields that need no conversion skip it. */
function blendValues(averaging: ResultAveraging, lower: number, upper: number, blend: number): number {
  return averaging === DIRECT_AVERAGING ? lerp(lower, upper, blend) : averaging.fromMean(lerp(averaging.toMean(lower), averaging.toMean(upper), blend));
}

function lerp(left: number, right: number, blend: number): number {
  return left + (right - left) * Math.max(0, Math.min(1, blend));
}

/**
 * Legend ticks and probe markers share the KPI formatter so one quantity never
 * prints as `1.47029` in the legend and `1.47` on the card beside it.
 */
export function formatResultValue(value: number) {
  if (!Number.isFinite(value)) return String(value);
  return formatDisplayNumber(value);
}

export const SAFETY_FACTOR_DISPLAY_CAP = 10000;
export const SAFETY_FACTOR_DISPLAY_FLOOR = 0.01;

type SolverResultBundle = {
  summary?: ResultSummary | null;
  fields: ResultField[];
};

/**
 * Core solves return surface-node fields for stress and displacement, but the
 * safety-factor field is element-located with no surfaceMeshRef. Without a
 * surface-node safety field the viewer falls back to the heuristic sample
 * rendering when the user switches to Safety factor mode, so the displayed
 * geometry would no longer match the solver mesh. Derive the missing surface
 * field from the surface stress field and the solver-reported yield point
 * (yield = maxStress x minSafetyFactor for linear results).
 */
export function withDerivedSurfaceSafetyFactorFields(results: SolverResultBundle): ResultField[] {
  const fields = results.fields;
  if (!results.summary || !isStructuralResultSummary(results.summary)) return fields;
  const yieldMpa = solverYieldStressMpa(results.summary);
  if (!yieldMpa) return fields;
  const surfaceStressFields = fields.filter((field) =>
    field.type === "stress" &&
    stressComponentForField(field) === "von_mises" &&
    field.location === "node" &&
    typeof field.surfaceMeshRef === "string" &&
    field.values.length > 0);
  if (!surfaceStressFields.length) return fields;
  const derived: ResultField[] = [];
  for (const stressField of surfaceStressFields) {
    const frameIndex = stressField.frameIndex;
    const alreadyPresent = fields.some((field) =>
      field.type === "safety_factor" &&
      field.location === "node" &&
      field.surfaceMeshRef === stressField.surfaceMeshRef &&
      (field.frameIndex ?? 0) === (frameIndex ?? 0));
    if (alreadyPresent) continue;
    const values = stressField.values.map((stress) => clampSafetyFactor(yieldMpa / Math.max(Math.abs(stress), 1e-9)));
    const extent = finiteExtrema(values) ?? { min: 0, max: 0 };
    derived.push({
      id: frameIndex === undefined ? `${stressField.id}-derived-safety-factor` : `${stressField.id}-derived-safety-factor-frame-${frameIndex}`,
      runId: stressField.runId,
      type: "safety_factor",
      location: "node",
      values,
      min: extent.min,
      max: extent.max,
      units: "ratio",
      surfaceMeshRef: stressField.surfaceMeshRef,
      ...(frameIndex === undefined ? {} : { frameIndex }),
      ...(stressField.timeSeconds === undefined ? {} : { timeSeconds: stressField.timeSeconds }),
      ...(stressField.provenance ? { provenance: stressField.provenance } : {})
    });
  }
  return derived.length ? [...fields, ...derived] : fields;
}

function clampSafetyFactor(value: number): number {
  if (!Number.isFinite(value)) return SAFETY_FACTOR_DISPLAY_CAP;
  return Math.min(SAFETY_FACTOR_DISPLAY_CAP, Math.max(SAFETY_FACTOR_DISPLAY_FLOOR, value));
}

function solverYieldStressMpa(summary: StructuralResultSummary | null | undefined): number | null {
  const maxStress = Number(summary?.maxStress);
  const safetyFactor = Number(summary?.safetyFactor);
  if (!Number.isFinite(maxStress) || maxStress <= 0) return null;
  if (!Number.isFinite(safetyFactor) || safetyFactor <= 0) return null;
  return maxStress * safetyFactor;
}

export type SolverMeshSummary = {
  nodes: number;
  elements: number;
  warnings: string[];
  source: "core_solver";
};

/**
 * Extract the actual solver mesh statistics from a result payload. Core solves
 * report node/element counts in a "core-solve-diagnostics" diagnostics entry;
 * local adapter solves report them in artifacts.meshStatistics. Preset mesh
 * summaries are planning estimates and should be replaced by these counts in
 * the results view whenever they are available.
 */
export function solverMeshSummaryFromResults(results: {
  summary?: { diagnostics?: unknown } | null;
  diagnostics?: unknown;
  artifacts?: { meshStatistics?: unknown } | null;
}): SolverMeshSummary | null {
  const fromArtifacts = meshCountsFromUnknown(results.artifacts?.meshStatistics);
  if (fromArtifacts) return { ...fromArtifacts, warnings: [], source: "core_solver" };
  const diagnosticEntries = [
    ...(Array.isArray(results.diagnostics) ? results.diagnostics : []),
    ...(Array.isArray(results.summary?.diagnostics) ? results.summary.diagnostics : [])
  ].flat();
  for (const entry of diagnosticEntries) {
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as { id?: unknown; nodeCount?: unknown; elementCount?: unknown };
    if (candidate.id !== "core-solve-diagnostics") continue;
    const counts = meshCountsFromUnknown({ nodes: candidate.nodeCount, elements: candidate.elementCount });
    if (counts) return { ...counts, warnings: [], source: "core_solver" };
  }
  return null;
}

function meshCountsFromUnknown(value: unknown): { nodes: number; elements: number } | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as { nodes?: unknown; elements?: unknown };
  const nodes = Number(candidate.nodes);
  const elements = Number(candidate.elements);
  if (!Number.isInteger(nodes) || nodes <= 0 || !Number.isInteger(elements) || elements <= 0) return null;
  return { nodes, elements };
}
