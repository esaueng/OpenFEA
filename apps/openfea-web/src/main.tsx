import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { loadModule } from "./lib/loadModule";
import { registerOfflineCaching } from "./lib/registerOfflineCaching";
import "./theme/fonts.css";
import "./theme/tokens.css";
import "./styles/app.css";
import "./styles/shell.css";

registerOfflineCaching();

// Debug/verification harnesses (plan A-M2). The production proof harnesses are
// statically dead-code eliminated in VITE_WASM_MESHING=0 opt-out builds, and
// every harness loads only when its URL flag is present:
// - ?meshProof=1|step|run drives a real end-to-end mesh and exposes
//   window.__openfeaMeshProof (scripts/verify-wasm-mesh-browser.mjs and
//   scripts/verify-offline-pwa.mjs always navigate with this parameter).
// - ?stepSelectionProof=1 is a dev-only regression for real-browser STEP
//   wall/top picking and support/load identity across display LODs.
// - ?solveBench=1 runs the 100k-DOF solve benchmark.
// - ?solveLadder=1&case=... runs one solve-ladder case (no meshing involved).
// Explicit verification builds exercise production worker packaging; regular
// release builds still remove these URL-triggered harnesses.
if ((import.meta.env.DEV || import.meta.env.VITE_BROWSER_PROOF === "1") && import.meta.env.VITE_WASM_MESHING !== "0") {
  const debugParams = new URLSearchParams(window.location.search);
  if (debugParams.has("meshProof")) void loadModule(() => import("./workers/meshHarness"));
  if (debugParams.has("stepSelectionProof")) void loadModule(() => import("./workers/stepSelectionHarness"));
  if (debugParams.has("solveBench")) void loadModule(() => import("./workers/solveBenchHarness"));
}
if ((import.meta.env.DEV || import.meta.env.VITE_BROWSER_PROOF === "1") && new URLSearchParams(window.location.search).has("solveLadder")) {
  void loadModule(() => import("./workers/solveLadderHarness"));
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>
);
