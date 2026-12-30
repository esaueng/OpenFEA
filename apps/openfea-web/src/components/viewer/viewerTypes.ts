import type { DisplayFace, DisplayModel, ResultField, ResultPeakLocation, ResultRenderBounds } from "@openfea/schema";
import type { ThreeEvent } from "@react-three/fiber";
import type { ReactNode } from "react";
import type { RotationAxis } from "../../modelOrientation";
import type { SolverSurfaceMesh } from "../../projectFile";
import type { LeftOutWithin } from "../../state/answer";
import type { ResolvedResultColorScale } from "../../resultColorScale";
import type { DeformationScaleMode } from "../../resultDeformation";
import type { PackedPreparedPlaybackCache } from "../../resultPlaybackCache";
import type { ResultProbeAnchor, ResultProbePin } from "../../resultSelection";
import type { FreeBody } from "../../setupFindings";
import type { SnapResult } from "../../snapping/types";
import type { UnitSystem } from "../../unitDisplay";
import type { FaceCardPlace, PayloadObjectSelection, PrintLayerOrientation, ProjectionMode, ResultMark, ResultMode, ResultPlaybackFrameController, SectionPlaneState, StressComponent, ThemeMode, ViewerLoadMarker, ViewerSupportMarker, ViewMode } from "../../workspaceViewTypes";
import type { ResultColorScaleControl } from "../../state/colorScale";
import type { EntryRef } from "../../state/entryCommands";
import type { EntryKind } from "../../state/outline";
import type { StepId } from "../../state/steps";
import type { ComparedView } from "../compare/comparedView";
import type { LegendScaleActions } from "./legend/LegendScaleControls";
import type { SafetyFactorLegendBasis } from "./legend/legendMath";
import type { ResultVolumeField } from "./results/volumeSection";
import type { ArrowPull } from "./PullControls";
import type { FacePick } from "./selection";

export interface CadViewerProps extends Partial<LegendScaleActions> {
  /** Two results, one of which is given as the result of the viewer. */
  compared?: ComparedView;
  displayModel: DisplayModel;
  importingModelFilename?: string;
  activeStep: StepId;
  selectedFaceId: string | null;
  /** Faces in the working selection besides the primary pick (Ctrl/Cmd-click). */
  additionalSelectedFaceIds?: readonly string[];
  assignedFaceTints?: ViewerFaceTint[];
  payloadObjectSelectionMode: boolean;
  /** A click in the mouth of a hole picks its wall, as supports and bearing loads need. */
  holeWallPicking?: boolean;
  selectedPayloadObject: PayloadObjectSelection | null;
  /** STEP body (`step-object-<n>`) to highlight, e.g. while its material row is hovered. */
  highlightedBodyId?: string | null;
  onViewerMiss: () => void;
  onSelectFace: (face: DisplayFace, point?: [number, number, number], payloadObject?: PayloadObjectSelection, pick?: FacePick) => void;
  /** Where the card of the picked faces stands. */
  faceCard?: FaceCardPlace | null;
  onCloseFaceCard?: () => void;
  /** The faces that were added are all: their card opens. */
  onFacesAdded?: () => void;
  /** The open support or load, when its number is typed at its arrow. */
  boxedEntry?: EntryRef | null;
  /** The open load, when its arrow can be pulled to another size. */
  pulledLoadId?: string | null;
  arrowPull?: ArrowPull;
  /** The form of a support or load is open: the pointer places nothing new. */
  isEntryOpen?: boolean;
  /** Opens the row of a load or support. */
  onOpenEntry: (kind: EntryKind, id: string) => void;
  viewMode: ViewMode;
  resultsEligible?: boolean;
  resultMode: ResultMode;
  stressComponent?: StressComponent;
  showDeformed: boolean;
  resultPlaybackPlaying: boolean;
  showDimensions: boolean;
  sectionPlane: SectionPlaneState;
  stressExaggeration: number;
  /** "fit" (default) exaggerates the shape until it reads; "true_scale" draws it 1:1; a factor draws it as many times larger. */
  deformationScaleMode?: DeformationScaleMode;
  /** Draw the element edges over the contours. Off by default. */
  showElementEdges?: boolean;
  /** In a wide window: all labels, and not only the one that is pointed at. */
  showLabels?: boolean;
  /** In a wide window: the names of the faces that are not in sight. */
  showHiddenFaces?: boolean;
  /** The row of the setup under the pointer. */
  pointedStep?: StepId | null;
  /** The setup lies over the left edge of a wide window. */
  isLeftCovered?: boolean;
  /** Nodal values on the solid mesh for the frame on screen; colours the section's cut face. */
  resultVolumeField?: ResultVolumeField;
  resultFields: ResultField[];
  resultColorScale?: ResolvedResultColorScale;
  resultProbes?: ResultProbePin[];
  onAddResultProbe?: (anchor: ResultProbeAnchor) => void;
  surfaceMesh?: SolverSurfaceMesh;
  /** Boundary of the generated volume mesh, drawn in the mesh view (2026-09 review D13). */
  meshPreviewSurface?: SolverSurfaceMesh;
  /** Overlay hook: solver-space scene content drawn in the mesh preview's footprint (e.g. worst-element highlight). */
  meshPreviewOverlay?: ReactNode;
  /** True while report figures are captured through this viewer (2026-09 review D15). */
  captureBusy?: boolean;
  /** Headline peak per result mode for its label on the part, e.g. `Peak 2.147 MPa` (2026-09 review F8). */
  resultPeaks?: Partial<Record<ResultMode, string>>;
  /** The name of the shown shape, or the frequency that a frequency response is drawn at. */
  shownState?: { shape?: string; frequency?: string };
  /** What the safety factor divides by (plan 036 R3.4); the legend names it. Yield when absent. */
  safetyFactorBasis?: SafetyFactorLegendBasis;
  /** What the scale of the shown result can end at, and what it ends at now. */
  colorScaleControl?: ResultColorScaleControl;
  /** Whether keys without Ctrl are on, for the hints. */
  singleKeys?: boolean;
  /** Where the solver located those peaks on the result surface mesh, when it did. */
  resultPeakLocations?: Partial<Record<"stress" | "displacement", ResultPeakLocation>>;
  /** What a report figure marks beside the peak, or in its place where both are the same. */
  resultMarks?: readonly ResultMark[];
  /** From how far on the stress around each of these places is judged. Nearer than that the part is hatched. */
  notJudgedWithin?: LeftOutWithin;
  resultPlaybackBufferCache?: PackedPreparedPlaybackCache | null;
  resultPlaybackFrameController?: ResultPlaybackFrameController;
  /** How far the part moves under the loads on screen, in the unit of the shown movement, where they are not those of the run. */
  liveMovementPeak?: number;
  unitSystem: UnitSystem;
  themeMode: ThemeMode;
  projectionMode?: ProjectionMode;
  onFitView?: () => void;
  fitSignal: number;
  viewAxis: RotationAxis | null;
  viewAxisSignal: number;
  loadMarkers: ViewerLoadMarker[];
  supportMarkers: ViewerSupportMarker[];
  /** What nothing holds yet. */
  freeBodies?: readonly FreeBody[];
  printLayerOrientation: PrintLayerOrientation | null;
  onMeasureDisplayModelDimensions?: (dimensions: NonNullable<DisplayModel["dimensions"]>) => void;
  onResultRenderBoundsChange?: (bounds: ResultRenderBounds | null) => void;
  onViewerInteractionChange?: (interacting: boolean) => void;
  onRegisterCapture?: (capture: (() => Promise<string>) | null) => void;
  /** The scene holds what this view shows, so a capture has it. */
  onViewReady?: (viewMode: ViewMode) => void;
}

/** `at` is where the face was hit; `point` may have snapped to a place near it. */
export type ModelSelectionHit = { face: DisplayFace; point: [number, number, number]; at: [number, number, number]; payloadObject?: PayloadObjectSelection; snapResult?: SnapResult | null };
export type ModelPickHandlers = {
  onPointerMove?: (event: ThreeEvent<PointerEvent>) => void;
  onPointerOut?: () => void;
  onClick?: (event: ThreeEvent<MouseEvent>) => void;
  onContextMenu?: (event: ThreeEvent<MouseEvent>) => void;
};

/** A face that carries a support or load (2026-09 review F2). */
export interface ViewerFaceTint {
  faceId: string;
  kind: "load" | "support";
}
