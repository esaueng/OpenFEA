/** The service worker of a new version waits for this lock (public/sw-force-refresh.js), because it reloads the page. */
export const UPDATE_HOLD_LOCK = "openfea.hold-update";

/** Keeps a new version from reloading the page until the returned function is called. */
export function holdUpdates(): () => void {
  let release = () => undefined as void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  // Shared, so that every tab can hold it.
  globalThis.navigator?.locks?.request(UPDATE_HOLD_LOCK, { mode: "shared" }, () => held).catch(() => undefined);
  return release;
}
