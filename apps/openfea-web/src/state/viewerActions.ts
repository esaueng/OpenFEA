import type { DisplayModel } from "@openfea/schema";
import type { ModelBody } from "../modelBodies";
import type { ResultColorScaleSetting } from "../resultColorScale";
import { appendResultProbe, MAX_RESULT_PROBES, type ResultProbeAnchor, type ResultProbePin } from "../resultSelection";
import type { RotationAxis } from "../modelOrientation";
import { colorScaleSettingFromDisplay } from "./colorScale";
import { withDefaultView, withPlainView } from "./navigation";
import type { ResultQuantity } from "./resultView";
import type { WorkspaceRuntime } from "./runtime";
import { dimensionsShown, patchSlice, withMessage, withNews, type DraftState, type PlainView, type ViewerState } from "./workspaceState";

/** Fields a control sets directly, with nothing else to keep in step. */
type ViewerSettings = Partial<Pick<ViewerState, "projectionMode" | "resultMode" | "stressComponent" | "sectionPlane" | "stressExaggeration" | "deformationScaleMode" | "highlightedBodyId" | "renderBounds" | "judgeLine" | "showLabels" | "showHiddenFaces" | "pointedStep">>;

export function createViewerActions({ store, select }: WorkspaceRuntime) {
  return {
    setViewer(patch: ViewerSettings): void {
      store.update((state) => patchSlice(state, "viewer", patch));
    },

    setDraft(patch: Partial<DraftState>): void {
      store.update((state) => patchSlice(state, "drafts", patch));
    },

    /** Holds in every section of the open study until its next run; null shows the result again. */
    setPlainView(view: PlainView | null): void {
      store.update((state) => withPlainView(state, view));
    },

    /** Draws elements over the mesh, the only view that shows them. */
    markElements(markedElements: ViewerState["markedElements"]): void {
      store.update((state) => patchSlice(markedElements ? withPlainView(state, "mesh") : state, "viewer", { markedElements }));
    },

    /** A stress measure stays chosen while another quantity is shown. */
    showQuantity({ resultMode, stressComponent }: Pick<ResultQuantity, "resultMode" | "stressComponent">): void {
      store.update((state) => patchSlice(withPlainView(state, null), "viewer", { resultMode, ...(stressComponent ? { stressComponent } : {}) }));
    },

    toggleDeformed(): void {
      store.update((state) => patchSlice(state, "viewer", { showDeformed: !state.viewer.showDeformed }));
    },

    toggleElementEdges(): void {
      store.update((state) => patchSlice(state, "viewer", { showElementEdges: !state.viewer.showElementEdges }));
    },

    toggleDimensions(): void {
      store.update((state) => {
        const isShown = dimensionsShown(state);
        return patchSlice(isShown ? patchSlice(state, "imports", { drawsSize: false }) : state, "viewer", { showDimensions: !isShown });
      });
    },

    fitDefaultView(): void {
      store.update(withDefaultView);
    },

    viewAlong(axis: RotationAxis): void {
      store.update((state) => withMessage(patchSlice(state, "viewer", { viewAxis: axis, viewAxisSignal: state.viewer.viewAxisSignal + 1 }), `Looking along the ${axis.toUpperCase()} axis.`));
    },

    selectMode(modeIndex: number): void {
      store.update((state) => patchSlice(patchSlice(withPlainView(state, null), "viewer", { modeIndex }), "playback", { frameIndex: 0, framePosition: 0, playing: false }));
    },

    /** The setting as shown, in the project's display units. */
    setColorScale(setting: ResultColorScaleSetting): void {
      store.update((state) => {
        const field = select.canonicalField(state);
        const key = select.colorScaleKey(state);
        if (!field || !key) return state;
        const canonical = colorScaleSettingFromDisplay(field, setting, select.unitSystem(state));
        return patchSlice(state, "viewer", { colorScaleSettings: { ...state.viewer.colorScaleSettings, [key]: canonical } });
      });
    },

    /** Drops typed ends. Where the scale can end at the limit of the material, the choice holds for every run and load case. */
    setScaleEnd(end: "limit" | "result"): void {
      store.update((state) => {
        const { colorScaleSettings } = state.viewer;
        const key = select.colorScaleKey(state);
        const setting = key ? colorScaleSettings[key] : undefined;
        return patchSlice(state, "viewer", {
          ...(select.colorScale(state).control?.limit ? { scaleToLimit: end === "limit" } : {}),
          ...(key && setting ? { colorScaleSettings: { ...colorScaleSettings, [key]: { rangeMode: "auto", bands: setting.bands } } } : {})
        });
      });
    },

    addProbe(anchor: ResultProbeAnchor, judgedAtMm?: ResultProbePin["judgedAtMm"]): void {
      store.update((state) => {
        if (state.playback.playing) return state;
        if (state.viewer.probes.length >= MAX_RESULT_PROBES) {
          return withNews(patchSlice(state, "viewer", { probeLimitReached: true }), `${MAX_RESULT_PROBES} points are pinned, and there can be no more. Remove one ${select.resultPositions(state)?.kind === "moments" ? "in the table Over time" : "under Results"} to pin another.`);
        }
        const { pins, limitReached } = appendResultProbe([...state.viewer.probes], anchor, `probe-${crypto.randomUUID()}`, judgedAtMm);
        return patchSlice(state, "viewer", { probes: pins, probeLimitReached: limitReached });
      });
    },

    removeProbe(probeId: string): void {
      store.update((state) => patchSlice(state, "viewer", { probes: state.viewer.probes.filter((probe) => probe.id !== probeId), probeLimitReached: false }));
    },

    clearProbes(): void {
      store.update((state) => patchSlice(state, "viewer", { probes: [], probeLimitReached: false }));
    },

    setModelBodies(modelBodies: ModelBody[]): void {
      store.update((state) => patchSlice(state, "viewer", { modelBodies }));
    },

    /** Only a STEP model is measured by the viewer; other formats know their size when they are read. */
    measureModel(dimensions: NonNullable<DisplayModel["dimensions"]>): void {
      store.update((state) => {
        const { displayModel } = state.document;
        const known = displayModel?.dimensions;
        if (!displayModel?.nativeCad || (known && known.x === dimensions.x && known.y === dimensions.y && known.z === dimensions.z && known.units === dimensions.units)) return state;
        return patchSlice(state, "document", { displayModel: { ...displayModel, dimensions } });
      });
    }
  };
}

export type ViewerActions = ReturnType<typeof createViewerActions>;
