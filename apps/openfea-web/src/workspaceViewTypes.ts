import type { PackedPreparedPlaybackCache } from "./resultPlaybackCache";
import type { ResultFieldType } from "@openfea/schema/analysisTypes";
import type { Load, ResultPeakLocation } from "@openfea/schema";
import type { ResultProbeAnchor } from "./resultSelection";
export type { StressComponent } from "@openfea/schema";

export type ViewMode = "model" | "mesh" | "results";
export type ResultMode = ResultFieldType;
/** A place on the part that a picture of one result names. */
export interface ResultMark {
  resultMode: ResultMode;
  label: string;
  location: ResultPeakLocation;
}
export type ThemeMode = "dark" | "light";
export type ProjectionMode = "perspective" | "orthographic";
export type PrintLayerOrientation = "x" | "y" | "z";
export type SectionPlaneAxis = "x" | "y" | "z";

export interface SectionPlaneState {
  enabled: boolean;
  axis: SectionPlaneAxis;
  /** Plane position from the selected model-bound minimum (0) to maximum (1). */
  offset: number;
  flipped: boolean;
}

export const DEFAULT_SECTION_PLANE: SectionPlaneState = {
  enabled: false,
  axis: "x",
  offset: 0.5,
  flipped: false
};

export interface PayloadObjectSelection {
  id: string;
  label: string;
  center: [number, number, number];
  volumeM3?: number;
  volumeSource?: "mesh" | "step" | "bounds-fallback" | "manual";
  volumeStatus?: "available" | "estimated" | "unknown";
}

export interface ViewerLoadMarker {
  id: string;
  faceId: string;
  point?: [number, number, number];
  payloadObject?: PayloadObjectSelection;
  type: Load["type"];
  /** Absent as long as nobody has given the load a size. */
  value?: number;
  /** The load takes its values from another study, so `value` is not used. */
  fromStudy?: boolean;
  units: string;
  direction: [number, number, number];
  directionLabel: string;
  labelIndex: number;
  /** Label stored at creation (`L3`); absent on loads created before labels were persisted. */
  label?: string;
  stackIndex: number;
  /** Its form is open. */
  edited?: boolean;
  /** How many times its length the arrow is pulled to. */
  stretch?: number;
  /** How many times its length the arrow is where the load is as large as the goal allows. */
  holdsToStretch?: number;
  /** What the shown load case multiplies the load by. Over a result always, else where it is not 1. */
  factor?: number;
  /** The shown load case does not have it. */
  isOutOfCase?: boolean;
}

/** Where the card of the picked faces stands, and what else the click there met. */
export interface FaceCardPlace {
  /** In display coordinates, on the part without load. */
  at: [number, number, number];
  /** The faces behind the picked one, from the front to the back. */
  behind: readonly string[];
  /** The same place on the result, when its value can be read there. */
  probe?: ResultProbeAnchor;
  /** The next picked faces join these, or leave them. The card waits until they are all picked. */
  adding?: boolean;
}

export interface ViewerSupportMarker {
  id: string;
  /** The first of the faces it holds. */
  faceId: string;
  faceIds: string[];
  type: string;
  displayLabel: string;
  label: string;
  stackIndex: number;
}

export interface ResultPlaybackFrameSnapshot {
  cache: PackedPreparedPlaybackCache;
  framePosition: number;
}

export interface ResultPlaybackFrameController {
  subscribe: (listener: (snapshot: ResultPlaybackFrameSnapshot) => void) => () => void;
  getSnapshot: () => ResultPlaybackFrameSnapshot | null;
}
