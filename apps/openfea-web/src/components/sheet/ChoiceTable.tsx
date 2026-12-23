import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

export interface ChoiceRow {
  id: number | string;
  name: string;
  cells: readonly ReactNode[];
  /** Stands in the order of the others, and nothing can be shown of it. */
  isFixed?: boolean;
}

/** Rows of which one is shown on the part. The table is one stop for the Tab key, and the arrow keys show as they go. */
export function ChoiceTable({ label, head, columns, rows, foot, shownId, onShow }: {
  label: string;
  /** Stands over the names. */
  head: ReactNode;
  /** Numbers, unless said otherwise. */
  columns: ReadonlyArray<{ head: ReactNode; isText?: boolean }>;
  rows: readonly ChoiceRow[];
  foot?: ReactNode;
  /** Null while the part shows none of them. */
  shownId: ChoiceRow["id"] | null;
  onShow: (id: ChoiceRow["id"]) => void;
}) {
  const table = useRef<HTMLTableElement>(null);
  const choices = rows.filter(({ isFixed }) => !isFixed);
  const stop = choices.some(({ id }) => id === shownId) ? shownId : choices[0]?.id;

  // Another control can show a row that is out of view. Only the box of the table moves for it.
  useLayoutEffect(() => {
    const box = table.current!.parentElement!;
    const row = table.current!.querySelector('[aria-pressed="true"]')?.closest("tr");
    if (!row) return;
    const [frame, place] = [box.getBoundingClientRect(), row.getBoundingClientRect()];
    const top = frame.top + (table.current!.tHead?.offsetHeight ?? 0);
    if (place.top < top) box.scrollTop -= top - place.top;
    else if (place.bottom > frame.bottom) box.scrollTop += place.bottom - frame.bottom;
  }, [shownId]);

  function goByKey(event: KeyboardEvent<HTMLElement>): void {
    if (event.altKey || event.ctrlKey || event.metaKey || !(event.target as HTMLElement).matches("[data-row]")) return;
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
        {rows.map(({ id, name, cells, isFixed }) => (
          <tr key={id} data-fixed={isFixed || undefined}>
            <th scope="row">{isFixed ? name : <button type="button" className="text-button" data-row="" tabIndex={id === stop ? 0 : -1} aria-pressed={id === shownId} onClick={() => onShow(id)}>{name}</button>}</th>
            {cells.map((cell, index) => <td key={index} className={columns[index]!.isText ? undefined : "is-number"}>{cell}</td>)}
          </tr>
        ))}
      </tbody>
      {foot ? <tfoot>{foot}</tfoot> : null}
    </table>
  );
}

/** What a column is measured in stands under its name. */
export const headIn = (label: string, units: string): ReactNode => <>{label}{units ? <small>{units}</small> : null}</>;
