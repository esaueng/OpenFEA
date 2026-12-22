/**
 * Stored results that the library does not list yet, because the project they
 * belong to is saved after them. Nothing else tells another tab, which makes
 * room for its own results, that these are needed. They are named by locks,
 * because the browser ends those even when a tab crashes.
 */
const LOCK_PREFIX = "openfea.unlisted-results/";
/** Names this page, as two tabs may store the same results. */
const page = crypto.randomUUID();
const held = new Map<string, () => void>();

const browserLocks = (): LockManager | undefined => globalThis.navigator?.locks;

/** Resolves once every tab can see it. */
export async function holdUnlistedResults(key: string): Promise<void> {
  if (held.has(key)) return;
  held.set(key, () => undefined);
  const locks = browserLocks();
  if (!locks) return;
  await new Promise<void>((resolve) => {
    locks.request(`${LOCK_PREFIX}${page}/${key}`, () => {
      resolve();
      return new Promise<void>((release) => { held.set(key, release); });
    }).catch(() => resolve());
  });
}

/** The library lists them now. */
export function releaseListedResults(keys: Iterable<string>): void {
  for (const key of keys) {
    held.get(key)?.();
    held.delete(key);
  }
}

/** Of all tabs. */
export async function unlistedResults(): Promise<string[]> {
  const locks = (await browserLocks()?.query())?.held ?? [];
  const elsewhere = locks.flatMap(({ name }) => name?.startsWith(LOCK_PREFIX) ? name.slice(LOCK_PREFIX.length + page.length + 1) : []);
  return [...held.keys(), ...elsewhere];
}
