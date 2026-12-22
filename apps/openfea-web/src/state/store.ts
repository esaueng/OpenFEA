import { useMemo, useSyncExternalStore } from "react";

export interface Store<State> {
  getState: () => State;
  /** Replaces the state with `update(state)`. Returning the same object notifies nobody. */
  update: (update: (state: State) => State) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createStore<State>(initialState: State): Store<State> {
  let state = initialState;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    update(update) {
      const next = update(state);
      if (Object.is(next, state)) return;
      state = next;
      // A copy, so a listener that unsubscribes (or subscribes) during the
      // notification does not change who hears about this update.
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}

/**
 * Subscribes a component to one selected value. The component re-renders only
 * when the selection changes under `isEqual`.
 */
export function useStore<State, Selection>(
  store: Store<State>,
  selector: (state: State) => Selection,
  isEqual: (left: Selection, right: Selection) => boolean = Object.is
): Selection {
  const getSelection = useMemo(() => {
    let cache: { state: State; selection: Selection } | null = null;
    return () => {
      const state = store.getState();
      if (cache && Object.is(cache.state, state)) return cache.selection;
      const selection = selector(state);
      cache = { state, selection: cache && isEqual(cache.selection, selection) ? cache.selection : selection };
      return cache.selection;
    };
  }, [isEqual, selector, store]);
  return useSyncExternalStore(store.subscribe, getSelection, getSelection);
}

type WatchCleanup = () => void;

/**
 * Runs `effect` now and again whenever the selected value changes, outside
 * React. As with useEffect, the previous run's cleanup is called first.
 */
export function watch<State, Selection>(
  store: Store<State>,
  selector: (state: State) => Selection,
  effect: (selection: Selection) => WatchCleanup | void,
  isEqual: (left: Selection, right: Selection) => boolean = Object.is
): () => void {
  let selection: Selection;
  let started = false;
  let running = false;
  let stopped = false;
  let cleanup: WatchCleanup | void;
  const settle = () => {
    // An effect may itself update the store. Finish it first, then look again,
    // so runs never nest and every run gets its cleanup.
    if (running) return;
    running = true;
    try {
      while (!stopped) {
        const next = selector(store.getState());
        if (started && isEqual(selection, next)) return;
        started = true;
        selection = next;
        const previousCleanup = cleanup;
        cleanup = undefined;
        previousCleanup?.();
        cleanup = effect(next);
      }
    } finally {
      running = false;
    }
  };
  const unsubscribe = store.subscribe(settle);
  settle();
  return () => {
    stopped = true;
    unsubscribe();
    const lastCleanup = cleanup;
    cleanup = undefined;
    lastCleanup?.();
  };
}

export function shallowEqual<Value>(left: Value, right: Value): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftKeys = Object.keys(left) as Array<keyof Value>;
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((key) => Object.hasOwn(right, key) && Object.is(left[key], right[key]));
}

/**
 * A selector that recomputes only when one of its inputs changes, so every
 * subscriber of an expensive derived value shares the one computed copy.
 */
export function createSelector<State, const Inputs extends readonly unknown[], Result>(
  inputs: (state: State) => Inputs,
  compute: (...inputs: Inputs) => Result
): (state: State) => Result {
  let last: { inputs: Inputs; result: Result } | null = null;
  return (state) => {
    const next = inputs(state);
    if (last && last.inputs.length === next.length && last.inputs.every((value, index) => Object.is(value, next[index]))) return last.result;
    const result = compute(...next);
    last = { inputs: next, result };
    return result;
  };
}
