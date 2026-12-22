import { isResultFieldType, StressComponentSchema, type ResultVolumeMesh, type ResultVolumeState } from "@openfea/schema";
import type { LocalResultBundle } from "./projectFile";

/**
 * Values inside the part as a project file holds them. Typed arrays have no
 * JSON form, so each one is the base64 of its little-endian bytes. Versions
 * that do not know the field ignore it.
 */
export interface FileResultVolume {
  version: 1;
  nodesPerElement: 4 | 10;
  nodePositions: string;
  connectivity: string;
  yieldStrengths?: string;
  states: FileVolumeState[];
}

interface FileVolumeState {
  /** Absent for a result without load cases. */
  variantId?: string;
  frameIndex?: number;
  modeIndex?: number;
  displacement?: string;
  fields: Array<{ type: string; component?: string; units: string; values: string }>;
}

/** A file is read into memory as one string, so more than this is left out and needs a new run. */
export const MAX_FILE_VOLUME_BYTES = 24e6;

/** The bundle without values inside the part, for storage that holds JSON only. */
export function withoutVolume<Holder extends VolumeHolder>(holder: Holder): Holder {
  const { volumeMesh, volumeStates, volume, ...rest } = holder;
  if (!volumeMesh && !volumeStates && !volume && !rest.variants?.some((variant) => variant.volumeStates)) return holder;
  return { ...rest, ...(rest.variants ? { variants: rest.variants.map(withoutVolume) } : {}) } as Holder;
}

/** A result bundle, or one load case of it. */
export type VolumeHolder = Partial<Pick<LocalResultBundle, "volumeMesh" | "volumeStates" | "volume" | "variants">>;

/** The bundle as a project file holds it, with the values inside the part when they are small enough. */
export function withFileVolume<Bundle extends LocalResultBundle>(bundle: Bundle, limit = MAX_FILE_VOLUME_BYTES): Bundle {
  const { volumeMesh, volumeStates, variants } = bundle;
  const bare = withoutVolume(bundle);
  if (!volumeMesh) return bare;
  const byVariant = variants?.flatMap(({ id, volumeStates: states }) => (states ?? []).map((state) => ({ variantId: id, state })));
  const states = byVariant?.length ? byVariant : (volumeStates ?? []).map((state) => ({ variantId: undefined, state }));
  const arrays = [volumeMesh.nodePositions, volumeMesh.connectivity, volumeMesh.yieldStrengths, ...states.flatMap(({ state }) => stateArrays(state))];
  if (!states.length || arrays.reduce((total, array) => total + (array?.byteLength ?? 0), 0) > limit) return bare;
  return {
    ...bare,
    volume: {
      version: 1,
      nodesPerElement: volumeMesh.nodesPerElement,
      nodePositions: encode(volumeMesh.nodePositions),
      connectivity: encode(volumeMesh.connectivity),
      ...(volumeMesh.yieldStrengths ? { yieldStrengths: encode(volumeMesh.yieldStrengths) } : {}),
      states: states.map(({ variantId, state: { frameIndex, modeIndex, displacement, fields } }) => ({
        ...(variantId !== undefined ? { variantId } : {}),
        ...(frameIndex !== undefined ? { frameIndex } : {}),
        ...(modeIndex !== undefined ? { modeIndex } : {}),
        ...(displacement ? { displacement: encode(displacement) } : {}),
        fields: fields.map(({ type, component, units, values }) => ({ type, ...(component ? { component } : {}), units, values: encode(values) }))
      }))
    }
  };
}

/** Puts the values of a file back into its bundle. Values that do not fit their mesh are left out, not repaired. */
export function withReadVolume(bundle: LocalResultBundle, stored: unknown): LocalResultBundle {
  const volume = readVolume(stored);
  if (!volume) return bundle;
  const { mesh, states } = volume;
  const statesOf = (variantId: string | undefined) => states.filter((entry) => entry.variantId === variantId).map((entry) => entry.state);
  const variants = bundle.variants?.map((variant) => {
    const own = statesOf(variant.id);
    return own.length ? { ...variant, volumeStates: own } : variant;
  });
  const shown = variants?.find((variant) => variant.id === bundle.activeVariantId)?.volumeStates ?? statesOf(undefined);
  return { ...bundle, ...(variants ? { variants } : {}), volumeMesh: mesh, volumeStates: shown };
}

/** Every buffer of the volume, once each, to hand over instead of copying. */
export function volumeBuffers({ volumeMesh, volumeStates, variants }: Pick<LocalResultBundle, "volumeMesh" | "volumeStates" | "variants">): ArrayBuffer[] {
  const states = [...(volumeStates ?? []), ...(variants ?? []).flatMap((variant) => variant.volumeStates ?? [])];
  const arrays = [volumeMesh?.nodePositions, volumeMesh?.connectivity, volumeMesh?.yieldStrengths, ...states.flatMap(stateArrays)];
  return [...new Set(arrays.flatMap((array) => (array ? [array.buffer as ArrayBuffer] : [])))];
}

function stateArrays({ displacement, fields }: ResultVolumeState): Array<Float32Array | undefined> {
  return [displacement, ...fields.map((field) => field.values)];
}

function readVolume(stored: unknown): { mesh: ResultVolumeMesh; states: Array<{ variantId?: string; state: ResultVolumeState }> } | null {
  const file = stored as Partial<FileResultVolume> | null | undefined;
  if (!file || typeof file !== "object" || file.version !== 1 || !Array.isArray(file.states)) return null;
  const { nodesPerElement } = file;
  if (nodesPerElement !== 4 && nodesPerElement !== 10) return null;
  try {
    const nodePositions = new Float32Array(decode(file.nodePositions));
    const connectivity = new Uint32Array(decode(file.connectivity));
    const nodeCount = nodePositions.length / 3;
    const floats = (encoded: unknown, length: number) => {
      const values = new Float32Array(decode(encoded));
      if (values.length !== length || !values.every(Number.isFinite)) throw new Error("Values do not fit the mesh.");
      return values;
    };
    if (!Number.isInteger(nodeCount) || !nodePositions.every(Number.isFinite) || connectivity.length % nodesPerElement !== 0 || !connectivity.every((node) => node < nodeCount)) return null;
    const states = file.states.map(({ variantId, frameIndex, modeIndex, displacement, fields }) => ({
      ...(typeof variantId === "string" ? { variantId } : {}),
      state: {
        ...(Number.isInteger(frameIndex) ? { frameIndex } : {}),
        ...(Number.isInteger(modeIndex) ? { modeIndex } : {}),
        ...(displacement !== undefined ? { displacement: floats(displacement, nodeCount * 3) } : {}),
        fields: fields.flatMap(({ type, component, units, values }) => (isResultFieldType(type) && typeof units === "string"
          ? [{ type, component: StressComponentSchema.optional().parse(component), units, values: floats(values, nodeCount) }]
          : []))
      }
    }));
    return {
      mesh: { nodePositions, connectivity, nodesPerElement, ...(file.yieldStrengths !== undefined ? { yieldStrengths: floats(file.yieldStrengths, nodeCount) } : {}) },
      states
    };
  } catch {
    return null;
  }
}

const ENCODE_CHUNK_BYTES = 0x6000;

function encode(values: Float32Array | Uint32Array): string {
  const bytes = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
  const parts: string[] = [];
  // Whole groups of three bytes, so the parts join without padding between them.
  for (let at = 0; at < bytes.length; at += ENCODE_CHUNK_BYTES) parts.push(btoa(String.fromCharCode(...bytes.subarray(at, at + ENCODE_CHUNK_BYTES))));
  return parts.join("");
}

function decode(encoded: unknown): ArrayBuffer {
  if (typeof encoded !== "string") throw new Error("Encoded values are missing.");
  const text = atob(encoded);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index);
  return bytes.buffer;
}
