import type { ResultVolumeState } from "@openfea/schema";
import type { LocalResultBundle } from "./projectFile";

/** The bundle without values inside the part, for storage that holds JSON only. */
export function withoutVolume<Holder extends VolumeHolder>(holder: Holder): Holder {
  const { volumeMesh, volumeStates, volume, ...rest } = holder;
  if (!volumeMesh && !volumeStates && !volume && !rest.variants?.some((variant) => variant.volumeStates)) return holder;
  return { ...rest, ...(rest.variants ? { variants: rest.variants.map(withoutVolume) } : {}) } as Holder;
}

/** A result bundle, or one load case of it. */
export type VolumeHolder = Partial<Pick<LocalResultBundle, "volumeMesh" | "volumeStates" | "volume" | "variants">>;

/** Every buffer of the volume, once each, to hand over instead of copying. */
export function volumeBuffers({ volumeMesh, volumeStates, variants }: Pick<LocalResultBundle, "volumeMesh" | "volumeStates" | "variants">): ArrayBuffer[] {
  const states = [...(volumeStates ?? []), ...(variants ?? []).flatMap((variant) => variant.volumeStates ?? [])];
  const arrays = [volumeMesh?.nodePositions, volumeMesh?.connectivity, volumeMesh?.yieldStrengths, ...states.flatMap(stateArrays)];
  return [...new Set(arrays.flatMap((array) => (array ? [array.buffer as ArrayBuffer] : [])))];
}

export function stateArrays({ displacement, fields }: ResultVolumeState): Array<Float32Array | undefined> {
  return [displacement, ...fields.map((field) => field.values)];
}
