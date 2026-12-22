/** Beyond this the factorization gains little and a laptop has no core left for the page. */
const MAX_THREADS = 8;

/** Threads the solver uses: one core stays free for the page, which keeps rendering during the solve. */
export function solveThreadCount(): number {
  if (typeof SharedArrayBuffer === "undefined" || typeof navigator === "undefined") return 1;
  return Math.min(MAX_THREADS, Math.max(1, (navigator.hardwareConcurrency || 2) - 1));
}
