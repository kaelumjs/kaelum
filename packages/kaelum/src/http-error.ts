/**
 * Shape of every error response Kaelum sends.
 *
 * @example
 * { "error": { "code": "NOT_FOUND", "message": "User not found", "details": { "id": "42" } } }
 */
export interface ErrorBody {
  error: {
    /** Machine-readable code, e.g. `NOT_FOUND` or `VALIDATION_ERROR`. */
    code: string;
    /** Readable description, safe to show to users. */
    message: string;
    /** Extra data, present only when there is something to add. */
    details?: unknown;
  };
}

const DEFAULT_CODES: Record<number, string> = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  405: "METHOD_NOT_ALLOWED",
  409: "CONFLICT",
  422: "UNPROCESSABLE_ENTITY",
  429: "TOO_MANY_REQUESTS",
  500: "INTERNAL_ERROR",
  503: "SERVICE_UNAVAILABLE",
};

const DEFAULT_MESSAGES: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  409: "Conflict",
  422: "Unprocessable Entity",
  429: "Too Many Requests",
  500: "Internal Server Error",
  503: "Service Unavailable",
};

/** The default `code` for a status: 404 → `NOT_FOUND`, 409 → `CONFLICT`, other 5xx → `INTERNAL_ERROR`. */
export function defaultErrorCode(status: number): string {
  return DEFAULT_CODES[status] ?? (status >= 500 ? "INTERNAL_ERROR" : "ERROR");
}

/** The default `message` for a status: 404 → "Not Found". */
export function defaultErrorMessage(status: number): string {
  return DEFAULT_MESSAGES[status] ?? (status >= 500 ? "Internal Server Error" : "Error");
}

/** Build the JSON body for an error response. */
export function errorBody(status: number, message?: string, code?: string, details?: unknown): ErrorBody {
  const body: ErrorBody = {
    error: {
      code: code ?? defaultErrorCode(status),
      message: message ?? defaultErrorMessage(status),
    },
  };
  if (details !== undefined) body.error.details = details;
  return body;
}

/** Options of `new HttpError(status, message, options)`. */
export interface HttpErrorOptions {
  /** Machine-readable code. Defaults to one derived from the status. */
  code?: string;
  /** Extra data sent to the client under `error.details`. */
  details?: unknown;
  /** The underlying error, kept for logs and never sent to the client. */
  cause?: unknown;
}

/**
 * Throw from a handler, a function it calls, or async middleware to answer
 * with a specific HTTP status and the standard error body.
 *
 * @example
 * throw new HttpError(404, "User not found");
 * throw new HttpError(409, "Email already in use", { code: "EMAIL_TAKEN", details: { email } });
 *
 * @see https://kaelumjs.matthcodes.dev/guide/errors/
 */
export class HttpError extends Error {
  /** HTTP status of the response. */
  readonly status: number;
  /** Machine-readable code sent as `error.code`. */
  readonly code: string;
  /** Sent as `error.details` when set. */
  readonly details?: unknown;

  constructor(status: number, message?: string, options: HttpErrorOptions = {}) {
    super(message ?? defaultErrorMessage(status), { cause: options.cause });
    this.name = "HttpError";
    this.status = status;
    this.code = options.code ?? defaultErrorCode(status);
    this.details = options.details;
  }

  /** The response body: `{ error: { code, message, details? } }`. */
  toJSON(): ErrorBody {
    return errorBody(this.status, this.message, this.code, this.details);
  }
}
