export type ErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INVALID_TRANSITION"
  | "STALE_STATE"
  | "SLOT_CONFLICT"
  | "SLOT_IN_PAST"
  | "SLOT_CROSSES_MIDNIGHT"
  | "CANDIDATE_NOT_ACTIVE"
  | "CANDIDATE_HAS_FUTURE_INTERVIEWS"
  | "DUPLICATE_VALUE"
  | "ALREADY_ARCHIVED"
  | "ALREADY_CANCELLED"
  | "ALREADY_STARTED"
  | "ALREADY_RESOLVED"
  | "VISIT_NOT_EXPECTED"
  | "VISIT_ALREADY_EXITED"
  | "INTERVIEW_CANCELLED"
  | "PHOTO_REQUIRED"
  | "PHOTO_INVALID"
  | "INVALID_CREDENTIALS"
  | "ACCOUNT_DISABLED"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR";

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 422,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVALID_TRANSITION: 409,
  STALE_STATE: 409,
  SLOT_CONFLICT: 409,
  SLOT_IN_PAST: 422,
  SLOT_CROSSES_MIDNIGHT: 422,
  CANDIDATE_NOT_ACTIVE: 409,
  CANDIDATE_HAS_FUTURE_INTERVIEWS: 409,
  DUPLICATE_VALUE: 409,
  ALREADY_ARCHIVED: 409,
  ALREADY_CANCELLED: 409,
  ALREADY_STARTED: 409,
  ALREADY_RESOLVED: 409,
  VISIT_NOT_EXPECTED: 409,
  VISIT_ALREADY_EXITED: 409,
  INTERVIEW_CANCELLED: 409,
  PHOTO_REQUIRED: 422,
  PHOTO_INVALID: 422,
  INVALID_CREDENTIALS: 401,
  ACCOUNT_DISABLED: 403,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
};

export type FieldErrors = Record<string, string>;

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly fields: FieldErrors | undefined;

  constructor(code: ErrorCode, message: string, fields?: FieldErrors) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = STATUS_BY_CODE[code];
    this.fields = fields;
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

export function validationError(fields: FieldErrors, message = "One or more fields are invalid."): AppError {
  const firstField = Object.keys(fields)[0];
  const detail = firstField ? ` ${fields[firstField]}` : "";
  return new AppError("VALIDATION_ERROR", `${message}${detail}`.trim(), fields);
}

export function toErrorEnvelope(error: unknown): {
  status: number;
  body: { error: { code: ErrorCode; message: string; fields?: FieldErrors } };
} {
  if (isAppError(error)) {
    return {
      status: error.status,
      body: {
        error: {
          code: error.code,
          message: error.message,
          ...(error.fields ? { fields: error.fields } : {}),
        },
      },
    };
  }
  return {
    status: 500,
    body: { error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred." } },
  };
}
