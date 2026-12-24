import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Play, Square, X, XCircle } from "lucide-react";
import { useFocusTrap } from "../hooks/useFocusTrap";
import {
  VALIDATION_BENCHMARKS,
  metricAcceptanceLabel,
  metricPercentError,
  type ValidationBenchmarkId,
  type ValidationBenchmarkResult
} from "../validation/benchmarkRegistry";
import { cancelValidationBenchmark, runValidationBenchmarkInWorker } from "../workers/validationWorkerClient";
import { PanelWarning } from "./panels/PanelChrome";
import "../styles/dialogs.css";

export function ValidationGallery({ onClose }: { onClose: () => void }) {
  const dialogRef = useFocusTrap<HTMLElement>(true, onClose);
  const [selectedId, setSelectedId] = useState<ValidationBenchmarkId>(VALIDATION_BENCHMARKS[0]?.id ?? "cantilever-static");
  const [runningId, setRunningId] = useState<ValidationBenchmarkId | null>(null);
  const [localResults, setLocalResults] = useState<Partial<Record<ValidationBenchmarkId, ValidationBenchmarkResult>>>({});
  const [error, setError] = useState<string | null>(null);
  const selected = useMemo(
    () => VALIDATION_BENCHMARKS.find((benchmark) => benchmark.id === selectedId) ?? VALIDATION_BENCHMARKS[0]!,
    [selectedId]
  );
  const displayedResult = localResults[selected.id] ?? selected.releaseBaseline;
  const showingLocal = Boolean(localResults[selected.id]);

  useEffect(() => () => cancelValidationBenchmark(), []);

  async function runSelected() {
    setError(null);
    setRunningId(selected.id);
    try {
      const result = await runValidationBenchmarkInWorker(selected.id);
      setLocalResults((current) => ({ ...current, [selected.id]: result }));
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "Validation benchmark failed.");
    } finally {
      setRunningId(null);
    }
  }

  function cancelRun() {
    cancelValidationBenchmark();
    setRunningId(null);
    setError("The check was stopped.");
  }

  return (
    <div
      className="workflow-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section ref={dialogRef} className="workflow-modal" role="dialog" aria-modal="true" aria-labelledby="validation-gallery-title">
        <header className="workflow-modal-header">
          <div>
            <h2 id="validation-gallery-title">Validation gallery</h2>
            <p>Release baselines and repeatable checks on this device</p>
          </div>
          <button className="icon-button" type="button" aria-label="Close validation gallery" onClick={onClose}><X size={18} aria-hidden="true" /></button>
        </header>

        <div className="dialog-columns">
          <nav className="dialog-list" aria-label="Validation benchmarks">
            {VALIDATION_BENCHMARKS.map((benchmark) => {
              const local = localResults[benchmark.id];
              const passed = local?.passed ?? benchmark.releaseBaseline.passed;
              return (
                <button
                  key={benchmark.id}
                  type="button"
                  aria-pressed={benchmark.id === selected.id}
                  onClick={() => setSelectedId(benchmark.id)}
                >
                  {passed ? <CheckCircle2 className="validation-status pass" size={15} role="img" aria-label="Passed" /> : <XCircle className="validation-status fail" size={15} role="img" aria-label="Failed" />}
                  <span><strong>{benchmark.title}</strong><small>{benchmark.category === "accuracy" ? "Accuracy" : "Performance"}{local ? " · local result" : " · release baseline"}</small></span>
                </button>
              );
            })}
          </nav>

          <div className="dialog-detail">
            <div className="validation-title">
              <h3>{selected.title}</h3>
              <span className={`validation-status ${displayedResult.passed ? "pass" : "fail"}`}>
                {displayedResult.passed ? <CheckCircle2 size={15} aria-hidden="true" /> : <XCircle size={15} aria-hidden="true" />}
                {displayedResult.passed ? "Passed" : "Failed"}
              </span>
            </div>
            <p>{selected.summary}</p>
            <p>Reference: {selected.oracle}</p>

            {displayedResult.metrics.map((metric) => {
              const errorPercent = metricPercentError(metric);
              const acceptance = metricAcceptanceLabel(metric);
              return (
                <div className="dialog-row" key={metric.id}>
                  <span>{metric.label}</span>
                  <span>
                    <strong>{formatMetric(metric.value)}{metric.units ? ` ${metric.units}` : ""}</strong>
                    <small>{metric.reference !== undefined
                      ? `Reference ${formatMetric(metric.reference)}${metric.units ? ` ${metric.units}` : ""}${errorPercent !== null ? ` · ${errorPercent.toFixed(2)}% error` : ""}`
                      : "Measured value"}</small>
                    {acceptance && <small className={`validation-metric-tolerance ${acceptance.within ? "within" : "outside"}`}>{acceptance.text}</small>}
                  </span>
                </div>
              );
            })}
            <div className="dialog-row">
              <span>{showingLocal ? "Measured on this device" : "Release baseline"}</span>
              <span>{displayedResult.durationMs.toLocaleString()} ms · {new Date(displayedResult.measuredAt).toLocaleDateString()}</span>
            </div>
            <ul className="validation-detail-list">
              {displayedResult.details.map((detail) => <li key={detail}>{detail}</li>)}
            </ul>
            {error ? <PanelWarning role="alert">{error}</PanelWarning> : null}
          </div>
        </div>

        <footer className="workflow-modal-footer">
          <p>These cases check single things the solver does. They do not prove that your part is calculated right.</p>
          {runningId ? (
            <button className="secondary" type="button" onClick={cancelRun}><Square size={15} />Stop</button>
          ) : (
            <button className="primary" type="button" onClick={() => void runSelected()}><Play size={15} />Run on this device</button>
          )}
        </footer>
      </section>
    </div>
  );
}

function formatMetric(value: number): string {
  if (Math.abs(value) >= 10_000) return Math.round(value).toLocaleString();
  if (Math.abs(value) >= 100) return value.toFixed(1);
  if (Math.abs(value) >= 1) return value.toFixed(3);
  return value.toPrecision(4);
}
