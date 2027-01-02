import type { EngineErrorCode, EngineErrorDetails } from "./api";

export class EngineError extends Error {
  readonly name = "EngineError";

  constructor(readonly code: EngineErrorCode, message: string, readonly details: EngineErrorDetails = {}) {
    super(message);
  }
}

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
