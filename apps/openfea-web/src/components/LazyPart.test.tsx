// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { lazyPart } from "./LazyPart";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const Table = ({ name }: { name: string }) => <p>{`Table ${name}`}</p>;
const failed = (retry: () => void, { name }: { name: string }) => <button type="button" onClick={retry}>{`Load ${name} again`}</button>;

test("a file that does not come leaves the rest of the app, and is asked for again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const load = vi.fn(async () => Table);
  load.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  const Part = lazyPart<{ name: string }>(load, failed);
  await act(async () => void render(<><h1>Part and results</h1><Part name="Runs" /></>));
  expect(screen.getByRole("heading")).toBeTruthy();
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Load Runs again" })));
  expect(screen.getByText("Table Runs")).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(2);
});

test("a file that was lost is asked for again when the next one opens", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const load = vi.fn(async () => Table);
  load.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  const Part = lazyPart<{ name: string }>(load, failed);
  const { rerender } = render(<Part key="Runs" name="Runs" />);
  await screen.findByRole("button", { name: "Load Runs again" });
  await act(async () => rerender(<Part key="Log" name="Log" />));
  expect(screen.getByText("Table Log")).toBeTruthy();
  await act(async () => rerender(<Part key="Runs" name="Runs" />));
  expect(load).toHaveBeenCalledTimes(2);
});

test("an error within the part is not taken for a lost file", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const Part = lazyPart<{ name: string }>(async () => () => { throw new Error("No such run"); }, failed);
  await expect(act(async () => void render(<Part name="Runs" />))).rejects.toThrow("No such run");
});
