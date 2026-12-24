/* The keys of a table that is one stop for the Tab key. Each cell has one element with data-cell, which takes the focus. */
import type { KeyboardEvent } from "react";

/** The cell that had the focus last is the stop, or else the first. It is set on the elements, so that a step by key draws nothing again. */
export function keepOneTabStop(table: HTMLTableElement, stop = table.querySelector<HTMLElement>('[data-cell][tabindex="0"]')): void {
  const cells = table.querySelectorAll<HTMLElement>("[data-cell]");
  const kept = stop ?? cells[0];
  for (const cell of cells) cell.tabIndex = cell === kept ? 0 : -1;
}

const cellIn = (cell: HTMLTableCellElement) => (getComputedStyle(cell).display === "none" ? null : cell.querySelector<HTMLElement>("[data-cell]"));

/** Where an arrow key, Home or End leads from a cell. */
export function cellBeside(table: HTMLTableElement, from: HTMLElement, { key, ctrlKey, metaKey }: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey">): HTMLElement | null {
  const place = from.closest<HTMLTableCellElement>("td, th")!;
  const rows = [...table.rows];
  const row = place.parentElement as HTMLTableRowElement;
  const cellsOf = (item: HTMLTableRowElement) => [...item.cells].flatMap((cell) => cellIn(cell) ?? []);
  const toEdge = ctrlKey || metaKey;
  const beside = cellsOf(row);
  switch (key) {
    case "ArrowRight": return toEdge ? beside.at(-1)! : beside[beside.indexOf(from) + 1] ?? null;
    case "ArrowLeft": return toEdge ? beside[0]! : beside[beside.indexOf(from) - 1] ?? null;
    case "Home": return (toEdge ? cellsOf(rows[0]!) : beside)[0]!;
    case "End": return (toEdge ? cellsOf(rows.at(-1)!) : beside).at(-1)!;
    case "ArrowDown":
    case "ArrowUp": {
      const step = key === "ArrowDown" ? 1 : -1;
      const start = startOf(place);
      const found = rows.slice(step > 0 ? rows.indexOf(row) + 1 : 0, step > 0 ? undefined : rows.indexOf(row)).map((item) => cellOver(item, start)).filter((cell) => cell !== null);
      return (step > 0 ? toEdge ? found.at(-1) : found[0] : toEdge ? found[0] : found.at(-1)) ?? null;
    }
    default: return null;
  }
}

/** The first of the columns a cell stands over. */
function startOf(place: HTMLTableCellElement): number {
  return [...(place.parentElement as HTMLTableRowElement).cells].slice(0, place.cellIndex).reduce((columns, { colSpan }) => columns + colSpan, 0);
}

function cellOver(row: HTMLTableRowElement, column: number): HTMLElement | null {
  const place = [...row.cells].find((cell) => startOf(cell) <= column && column < startOf(cell) + cell.colSpan);
  return place ? cellIn(place) : null;
}
