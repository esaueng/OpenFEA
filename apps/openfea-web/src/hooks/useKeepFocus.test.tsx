// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, test } from "vitest";
import { HelpLabel } from "../components/panels/PanelChrome";
import { useKeepFocus } from "./useKeepFocus";

afterEach(cleanup);

function Page({ rows = ["one", "two", "three"], panel = true, busy = false }: { rows?: string[]; panel?: boolean; busy?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  useKeepFocus(root, main);
  return (
    <div ref={root}>
      <main ref={main} tabIndex={-1}>
        {panel && <aside>{rows.map((row) => <button key={row} type="button">Remove {row}</button>)}</aside>}
        <button type="button" disabled={busy}>Generate mesh</button>
      </main>
    </div>
  );
}

const focused = () => document.activeElement;
const button = (name: string) => screen.getByRole("button", { name });

test("a page that opens without a focused control takes the focus itself", () => {
  render(<Page />);
  expect(focused()).toBe(screen.getByRole("main"));
});

test("the row after a removed one takes its place, or the last one left", async () => {
  const { rerender } = render(<Page />);
  button("Remove two").focus();
  rerender(<Page rows={["one", "three"]} />);
  await waitFor(() => expect(focused()).toBe(button("Remove three")));
  rerender(<Page rows={["one"]} />);
  await waitFor(() => expect(focused()).toBe(button("Remove one")));
});

test("the page takes the focus when a whole part of it goes away", async () => {
  const { rerender } = render(<Page />);
  button("Remove two").focus();
  rerender(<Page panel={false} />);
  await waitFor(() => expect(focused()).toBe(screen.getByRole("main")));
});

test("a button of the answer strip that goes is followed by the next one there, not by one further down", async () => {
  function Strip({ asks }: { asks: boolean }) {
    const root = useRef<HTMLDivElement>(null);
    const main = useRef<HTMLElement>(null);
    useKeepFocus(root, main);
    return (
      <div ref={root}>
        <main ref={main} tabIndex={-1}>
          <section className="answer-strip">{asks ? <><button type="button">2 missing</button><button type="button">Take over</button></> : <button type="button">Run</button>}</section>
          <button type="button">Fit</button>
        </main>
      </div>
    );
  }
  const { rerender } = render(<Strip asks />);
  button("Take over").focus();
  rerender(<Strip asks={false} />);
  await waitFor(() => expect(focused()).toBe(button("Run")));
});

test("a button that was switched off while it worked has the focus again afterwards", async () => {
  const { rerender } = render(<Page />);
  button("Generate mesh").focus();
  rerender(<Page busy />);
  // As browsers do; the test DOM leaves it on the disabled button.
  (focused() as HTMLElement).blur();
  rerender(<Page />);
  await waitFor(() => expect(focused()).toBe(button("Generate mesh")));
});

test("clicking next to a control leaves it", async () => {
  const { rerender } = render(<Page />);
  button("Remove two").focus();
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  rerender(<Page rows={["one", "three"]} />);
  await Promise.resolve();
  expect(focused()).toBe(document.body);
});

/** Tab as a browser does it: the focus is on the page between two controls, and stays where a script puts it then. */
async function tabTo(next: HTMLElement) {
  act(() => (focused() as HTMLElement).blur());
  // What observes the page runs now, before the next control has the focus.
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
  if (focused() === document.body) act(() => next.focus());
}

function Help() {
  const root = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  useKeepFocus(root, main);
  return (
    <div ref={root} className="app-shell">
      <main ref={main} tabIndex={-1}>
        <button type="button">Before</button>
        <HelpLabel helpId="meshQuality">Mesh</HelpLabel>
        <button type="button">After</button>
      </main>
    </div>
  );
}

test("a help mark can be left with Tab and with Shift+Tab", async () => {
  // Its text goes away as the focus leaves, which used to bring the focus back.
  render(<Help />);
  const mark = screen.getByRole("button", { name: /help$/ });
  for (const next of ["After", "Before"]) {
    act(() => mark.focus());
    expect(screen.getByRole("tooltip")).toBeTruthy();
    await tabTo(button(next));
    expect(screen.queryByRole("tooltip")).toBeNull();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(focused()).toBe(button(next));
  }
});
