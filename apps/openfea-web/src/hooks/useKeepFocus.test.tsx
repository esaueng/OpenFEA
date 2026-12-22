// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, test } from "vitest";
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
