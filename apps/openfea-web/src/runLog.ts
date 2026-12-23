export interface WorkspaceLogEntry {
  message: string;
  at: number;
}

export type WorkspaceLogLevel = "OK" | "ERR" | "INFO";

export function workspaceLogLevel(message: string): WorkspaceLogLevel {
  const normalized = message.toLowerCase();
  if (normalized.includes("complete") || normalized.includes("generated")) return "OK";
  if (/(error|fail|failed|unavailable|not configured|not enabled)/.test(normalized)) return "ERR";
  return "INFO";
}

export function logEntryParts(entry: WorkspaceLogEntry) {
  return {
    time: new Date(entry.at).toLocaleTimeString([], { hour12: false }),
    level: workspaceLogLevel(entry.message),
    message: entry.message
  };
}

export function formatLogEntry(entry: WorkspaceLogEntry) {
  const { time, level, message } = logEntryParts(entry);
  return `${time} ${level.padEnd(4, " ")} ${message}`;
}

export async function writeWorkspaceLogsToClipboard(text: string, clipboard?: Pick<Clipboard, "writeText">): Promise<"copied" | "unavailable" | "failed"> {
  if (!clipboard) return "unavailable";
  try {
    await clipboard.writeText(text);
    return "copied";
  } catch {
    return "failed";
  }
}
