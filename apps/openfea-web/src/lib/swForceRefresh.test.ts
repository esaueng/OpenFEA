import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { UPDATE_HOLD_LOCK } from "./updateHold";

const source = readFileSync(new URL("../../public/sw-force-refresh.js", import.meta.url), "utf8");

/** How long the worker gives a page to reload itself or to leave. */
const GRACE_MS = 10_000;

afterEach(() => { vi.useRealTimers(); });

/** The worker of a new build, with the pages that are open. */
function newWorker(openPages: readonly object[], { locks }: { locks?: object } = {}) {
  let pages = openPages;
  const stateListeners = new Set<() => void>();
  const worker = {
    state: "activating",
    addEventListener: (_: string, listener: () => void) => stateListeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => stateListeners.delete(listener)
  };
  const registration: { active: object | null } = { active: null };
  const listeners: Record<string, (event: { waitUntil: (promise: Promise<void>) => void }) => void> = {};
  runInNewContext(source, {
    URL, setTimeout, Date: { now: () => 123 },
    self: {
      location: { origin: "https://example.test" },
      navigator: { locks },
      registration,
      clients: { matchAll: async () => pages },
      addEventListener: (type: string, listener: typeof listeners[string]) => { listeners[type] = listener; }
    }
  });
  /** What the event waits for. */
  const dispatch = (type: string) => {
    const lifetime: Promise<void>[] = [];
    listeners[type]!({ waitUntil: (promise) => { lifetime.push(promise); } });
    return Promise.all(lifetime);
  };
  return {
    stateListeners,
    /** The pages that are open from now on. */
    show: (next: readonly object[]) => { pages = next; },
    install: (previous: object | null) => {
      registration.active = previous;
      return dispatch("install");
    },
    activate: () => {
      registration.active = worker;
      return dispatch("activate");
    },
    finish: () => {
      worker.state = "activated";
      for (const listener of stateListeners) listener();
    }
  };
}

describe("service-worker forced refresh lifecycle", () => {
  test("finishes activation before starting a navigation that waits for activation", async () => {
    // This is deliberately unresolved: Chromium gates same-scope navigation
    // on activation. activate.waitUntil must never depend on this promise.
    vi.useFakeTimers();
    const navigate = vi.fn(() => new Promise<void>(() => {}));
    const { install, activate, finish, stateListeners } = newWorker([
      { id: "0", url: "https://example.test/?project=qa", navigate },
      { id: "1", url: "https://example.test/?openfea-sw-refresh=123", navigate },
      { id: "2", url: "https://example.test/health", navigate },
      { id: "3", url: "https://example.test/healthz?probe=monitor", navigate },
      { id: "4", url: "https://example.test/api/project-backups/example", navigate },
      { id: "5", url: "https://other.test/", navigate }
    ]);
    await install({ state: "activated" });
    await activate();
    expect(navigate).not.toHaveBeenCalled();
    finish();
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(navigate).toHaveBeenCalledExactlyOnceWith("https://example.test/?project=qa&openfea-sw-refresh=123");
    expect(stateListeners.size).toBe(0);
  });

  // The refresh replaced the navigation and brought the old address back.
  test("leaves a tab alone that is on its way to another address during activation", async () => {
    vi.useFakeTimers();
    const navigateOld = vi.fn(async () => {});
    const navigateNew = vi.fn(async () => {});
    const { install, activate, finish, show } = newWorker([{ id: "old", url: "https://example.test/?a=1", navigate: navigateOld }]);
    await install({ state: "activated" });
    await activate();
    finish();
    // The old document stays the tab's page until the new one arrives.
    await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
    expect(navigateOld).not.toHaveBeenCalled();
    show([{ id: "new", url: "https://example.test/?a=2", navigate: navigateNew }]);
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(navigateOld).not.toHaveBeenCalled();
    expect(navigateNew).not.toHaveBeenCalled();
  });

  test("a page that began to hold after the install is refreshed once it lets go", async () => {
    vi.useFakeTimers();
    let isHeld = false;
    const request = async (_name: string, _options: object, work: (lock: object | null) => boolean) => work(isHeld ? null : {});
    const navigate = vi.fn(async () => {});
    const { install, activate, finish } = newWorker([{ id: "old", url: "https://example.test/", navigate }], { locks: { request } });
    await install({ state: "activated" });
    await activate();
    finish();
    isHeld = true;
    await vi.advanceTimersByTimeAsync(GRACE_MS + 5000);
    expect(navigate).not.toHaveBeenCalled();
    isHeld = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(navigate).toHaveBeenCalledOnce();
  });

  // It took the ticks and the part that was being read with it, seconds after a newcomer had opened the page.
  test("leaves the pages alone on a first visit, which already are this build", async () => {
    vi.useFakeTimers();
    const navigate = vi.fn();
    const { install, activate, finish } = newWorker([{ id: "old", url: "https://example.test/", navigate }]);
    await install(null);
    await activate();
    finish();
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(navigate).not.toHaveBeenCalled();
  });

  test("an update is not installed while a page holds what a reload would lose", async () => {
    vi.useFakeTimers();
    let isHeld = true;
    const request = vi.fn(async (_name: string, _options: object, work: (lock: object | null) => boolean) => work(isHeld ? null : {}));
    const { install } = newWorker([], { locks: { request } });
    const installed = vi.fn();
    void install({ state: "activated" }).then(installed);
    await vi.advanceTimersByTimeAsync(5000);
    expect(installed).not.toHaveBeenCalled();
    isHeld = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(installed).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]!.slice(0, 2)).toEqual([UPDATE_HOLD_LOCK, { ifAvailable: true }]);
  });
});
