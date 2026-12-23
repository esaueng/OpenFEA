import { useEffect, useRef, useState, type MouseEvent } from "react";
import { formatLogEntry, logEntryParts, writeWorkspaceLogsToClipboard } from "../../runLog";
import { useWorkspace, useWorkspaceState } from "../../state/workspace";

const COPY_FEEDBACK_MS = 2200;
const COPY_FEEDBACK = {
  copied: "Log copied to the clipboard.",
  unavailable: "The clipboard is not available. Select the lines and copy them.",
  failed: "The log could not be copied. Select the lines and copy them."
};

/** Everything the workspace said, the newest first. */
export function LogTab() {
  const { clearLog } = useWorkspace();
  const logs = useWorkspaceState((state) => state.messages.logs);
  const [copied, setCopied] = useState<keyof typeof COPY_FEEDBACK | null>(null);
  const [asksToClear, setAsksToClear] = useState(false);
  const clearRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(null), COPY_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  // The safe answer has the keyboard first.
  useEffect(() => { if (asksToClear) keepRef.current?.focus(); }, [asksToClear]);

  function keep() {
    setAsksToClear(false);
    requestAnimationFrame(() => clearRef.current?.focus());
  }

  function clear(event: MouseEvent) {
    // The second click of a double-click on "Clear log" lands here.
    if (!isDeliberateClick(event.detail)) return;
    setAsksToClear(false);
    clearLog();
  }

  return (
    <div className="log-tab">
      <div className="log-actions">
        <button className="secondary" type="button" disabled={!logs.length} onClick={() => void writeWorkspaceLogsToClipboard(logs.map(formatLogEntry).join("\n"), navigator.clipboard).then(setCopied)}>Copy log</button>
        {asksToClear && logs.length ? (
          <span role="group" aria-label="Confirm clearing the log" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); keep(); } }}>
            {clearLogQuestion(logs.length)}
            <button ref={keepRef} className="secondary" type="button" onClick={keep}>Keep</button>
            <button className="secondary" type="button" onClick={clear}>Clear</button>
          </span>
        ) : <button ref={clearRef} className="secondary" type="button" disabled={!logs.length} onClick={() => setAsksToClear(true)}>Clear log</button>}
        <span role="status" aria-live="polite">{copied ? COPY_FEEDBACK[copied] : ""}</span>
      </div>
      <pre tabIndex={0} aria-label="Log">
        {logs.map((entry, index) => {
          const { time, level, message } = logEntryParts(entry);
          return <div className="log-line" data-level={level} key={`${entry.at}-${index}`}><span>{time}</span><span>{level}</span><span>{message}</span></div>;
        })}
      </pre>
    </div>
  );
}

/** `detail` is 1 for a click and 0 for a key; the later clicks of a double-click count up. */
export const isDeliberateClick = (detail: number) => detail <= 1;

export const clearLogQuestion = (lines: number) => `Clear ${lines.toLocaleString()} ${lines === 1 ? "line" : "lines"}?`;
