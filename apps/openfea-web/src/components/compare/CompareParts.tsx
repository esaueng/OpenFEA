import { ChevronDown, Ellipsis, Search } from "lucide-react";
import { ONE_COLUMN_QUERY, ONE_PICTURE_QUERY, PHONE_QUERY, useMediaQuery } from "../../hooks/useMediaQuery";
import { comparableStudies, runHistoryTable, runName, runRecordsOf, setupChangesText } from "../../runHistory";
import { otherSide, type ComparedSideId, type ComparisonState } from "../../state/comparison";
import { studyById } from "../../state/projectDocument";
import type { ShownComparison } from "../../state/readComparison";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { studyOf, type WorkspaceState } from "../../state/workspaceState";
import { displayUnitText } from "../../unitDisplay";
import { MenuButton, type PopupMenuItem } from "../ui/PopupMenu";
import { nameSize } from "../workspace/ShownMenu";
import { useFittingStep } from "./useFittingStep";
import { viewItems } from "../workspace/viewItems";
import "../../styles/compare.css";

export { ComparedFrame, pictureTextId } from "./ComparedFrame";
export { ComparedScene } from "./ComparedScene";
export { comparedView, originOf, placesLeftOut, placesOf } from "./comparedView";

// Only there while something is compared.
const useComparison = () => useWorkspaceState((state) => state.comparison)!;

/** The strip has room for as many changes. The table has all. */
const CHANGES_IN_STRIP = 2;

/** What is said of the shown quantity: the comparison itself, what was changed, and what to beware of most. */
function wordsOf({ comparison: { refused, quantities, relation, changes, limits }, mode }: ShownComparison): { sentence: string; relation: string; limit?: string } {
  const quantity = quantities.find((item) => item.mode === mode) ?? quantities[0];
  return {
    sentence: refused ?? quantity?.sentence ?? "The two have no figure in common.",
    relation: [relation, changes.slice(0, CHANGES_IN_STRIP).join("; ")].filter(Boolean).join(" ") + (changes.length > CHANGES_IN_STRIP ? ` and ${changes.length - CHANGES_IN_STRIP} more.` : changes.length ? "." : ""),
    limit: limits.find(({ about }) => !about || (quantity && about.includes(quantity.id)))?.text
  };
}

/** In the place of the answer. It says how the two differ, and never whether either of them holds. */
export function CompareStrip() {
  const { comparison: actions, openSheet, openPopover } = useWorkspace();
  const { shown } = useComparison();
  const isTableOpen = useWorkspaceState((state) => state.sheet.tab === "comparison");
  const inPhoneFrame = useMediaQuery(ONE_COLUMN_QUERY);
  const { sentence, relation, limit } = wordsOf(shown);
  return (
    <section className="answer-strip comparing" aria-label="Comparison">
      <div className="answer-text">
        <p className="answer-sentence" role="status" aria-atomic="true">{displayUnitText(sentence)}</p>
        {[relation, limit].map((text, index) => (text ? <p key={index} className="answer-reason" title={displayUnitText(text)}>{displayUnitText(text)}</p> : null))}
      </div>
      {/* On a phone the table is always there, and the bar has the way out. */}
      {inPhoneFrame ? null : (
        <div className="answer-actions">
          <button className="icon-button" type="button" aria-label="Search commands" aria-haspopup="dialog" title="Search commands: undo, save, units and the rest (Ctrl/Cmd K)" onClick={() => openPopover("commands")}><Search size={16} aria-hidden="true" /></button>
          <button className="secondary" type="button" aria-expanded={isTableOpen} aria-controls={isTableOpen ? "table-sheet" : undefined} onClick={() => openSheet(isTableOpen ? null : "comparison")}>Table</button>
          <button className="secondary" type="button" title="Back to the result (Esc)" onClick={actions.close}>Close <kbd aria-hidden="true">Esc</kbd></button>
        </div>
      )}
    </section>
  );
}

/** What gives way in a narrow bar, one step after the other. */
const CASE_MENU = 1;
const SHORT = 2;

/** What is compared, and how it is shown. */
export function CompareBar() {
  const workspace = useWorkspace();
  const { comparison: actions, viewer, exports, store } = workspace;
  const comparison = useComparison();
  const singleKeys = useWorkspaceState((state) => state.preferences.singleKeyShortcuts);
  const showDeformed = useWorkspaceState((state) => state.viewer.showDeformed);
  const showElementEdges = useWorkspaceState((state) => state.viewer.showElementEdges);
  const isPhone = useMediaQuery(PHONE_QUERY);
  const isNarrow = useMediaQuery(ONE_PICTURE_QUERY);
  const { shown, alone } = comparison;
  const { cases, pictured, mode } = shown;
  const { ref, step, keepFocus } = useFittingStep(SHORT, JSON.stringify([shown.left.runName, shown.right.runName, mode, cases, shown.left.caseId, shown.right.caseId, isPhone, isNarrow]));
  const activeCase = cases.find((pair) => pair.left === shown.left.caseId);
  const quantity = pictured.find((item) => item.mode === mode)?.label ?? "No picture";
  const next = shown[otherSide(alone)].name;
  const key = (letter: string) => (singleKeys ? letter : undefined);
  const titled = (title: string, letter: string) => (singleKeys ? `${title} (${letter})` : title);

  const quantities = () => pictured.map((item): PopupMenuItem => ({ id: item.mode, label: item.label, role: "menuitemradio", checked: item.mode === mode, run: () => actions.showQuantity(item.mode) }));
  const caseItems = () => cases.map((pair): PopupMenuItem => ({ id: pair.left, label: pair.name, role: "menuitemradio", checked: pair === activeCase, run: () => actions.chooseCase(pair) }));
  const viewMenuItems = (): PopupMenuItem[] => [
    ...(step === SHORT && !isNarrow ? [{ id: "both", label: "Side by side", role: "menuitemcheckbox", checked: alone === null, run: () => actions.showAlone(alone === null ? "left" : null) } as const] : []),
    { id: "bent", label: "Bent shape", role: "menuitemcheckbox", checked: showDeformed, shortcut: key("B"), run: viewer.toggleDeformed },
    { id: "mesh", label: "Mesh", role: "menuitemcheckbox", checked: showElementEdges, shortcut: key("E"), run: viewer.toggleElementEdges },
    { id: "png", label: "Export picture (PNG)", detail: "Both, with their names and the scale", run: () => void exports.exportPng() },
    ...viewItems(workspace)
  ];
  const sideMenu = (side: ComparedSideId) => {
    const { runName: name, cases: own } = shown[side];
    const ownCase = own.length > 1 && cases.length < 2 ? own.find(({ id }) => id === shown[side].caseId)?.name : undefined;
    const label = [name, ownCase].filter(Boolean).join(", ");
    const shortLabel = ownCase && name === shown[otherSide(side)].runName ? ownCase : label;
    return (
      <MenuButton className="result-bar-menu" label={`${side === "left" ? "First" : "Second"}: ${label}`} menuLabel={`Compare ${side === "left" ? "from" : "with"}`} items={() => sideItems(store.getState(), side, actions.choose)}>
        <span className={nameSize(shortLabel)}>{shortLabel}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </MenuButton>
    );
  };

  return (
    <div className={["result-bar comparing", step === SHORT ? "tight" : ""].filter(Boolean).join(" ")} ref={ref} role="group" aria-label="What is compared" onFocus={keepFocus.remember} onClickCapture={keepFocus.remember} onBlur={keepFocus.forget}>
      <MenuButton className="result-bar-menu" label={`Colors show: ${quantity}`} menuLabel="Colors show" items={quantities} disabled={!pictured.length}>
        <span className="whole">{step === SHORT ? quantity.split(",")[0] : quantity}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </MenuButton>
      {cases.length > 1 ? (
        <div className="result-bar-cases" role="group" aria-label="Load case of both">
          {step < CASE_MENU ? cases.map((pair) => (
            <button key={pair.left} type="button" aria-pressed={pair === activeCase} onClick={() => actions.chooseCase(pair)}>{pair.name}</button>
          )) : (
            <MenuButton className="result-bar-menu" label={`Load case of both: ${activeCase?.name ?? "different ones"}`} menuLabel="Load case of both" items={caseItems}>
              <span>{activeCase?.name ?? "Load case"}</span>
              <ChevronDown size={14} aria-hidden="true" />
            </MenuButton>
          )}
        </div>
      ) : null}
      <div className="result-bar-end" role="group" aria-label="What stands side by side">
        {isNarrow ? (
          <>
            {sideMenu(alone ?? "left")}
            <button type="button" className="compare-next" onClick={() => actions.showAlone(otherSide(alone))}><span>Show {next}</span></button>
          </>
        ) : (
          <>
            {sideMenu("left")}
            {step < SHORT ? <span className="compare-and">and</span> : null}
            {sideMenu("right")}
            {step < SHORT ? <button type="button" aria-pressed={alone === null} title="Both at once" onClick={() => actions.showAlone(null)}>Side by side</button> : null}
            <button type="button" aria-label={`Flip to ${next}`} aria-keyshortcuts={key("X")} title={titled(`One at a time, at the same place. Next is ${next}`, "X")} onClick={() => actions.showAlone(otherSide(alone))}>Flip{singleKeys ? <kbd aria-hidden="true">X</kbd> : null}</button>
          </>
        )}
        <MenuButton className="result-bar-menu" label="View" title="Camera, picture and how the parts are drawn" items={viewMenuItems}>
          {isPhone ? <Ellipsis size={16} aria-hidden="true" /> : <><span className="whole">View</span><ChevronDown size={14} aria-hidden="true" /></>}
        </MenuButton>
      </div>
    </div>
  );
}

/** The runs of the study, newest first, and the latest one of each study like it. Where the two have no load case in common, each has its own. */
function sideItems(state: WorkspaceState, side: ComparedSideId, choose: (side: ComparedSideId, choice: ComparisonState["left"]) => void): PopupMenuItem[] {
  const project = state.document.project!;
  const study = studyOf(state)!;
  const { shown, ...sides } = state.comparison!;
  const chosen = sides[side];
  const other = sides[otherSide(side)];
  const own = shown[side].cases;
  const item = (studyId: string, runId: string, detail: string): PopupMenuItem => ({
    id: runId,
    label: runName(project, { studyId, runId }, study.id),
    detail,
    role: "menuitemradio",
    checked: runId === chosen.runId,
    unavailable: runId === other.runId && runId !== chosen.runId && shown[otherSide(side)].cases.length < 2 ? "It is the other side already" : undefined,
    run: () => choose(side, { studyId, runId })
  });
  return [
    ...(own.length > 1 && !shown.cases.length ? own.map(({ id, name }): PopupMenuItem => ({
      id: `case:${id}`,
      label: name,
      detail: `Load case of ${shown[side].runName}`,
      role: "menuitemradio",
      checked: id === shown[side].caseId,
      unavailable: other.runId === chosen.runId && shown[otherSide(side)].caseId === id ? "It is the other side already" : undefined,
      run: () => choose(side, { ...chosen, caseId: id })
    })) : []),
    ...runHistoryTable(project, study.id).rows.map((row) => item(study.id, row.runId, setupChangesText(row).join("; "))),
    ...comparableStudies(project, study).map(({ id }) => item(id, runRecordsOf(project, id).at(-1)!.runId, `The latest run of ${studyById(project, id)!.name}`))
  ];
}

/** All of the comparison in words and figures. */
export function CompareTable() {
  const { shown } = useComparison();
  const { left, right, comparison: { refused, quantities, relation, changes, limits } } = shown;
  return (
    <div className="compare-table">
      {refused ? <p>{refused}</p> : (
        <table className="sheet-table" aria-label={`${left.name} and ${right.name}`}>
          <thead>
            <tr>
              <th scope="col">Figure</th>
              <th scope="col" className="is-number">{left.name}</th>
              <th scope="col" className="is-number">{right.name}</th>
              <th scope="col" className="is-number">Change</th>
            </tr>
          </thead>
          <tbody>
            {quantities.map((quantity) => (
              <tr key={quantity.id}>
                <th scope="row">{quantity.label}</th>
                <td className="is-number">{displayUnitText(quantity.left)}</td>
                <td className="is-number">{displayUnitText(quantity.right)}</td>
                <td className="is-number">{quantity.change ?? <><span aria-hidden="true">--</span><span className="visually-hidden">Not comparable</span></>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {relation || changes.length ? (
        <section>
          <h3>What was changed</h3>
          {changes.length ? <ul>{changes.map((change) => <li key={change}>{displayUnitText(change)}</li>)}</ul> : <p>{relation}</p>}
        </section>
      ) : null}
      {limits.length ? (
        <section>
          <h3>What to keep in mind</h3>
          <ul>{limits.map(({ text }) => <li key={text}>{displayUnitText(text)}</li>)}</ul>
        </section>
      ) : null}
    </div>
  );
}
