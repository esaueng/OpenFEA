// The page around the worker. It hands what the worker says to the server of the proof.
const worker = new Worker("/worker.js", { type: "module" });
const tell = (answer) => fetch("/result", { method: "POST", body: JSON.stringify({ ...answer, browser: navigator.userAgent }) });
worker.onmessage = ({ data }) => tell(data);
worker.onerror = ({ message }) => tell({ error: `the worker did not start: ${message}` });
worker.postMessage(new URLSearchParams(location.search).get("what"));
