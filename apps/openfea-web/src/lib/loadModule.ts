/**
 * The one place that loads a lazy chunk on the page.
 *
 * Chrome can abort script requests of a healthy page (net::ERR_ABORTED), which
 * rejects the import with "Failed to fetch dynamically imported module". The
 * cause and the evidence are in docs/architecture/module-load-failures.md.
 * A rejected import is not a passing error for the app: React.lazy and the
 * promise caches keep the rejection until the page is reloaded.
 *
 * A module that failed to load is requested again by a second import() of the
 * same URL, its static dependencies included. The same URL also means one
 * instance per module; a cache-busting query would evaluate it a second time.
 * A module that threw while it ran is not run again: the second import()
 * returns the same error.
 *
 * public/startup-recovery.js does the same for the entry script, which no
 * import() loads.
 */
export async function loadModule<Module>(load: () => Promise<Module>): Promise<Module> {
  try {
    return await load();
  } catch (error) {
    // Retried, not hidden: the browser proofs print the console.
    console.warn("OpenFEA is loading a part of the app a second time.", error);
    return load();
  }
}
