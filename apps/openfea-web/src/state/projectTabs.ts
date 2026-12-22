/** The part of the browser's lock manager that is used here. */
export interface TabLocks {
  request: (name: string, work: () => Promise<void>) => Promise<unknown>;
  query: () => Promise<{ held?: ReadonlyArray<{ name?: string }> }>;
}

/**
 * Tells the tabs of this browser which project each of them has open. That is
 * a lock, because the browser ends it even when a tab crashes.
 */
export function createProjectTabs(page: string, locks: TabLocks | null) {
  let shown: { id: string; release: () => void } | null = null;
  const allLocks = "openfea.project/";
  const locksOf = (id: string) => `${allLocks}${id}/`;

  return {
    /** This tab now has the project open, or none. */
    showOpen(id: string | null): void {
      if (!locks || id === (shown?.id ?? null)) return;
      shown?.release();
      shown = null;
      if (id === null) return;
      const left = new Promise<void>((release) => { shown = { id, release }; });
      locks.request(`${locksOf(id)}${page}`, () => left).catch(() => undefined);
    },

    /** Whether another tab has the project open, or without an id any project. Where that cannot be known it may have: extra data is easier to bear than lost work. */
    async isOpenElsewhere(id?: string): Promise<boolean> {
      if (!locks) return true;
      try {
        const { held = [] } = await locks.query();
        return held.some(({ name }) => name?.startsWith(id === undefined ? allLocks : locksOf(id)) && !name.endsWith(`/${page}`));
      } catch {
        return true;
      }
    }
  };
}
