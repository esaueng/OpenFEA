// Runs before the entry script of index.html. When the entry script or one of
// its static imports fails to load, nothing of the app has started, so neither
// src/lib/loadModule.ts nor AppErrorBoundary can help and the page stays blank.
// This script loads the entry once more. An entry that threw while it ran
// raises its error on window, not on the script element, and is left alone.
// Background: docs/architecture/module-load-failures.md.
(() => {
  let retried = false;

  function showFailure() {
    const root = document.getElementById("root");
    if (!root || root.childElementCount > 0) return;
    const message = document.createElement("main");
    message.setAttribute("role", "alert");
    message.style.cssText = "max-width:32rem;margin:20vh auto;padding:0 1.5rem;font:16px/1.5 system-ui,sans-serif";
    const title = document.createElement("h1");
    title.textContent = "OpenFEA could not start.";
    const copy = document.createElement("p");
    copy.textContent = "Part of the app did not load. Projects saved in this browser are not affected.";
    const reload = document.createElement("button");
    reload.type = "button";
    reload.textContent = "Reload OpenFEA";
    reload.addEventListener("click", () => window.location.reload());
    message.append(title, copy, reload);
    root.append(message);
  }

  window.addEventListener("error", (event) => {
    const script = event.target;
    if (retried || !(script instanceof HTMLScriptElement) || script.type !== "module") return;
    retried = true;
    console.warn("OpenFEA is loading its start script a second time.", script.src);
    // The same URL: a query would create a second instance of the entry module.
    import(script.src).catch((error) => {
      console.error("OpenFEA could not start", error);
      showFailure();
    });
  }, true);
})();
