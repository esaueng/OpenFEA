import { classifyResultProvenance } from "@openfea/schema";
import { surfaceDeformation, type DeformationScaleMode } from "../../resultDeformation";
import type { ComparedPicture } from "../../state/comparePictures";
import type { ComparedSideId } from "../../state/comparison";
import type { ShownComparison } from "../../state/readComparison";
import { createSelector } from "../../state/store";
import { sessionOf, type WorkspaceState } from "../../state/workspaceState";
import { DEFAULT_SECTION_PLANE } from "../../workspaceViewTypes";
import { placesNotJudged } from "../viewer/results/notJudged";
import type { CadViewerProps } from "../viewer/viewerTypes";

/** What the viewer shows of a comparison. */
export interface ComparedView {
  shown: ShownComparison;
  alone: ComparedSideId | null;
  /** The side that the viewer draws as its own result. It is the shown run where that is one of the two, so that its surface stays. */
  own: ComparedSideId;
}

/** Which side the canvas of the scene shows, and whether the right one stands beside it. */
export function placesOf({ shown, alone }: ComparedView, isNarrow: boolean): { inScene: ComparedSideId; isSplit: boolean } {
  if (isNarrow || alone) return { inScene: alone ?? "left", isSplit: false };
  return { inScene: shown.left.picture || !shown.right.picture ? "left" : "right", isSplit: true };
}

const ignore = () => undefined;

/** Nothing of the study can be picked or edited, and its loads and probes are those of another picture. */
const NOTHING_TO_EDIT = {
  viewMode: "results",
  resultsEligible: true,
  activeStep: "results",
  stressComponent: "von_mises",
  sectionPlane: DEFAULT_SECTION_PLANE,
  showDimensions: false,
  selectedFaceId: null,
  additionalSelectedFaceIds: [],
  assignedFaceTints: [],
  selectedPayloadObject: null,
  payloadObjectSelectionMode: false,
  highlightedBodyId: null,
  faceCard: null,
  boxedEntry: null,
  resultPlaybackPlaying: false,
  resultPlaybackBufferCache: null,
  resultPlaybackFrameController: undefined,
  resultVolumeField: undefined,
  colorScaleControl: undefined,
  resultPeaks: undefined,
  resultPeakLocations: undefined,
  resultProbes: [],
  loadMarkers: [],
  supportMarkers: [],
  freeBodies: undefined,
  onSelectFace: ignore,
  onViewerMiss: ignore,
  onOpenEntry: ignore,
  onAddResultProbe: undefined,
  onToggleDimensions: undefined,
  onSectionPlaneChange: undefined
} satisfies Partial<CadViewerProps>;

export const comparedView = createSelector(
  (state: WorkspaceState) => [state.comparison!.shown, state.comparison!.alone, sessionOf(state)?.data?.surfaceMesh, state.viewer.deformationScaleMode, state.viewer.stressExaggeration] as const,
  (shown, alone, surfaceOnScreen, scaleMode, stressExaggeration) => {
    const isOnScreen = (side: ComparedSideId) => shown[side].picture?.data.surfaceMesh === surfaceOnScreen;
    const own: ComparedSideId = shown.right.picture && (isOnScreen("right") || !shown.left.picture || !isOnScreen("left")) ? "right" : "left";
    const picture = shown[own].picture;
    return {
      ...NOTHING_TO_EDIT,
      compared: { shown, alone, own } satisfies ComparedView,
      resultMode: shown.mode,
      resultFields: picture?.fields ?? [],
      surfaceMesh: picture?.data.surfaceMesh,
      resultColorScale: shown.scale,
      resultMarks: picture?.mark ? [picture.mark] : [],
      notJudgedWithin: picture?.notJudgedWithin,
      deformationScaleMode: oneScale(shown, scaleMode, stressExaggeration)
    } satisfies Partial<CadViewerProps>;
  }
);

/** The same factor for both. It is the one that bends neither further than a single result would be. */
function oneScale({ left, right, displacementPeak }: ShownComparison, mode: DeformationScaleMode, emphasis: number): DeformationScaleMode {
  if (mode !== "fit") return mode;
  const factors = [left.picture, right.picture].flatMap((picture) => (picture && factorOf(picture)) ?? []);
  return factors.length ? { factor: Math.min(...factors) } : mode;

  function factorOf({ data, fields }: ComparedPicture): number | null {
    const displacementField = fields.find(({ type }) => type === "displacement");
    return surfaceDeformation({ surfaceMesh: data.surfaceMesh!, displacementField, displacementPeakMagnitude: displacementPeak, emphasis, showDeformed: true, mode: "fit" }).factor;
  }
}

/** The places that are hatched in either picture. */
export const placesLeftOut = ({ left, right }: ShownComparison) => [...new Set([left.picture, right.picture].flatMap((picture) => (picture ? placesNotJudged(picture.notJudgedWithin, picture.data.surfaceMesh!) : [])))];

/** Both sides are computed. One can have come with a file, which cannot be proven. A marked stress can be above its average at the node. */
export function originOf({ left, right, mode }: ShownComparison): string {
  const isFromFile = [left, right].some(({ fromFile, picture }) => fromFile || (picture && classifyResultProvenance(picture.data.summary.provenance) === "imported_file"));
  const values = [...(isFromFile ? [] : ["computed"]), ...(mode === "stress" ? ["averaged at the nodes"] : []), "one scale for both"].join(", ");
  return `${values.charAt(0).toUpperCase()}${values.slice(1)}`;
}
