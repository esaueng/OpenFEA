// Runs before the entry script of index.html, so that the empty page already
// has the ground of the theme that the app opens in. src/theme/tokens.css reads
// the attribute; src/hooks/usePageTheme.ts keeps it once the app has started.
// The same reading as readAutosavedThemeMode in src/autosaveStorage.ts;
// startupTheme.test.ts compares the two.
(() => {
  function read(storageName, key) {
    try {
      return window[storageName].getItem(key);
    } catch {
      return null;
    }
  }

  function parse(text) {
    try {
      const value = JSON.parse(text);
      return value?.version === 1 ? value : null;
    } catch {
      return null;
    }
  }

  const pointerKey = "openfea.workspace.open-project.v1";
  const pointer = parse(read("sessionStorage", pointerKey)) ?? parse(read("localStorage", pointerKey));
  const snapshot = parse(read("localStorage", "opencae.workspace.ui.autosave.v1"));
  const stored = pointer && !read("localStorage", "opencae.workspace.autosave.v1")
    ? pointer.themeMode
    : typeof snapshot?.savedAt === "string" ? snapshot.ui?.themeMode : undefined;
  document.documentElement.dataset.theme = stored === "dark" ? "dark" : "light";
})();
