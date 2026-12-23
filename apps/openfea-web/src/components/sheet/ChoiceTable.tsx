import { memo, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

export interface ChoiceRow {
  id: number | string;
  name: string;
  cells: readonly ReactNode[];
  /** Stands in the order of the others, and nothing can be shown of it. */
  isFixed?: boolean;
}

/** Numbers, unless said otherwise. */
export interface ChoiceColumn {
  head: ReactNode;
  isText?: boolean;
}

/** Rows of which one is shown on the part, or only read where `onShow` is absent. The table is one stop for the Tab key, and the arrow keys show as they go. */
export function ChoiceTable({ label, head, columns, rows, foot, shownId, onShow }: {
  label: string;
  /** Stands over the names. */
  head: ReactNode;
  columns: readonly ChoiceColumn[];
  rows: readonly ChoiceRow[];
  foot?: ReactNode;
  /** Null while the part shows none of them. */
  shownId: ChoiceRow["id"] | null;
  onShow?: (id: ChoiceRow["id"]) => void;
}) {
  const table = useRef<HTMLTableElement>(null);
  const choices = rows.filter(({ isFixed }) => !isFixed);
  const stop = choices.some(({ id }) => id === shownId) ? shownId : choices[0]?.id;

  // Another control can show a row that is out of view. Only the box of the table moves for it.
  useLayoutEffect(() => {
    const box = table.current!.parentElement!;
    const row = table.current!.querySelector("tr[data-shown]");
    if (!row) return;
    const [frame, place] = [box.getBoundingClientRect(), row.getBoundingClientRect()];
    const top = frame.top + (table.current!.tHead?.offsetHeight ?? 0);
    // Without the bar that scrolls it sideways.
    const bottom = frame.top + box.clientHeight;
    if (place.top < top) box.scrollTop -= top - place.top;
    else if (place.bottom > bottom) box.scrollTop += place.bottom - bottom;
  }, [shownId]);

  function goByKey(event: KeyboardEvent<HTMLElement>): void {
    if (!onShow || event.altKey || event.ctrlKey || event.metaKey || !(event.target as HTMLElement).matches("[data-row]")) return;
    const buttons = [...table.current!.querySelectorAll<HTMLElement>("[data-row]")];
    const at = buttons.indexOf(event.target as HTMLElement);
    const next = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = buttons[next];
    if (!target) return;
    target.focus({ preventScroll: true });
    onShow(choices[next]!.id);
  }

  return (
    <table ref={table} className="sheet-table choice-table" aria-label={label} onKeyDown={goByKey}>
      <thead><tr><th scope="col">{head}</th>{columns.map((column, index) => <th key={index} scope="col" className={column.isText ? undefined : "is-number"}>{column.head}</th>)}</tr></thead>
      <tbody>
        {rows.map((row) => <Row key={row.id} row={row} columns={columns} isShown={row.id === shownId} isStop={row.id === stop} onShow={onShow} />)}
      </tbody>
      {foot ? <tfoot>{foot}</tfoot> : null}
    </table>
  );
}

/** Drawn again only when it is shown or left, as a run over time can have a thousand of them. */
const Row = memo(function Row({ row: { id, name, cells, isFixed }, columns, isShown, isStop, onShow }: { row: ChoiceRow; columns: readonly ChoiceColumn[]; isShown: boolean; isStop: boolean; onShow?: (id: ChoiceRow["id"]) => void }) {
  return (
    <tr data-fixed={isFixed || undefined} data-shown={isShown || undefined}>
      <th scope="row">{isFixed || !onShow ? <span>{name}</span> : <button type="button" className="text-button" data-row="" tabIndex={isStop ? 0 : -1} aria-pressed={isShown} onClick={() => onShow(id)}>{name}</button>}</th>
      {cells.map((cell, index) => <td key={index} className={columns[index]!.isText ? undefined : "is-number"}>{cell}</td>)}
    </tr>
  );
});

/** What a column is measured in stands under its name. */
export const headIn = (label: ReactNode, units: string): ReactNode => <>{label}{units ? <small>{units}</small> : null}</>;
