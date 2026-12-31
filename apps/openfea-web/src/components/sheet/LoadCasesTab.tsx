import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { Ellipsis, Plus, X } from "lucide-react";
import type { Load, Study } from "@openfea/schema";
import { loadColumns, type LoadColumn } from "@openfea/study-core";
import { parseQuantity } from "@openfea/units";
import { inPointerWords } from "../../hooks/useMediaQuery";
import { addLoadCase, showLoadCase, showPlace } from "../../state/answerActions";
import type { CaseFigure, CaseResultRow } from "../../state/caseResults";
import { entryName, quantityAtArrow, quantityProblem, storedQuantity } from "../../state/entryCommands";
import { isOnePlainCase, loadTableRules, setLoadFactor, temperatureTimes } from "../../state/loadTable";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";
import { sessionOf } from "../../state/workspaceState";
import { formatDisplayNumber } from "../../unitDisplay";
import { GoalBar } from "../GoalBar";
import { entryLines, entryTitle, type EntryContext } from "../panels/boundary/entryText";
import { StoredQuantityField } from "../panels/StoredField";
import { PopupMenu, type PopupMenuItem } from "../ui/PopupMenu";
import { RenameField } from "../ui/RenameField";
import { cellBeside, keepOneTabStop } from "./gridKeys";

/** The loads by load cases, each cell a factor, and under them what the last run found in each. */
export function LoadCasesTab({ study }: { study: Study }) {
  const workspace = useWorkspace();
  const { select, documents, edits } = workspace;
  const displayModel = useWorkspaceState((state) => state.document.displayModel)!;
  const unitSystem = useWorkspaceState(select.unitSystem);
  const shownId = useWorkspaceState((state) => select.shownCase(state)?.id);
  const results = useWorkspaceState(select.caseResults);
  const runId = useWorkspaceState((state) => sessionOf(state)?.runId);
  const table = useRef<HTMLTableElement>(null);
  const isWide = useIsWide(table);
  /** The cell that has a field in it: a size, a factor or the name of a load case. */
  const [editing, setEditing] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ column: LoadColumn; at: { x: number; y: number }; anchor: Element } | null>(null);
  const columns = loadColumns(study);
  const { takesFactors } = loadTableRules(study);
  const isPlain = isOnePlainCase(study);
  const context: EntryContext = { study, displayModel, unitSystem };
  const focusNext = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (focusNext.current && !editing) focusCell(cellOf(focusNext.current) ?? cellOf("add")!);
    focusNext.current = null;
    keepOneTabStop(table.current!);
  });
  useLayoutEffect(() => { bringIntoView(cellOf(`case:${shownId}`)); }, [shownId]);
  const lastRun = useRef(runId);
  useLayoutEffect(() => {
    if (runId !== lastRun.current) bringIntoView(cellOf(`figure:reaction:${results?.worstId ?? shownId}`));
    lastRun.current = runId;
  }, [results, runId, shownId]);

  function cellOf(name: string): HTMLElement | null {
    return table.current!.querySelector(`[data-cell="${CSS.escape(name)}"]`);
  }

  /** A text elsewhere that cannot be used is put right first. */
  function edit(cell: string): void {
    if (edits.commit()) setEditing(cell);
  }

  /** Left by a key the keyboard stays in the table, left by a click it is where that was. */
  function close(field: string, cell = field): void {
    if (table.current?.contains(document.activeElement)) focusNext.current = cell;
    setEditing((now) => (now === field ? null : now));
  }

  function addCase(copyOf?: string): void {
    const id = addLoadCase(workspace, copyOf);
    if (id) setEditing(`name:${id}`);
    setRefused(id ? null : workspace.store.getState().messages.status);
  }

  /** The focus goes on to the load case beside it. */
  function remove(id: string): void {
    const index = columns.findIndex((column) => column.id === id);
    const reason = documents.loadTable.remove(id);
    if (reason === null) focusNext.current = `case:${(columns[index + 1] ?? columns[index - 1])!.id}`;
    setRefused(reason);
  }

  function menuItems({ id, name, enabled }: LoadColumn): PopupMenuItem[] {
    return [
      { id: "rename", label: "Rename", shortcut: "F2", run: () => edit(`name:${id}`) },
      ...(takesFactors ? [{ id: "duplicate", label: "Duplicate", run: () => addCase(id) }] : []),
      { id: "switch", label: enabled ? "Switch off" : "Switch on", detail: enabled ? "It stays in the table and is left out of runs" : "The next run solves it", run: () => setRefused(documents.loadTable.setEnabled(id, !enabled)) },
      { id: "delete", label: `Delete ${name}`, shortcut: "Delete", destructive: true, unavailable: columns.length === 1 ? "A study needs at least one load case" : undefined, run: () => remove(id) }
    ];
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTableElement>): void {
    const cell = event.target as HTMLElement;
    const key = cell.dataset.cell;
    if (!key || event.altKey) return;
    const next = cellBeside(table.current!, cell, event);
    if (next) {
      event.preventDefault();
      focusCell(next);
      return;
    }
    if (event.ctrlKey || event.metaKey) return;
    if (cell.dataset.typed !== undefined) {
      if (event.key === "Enter" || event.key === "F2") event.preventDefault();
      // The field has the focus before the key arrives, so it takes the digit itself.
      else if (!/^[\d.,+\-−×x]$/u.test(event.key)) return clearCell(event, key);
      event.stopPropagation();
      return flushSync(() => edit(key));
    }
    const column = columns.find(({ id }) => key === `case:${id}`);
    if (!column) return;
    const keys: Record<string, () => void> = {
      F2: () => edit(`name:${column.id}`),
      Delete: () => menuItems(column).find(({ id, unavailable }) => id === "delete" && !unavailable)?.run(true),
      ContextMenu: () => openMenu(column, cell),
      ...(event.shiftKey ? { F10: () => openMenu(column, cell) } : {})
    };
    if (!keys[event.key]) return;
    event.preventDefault();
    keys[event.key]!();
  }

  function clearCell(event: KeyboardEvent, key: string): void {
    const [kind, columnId, loadId] = key.split("|");
    if (kind !== "factor" || (event.key !== "Delete" && event.key !== "Backspace")) return;
    event.preventDefault();
    setRefused(documents.loadTable.setFactor(columnId!, loadId!, 0));
  }

  function openMenu(column: LoadColumn, anchor: Element, at?: { x: number; y: number }): void {
    // The menu gives the focus back to where it was.
    cellOf(`case:${column.id}`)!.focus();
    const { left, bottom } = anchor.getBoundingClientRect();
    setMenu({ column, anchor, at: at ?? { x: left, y: bottom } });
  }

  const cellClass = (columnId: string) => ["is-number", results?.worstId === columnId && "is-worst"].filter(Boolean).join(" ");

  return (
    <div className="cases-tab">
      {refused ? <p className="field-error" role="alert">{refused}</p> : null}
      <table ref={table} role="grid" className={isPlain ? "sheet-table cases-table is-plain" : isWide ? "sheet-table cases-table is-wide" : "sheet-table cases-table"} aria-label="Loads and cases" onKeyDown={handleKeyDown} onFocus={({ target, currentTarget }) => { if (target.dataset.cell) keepOneTabStop(currentTarget, target); }}>
        <thead>
          <tr>
            <th scope="col" colSpan={2}><span data-cell="head:load">Load</span></th>
            <th scope="col" className="cases-place"><span data-cell="head:place">Direction and face</span></th>
            {isPlain ? null : columns.map((column) => (
              <th key={column.id} scope="col" className={cellClass(column.id)} aria-label={column.name}>
                {editing === `name:${column.id}` ? (
                  <RenameField label="Name of the load case" name={column.name} onRename={(name) => documents.loadTable.rename(column.id, name)} onDone={() => close(`name:${column.id}`, `case:${column.id}`)} />
                ) : (
                  <CaseHead column={column} isShown={column.id === shownId} isWorst={results?.worstId === column.id} onShow={() => showLoadCase(workspace, column.id)} onMenu={(anchor, at) => openMenu(column, anchor, at)} />
                )}
              </th>
            ))}
            <th scope="col" className="cases-add"><button type="button" data-cell="add" aria-label="Add a load case" title="Add a load case: loads that act together, each times a factor" onClick={() => addCase()}><Plus size={14} aria-hidden="true" />Case</button></th>
          </tr>
        </thead>
        <tbody>
          {study.loads.map((load) => (
            <tr key={load.id}>
              <th scope="row"><LoadName load={load} study={study} /></th>
              <td className="cases-size"><SizeCell load={load} context={context} isEdited={editing === `size|${load.id}`} onEdit={edit} onClose={close} />{columns.every(({ factors }) => !factors.has(load.id)) ? <small>in no case</small> : null}</td>
              <td className="cases-place"><span data-cell={`place:${load.id}`}>{entryLines({ kind: "load" }, load, context).detail}</span></td>
              {isPlain ? null : columns.map((column) => {
                const cell = `factor|${column.id}|${load.id}`;
                const factor = column.factors.get(load.id) ?? 0;
                return (
                  <td key={column.id} className={cellClass(column.id)}>
                    {takesFactors
                      ? <FactorCell cell={cell} study={study} column={column} load={load} factor={factor} isEdited={editing === cell} onEdit={edit} onClose={close} onStore={(next) => setRefused(documents.loadTable.setFactor(column.id, load.id, next))} />
                      : <button type="button" data-cell={cell} aria-pressed={factor !== 0} title={inPointerWords(factor ? "Click to take it out" : "Click to move it here")} onClick={() => setRefused(documents.loadTable.setFactor(column.id, load.id, factor ? 0 : 1))}>{factor ? "acts" : <Nothing says="does not act" />}</button>}
                  </td>
                );
              })}
            </tr>
          ))}
          {study.loads.length ? null : <tr><td colSpan={4 + (isPlain ? 0 : columns.length)}><span data-cell="empty">{inPointerWords("No loads yet. Click a face on the part, then choose what acts on it.")}</span></td></tr>}
        </tbody>
        {results ? (
          <tbody className={results.isOutdated ? "cases-results is-outdated" : "cases-results"}>
            {results.notes.map(({ word, text }) => <tr key={word}><td colSpan={4 + (isPlain ? 0 : columns.length)}><span data-cell={`note:${word}`}><strong>{word}.</strong> {text}</span></td></tr>)}
            {results.rows.map((row) => (
              <tr key={row.id}>
                <th scope="row" colSpan={2}><span data-cell={`row:${row.id}`}>{row.label}<small>{row.note}</small></span></th>
                {isPlain
                  ? <td><Figure row={row} columnId={columns[0]!.id} figure={row.figures.get(columns[0]!.id)} note={row.note} /></td>
                  : <td className="cases-place"><span data-cell={`goal:${row.id}`}><span>{row.note}</span></span></td>}
                {isPlain ? null : columns.map(({ id }) => <td key={id} className={cellClass(id)}><Figure row={row} columnId={id} figure={row.figures.get(id)} /></td>)}
              </tr>
            ))}
          </tbody>
        ) : null}
      </table>
      {menu ? <PopupMenu label={`Actions for ${menu.column.name}`} items={menuItems(menu.column)} at={menu.at} anchor={menu.anchor} onClose={() => setMenu(null)} /> : null}
    </div>
  );
}

/** Whether the table is scrolled sideways, so that a column can be out of view. */
function useIsWide(table: RefObject<HTMLTableElement | null>): boolean {
  const [isWide, setWide] = useState(false);
  useLayoutEffect(() => {
    if (typeof ResizeObserver === "undefined") return undefined;
    const { current } = table;
    const observer = new ResizeObserver(() => setWide(current!.offsetWidth > current!.parentElement!.clientWidth));
    observer.observe(current!);
    observer.observe(current!.parentElement!);
    return () => observer.disconnect();
  }, [table]);
  return isWide;
}

/** The focus alone leaves a cell under the names that stay in view. */
function focusCell(cell: HTMLElement): void {
  cell.focus({ preventScroll: true });
  bringIntoView(cell);
}

function bringIntoView(cell: HTMLElement | null): void {
  cell?.closest("th, td")!.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

/** An empty cell, which a screen reader reads as words. */
const Nothing = ({ says }: { says: string }) => <><span aria-hidden="true">–</span><span className="visually-hidden">{says}</span></>;

function CaseHead({ column, isShown, isWorst, onShow, onMenu }: { column: LoadColumn; isShown: boolean; isWorst: boolean; onShow: () => void; onMenu: (anchor: Element, at?: { x: number; y: number }) => void }) {
  const words = [isWorst && "worst", !column.enabled && "off", !column.factors.size && "no loads"].filter(Boolean).join(", ");
  return (
    <div className="case-head">
      <button type="button" data-cell={`case:${column.id}`} aria-pressed={isShown} aria-keyshortcuts="F2 Delete Shift+F10" title={`Show ${column.name} on the part`} onClick={onShow} onContextMenu={(event: MouseEvent) => { event.preventDefault(); onMenu(event.currentTarget, { x: event.clientX, y: event.clientY }); }}>
        <span>{column.name}</span>
        {words ? <small>{words}</small> : null}
      </button>
      <button className="case-menu" type="button" tabIndex={-1} aria-label={`Actions for ${column.name}`} aria-haspopup="menu" title={`Rename, duplicate, switch off or delete ${column.name}`} onClick={(event) => onMenu(event.currentTarget)}><Ellipsis size={15} aria-hidden="true" /></button>
    </div>
  );
}

function LoadName({ load, study }: { load: Load; study: Study }) {
  const { selection, showForm } = useWorkspace();
  const isOpen = useWorkspaceState((state) => state.navigation.openEntry?.id === load.id);
  const text = <><span className="load-mark">{entryName(study, { kind: "load", id: load.id })}</span><span className="cases-type"> {load.type === "unsupported" ? "Not solved here" : entryTitle(load.type)}</span></>;
  return load.type === "unsupported"
    ? <span data-cell={`load:${load.id}`}>{text}</span>
    : <button type="button" data-cell={`load:${load.id}`} aria-pressed={isOpen} title="Open its form" onClick={() => { selection.openEntry("load", load.id); showForm(); }}>{text}</button>;
}

interface EditedCell {
  isEdited: boolean;
  onEdit: (cell: string) => void;
  onClose: (cell: string) => void;
}

function SizeCell({ load, context, isEdited, onEdit, onClose }: { load: Load; context: EntryContext } & EditedCell) {
  const { entries } = useWorkspace();
  const { study, unitSystem } = context;
  const cell = `size|${load.id}`;
  const name = entryName(study, { kind: "load", id: load.id });
  const quantity = load.type === "unsupported" || typeof load.parameters.sourceStudyId === "string" ? undefined : quantityAtArrow(load);
  const text = load.type === "unsupported" ? "" : entryLines({ kind: "load" }, load, context).title.replace(`${entryTitle(load.type)} `, "");
  if (!quantity) return <span data-cell={cell}>{text || "–"}</span>;
  const value = storedQuantity(load, quantity.key);
  if (!isEdited) return <button type="button" data-cell={cell} data-typed="" title={inPointerWords("Click or type to change it")} onClick={() => onEdit(cell)}>{value === undefined ? <strong className="cases-missing">size missing</strong> : text}</button>;
  return (
    <CellField onClose={() => onClose(cell)}>
      {(onTyped) => (
        <StoredQuantityField
          name={quantity.label}
          label={null}
          aria-label={`${name} ${quantity.label.toLowerCase()}`}
          kind={quantity.kind}
          value={value}
          unitSystem={unitSystem}
          example={quantity.example[unitSystem]}
          check={(next) => quantityProblem(load, name, quantity.key, next)}
          onStore={(next) => { if (next !== undefined) entries.setQuantity({ kind: "load", id: load.id }, quantity.key, next); }}
          onTyped={onTyped}
        />
      )}
    </CellField>
  );
}

function FactorCell({ cell, study, column, load, factor, isEdited, onEdit, onClose, onStore }: { cell: string; study: Study; column: LoadColumn; load: Load; factor: number; onStore: (factor: number) => void } & EditedCell) {
  const { select } = useWorkspace();
  const temperature = temperatureTimes(load, factor, useWorkspaceState(select.unitSystem));
  if (!isEdited) {
    return (
      <button type="button" data-cell={cell} data-typed="" title={temperature ?? inPointerWords("Click or type to change the factor")} onClick={() => onEdit(cell)}>
        {factor ? `× ${formatDisplayNumber(factor)}` : <Nothing says="not in this case" />}
        {temperature ? <span className="visually-hidden">: {temperature}</span> : null}
      </button>
    );
  }
  return (
    <CellField onClose={() => onClose(cell)}>
      {(onTyped) => (
        <StoredQuantityField
          name="Factor"
          label={null}
          aria-label={`Factor of ${entryName(study, { kind: "load", id: load.id })} in ${column.name}`}
          kind="ratio"
          value={factor || undefined}
          unitSystem="SI"
          example="1.5"
          placeholder="–"
          plain={plainFactor}
          optional
          check={(next) => {
            const edit = setLoadFactor(study, column.id, load.id, next);
            return edit && "rejected" in edit ? edit.rejected : null;
          }}
          onStore={(next) => onStore(next ?? 0)}
          onTyped={onTyped}
        />
      )}
    </CellField>
  );
}

/** "× 1.5" and "150 %" as 1.5, and a dash as nothing. */
export function plainFactor(text: string): string {
  const number = text.trim().replace(/^[x×*]\s*/iu, "");
  if (/^[-−–]$/u.test(number)) return "";
  if (!number.endsWith("%")) return number;
  const percent = parseQuantity(number.slice(0, -1), "ratio", "SI");
  return percent.ok && percent.unit === null ? String(Number((percent.stored / 100).toPrecision(12))) : number;
}

/** The field in a cell. It goes once it is left and nothing typed in it is still to be put right. */
function CellField({ onClose, children }: { onClose: () => void; children: (onTyped: (value: number | undefined | null) => void) => ReactNode }) {
  const field = useRef<HTMLDivElement>(null);
  const isTyped = useRef(false);
  /** The text can be the stored one again in the middle of typing, such as "400" on the way to "4005". */
  const isTyping = useRef(false);
  const isMounted = useRef(false);
  useLayoutEffect(() => {
    const input = field.current!.querySelector("input")!;
    input.focus();
    input.select();
  }, []);
  useEffect(() => {
    isMounted.current = true;
    return () => { isMounted.current = false; };
  }, []);
  return (
    <div
      ref={field}
      className="cell-field"
      onInputCapture={() => { isTyping.current = true; }}
      onKeyDownCapture={() => { isTyping.current = false; }}
      onBlurCapture={() => { isTyping.current = false; }}
      onBlur={(event) => { if (!isTyped.current && !event.currentTarget.contains(event.relatedTarget)) onClose(); }}
      onKeyDown={(event) => {
        if ((event.key !== "Enter" && event.key !== "Escape") || isTyped.current) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      {children((value) => {
        const wasTyped = isTyped.current;
        isTyped.current = value !== null;
        if (wasTyped && value === null && !isTyping.current && isMounted.current) onClose();
      })}
    </div>
  );
}

/** One result of one load case. A click shows it on the part. */
function Figure({ row, columnId, figure, note }: { row: CaseResultRow; columnId: string; figure: CaseFigure | undefined; note?: string }) {
  const workspace = useWorkspace();
  const cell = `figure:${row.id}:${columnId}`;
  if (!figure?.text) return <span data-cell={cell}><Nothing says={figure ? "not known" : "not solved"} />{note ? <small>{note}</small> : null}</span>;
  const { text, isMissed, position, place } = figure;
  const content = <>{isMissed ? <X className="missed" size={13} aria-hidden="true" /> : null}{text}{isMissed ? <span className="visually-hidden">, misses the goal</span> : null}{note ? <small>{note}</small> : null}{position === undefined ? null : <GoalBar position={position} state={isMissed ? "missed" : undefined} />}</>;
  return place && row.quantity
    ? <button type="button" data-cell={cell} title="Show it on the part" onClick={() => void showPlace(workspace, { ...place, quantity: row.quantity })}>{content}</button>
    : <span data-cell={cell}>{content}</span>;
}
