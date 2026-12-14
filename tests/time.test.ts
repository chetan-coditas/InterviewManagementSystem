import { describe, expect, it } from "vitest";
import {
  addMinutes,
  endOfDay,
  formatDateInTz,
  formatTimeInTz,
  interviewEndInstant,
  interviewStartInstant,
  isOverdue,
  parseDateOnly,
  parseTimeOnly,
  startOfDay,
  startOfNextDay,
  todayDateString,
  zonedDateTimeToUtc,
} from "../src/lib/time.ts";

const IST = "Asia/Kolkata";
const NY = "America/New_York";

describe("office timezone helpers", () => {
  it("formats an instant into the office calendar date and time", () => {
    const instant = new Date("2026-06-15T20:00:00.000Z");
    expect(formatDateInTz(instant, IST)).toBe("2026-06-16");
    expect(formatTimeInTz(instant, IST)).toBe("01:30");
  });

  it("converts a wall-clock booking to UTC", () => {
    expect(zonedDateTimeToUtc("2026-06-15", "10:00", IST).toISOString()).toBe(
      "2026-06-15T04:30:00.000Z",
    );
    expect(zonedDateTimeToUtc("2026-06-15", "00:00", IST).toISOString()).toBe(
      "2026-06-14T18:30:00.000Z",
    );
  });

  it("computes inclusive office day bounds", () => {
    const noon = new Date("2026-06-15T06:30:00.000Z");
    expect(startOfDay(noon, IST).toISOString()).toBe("2026-06-14T18:30:00.000Z");
    expect(startOfNextDay(noon, IST).toISOString()).toBe("2026-06-15T18:30:00.000Z");
    expect(endOfDay(noon, IST).toISOString()).toBe("2026-06-15T18:29:59.999Z");
  });

  it("treats the exact local midnight as the start of the new day", () => {
    const midnight = new Date("2026-06-15T18:30:00.000Z");
    expect(formatDateInTz(midnight, IST)).toBe("2026-06-16");
    expect(startOfDay(midnight, IST).toISOString()).toBe(midnight.toISOString());
    expect(todayDateString(midnight, IST)).toBe("2026-06-16");
  });

  it("handles the spring-forward DST gap deterministically", () => {
    const instant = zonedDateTimeToUtc("2026-03-08", "03:30", NY);
    expect(instant.toISOString()).toBe("2026-03-08T07:30:00.000Z");
    expect(formatTimeInTz(instant, NY)).toBe("03:30");
  });

  it("resolves the ambiguous fall-back hour to a stable instant", () => {
    const instant = zonedDateTimeToUtc("2026-11-01", "01:30", NY);
    expect(instant.toISOString()).toBe("2026-11-01T05:30:00.000Z");
    expect(formatTimeInTz(instant, NY)).toBe("01:30");
  });

  it("builds interview start and end instants", () => {
    expect(interviewStartInstant("2026-06-15", "23:00", IST).toISOString()).toBe(
      "2026-06-15T17:30:00.000Z",
    );
    expect(interviewEndInstant("2026-06-15", "23:00", 15, IST).toISOString()).toBe(
      "2026-06-15T17:45:00.000Z",
    );
  });

  it("rejects impossible calendar dates and accepts leap days", () => {
    expect(parseDateOnly("2026-02-30")).toBeNull();
    expect(parseDateOnly("2026-13-01")).toBeNull();
    expect(parseDateOnly("2026-00-10")).toBeNull();
    expect(parseDateOnly("2026-6-15")).toBeNull();
    expect(parseDateOnly("2024-02-29")).not.toBeNull();
    expect(parseDateOnly("2025-02-29")).toBeNull();
  });

  it("only accepts strict 24-hour HH:mm times", () => {
    expect(parseTimeOnly("00:00")).toEqual({ hour: 0, minute: 0 });
    expect(parseTimeOnly("23:59")).toEqual({ hour: 23, minute: 59 });
    expect(parseTimeOnly("24:00")).toBeNull();
    expect(parseTimeOnly("10:60")).toBeNull();
    expect(parseTimeOnly("9:05")).toBeNull();
    expect(parseTimeOnly("10-30")).toBeNull();
  });

  it("treats overdue as strictly after the deadline", () => {
    const deadline = new Date("2026-06-15T04:45:00.000Z");
    expect(isOverdue(null, new Date("2026-06-15T05:00:00.000Z"))).toBe(false);
    expect(isOverdue(deadline, new Date(deadline.getTime() - 1))).toBe(false);
    expect(isOverdue(deadline, new Date(deadline.getTime()))).toBe(false);
    expect(isOverdue(deadline, new Date(deadline.getTime() + 1))).toBe(true);
  });

  it("adds minutes on absolute time", () => {
    expect(addMinutes(new Date("2026-06-15T04:30:00.000Z"), 15).toISOString()).toBe(
      "2026-06-15T04:45:00.000Z",
    );
  });
});
