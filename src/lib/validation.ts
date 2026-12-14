import { AppError, validationError, type FieldErrors } from "./errors.ts";
import { parseDateOnly, parseTimeOnly } from "./time.ts";

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const ALLOWED_PHOTO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

export interface CandidateFields {
  fullName: string;
  phone: string | null;
  email: string | null;
  roleAppliedFor: string | null;
  notes: string | null;
}

export interface InterviewFields {
  candidateId: string;
  scheduledDate: string;
  startTime: string;
  durationMinutes: number;
  notes: string | null;
}

export interface PhotoInput {
  data: Buffer;
  mimeType: string;
}

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw validationError({ body: "Request body must be a JSON object." });
  }
  return input as Record<string, unknown>;
}

function cleanOptionalString(
  value: unknown,
  field: string,
  maxLength: number,
  fields: FieldErrors,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    fields[field] = "Must be text.";
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLength) {
    fields[field] = `Must be at most ${maxLength} characters.`;
    return null;
  }
  return trimmed;
}

/** Digits-only form used for uniqueness comparisons. */
export function normalizePhone(value: string): string {
  return value.replace(/\D/g, "");
}

const PHONE_SHAPE_RE = /^\+?[\d\s\-().]+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidPhone(value: string): boolean {
  if (!PHONE_SHAPE_RE.test(value)) return false;
  const digits = normalizePhone(value);
  return digits.length >= 7 && digits.length <= 15;
}

export function validateCandidateCreate(input: unknown): CandidateFields {
  const raw = asRecord(input);
  const fields: FieldErrors = {};

  let fullName = "";
  if (typeof raw.fullName !== "string") {
    fields.fullName = "Full name is required.";
  } else {
    fullName = raw.fullName.trim();
    if (fullName.length === 0) fields.fullName = "Full name is required.";
    else if (fullName.length > 120) fields.fullName = "Full name must be at most 120 characters.";
  }

  const phone = cleanOptionalString(raw.phone, "phone", 32, fields);
  if (phone !== null && !isValidPhone(phone)) {
    fields.phone = "Must be a valid phone number (7 to 15 digits, optional leading +).";
  }

  const email = cleanOptionalString(raw.email, "email", 254, fields);
  if (email !== null && !EMAIL_RE.test(email)) {
    fields.email = "Must be a valid email address.";
  }

  const roleAppliedFor = cleanOptionalString(raw.roleAppliedFor, "roleAppliedFor", 80, fields);
  const notes = cleanOptionalString(raw.notes, "notes", 1000, fields);

  if (Object.keys(fields).length > 0) throw validationError(fields);
  return { fullName, phone, email, roleAppliedFor, notes };
}

export type CandidatePatch = Partial<CandidateFields>;

export function validateCandidatePatch(input: unknown): CandidatePatch {
  const raw = asRecord(input);
  const fields: FieldErrors = {};
  const patch: CandidatePatch = {};

  if ("fullName" in raw) {
    if (typeof raw.fullName !== "string") {
      fields.fullName = "Full name is required.";
    } else {
      const fullName = raw.fullName.trim();
      if (fullName.length === 0) fields.fullName = "Full name is required.";
      else if (fullName.length > 120) fields.fullName = "Full name must be at most 120 characters.";
      else patch.fullName = fullName;
    }
  }

  if ("phone" in raw) {
    const phone = cleanOptionalString(raw.phone, "phone", 32, fields);
    if (phone !== null && !isValidPhone(phone)) {
      fields.phone = "Must be a valid phone number (7 to 15 digits, optional leading +).";
    }
    patch.phone = phone;
  }

  if ("email" in raw) {
    const email = cleanOptionalString(raw.email, "email", 254, fields);
    if (email !== null && !EMAIL_RE.test(email)) {
      fields.email = "Must be a valid email address.";
    }
    patch.email = email;
  }

  if ("roleAppliedFor" in raw) {
    patch.roleAppliedFor = cleanOptionalString(raw.roleAppliedFor, "roleAppliedFor", 80, fields);
  }

  if ("notes" in raw) {
    patch.notes = cleanOptionalString(raw.notes, "notes", 1000, fields);
  }

  if (Object.keys(fields).length > 0) throw validationError(fields);
  if (Object.keys(patch).length === 0) {
    throw validationError({ body: "No editable candidate fields were supplied." });
  }
  return patch;
}

export const MIN_DURATION_MINUTES = 5;
export const MAX_DURATION_MINUTES = 480;

function parseDuration(value: unknown, fields: FieldErrors): number {
  let numeric: number;
  if (value === undefined || value === null || value === "") {
    return 15;
  }
  if (typeof value === "number") {
    numeric = value;
  } else if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    numeric = Number(value.trim());
  } else {
    fields.durationMinutes = "Duration must be a whole number of minutes.";
    return 0;
  }
  if (!Number.isInteger(numeric)) {
    fields.durationMinutes = "Duration must be a whole number of minutes.";
    return 0;
  }
  if (numeric < MIN_DURATION_MINUTES || numeric > MAX_DURATION_MINUTES) {
    fields.durationMinutes = `Duration must be between ${MIN_DURATION_MINUTES} and ${MAX_DURATION_MINUTES} minutes.`;
    return 0;
  }
  return numeric;
}

export function validateInterviewCreate(input: unknown): InterviewFields {
  const raw = asRecord(input);
  const fields: FieldErrors = {};

  let candidateId = "";
  if (typeof raw.candidateId !== "string" || raw.candidateId.trim().length === 0) {
    fields.candidateId = "Candidate is required.";
  } else {
    candidateId = raw.candidateId.trim();
  }

  let scheduledDate = "";
  if (parseDateOnly(raw.scheduledDate) === null) {
    fields.scheduledDate = "Date must be a real calendar date in YYYY-MM-DD form.";
  } else {
    scheduledDate = raw.scheduledDate as string;
  }

  let startTime = "";
  if (parseTimeOnly(raw.startTime) === null) {
    fields.startTime = "Start time must be in 24-hour HH:mm form.";
  } else {
    startTime = raw.startTime as string;
  }

  const durationMinutes = parseDuration(raw.durationMinutes, fields);
  const notes = cleanOptionalString(raw.notes, "notes", 1000, fields);

  if (Object.keys(fields).length > 0) throw validationError(fields);
  return { candidateId, scheduledDate, startTime, durationMinutes, notes };
}

export type InterviewPatch = Partial<InterviewFields>;

export function validateInterviewPatch(input: unknown): InterviewPatch {
  const raw = asRecord(input);
  const fields: FieldErrors = {};
  const patch: InterviewPatch = {};

  if ("candidateId" in raw) {
    if (typeof raw.candidateId !== "string" || raw.candidateId.trim().length === 0) {
      fields.candidateId = "Candidate is required.";
    } else {
      patch.candidateId = raw.candidateId.trim();
    }
  }

  if ("scheduledDate" in raw) {
    if (parseDateOnly(raw.scheduledDate) === null) {
      fields.scheduledDate = "Date must be a real calendar date in YYYY-MM-DD form.";
    } else {
      patch.scheduledDate = raw.scheduledDate as string;
    }
  }

  if ("startTime" in raw) {
    if (parseTimeOnly(raw.startTime) === null) {
      fields.startTime = "Start time must be in 24-hour HH:mm form.";
    } else {
      patch.startTime = raw.startTime as string;
    }
  }

  if ("durationMinutes" in raw) {
    patch.durationMinutes = parseDuration(raw.durationMinutes, fields);
  }

  if ("notes" in raw) {
    patch.notes = cleanOptionalString(raw.notes, "notes", 1000, fields);
  }

  if (Object.keys(fields).length > 0) throw validationError(fields);
  if (Object.keys(patch).length === 0) {
    throw validationError({ body: "No editable interview fields were supplied." });
  }
  return patch;
}

function decodeBase64Strict(value: string): Buffer | null {
  const normalized = value.replace(/\s+/g, "");
  if (normalized.length === 0 || normalized.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) return null;
  return Buffer.from(normalized, "base64");
}

/** Detect the real image type from its signature instead of trusting the client. */
function detectImageMime(data: Buffer): string | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString("ascii") === "RIFF" &&
    data.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

export function validatePhoto(input: unknown): PhotoInput {
  const raw = asRecord(input);
  const mimeType = typeof raw.mimeType === "string" ? raw.mimeType.toLowerCase().split(";")[0]!.trim() : "";
  let data: Buffer | null = null;
  if (Buffer.isBuffer(raw.data)) data = raw.data;
  else if (raw.data instanceof Uint8Array) data = Buffer.from(raw.data);
  else if (typeof raw.data === "string") {
    data = raw.data.length === 0 ? null : decodeBase64Strict(raw.data);
  }

  const fields: FieldErrors = {};
  if (!data || data.length === 0) fields.photo = "A photo is required to record entry.";
  else if (data.length > MAX_PHOTO_BYTES) fields.photo = "Photo must be at most 5 MB.";
  if (!(ALLOWED_PHOTO_MIME_TYPES as readonly string[]).includes(mimeType)) {
    fields.photo = fields.photo ?? "Photo must be a JPEG, PNG or WebP image.";
  }
  const detected = data && data.length > 0 ? detectImageMime(data) : null;
  if (data && data.length > 0 && detected === null) {
    fields.photo = fields.photo ?? "Photo content is not a valid JPEG, PNG or WebP image.";
  } else if (detected !== null && detected !== mimeType) {
    fields.photo = fields.photo ?? "Photo content does not match its declared type.";
  }
  if (Object.keys(fields).length > 0) {
    throw new AppError("PHOTO_INVALID", "The captured photo is not valid.", fields);
  }
  return { data: data as Buffer, mimeType };
}

export function validateLogin(input: unknown): { username: string; password: string } {
  const raw = asRecord(input);
  const fields: FieldErrors = {};
  const username = typeof raw.username === "string" ? raw.username.trim() : "";
  const password = typeof raw.password === "string" ? raw.password : "";
  if (username.length === 0) fields.username = "Username is required.";
  if (password.length === 0) fields.password = "Password is required.";
  if (Object.keys(fields).length > 0) throw validationError(fields);
  return { username, password };
}

export function parsePagination(input: { page?: unknown; pageSize?: unknown }): {
  page: number;
  pageSize: number;
} {
  const toPositiveInt = (value: unknown, fallback: number): number => {
    if (value === undefined || value === null || value === "") return fallback;
    const n = typeof value === "number" ? value : Number(value);
    if (!Number.isInteger(n) || n < 1) {
      throw validationError({ page: "Pagination values must be positive whole numbers." });
    }
    return n;
  };
  const page = toPositiveInt(input.page, 1);
  const pageSize = Math.min(toPositiveInt(input.pageSize, 20), 100);
  return { page, pageSize };
}
