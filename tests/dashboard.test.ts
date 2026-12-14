import { describe, expect, it } from "vitest";
import { addDays, book, enter, enterAndStart, makeCandidate, setup, today } from "./helpers.ts";

describe("HR dashboard aggregations", () => {
  it("returns zeroed empty state", () => {
    const ctx = setup();
    const dashboard = ctx.app.dashboard(ctx.hr);
    expect(dashboard.date).toBe(today(ctx));
    expect(dashboard.counts).toMatchObject({
      totalInterviews: 0,
      scheduledInterviews: 0,
      expected: 0,
      checkedIn: 0,
      insideCompany: 0,
      inInterview: 0,
      completedInterviews: 0,
      overdueCandidates: 0,
      visitorsToday: 0,
      openAlerts: 0,
    });
    expect(dashboard.visitorList).toEqual([]);
    expect(dashboard.scheduledInterviews).toEqual([]);
  });

  it("lists scheduled interviews and expected visitors", () => {
    const ctx = setup();
    const booking = book(ctx);
    const dashboard = ctx.app.dashboard(ctx.hr);
    expect(dashboard.counts.scheduledInterviews).toBe(1);
    expect(dashboard.counts.expected).toBe(1);
    expect(dashboard.counts.checkedIn).toBe(0);
    expect(dashboard.scheduledInterviews[0]?.id).toBe(booking.visit.id);
    expect(dashboard.visitorList[0]?.bucket).toBe("EXPECTED");
    expect(dashboard.visitorList[0]?.candidate.fullName).toBe("Asha Rao");
  });

  it("moves a visitor from expected to inside after entry", () => {
    const ctx = setup();
    const booking = book(ctx);
    enter(ctx, booking.visit.id);
    const dashboard = ctx.app.dashboard(ctx.hr);
    expect(dashboard.counts.expected).toBe(0);
    expect(dashboard.counts.checkedIn).toBe(1);
    expect(dashboard.counts.insideCompany).toBe(1);
    expect(dashboard.counts.inInterview).toBe(0);
    expect(dashboard.counts.visitorsToday).toBe(1);
    expect(dashboard.visitorList[0]?.bucket).toBe("INSIDE");
  });

  it("treats a checked-in candidate who was never started as overdue after the slot", () => {
    const ctx = setup();
    const booking = book(ctx);
    enter(ctx, booking.visit.id);
    ctx.clock.advanceMinutes(16);
    const dashboard = ctx.app.dashboard(ctx.hr);
    expect(dashboard.counts.overdueCandidates).toBe(1);
    expect(dashboard.overdueCandidates[0]?.id).toBe(booking.visit.id);
    expect(dashboard.counts.openAlerts).toBe(1);
    expect(dashboard.visitorList[0]?.bucket).toBe("IN_INTERVIEW_OVERDUE");
  });

  it("shows an in-progress interview and then an overdue candidate", () => {
    const ctx = setup();
    const booking = book(ctx);
    enterAndStart(ctx, booking.visit.id);
    let dashboard = ctx.app.dashboard(ctx.hr);
    expect(dashboard.counts.inInterview).toBe(1);
    expect(dashboard.counts.insideCompany).toBe(1);
    expect(dashboard.counts.overdueCandidates).toBe(0);
    expect(dashboard.visitorList[0]?.bucket).toBe("IN_INTERVIEW_ON_TIME");

    ctx.clock.advanceMinutes(16);
    dashboard = ctx.app.dashboard(ctx.hr);
    expect(dashboard.counts.overdueCandidates).toBe(1);
    expect(dashboard.overdueCandidates[0]?.id).toBe(booking.visit.id);
    expect(dashboard.visitorList[0]?.bucket).toBe("IN_INTERVIEW_OVERDUE");
    expect(dashboard.counts.openAlerts).toBe(1);
    expect(dashboard.alerts[0]?.alert.status).toBe("OPEN");
  });

  it("moves a returned candidate to completed", () => {
    const ctx = setup();
    const booking = book(ctx);
    enterAndStart(ctx, booking.visit.id);
    ctx.clock.advanceMinutes(10);
    ctx.app.visits.return(ctx.security, booking.visit.id);
    const dashboard = ctx.app.dashboard(ctx.hr);
    expect(booking.interview.status).toBe("COMPLETED");
    expect(dashboard.counts.scheduledInterviews).toBe(0);
    expect(dashboard.counts.completedInterviews).toBe(1);
    expect(dashboard.counts.overdueCandidates).toBe(0);
    expect(dashboard.counts.insideCompany).toBe(0);
    expect(dashboard.visitorList[0]?.bucket).toBe("RETURNED");
    expect(dashboard.completedInterviews[0]?.id).toBe(booking.visit.id);
    expect(
      ctx.app.interviews.list(ctx.hr, { status: "COMPLETED" }).items.map((item) => item.id),
    ).toEqual([booking.interview.id]);
  });

  it("keeps completed count after exit and marks early exits incomplete", () => {
    const ctx = setup();
    const done = book(ctx, { startTime: "10:00" });
    enterAndStart(ctx, done.visit.id);
    ctx.clock.advanceMinutes(10);
    ctx.app.visits.return(ctx.security, done.visit.id);
    ctx.app.visits.exit(ctx.security, done.visit.id);

    const abandoned = book(ctx, {
      startTime: "11:00",
      candidate: makeCandidate(ctx, {
        fullName: "Vikram Shah",
        phone: "+91 90000 00002",
        email: "v@example.com",
      }),
    });
    enterAndStart(ctx, abandoned.visit.id);
    ctx.app.visits.exit(ctx.security, abandoned.visit.id);

    const dashboard = ctx.app.dashboard(ctx.hr);
    expect(dashboard.counts.completedInterviews).toBe(2);
    expect(dashboard.completedInterviews[0]?.id).toBe(done.visit.id);
    expect(dashboard.completedInterviews[1]?.id).toBe(abandoned.visit.id);
    expect(dashboard.completedInterviews[1]?.incomplete).toBe(true);
    const abandonedView = dashboard.visitorList.find((view) => view.id === abandoned.visit.id)!;
    expect(abandonedView.bucket).toBe("EXITED_INCOMPLETE");
    expect(abandonedView.incomplete).toBe(true);
  });

  it("reports an unfinished visit from a previous day as still inside", () => {
    const ctx = setup();
    const booking = book(ctx, { startTime: "22:00" });
    ctx.clock.set("2026-06-15T16:30:00.000Z"); // 22:00 IST
    enter(ctx, booking.visit.id);
    ctx.clock.set("2026-06-16T04:30:00.000Z"); // next day 10:00 IST
    const dashboard = ctx.app.dashboard(ctx.hr, { date: "2026-06-16" });
    expect(dashboard.counts.insideCompany).toBe(1);
    expect(dashboard.insideCandidates[0]?.id).toBe(booking.visit.id);
    expect(dashboard.visitorList).toEqual([]);
  });

  it("counts cancelled interviews separately and excludes them from visitor buckets", () => {
    const ctx = setup();
    const booking = book(ctx);
    ctx.app.interviews.cancel(ctx.hr, booking.interview.id);
    const dashboard = ctx.app.dashboard(ctx.hr);
    expect(dashboard.counts.totalInterviews).toBe(1);
    expect(dashboard.counts.cancelled).toBe(1);
    expect(dashboard.counts.expected).toBe(0);
    expect(dashboard.visitorList).toEqual([]);
  });

  it("counts no-shows from a previous day", () => {
    const ctx = setup({ now: "2026-06-14T04:00:00.000Z" });
    book(ctx, { startTime: "10:00" });
    ctx.clock.set("2026-06-15T04:00:00.000Z");
    ctx.app.interviews.markNoShows();
    const dashboard = ctx.app.dashboard(ctx.hr, { date: "2026-06-14" });
    expect(dashboard.counts.noShow).toBe(1);
    expect(dashboard.counts.expected).toBe(0);
  });

  it("keeps visit buckets mutually exclusive so the totals reconcile", () => {
    const ctx = setup();
    const expected = book(ctx, { startTime: "10:00" });
    const inside = book(ctx, {
      startTime: "11:00",
      candidate: makeCandidate(ctx, {
        fullName: "Vikram Shah",
        phone: "+91 90000 00002",
        email: "v@example.com",
      }),
    });
    const active = book(ctx, {
      startTime: "12:00",
      candidate: makeCandidate(ctx, {
        fullName: "Neha Kulkarni",
        phone: "+91 90000 00003",
        email: "n@example.com",
      }),
    });
    const returned = book(ctx, {
      startTime: "13:00",
      candidate: makeCandidate(ctx, {
        fullName: "Rahul Nair",
        phone: "+91 90000 00004",
        email: "r@example.com",
      }),
    });
    enter(ctx, inside.visit.id);
    enterAndStart(ctx, active.visit.id);
    enterAndStart(ctx, returned.visit.id);
    ctx.clock.advanceMinutes(5);
    ctx.app.visits.return(ctx.security, returned.visit.id);

    const dashboard = ctx.app.dashboard(ctx.hr);
    const buckets = dashboard.visitorList.reduce<Record<string, number>>((accumulator, view) => {
      accumulator[view.bucket] = (accumulator[view.bucket] ?? 0) + 1;
      return accumulator;
    }, {});
    expect(buckets).toEqual({
      EXPECTED: 1,
      INSIDE: 1,
      IN_INTERVIEW_ON_TIME: 1,
      RETURNED: 1,
    });
    expect(dashboard.counts.expected + dashboard.counts.insideCompany + dashboard.counts.returned + dashboard.counts.exited).toBe(
      dashboard.visitorList.length,
    );
    expect(expected.visit.id).toBe(dashboard.visitorList[0]?.id);
  });

  it("supports an explicit dashboard date and validates malformed ones", () => {
    const ctx = setup();
    const tomorrow = book(ctx, {
      scheduledDate: addDays(today(ctx), 1),
      startTime: "10:00",
    });
    expect(ctx.app.dashboard(ctx.hr).counts.scheduledInterviews).toBe(0);
    const next = ctx.app.dashboard(ctx.hr, { date: addDays(today(ctx), 1) });
    expect(next.counts.scheduledInterviews).toBe(1);
    expect(next.scheduledInterviews[0]?.id).toBe(tomorrow.visit.id);
  });
});
