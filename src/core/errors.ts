/** Stable, machine-readable error codes returned by every Chiron tool. */
export type ErrorCode =
  | "PROJECT_REQUIRED"
  | "PROJECT_NOT_FOUND"
  | "PROJECT_EXISTS"
  | "NO_PROJECT"
  | "AMBIGUOUS_PROJECT"
  | "INVALID_CONFIG"
  | "UNSUPPORTED_SCHEMA"
  | "CORRUPT_RECORD"
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "DUPLICATE_ID"
  | "PATH_ESCAPE"
  | "SYMLINK_REFUSED"
  | "UNSAFE_SOURCE"
  | "EXTERNAL_NOT_ALLOWED"
  | "FILE_TOO_LARGE"
  | "INVALID_PDF"
  | "RULE_VIOLATION"
  | "LOCKED"
  | "IO_ERROR"
  | "REVEAL_BEFORE_ATTEMPT"
  | "MISCONCEPTION_REQUIRED"
  | "ATTRIBUTION_REQUIRED";

export class ChironError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly hint?: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ChironError";
  }
  toJSON() {
    return { code: this.code, message: this.message, hint: this.hint, details: this.details };
  }
}
