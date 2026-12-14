import { describe, expect, it } from "vitest";
import { AppError } from "../src/lib/errors.ts";
import { addDays, book, enter, PHOTO, PNG_BYTES, setup, today } from "./helpers.ts";

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof AppError ? `${error.code}:${error.status}` : "UNKNOWN";
  }
  return "NO_ERROR";
}

describe("security visit flow", () => {
  it("records ENTRY with a mandatory photo and one append-only event", () => {
    const ctx = setup();
    const booking = book(ctx);
    const result = ctx.app.visits.entry(ctx.security, booking.visit.id, PHOTO);
    expect(result.duplicate).toBe(false);
    expect(result.visit.status).toBe("INSIDE");
    expect(result.visit.checkInAt?.toISOString()).toBe(ctx.clock.now().toISOString());
    expect(result.visit.checkInPhotoId).toBe("P-0001");
    expect(result.visit.rowVersion).toBe(1);
    expect(result.photo?.sha256).toHaveLength(64);
    expect(ctx.store.visitEvents.filter((event) => event.type === "ENTRY")).toHaveLength(1);
    expect(ctx.store.auditLogs.some((row) => row.action === "VISIT_ENTRY")).toBe(true);
  });

  it("refuses entry without a photo and leaves the visit untouched", () => {
    const ctx = setup();
    const booking = book(ctx);
    expect(codeOf(() => ctx.app.visits.entry(ctx.security, booking.visit.id, {}))).toMatch(
      /PHOTO_(REQUIRED|INVALID):422/,
    );
    expect(booking.visit.status).toBe("EXPECTED");
    expect(ctx.store.photos).toHaveLength(0);
    expect(ctx.store.visitEvents).toHaveLength(0);
  });

  it("rejects a wrong mime type and an oversized photo", () => {
    const ctx = setup();
    const booking = book(ctx);
    expect(
      codeOf(() =>
        ctx.app.visits.entry(ctx.security, booking.visit.id, {
          data: Buffer.from("pdf"),
          mimeType: "application/pdf",
        }),
      ),
    ).toBe("PHOTO_INVALID:422");
    expect(
      codeOf(() =>
        ctx.app.visits.entry(ctx.security, booking.visit.id, {
          data: Buffer.alloc(5 * 1024 * 1024 + 1),
          mimeType: "image/jpeg",
        }),
      ),
    ).toBe("PHOTO_INVALID:422");
    expect(booking.visit.status).toBe("EXPECTED");
  });

  it("is idempotent for a repeated ENTRY click", () => {
    const ctx = setup();
    const booking = book(ctx);
    const first = ctx.app.visits.entry(ctx.security, booking.visit.id, PHOTO);
    ctx.clock.advanceMinutes(2);
    const second = ctx.app.visits.entry(ctx.security, booking.visit.id, {
      data: PNG_BYTES,
      mimeType: "image/png",
    });
    expect(second.duplicate).toBe(true);
    expect(second.visit.rowVersion).toBe(first.visit.rowVersion);
    expect(ctx.store.visitEvents.filter((event) => event.type === "ENTRY")).toHaveLength(1);
    expect(ctx.store.photos).toHaveLength(1);
  });

  it("forbids HR from capturing entry photos or driving visit transitions", () => {
    const ctx = setup();
    const booking = book(ctx);
    expect(codeOf(() => ctx.app.visits.entry(ctx.hr, booking.visit.id, PHOTO))).toBe("FORBIDDEN:403");
    enter(ctx, booking.visit.id);
    expect(codeOf(() => ctx.app.visits.start(ctx.hr, booking.visit.id))).toBe("FORBIDDEN:403");
    ctx.app.visits.start(ctx.security, booking.visit.id);
    expect(codeOf(() => ctx.app.visits.return(ctx.hr, booking.visit.id))).toBe("FORBIDDEN:403");
    expect(codeOf(() => ctx.app.visits.exit(ctx.hr, booking.visit.id))).toBe("FORBIDDEN:403");
  });

  it("refuses entry for a cancelled interview", () => {
    const ctx = setup();
    const booking = book(ctx);
    ctx.app.interviews.cancel(ctx.hr, booking.interview.id);
    expect(codeOf(() => ctx.app.visits.entry(ctx.security, booking.visit.id, PHOTO))).toBe(
      "INTERVIEW_CANCELLED:409",
    );
  });

  it("refuses to start an interview before entry", () => {
    const ctx = setup();
    const booking = book(ctx);
    expect(codeOf(() => ctx.app.visits.start(ctx.security, booking.visit.id))).toBe(
      "INVALID_TRANSITION:409",
    );
    expect(booking.visit.status).toBe("EXPECTED");
    expect(ctx.store.visitEvents).toHaveLength(0);
  });

  it("starts the interview and freezes the duration snapshot", () => {
    const ctx = setup();
    const booking = book(ctx, { durationMinutes: 15 });
    enter(ctx, booking.visit.id);
    ctx.clock.advanceMinutes(1);
    const started = ctx.app.visits.start(ctx.security, booking.visit.id);
    expect(started.status).toBe("IN_INTERVIEW");
    expect(started.durationSnapshotMinutes).toBe(15);
    expect(started.interviewStartAt?.toISOString()).toBe("2026-06-15T04:01:00.000Z");
    expect(codeOf(() => ctx.app.visits.start(ctx.security, booking.visit.id))).toBe(
      "INVALID_TRANSITION:409",
    );
  });

  it("uses the actual late start, not the booked time, for the deadline", () => {
    const ctx = setup();
    const booking = book(ctx, { startTime: "10:00" });
    ctx.clock.set("2026-06-15T05:00:00.000Z"); // 10:30 IST, late arrival
    enter(ctx, booking.visit.id);
    const started = ctx.app.visits.start(ctx.security, booking.visit.id);
    const view = ctx.app.visits.get(ctx.hr, started.id);
    expect(view.deadline?.toISOString()).toBe("2026-06-15T05:15:00.000Z");
    expect(view.overdue).toBe(false);
  });

  it("refuses RETURN before the interview starts", () => {
    const ctx = setup();
    const booking = book(ctx);
    enter(ctx, booking.visit.id);
    expect(codeOf(() => ctx.app.visits.return(ctx.security, booking.visit.id))).toBe(
      "INVALID_TRANSITION:409",
    );
  });

  it("records RETURN and closes the interview as complete", () => {
    const ctx = setup();
    const booking = book(ctx);
    enter(ctx, booking.visit.id);
    ctx.app.visits.start(ctx.security, booking.visit.id);
    ctx.clock.advanceMinutes(12);
    const returned = ctx.app.visits.return(ctx.security, booking.visit.id);
    expect(returned.status).toBe("RETURNED");
    expect(returned.returnAt?.toISOString()).toBe(ctx.clock.now().toISOString());
    const view = ctx.app.visits.get(ctx.hr, booking.visit.id);
    expect(view.completed).toBe(true);
    expect(view.incomplete).toBe(false);
    expect(view.minutesInInterview).toBe(12);
  });

  it("allows an exit straight from INSIDE and marks the visit incomplete", () => {
    const ctx = setup();
    const booking = book(ctx);
    enter(ctx, booking.visit.id);
    const exited = ctx.app.visits.exit(ctx.security, booking.visit.id);
    expect(exited.status).toBe("EXITED");
    expect(exited.returnAt).toBeNull();
    expect(booking.interview.status).toBe("COMPLETED");
    const view = ctx.app.visits.get(ctx.hr, booking.visit.id);
    expect(view.completed).toBe(false);
    expect(view.incomplete).toBe(true);
  });

  it("allows an early exit from the interview and marks it incomplete", () => {
    const ctx = setup();
    const booking = book(ctx);
    enter(ctx, booking.visit.id);
    ctx.app.visits.start(ctx.security, booking.visit.id);
    const exited = ctx.app.visits.exit(ctx.security, booking.visit.id);
    expect(exited.status).toBe("EXITED");
    expect(exited.returnAt).toBeNull();
  });

  it("refuses a duplicate exit", () => {
    const ctx = setup();
    const booking = book(ctx);
    enter(ctx, booking.visit.id);
    ctx.app.visits.exit(ctx.security, booking.visit.id);
    expect(codeOf(() => ctx.app.visits.exit(ctx.security, booking.visit.id))).toBe(
      "VISIT_ALREADY_EXITED:409",
    );
  });

  it("rejects a stale optimistic-concurrency version", () => {
    const ctx = setup();
    const booking = book(ctx);
    enter(ctx, booking.visit.id); // rowVersion 1
    ctx.clock.advanceMinutes(1);
    ctx.app.visits.start(ctx.security, booking.visit.id, { expectedVersion: 1 }); // rowVersion 2
    expect(codeOf(() => ctx.app.visits.return(ctx.security, booking.visit.id, { expectedVersion: 1 }))).toBe(
      "STALE_STATE:409",
    );
    expect(ctx.app.visits.return(ctx.security, booking.visit.id, { expectedVersion: 2 }).status).toBe(
      "RETURNED",
    );
  });

  it("lists today's expected visitors and filters pending ones", () => {
    const ctx = setup();
    const first = book(ctx, { startTime: "10:00" });
    const second = book(ctx, {
      startTime: "11:00",
      candidate: ctx.app.candidates.create(ctx.hr, {
        fullName: "Vikram Shah",
        phone: "+91 90000 00002",
        email: "v@example.com",
      }),
    });
    enter(ctx, first.visit.id);
    expect(ctx.app.visits.expected(ctx.security).map((item) => item.visit.id)).toEqual([
      first.visit.id,
      second.visit.id,
    ]);
    expect(ctx.app.visits.expected(ctx.security, { pendingOnly: true }).map((item) => item.visit.id)).toEqual([
      second.visit.id,
    ]);
    expect(ctx.app.visits.expected(ctx.security, { date: addDays(today(ctx), 1) })).toEqual([]);
  });

  it("removes completed interviews from the available visitor list", () => {
    const ctx = setup();
    const booking = book(ctx);
    enter(ctx, booking.visit.id);
    ctx.app.visits.start(ctx.security, booking.visit.id);
    ctx.app.visits.return(ctx.security, booking.visit.id);
    expect(ctx.app.visits.expected(ctx.security)).toEqual([]);
  });

  it("returns the entry photo to staff only", () => {
    const ctx = setup();
    const booking = book(ctx);
    expect(codeOf(() => ctx.app.visits.photo(ctx.hr, booking.visit.id))).toBe("NOT_FOUND:404");
    enter(ctx, booking.visit.id);
    const photo = ctx.app.visits.photo(ctx.hr, booking.visit.id);
    expect(photo.mimeType).toBe("image/jpeg");
    expect(photo.data.toString()).toBe(PHOTO.data.toString());
  });

  it("builds a daily visitor log from actual arrivals only", () => {
    const ctx = setup();
    const booking = book(ctx);
    expect(ctx.app.visits.log(ctx.security).total).toBe(0);
    enter(ctx, booking.visit.id);
    ctx.app.visits.start(ctx.security, booking.visit.id);
    const log = ctx.app.visits.log(ctx.security);
    expect(log.total).toBe(1);
    expect(log.items[0]?.visit.id).toBe(booking.visit.id);
    expect(log.items[0]?.events.map((event) => event.type)).toEqual(["ENTRY", "INTERVIEW_START"]);
  });

  it("attributes a visit that stays open past midnight to its entry day", () => {
    const ctx = setup();
    const booking = book(ctx, { startTime: "22:00" });
    ctx.clock.set("2026-06-15T16:30:00.000Z"); // 22:00 IST
    enter(ctx, booking.visit.id);
    ctx.clock.set("2026-06-16T04:30:00.000Z"); // next day 10:00 IST
    expect(ctx.app.visits.log(ctx.security, { date: "2026-06-15" }).total).toBe(1);
    expect(ctx.app.visits.log(ctx.security, { date: "2026-06-16" }).total).toBe(0);
    expect(ctx.app.visits.get(ctx.security, booking.visit.id).status).toBe("INSIDE");
  });
});
