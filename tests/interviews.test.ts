import { describe, expect, it } from "vitest";
import { AppError } from "../src/lib/errors.ts";
import { PHOTO, addDays, book, makeCandidate, setup, today } from "./helpers.ts";

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof AppError ? `${error.code}:${error.status}` : "UNKNOWN";
  }
  return "NO_ERROR";
}

describe("interview scheduling", () => {
  it("books a default 15-minute slot and creates an expected visit", () => {
    const ctx = setup();
    const booking = book(ctx);
    expect(booking.interview.status).toBe("SCHEDULED");
    expect(booking.interview.durationMinutes).toBe(15);
    expect(booking.visit.interviewId).toBe(booking.interview.id);
    expect(booking.visit.status).toBe("EXPECTED");
    expect(booking.visit.durationSnapshotMinutes).toBeNull();
    expect(ctx.store.auditLogs.some((row) => row.action === "INTERVIEW_CREATED")).toBe(true);
  });

  it("rejects a slot in the past", () => {
    const ctx = setup(); // 09:30 IST
    const candidate = makeCandidate(ctx);
    expect(
      codeOf(() =>
        ctx.app.interviews.create(ctx.hr, {
          candidateId: candidate.id,
          scheduledDate: today(ctx),
          startTime: "09:00",
        }),
      ),
    ).toBe("SLOT_IN_PAST:422");
  });

  it("accepts a slot later today", () => {
    const ctx = setup();
    const candidate = makeCandidate(ctx);
    expect(
      ctx.app.interviews.create(ctx.hr, {
        candidateId: candidate.id,
        scheduledDate: today(ctx),
        startTime: "09:31",
      }).status,
    ).toBe("SCHEDULED");
  });

  it("rejects malformed dates and times before touching the database", () => {
    const ctx = setup();
    const candidate = makeCandidate(ctx);
    expect(
      codeOf(() =>
        ctx.app.interviews.create(ctx.hr, {
          candidateId: candidate.id,
          scheduledDate: "2026-02-30",
          startTime: "10:00",
        }),
      ),
    ).toBe("VALIDATION_ERROR:422");
    expect(
      codeOf(() =>
        ctx.app.interviews.create(ctx.hr, {
          candidateId: candidate.id,
          scheduledDate: addDays(today(ctx), 1),
          startTime: "24:00",
        }),
      ),
    ).toBe("VALIDATION_ERROR:422");
    expect(ctx.store.interviews).toHaveLength(0);
  });

  it("rejects overlapping slots for the same candidate", () => {
    const ctx = setup();
    const candidate = makeCandidate(ctx);
    book(ctx, { candidate, startTime: "10:00" });
    expect(
      codeOf(() =>
        ctx.app.interviews.create(ctx.hr, {
          candidateId: candidate.id,
          scheduledDate: today(ctx),
          startTime: "10:10",
          durationMinutes: 15,
        }),
      ),
    ).toBe("SLOT_CONFLICT:409");
  });

  it("allows back-to-back slots and slots for another candidate", () => {
    const ctx = setup();
    const candidate = makeCandidate(ctx);
    book(ctx, { candidate, startTime: "10:00" });
    expect(
      ctx.app.interviews.create(ctx.hr, {
        candidateId: candidate.id,
        scheduledDate: today(ctx),
        startTime: "10:15",
      }).status,
    ).toBe("SCHEDULED");
    const other = makeCandidate(ctx, {
      fullName: "Vikram Shah",
      phone: "+91 90000 00002",
      email: "v@example.com",
    });
    expect(
      ctx.app.interviews.create(ctx.hr, {
        candidateId: other.id,
        scheduledDate: today(ctx),
        startTime: "10:00",
      }).status,
    ).toBe("SCHEDULED");
  });

  it("does not block a slot freed by a cancellation", () => {
    const ctx = setup();
    const candidate = makeCandidate(ctx);
    const first = book(ctx, { candidate, startTime: "10:00" });
    ctx.app.interviews.cancel(ctx.hr, first.interview.id);
    expect(
      ctx.app.interviews.create(ctx.hr, {
        candidateId: candidate.id,
        scheduledDate: today(ctx),
        startTime: "10:00",
      }).status,
    ).toBe("SCHEDULED");
  });

  it("rejects durations outside 5-480 and slots crossing midnight", () => {
    const ctx = setup();
    const candidate = makeCandidate(ctx);
    expect(
      codeOf(() =>
        ctx.app.interviews.create(ctx.hr, {
          candidateId: candidate.id,
          scheduledDate: today(ctx),
          startTime: "11:00",
          durationMinutes: 4,
        }),
      ),
    ).toBe("VALIDATION_ERROR:422");
    expect(
      codeOf(() =>
        ctx.app.interviews.create(ctx.hr, {
          candidateId: candidate.id,
          scheduledDate: today(ctx),
          startTime: "23:30",
          durationMinutes: 60,
        }),
      ),
    ).toBe("SLOT_CROSSES_MIDNIGHT:422");
    expect(
      codeOf(() =>
        ctx.app.interviews.create(ctx.hr, {
          candidateId: candidate.id,
          scheduledDate: today(ctx),
          startTime: "23:30",
          durationMinutes: 90,
        }),
      ),
    ).toBe("SLOT_CROSSES_MIDNIGHT:422");
  });

  it("allows a slot that finishes exactly at midnight", () => {
    const ctx = setup();
    const candidate = makeCandidate(ctx);
    expect(
      ctx.app.interviews.create(ctx.hr, {
        candidateId: candidate.id,
        scheduledDate: today(ctx),
        startTime: "23:45",
        durationMinutes: 15,
      }),
    ).toBeDefined();
  });

  it("refuses to book an archived candidate", () => {
    const ctx = setup();
    const candidate = makeCandidate(ctx);
    ctx.app.candidates.archive(ctx.hr, candidate.id);
    expect(
      codeOf(() =>
        ctx.app.interviews.create(ctx.hr, {
          candidateId: candidate.id,
          scheduledDate: addDays(today(ctx), 1),
          startTime: "10:00",
        }),
      ),
    ).toBe("CANDIDATE_NOT_ACTIVE:409");
  });

  it("freezes bookings once the interview has started but prevents cancelling after entry", () => {
    const ctx = setup();
    const booking = book(ctx);
    ctx.app.visits.entry(ctx.security, booking.visit.id, PHOTO);
    expect(codeOf(() => ctx.app.interviews.cancel(ctx.hr, booking.interview.id))).toBe("CONFLICT:409");
    expect(
      codeOf(() => ctx.app.interviews.update(ctx.hr, booking.interview.id, { startTime: "11:00" })),
    ).toBe("ALREADY_STARTED:409");
    ctx.app.visits.start(ctx.security, booking.visit.id);
    expect(
      codeOf(() => ctx.app.interviews.update(ctx.hr, booking.interview.id, { startTime: "11:00" })),
    ).toBe("ALREADY_STARTED:409");
  });

  it("blocks an edit that would collide with another slot", () => {
    const ctx = setup();
    const candidate = makeCandidate(ctx);
    book(ctx, { candidate, startTime: "10:00" });
    const second = book(ctx, { candidate, startTime: "11:00" });
    expect(
      codeOf(() => ctx.app.interviews.update(ctx.hr, second.interview.id, { startTime: "10:05" })),
    ).toBe("SLOT_CONFLICT:409");
  });

  it("updates notes without re-validating an unchanged past slot", () => {
    const ctx = setup();
    const booking = book(ctx, { startTime: "10:00" });
    ctx.clock.set("2026-06-15T12:00:00.000Z");
    const updated = ctx.app.interviews.update(ctx.hr, booking.interview.id, { notes: "Panel A" });
    expect(updated.notes).toBe("Panel A");
  });

  it("excludes cancelled interviews from the security expected list", () => {
    const ctx = setup();
    const first = book(ctx, { startTime: "10:00" });
    const second = book(ctx, {
      startTime: "11:00",
      candidate: makeCandidate(ctx, {
        fullName: "Vikram Shah",
        phone: "+91 90000 00002",
        email: "v@example.com",
      }),
    });
    ctx.app.interviews.cancel(ctx.hr, first.interview.id);
    const expected = ctx.app.visits.expected(ctx.security);
    expect(expected.map((item) => item.visit.id)).toEqual([second.visit.id]);
  });

  it("marks previous-day no-shows but leaves today's bookings alone", () => {
    const ctx = setup({ now: "2026-06-14T04:00:00.000Z" });
    const missed = book(ctx, { startTime: "10:00" }).interview;
    ctx.clock.set("2026-06-15T04:00:00.000Z");
    const todays = book(ctx, {
      startTime: "16:00",
      candidate: makeCandidate(ctx, {
        fullName: "Vikram Shah",
        phone: "+91 90000 00002",
        email: "v@example.com",
      }),
    });
    const marked = ctx.app.interviews.markNoShows();
    expect(marked.map((interview) => interview.id)).toEqual([missed.id]);
    expect(missed.status).toBe("NO_SHOW");
    expect(todays.interview.status).toBe("SCHEDULED");
    expect(ctx.store.auditLogs.some((row) => row.action === "INTERVIEW_NO_SHOW")).toBe(true);
  });
});
