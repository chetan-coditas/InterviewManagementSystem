/**
 * All time arithmetic is done on absolute UTC instants. The office timezone is
 * only used to interpret wall-clock input (a booking date + time) and to decide
 * which calendar day "today" is. That keeps DST and midnight behaviour explicit.
 */

export const DEFAULT_OFFICE_TIMEZONE = "Asia/Kolkata";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})$/;

export interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number;
  minute: number;
  second: number;
}

export function isValidTimeZone(tz: string): boolean {
  if (!tz || typeof tz !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function resolveOfficeTimezone(explicit?: string): string {
  const candidate = explicit ?? process.env.OFFICE_TZ ?? DEFAULT_OFFICE_TIMEZONE;
  return isValidTimeZone(candidate) ? candidate : DEFAULT_OFFICE_TIMEZONE;
}

function formatter(tz: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function toZonedParts(date: Date, tz: string): ZonedParts {
  const parts = formatter(tz).formatToParts(date);
  const get = (type: string): number => {
    const part = parts.find((p) => p.type === type);
    return part ? Number.parseInt(part.value, 10) : 0;
  };
  // Some engines render midnight as hour "24" for hour12:false; normalise.
  const hour = get("hour") === 24 ? 0 : get("hour");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour,
    minute: get("minute"),
    second: get("second"),
  };
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** Calendar date in the office timezone, formatted `YYYY-MM-DD`. */
export function formatDateInTz(date: Date, tz: string): string {
  const p = toZonedParts(date, tz);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** Wall-clock time in the office timezone, formatted `HH:mm`. */
export function formatTimeInTz(date: Date, tz: string): string {
  const p = toZonedParts(date, tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** Offset of `tz` at the given instant, in milliseconds (local - UTC). */
export function getTimeZoneOffsetMs(timestamp: number, tz: string): number {
  const base = Math.floor(timestamp / 1000) * 1000;
  const p = toZonedParts(new Date(base), tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - base;
}

export interface ParsedDate {
  year: number;
  month: number;
  day: number;
}

/** Strictly parse a real calendar date. Returns null for malformed/impossible dates. */
export function parseDateOnly(value: unknown): ParsedDate | null {
  if (typeof value !== "string") return null;
  const match = DATE_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 9999) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export interface ParsedTime {
  hour: number;
  minute: number;
}

/** Strictly parse `HH:mm` in 24-hour form. Returns null for anything else. */
export function parseTimeOnly(value: unknown): ParsedTime | null {
  if (typeof value !== "string") return null;
  const match = TIME_RE.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23) return null;
  if (minute < 0 || minute > 59) return null;
  return { hour, minute };
}

/**
 * Convert an office wall-clock date + time into an absolute UTC instant.
 *
 * Handles both DST directions by solving for the offset twice. A wall time that
 * does not exist (spring-forward gap) resolves to the instant the clock jumps
 * past it, and an ambiguous fall-back time resolves to the first occurrence.
 * Callers validate dates/times before calling this.
 */
export function zonedDateTimeToUtc(dateStr: string, timeStr: string, tz: string): Date {
  const date = parseDateOnly(dateStr);
  const time = parseTimeOnly(timeStr);
  if (!date || !time) {
    throw new RangeError(`Invalid zoned date/time: ${String(dateStr)} ${String(timeStr)}`);
  }
  const wall = Date.UTC(date.year, date.month - 1, date.day, time.hour, time.minute, 0, 0);
  let timestamp = wall;
  for (let i = 0; i < 3; i += 1) {
    const offset = getTimeZoneOffsetMs(timestamp, tz);
    const next = wall - offset;
    if (next === timestamp) break;
    timestamp = next;
  }
  return new Date(timestamp);
}

/** Absolute instant of the interview's booked start. */
export function interviewStartInstant(
  scheduledDate: string,
  startTime: string,
  tz: string,
): Date {
  return zonedDateTimeToUtc(scheduledDate, startTime, tz);
}

/** Absolute instant of the interview's booked end (start + duration). */
export function interviewEndInstant(
  scheduledDate: string,
  startTime: string,
  durationMinutes: number,
  tz: string,
): Date {
  return new Date(interviewStartInstant(scheduledDate, startTime, tz).getTime() + durationMinutes * 60_000);
}

/** First instant of the office calendar day containing `date`. */
export function startOfDay(date: Date, tz: string): Date {
  const p = toZonedParts(date, tz);
  return zonedDateTimeToUtc(
    `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`,
    "00:00",
    tz,
  );
}

/** First instant of the *next* office calendar day (exclusive end bound). */
export function startOfNextDay(date: Date, tz: string): Date {
  const p = toZonedParts(date, tz);
  const probe = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  return zonedDateTimeToUtc(`${probe.toISOString().slice(0, 10)}`, "00:00", tz);
}

/** Inclusive end of an office calendar day (23:59:59.999 local). */
export function endOfDay(date: Date, tz: string): Date {
  return new Date(startOfNextDay(date, tz).getTime() - 1);
}

/** `YYYY-MM-DD` of "today" for the supplied instant in the office timezone. */
export function todayDateString(now: Date, tz: string): string {
  return formatDateInTz(now, tz);
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

/** True when the instant falls on the supplied office calendar date. */
export function isOnDate(instant: Date | null, dateStr: string, tz: string): boolean {
  return instant !== null && formatDateInTz(instant, tz) === dateStr;
}

/**
 * Overdue is *strictly* after the deadline: a candidate returning exactly at
 * start + duration is on time.
 */
export function isOverdue(deadline: Date | null, now: Date): boolean {
  return deadline !== null && now.getTime() > deadline.getTime();
}
