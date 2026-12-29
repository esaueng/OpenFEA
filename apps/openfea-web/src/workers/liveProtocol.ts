import type { UnitField } from "@openfea/solver-cpu";
import type { CustomMaterial, DisplayModel, Study } from "@openfea/schema";
import type { SolverSurfaceMesh } from "@openfea/core";
import type { ElementDistances } from "../stressRegions";

export type { UnitField };

/** Unit loads to solve, for an answer that follows a load while it is pulled. */
export interface LiveRequest {
  id: number;
  /** Stands for all that decides the stiffness. While it stays the same, one factorization serves every request. */
  stiffnessKey: string;
  /** The study with the wanted unit loads in the place of its loads. */
  study: Study;
  /** The study itself: its loads decide how strong and stiff a printed part is. */
  loadedAs: Study;
  displayModel: DisplayModel;
  customMaterials: CustomMaterial[];
  /** Most unknowns that are worth keeping a factorization of. */
  maxUnknowns: number;
}

export type OpenRegionId = "corner" | "held_edge";

/** What the figures need to know of the part besides the fields. */
export interface LivePart {
  surfaceMesh: Pick<SolverSurfaceMesh, "nodes" | "nodeMap">;
  unknowns: number;
  /** The element of each entry of `UnitField.cornerStress`. */
  elementOfCorner: Uint32Array;
  /** Yield strength of each element in MPa; zero where its material has none. */
  strengths: Float64Array;
  /** For each element whether it lies at a sharp corner, at a held edge or in the rest. */
  regions: Uint8Array;
  /** How far the elements are from each kind of place whose stress can be left out. */
  distances: Partial<Record<OpenRegionId, Omit<ElementDistances, "shownFromMm" | "leftOutPastMm">>>;
}

/** In the order of `LivePart.regions`. */
export const LIVE_REGIONS = ["rest", "corner", "held_edge"] as const;

/** `nonlinear` loads cannot be added up, and `too_large` a part is not worth its memory. */
export type LiveRefusal = "nonlinear" | "too_large" | "failed";

export type LiveSolved = {
  /** One for each load of the request, in its order. */
  fields: UnitField[];
  /** With the first request for a stiffness. */
  part?: LivePart;
  /** What the prescribed displacements do, with the first request and where there are any. */
  base?: UnitField;
};

export type LiveOutcome = ({ ok: true } & LiveSolved) | { ok: false; refusal: LiveRefusal; message: string };
export type LiveResponse = { id: number } & LiveOutcome;
