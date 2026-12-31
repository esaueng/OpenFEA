import { useEffect, useMemo, useState } from "react";
import { Activity, Box, ChevronDown, Grid3x3, MoveDiagonal, Palette, ShieldCheck, Thermometer, X, type LucideIcon } from "lucide-react";
import { PREVIEW_GEOMETRY_WARNING } from "../../resultProvenance";
import { REPORT_CAPTURE_BUSY_TITLE } from "../../state/resultView";
import type { ResultQuantity } from "../../state/resultView";
import { shallowEqual } from "../../state/store";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { MenuButton, type PopupMenuItem } from "../ui/PopupMenu";
import { BentScale } from "./BentScale";
import { barData, CaseName, caseWords, compareCaseItem, nameSize, scaleWords, whyNoMesh, worstNote } from "./ResultBar";
import { viewItems } from "./viewItems";

/** In the bar of a wide window: what the part shows and how it is drawn in one menu, then the load case and the shape where there are several. */
export function ShownMenus() {
  const { select } = useWorkspace();
  const hasResult = useWorkspaceState((state) => select.resultFields(state).length > 0);
  return hasResult ? <ResultMenus /> : <PartMenu />;
}

function PartMenu() {
  const workspace = useWorkspace();
  const { store, select, viewer } = workspace;
  const showsMesh = useWorkspaceState((state) => select.viewMode(state) === "mesh");
  const shown = showsMesh ? "Mesh" : "Part";
  const items = (): PopupMenuItem[] => [
    { id: "part", label: "Part", role: "menuitemradio", checked: !showsMesh, run: () => viewer.setPlainView(null) },
    { id: "mesh", label: "Mesh", role: "menuitemradio", checked: showsMesh, unavailable: whyNoMesh(store.getState(), select), run: () => viewer.setPlainView("mesh") },
    ...viewItems(workspace),
    ...helpItems(workspace)
  ];
  const noMesh = useWorkspaceState((state) => whyNoMesh(state, select));
  return (
    <>
      <div className="shown-switch" role="group" aria-label="What the part shows">
        <SwitchButton icon={Box} name="Part" isOn={!showsMesh} onPress={() => viewer.setPlainView(null)} />
        <SwitchButton icon={Grid3x3} name="Mesh" isOn={showsMesh} unavailable={noMesh} onPress={() => viewer.setPlainView("mesh")} />
      </div>
      <ShownButton shown={shown} isInSwitch items={items} />
    </>
  );
}

/** What most results are looked at for. The others are in the menu. */
const MOST_IN_SWITCH = 3;
const ICONS: Partial<Record<ResultQuantity["resultMode"], LucideIcon>> = { stress: Activity, displacement: MoveDiagonal, safety_factor: ShieldCheck, temperature: Thermometer };

/** The first of each kind: of the measures of stress only the usual one. */
function inSwitch(quantities: readonly ResultQuantity[]): readonly ResultQuantity[] {
  return quantities.filter((item, index) => quantities.findIndex(({ resultMode }) => resultMode === item.resultMode) === index).slice(0, MOST_IN_SWITCH);
}

function SwitchButton({ icon: Icon, name, isOn, disabled, unavailable, onPress }: { icon: LucideIcon; name: string; isOn: boolean; disabled?: boolean; /** Why it cannot be shown now. */ unavailable?: string; onPress: () => void }) {
  return (
    <button type="button" aria-pressed={isOn} aria-disabled={unavailable ? true : undefined} title={unavailable} disabled={disabled} onClick={() => { if (!unavailable) onPress(); }}>
      <Icon size={15} aria-hidden="true" /><span>{name}</span>
    </button>
  );
}

function ResultMenus() {
  const workspace = useWorkspace();
  const { runs, viewer, comparison } = workspace;
  const { quantities, cases, activeCaseId, unsolvedCase, shapes, modeIndex, bentShape, drawnBent, drawnFactor, resultMode, stressComponent, showElementEdges, viewMode, busy, singleKeys, compareWith, cannotCompare } = useWorkspaceState(useMemo(() => barData(workspace), [workspace]), shallowEqual);
  const [scaleOpen, setScaleOpen] = useState(false);

  const quantity = quantities.find((item) => item.resultMode === resultMode && (item.stressComponent ?? stressComponent) === stressComponent) ?? quantities[0];
  const colored = viewMode === "results";
  const shown = colored && quantity ? quantity.label : viewMode === "mesh" ? "Mesh" : "Part";
  const activeCase = unsolvedCase === undefined ? cases.find(({ id }) => id === activeCaseId) ?? cases[0] : undefined;
  const activeShape = shapes.find((shape) => shape.modeIndex === modeIndex) ?? shapes[0];
  const bent = bentShape === "available" && drawnBent;
  const { scaleLabel, scaleName } = scaleWords(Boolean(activeShape), drawnFactor);
  const key = (letter: string) => (singleKeys ? letter : undefined);
  // The scale goes with the bent shape.
  useEffect(() => { if (!bent) setScaleOpen(false); }, [bent]);

  const drawn = (): PopupMenuItem[] => [
    ...(bentShape && !activeShape ? [{ id: "bent", label: "Bent shape", startsGroup: true, role: "menuitemcheckbox", checked: bent, shortcut: key("B"), unavailable: bentShape === "blocked" ? PREVIEW_GEOMETRY_WARNING : undefined, run: viewer.toggleDeformed } as const] : []),
    ...(bent ? [{ id: "scale", label: scaleName, detail: scaleLabel, run: () => setScaleOpen(true) }] : []),
    { id: "edges", label: "Mesh over the colors", role: "menuitemcheckbox", checked: showElementEdges, shortcut: key("E"), run: viewer.toggleElementEdges },
    { id: "compare", label: "Compare", detail: compareWith && `With ${compareWith}`, shortcut: key("C"), unavailable: cannotCompare, run: () => comparison.open() }
  ];
  const items = (): PopupMenuItem[] => [
    ...quantities.map((item): PopupMenuItem => ({
      id: item.id,
      label: item.label,
      detail: item.detail,
      role: "menuitemradio",
      checked: colored && item === quantity,
      shortcut: item.shortcut && key(item.shortcut),
      run: () => viewer.showQuantity(item)
    })),
    { id: "part", label: "Part", detail: "Without its result", role: "menuitemradio", checked: viewMode === "model", run: () => viewer.setPlainView("model") },
    { id: "mesh", label: "Mesh", detail: "Without its result", role: "menuitemradio", checked: viewMode === "mesh", run: () => viewer.setPlainView("mesh") },
    ...(colored ? drawn() : []),
    ...viewItems(workspace),
    ...helpItems(workspace)
  ];
  const caseItems = (): PopupMenuItem[] => [
    ...cases.map((item): PopupMenuItem => ({
      id: item.id,
      label: item.name,
      detail: caseWords(item) || undefined,
      role: "menuitemradio",
      checked: item === activeCase,
      run: () => {
        viewer.setPlainView(null);
        void runs.showVariant(item.id);
      }
    })),
    ...(colored && !cannotCompare ? compareCaseItem(workspace) : [])
  ];
  const caseNote = activeCase ? worstNote(cases, activeCase) : "not solved";
  const caseName = activeCase?.name ?? unsolvedCase ?? "";

  const quick = inSwitch(quantities);
  const isInSwitch = viewMode === "model" || (colored && quick.includes(quantity!));
  return (
    <>
      <div className="shown-switch" role="group" aria-label="What the part shows">
        <SwitchButton icon={Box} name="Part" isOn={viewMode === "model"} disabled={busy} onPress={() => viewer.setPlainView("model")} />
        {quick.map((item) => <SwitchButton key={item.id} icon={ICONS[item.resultMode] ?? Palette} name={shortName(item.label)} isOn={colored && item === quantity} disabled={busy} onPress={() => viewer.showQuantity(item)} />)}
      </div>
      <ShownButton shown={shown} isInSwitch={isInSwitch} items={items} busy={busy} />
      {cases.length ? (
        <MenuButton className="shown-button" label={[`Load case: ${caseName}`, caseNote, activeCase?.missed && "misses the goal"].filter(Boolean).join(", ")} menuLabel="Load case" items={caseItems} disabled={busy}>
          {activeCase?.missed ? <X className="missed" size={13} aria-hidden="true" /> : null}
          <CaseName name={caseName} />
          <ChevronDown size={14} aria-hidden="true" />
        </MenuButton>
      ) : null}
      {activeShape ? (
        <MenuButton
          className="shown-button"
          label={`Shape ${activeShape.number}, ${activeShape.figure}${activeShape.missed ? ", misses the goal" : ""}, ${shapes.length} in all`}
          menuLabel="Shape"
          disabled={busy}
          items={() => shapes.map((shape): PopupMenuItem => ({
            id: `${shape.modeIndex}`,
            label: `Shape ${shape.number}`,
            detail: `${shape.figure}${shape.missed ? ", misses the goal" : ""}`,
            role: "menuitemradio",
            checked: shape === activeShape,
            run: () => viewer.selectMode(shape.modeIndex)
          }))}
        >
          {activeShape.missed ? <X className="missed" size={13} aria-hidden="true" /> : null}
          <span className="whole">Shape {activeShape.number}</span>
          <small>{activeShape.figure}</small>
          <ChevronDown size={14} aria-hidden="true" />
        </MenuButton>
      ) : null}
      {scaleOpen && bent ? <BentScale onClose={() => setScaleOpen(false)} /> : null}
    </>
  );
}

const shortName = (name: string) => name.replace(", von Mises", "");

/** The menu with all there is to show. It names what is shown where the switch does not have it. */
function ShownButton({ shown, isInSwitch, items, busy = false }: { shown: string; isInSwitch: boolean; items: () => readonly PopupMenuItem[]; busy?: boolean }) {
  return (
    <MenuButton className="shown-button" label={`The part shows: ${shown}`} title={busy ? REPORT_CAPTURE_BUSY_TITLE : "What the part shows, and how it is drawn"} menuLabel="The part shows" items={items} disabled={busy}>
      <span className={isInSwitch ? "whole" : nameSize(shown)}>{isInSwitch ? "More" : shortName(shown)}</span>
      <ChevronDown size={14} aria-hidden="true" />
    </MenuButton>
  );
}

/** What stands on the part only when it is asked for. */
function helpItems({ store, viewer }: ReturnType<typeof useWorkspace>): PopupMenuItem[] {
  const { showLabels, showHiddenFaces } = store.getState().viewer;
  return [
    { id: "labels", label: "All labels", detail: "Of supports, loads and the highest value", startsGroup: true, role: "menuitemcheckbox", checked: showLabels, run: () => viewer.setViewer({ showLabels: !showLabels }) },
    { id: "hidden-faces", label: "Faces not in sight", detail: "Their names, to pick them from", role: "menuitemcheckbox", checked: showHiddenFaces, run: () => viewer.setViewer({ showHiddenFaces: !showHiddenFaces }) }
  ];
}
