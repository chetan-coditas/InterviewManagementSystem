import { describe, expect, it } from "vitest";
import { AppError } from "../src/lib/errors.ts";
import { setup, makeCandidate, book, addDays, today } from "./helpers.ts";

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof AppError ? `${error.code}:${error.status}` : "UNKNOWN";
  }
  return "NO_ERROR";
}

describe("candidate management", () => {
  it("creates a candidate with a stable human id and an audit row", () => {
    const ctx = setup();
    const candidate = makeCandidate(ctx);
    expect(candidate.id).toBe("C-0001");
    expect(candidate.status).toBe("ACTIVE");
    expect(candidate.fullName).toBe("Asha Rao");
    expect(ctx.store.auditLogs.map((row) => row.action)).toContain("CANDIDATE_CREATED");

    const second = ctx.app.candidates.create(ctx.hr, { fullName: "Vikram Shah" });
    expect(second.id).toBe("C-0002");
  });

  it("rejects duplicate phone numbers even when formatted differently", () => {
    const ctx = setup();
    makeCandidate(ctx, { phone: "+91 98765 43210" });
    expect(
      codeOf(() => ctx.app.candidates.create(ctx.hr, { fullName: "Other", phone: "919876543210" })),
    ).toBe("DUPLICATE_VALUE:409");
    expect(ctx.store.candidates).toHaveLength(1);
  });

  it("rejects duplicate emails case-insensitively", () => {
    const ctx = setup();
    makeCandidate(ctx, { email: "Asha@Example.com" });
    expect(
      codeOf(() => ctx.app.candidates.create(ctx.hr, { fullName: "Other", email: "asha@example.com" })),
    ).toBe("DUPLICATE_VALUE:409");
  });

  it("forbids security from creating or editing candidates", () => {
    const ctx = setup();
    expect(codeOf(() => ctx.app.candidates.create(ctx.security, { fullName: "Nope" }))).toBe(
      "FORBIDDEN:403",
    );
    const candidate = makeCandidate(ctx);
    expect(codeOf(() => ctx.app.candidates.update(ctx.security, candidate.id, { notes: "x" }))).toBe(
      "FORBIDDEN:403",
    );
    expect(codeOf(() => ctx.app.candidates.archive(ctx.security, candidate.id))).toBe("FORBIDDEN:403");
    expect(ctx.store.candidates[0]?.notes).toBeNull();
  });

  it("updates a candidate and records the previous state", () => {
    const ctx = setup();
    const candidate = makeCandidate(ctx);
    const updated = ctx.app.candidates.update(ctx.hr, candidate.id, {
      fullName: "Asha R. Rao",
      notes: "Second round",
    });
    expect(updated.fullName).toBe("Asha R. Rao");
    expect(updated.notes).toBe("Second round");
    expect(updated.updatedAt.getTime()).toBe(ctx.clock.now().getTime());
    const audit = ctx.store.auditLogs.find((row) => row.action === "CANDIDATE_UPDATED")!;
    expect((audit.previousState as { fullName: string }).fullName).toBe("Asha Rao");
  });

  it("blocks archiving while a future interview exists", () => {
    const ctx = setup();
    const booking = book(ctx);
    expect(codeOf(() => ctx.app.candidates.archive(ctx.hr, booking.candidate.id))).toBe(
      "CANDIDATE_HAS_FUTURE_INTERVIEWS:409",
    );
    expect(ctx.store.candidates[0]?.status).toBe("ACTIVE");
  });

  it("allows archiving once the future interview is cancelled", () => {
    const ctx = setup();
    const booking = book(ctx);
    ctx.app.interviews.cancel(ctx.hr, booking.interview.id);
    const archived = ctx.app.candidates.archive(ctx.hr, booking.candidate.id);
    expect(archived.status).toBe("ARCHIVED");
    expect(codeOf(() => ctx.app.candidates.archive(ctx.hr, booking.candidate.id))).toBe(
      "ALREADY_ARCHIVED:409",
    );
  });

  it("allows archiving when interviews are only in the past", () => {
    const ctx = setup();
    const booking = book(ctx, { startTime: "10:00" });
    ctx.clock.set("2026-06-15T12:00:00.000Z"); // 17:30 IST, slot is over
    expect(ctx.app.candidates.archive(ctx.hr, booking.candidate.id).status).toBe("ARCHIVED");
  });

  it("filters the roster by query and status with paging", () => {
    const ctx = setup();
    makeCandidate(ctx, { fullName: "Asha Rao", phone: "+91 90000 00001", email: "a@example.com" });
    const vikram = ctx.app.candidates.create(ctx.hr, {
      fullName: "Vikram Shah",
      phone: "+91 90000 00002",
      email: "v@example.com",
    });
    ctx.app.candidates.archive(ctx.hr, vikram.id);

    expect(ctx.app.candidates.list(ctx.hr, { query: "asha" }).total).toBe(1);
    expect(ctx.app.candidates.list(ctx.hr, { status: "ARCHIVED" }).total).toBe(1);
    expect(ctx.app.candidates.list(ctx.hr, { status: "active" }).items[0]?.id).toBe("C-0001");
    expect(ctx.app.candidates.list(ctx.hr, { page: 1, pageSize: 1 }).items).toHaveLength(1);
    expect(codeOf(() => ctx.app.candidates.list(ctx.hr, { status: "WRONG" }))).toBe(
      "VALIDATION_ERROR:422",
    );
  });

  it("returns 404 for a missing candidate", () => {
    const ctx = setup();
    expect(codeOf(() => ctx.app.candidates.get(ctx.hr, "C-9999"))).toBe("NOT_FOUND:404");
  });

  it("does not count tomorrow's cancelled interviews as future blockers", () => {
    const ctx = setup();
    const booking = book(ctx, { scheduledDate: addDays(today(ctx), 1) });
    ctx.app.interviews.cancel(ctx.hr, booking.interview.id);
    expect(ctx.app.candidates.archive(ctx.hr, booking.candidate.id).status).toBe("ARCHIVED");
  });
});
