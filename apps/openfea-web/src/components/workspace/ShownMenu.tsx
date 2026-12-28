import { useEffect, useMemo, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { PREVIEW_GEOMETRY_WARNING } from "../../resultProvenance";
import { REPORT_CAPTURE_BUSY_TITLE } from "../../state/resultView";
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
  return <ShownButton shown={shown} items={items} />;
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

  return (
    <>
      <ShownButton shown={shown} items={items} busy={busy} />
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

function ShownButton({ shown, items, busy = false }: { shown: string; items: () => readonly PopupMenuItem[]; busy?: boolean }) {
  return (
    <MenuButton className="shown-button" label={`The part shows: ${shown}`} title={busy ? REPORT_CAPTURE_BUSY_TITLE : "What the part shows, and how it is drawn"} menuLabel="The part shows" items={items} disabled={busy}>
      <span className={nameSize(shown)}>{shown.replace(", von Mises", "")}</span>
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
