import { describe, expect, test, vi } from "vitest";
import { createSelector, createStore, shallowEqual, watch } from "./store";

describe("createStore", () => {
  test("an update that returns the same state notifies nobody", () => {
    const store = createStore({ count: 0 });
    const listener = vi.fn();
    store.subscribe(listener);
    store.update((state) => state);
    expect(listener).not.toHaveBeenCalled();
    store.update((state) => ({ count: state.count + 1 }));
    expect(listener).toHaveBeenCalledOnce();
  });

  test("a listener that unsubscribes during a notification does not hide it from the others", () => {
    const store = createStore(0);
    const heard: string[] = [];
    const stopFirst = store.subscribe(() => { heard.push("first"); stopFirst(); });
    store.subscribe(() => heard.push("second"));
    store.update((value) => value + 1);
    expect(heard).toEqual(["first", "second"]);
  });
});

describe("watch", () => {
  test("runs now, then only when the selection changes, cleaning up the run before", () => {
    const store = createStore({ step: "model", other: 0 });
    const log: string[] = [];
    const stop = watch(store, (state) => state.step, (step) => {
      log.push(`start ${step}`);
      return () => log.push(`stop ${step}`);
    });
    store.update((state) => ({ ...state, other: 1 }));
    store.update((state) => ({ ...state, step: "mesh" }));
    stop();
    store.update((state) => ({ ...state, step: "run" }));
    expect(log).toEqual(["start model", "stop model", "start mesh", "stop mesh"]);
  });

  test("an effect that updates the store settles without nesting, and every run is cleaned up", () => {
    const store = createStore(0);
    const log: string[] = [];
    const stop = watch(store, (value) => value, (value) => {
      log.push(`start ${value}`);
      if (value < 2) store.update((current) => current + 1);
      return () => log.push(`stop ${value}`);
    });
    stop();
    expect(log).toEqual(["start 0", "stop 0", "start 1", "stop 1", "start 2", "stop 2"]);
  });
});

describe("selectors", () => {
  test("a selector recomputes only when an input changes", () => {
    const compute = vi.fn((left: number, right: number) => ({ sum: left + right }));
    const select = createSelector((state: { left: number; right: number; other: number }) => [state.left, state.right] as const, compute);
    const first = select({ left: 1, right: 2, other: 0 });
    expect(select({ left: 1, right: 2, other: 9 })).toBe(first);
    expect(select({ left: 1, right: 3, other: 9 })).toEqual({ sum: 4 });
    expect(compute).toHaveBeenCalledTimes(2);
  });

  test("shallowEqual tells an array from an object with the same keys", () => {
    expect(shallowEqual({ a: 1 }, { a: 1 })).toBe(true);
    expect(shallowEqual({ a: 1 }, { a: 1, b: undefined } as { a: number })).toBe(false);
    expect(shallowEqual<unknown>([], {})).toBe(false);
  });
});
