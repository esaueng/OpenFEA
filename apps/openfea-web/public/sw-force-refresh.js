(() => {
  const refreshParam = "openfea-sw-refresh";
  // A service worker activates once per newly installed build. Use that
  // activation's timestamp instead of a hand-maintained release string so
  // every deploy moves already-open tabs onto the new precached app shell.
  // A frozen value leaves long-lived CAE sessions running old mesh/solver
  // code even after a corrected bundle has reached production.
  const refreshVersion = String(Date.now());
  // A page holds this lock while a reload would lose something
  // (src/lib/updateHold.ts).
  const holdLock = "openfea.hold-update";
  // An open page reloads itself (src/lib/updateReload.ts), unless it is on its
  // way to another address: navigating it then would bring the old address
  // back. Only a page that is still there after this time is refreshed here.
  // Browsers stop an idle worker after about 30 seconds, so stay well below.
  const pageGraceMs = 10_000;
  let replacesOlderBuild = true;

  async function untilNoPageHolds() {
    const { locks } = self.navigator;
    if (!locks) return;
    while (!(await locks.request(holdLock, { ifAvailable: true }, (lock) => lock !== null))) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  self.addEventListener("install", (event) => {
    replacesOlderBuild = Boolean(self.registration.active);
    // The old build keeps working until the new one is installed. A browser
    // that gives up waiting installs it the next time the app is opened.
    if (replacesOlderBuild) event.waitUntil(untilNoPageHolds());
  });

  self.addEventListener("activate", (event) => {
    // On a first visit the open pages already are this build.
    if (!replacesOlderBuild) return;
    event.waitUntil(
      (async () => {
        const openPages = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });
        // A document that is loaded from now on already is the new build.
        const oldPageIds = new Set((await openPages()).map((client) => client.id));
        // Navigations in this scope wait for activation to finish. Awaiting
        // them in activate.waitUntil therefore deadlocks the new app shell.
        // Listen for the actual lifecycle transition instead of guessing a delay.
        const worker = self.registration.active;
        const refreshRemainingPages = async () => {
          await untilNoPageHolds();
          (await openPages()).forEach((client) => {
            if (!oldPageIds.has(client.id)) return;
            if (typeof client.navigate !== "function") return;
            let url;
            try {
              url = new URL(client.url);
            } catch {
              return;
            }
            if (url.origin !== self.location.origin) return;
            // Only the root URL is an app workspace. Do not add refresh query
            // parameters to Worker health/API responses open in other tabs.
            if (url.pathname !== "/") return;
            if (url.searchParams.get(refreshParam) === refreshVersion) return;
            url.searchParams.set(refreshParam, refreshVersion);
            try {
              void client.navigate(url.href).catch(() => {});
            } catch {
              // Navigation can fail if the tab closes during activation.
            }
          });
        };
        const onStateChange = () => {
          if (worker && worker.state !== "activated") return;
          worker?.removeEventListener("statechange", onStateChange);
          setTimeout(() => void refreshRemainingPages().catch(() => {}), pageGraceMs);
        };
        worker?.addEventListener("statechange", onStateChange);
        onStateChange();
      })()
    );
  });
})();
