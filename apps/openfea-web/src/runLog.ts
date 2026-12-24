export interface WorkspaceLogEntry {
  message: string;
  at: number;
}

export type WorkspaceLogLevel = "OK" | "ERR" | "INFO";

export function workspaceLogLevel(message: string): WorkspaceLogLevel {
  // A solve says at each round how large its error still is.
  if (/\b(fail(ed)?|could not|unavailable)\b|\berror\b(?! \d)/i.test(message)) return "ERR";
  if (/^(Results ready|Meshed with|Mesh generated)|\bcomplete\.|\bare ready\./.test(message)) return "OK";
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
