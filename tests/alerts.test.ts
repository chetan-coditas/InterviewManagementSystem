import { describe, expect, it } from "vitest";
import { AppError } from "../src/lib/errors.ts";
import { book, enter, enterAndStart, setup } from "./helpers.ts";

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof AppError ? `${error.code}:${error.status}` : "UNKNOWN";
  }
  return "NO_ERROR";
}

describe("overdue alerts", () => {
  it("does not raise an alert at the exact deadline", () => {
    const ctx = setup();
    const booking = book(ctx);
    enterAndStart(ctx, booking.visit.id); // 09:30 + 15 = 09:45 IST
    ctx.clock.advanceMinutes(15);
    expect(ctx.app.alerts.scan()).toHaveLength(0);
    expect(ctx.store.alerts).toHaveLength(0);
  });

  it("raises exactly one alert once the deadline has passed", () => {
    const ctx = setup();
    const booking = book(ctx);
    enterAndStart(ctx, booking.visit.id);
    ctx.clock.advanceMinutes(15);
    ctx.clock.advanceMs(1000);
    const created = ctx.app.alerts.scan();
    expect(created).toHaveLength(1);
    expect(created[0]!.type).toBe("SLOT_OVERDUE");
    expect(created[0]!.status).toBe("OPEN");
    expect(ctx.store.auditLogs.some((row) => row.action === "ALERT_TRIGGERED")).toBe(true);
  });

  it("is idempotent across repeated scans", () => {
    const ctx = setup();
    const booking = book(ctx);
    enterAndStart(ctx, booking.visit.id);
    ctx.clock.advanceMinutes(20);
    expect(ctx.app.alerts.scan()).toHaveLength(1);
    expect(ctx.app.alerts.scan()).toHaveLength(0);
    ctx.clock.advanceMinutes(30);
    expect(ctx.app.alerts.scan()).toHaveLength(0);
    expect(ctx.store.alerts).toHaveLength(1);
  });

  it("does not duplicate an acknowledged alert", () => {
    const ctx = setup();
    const booking = book(ctx);
    enterAndStart(ctx, booking.visit.id);
    ctx.clock.advanceMinutes(20);
    const [alert] = ctx.app.alerts.scan();
    const acknowledged = ctx.app.alerts.acknowledge(ctx.hr, alert!.id);
    expect(acknowledged.status).toBe("ACKNOWLEDGED");
    expect(acknowledged.acknowledgedBy).toBe(ctx.hr.id);
    expect(ctx.app.alerts.scan()).toHaveLength(0);
    expect(ctx.store.alerts).toHaveLength(1);
  });

  it("resolves an acknowledged alert when the candidate returns", () => {
    const ctx = setup();
    const booking = book(ctx);
    enterAndStart(ctx, booking.visit.id);
    ctx.clock.advanceMinutes(20);
    const [alert] = ctx.app.alerts.scan();
    ctx.app.alerts.acknowledge(ctx.hr, alert!.id);
    ctx.clock.advanceMinutes(1);
    ctx.app.visits.return(ctx.security, booking.visit.id);
    expect(alert!.status).toBe("RESOLVED");
    expect(alert!.resolvedAt?.toISOString()).toBe(ctx.clock.now().toISOString());
    expect(ctx.app.alerts.list(ctx.hr, { status: "OPEN" })).toHaveLength(0);
    expect(codeOf(() => ctx.app.alerts.acknowledge(ctx.hr, alert!.id))).toBe("ALREADY_RESOLVED:409");
  });

  it("resolves an open alert on early exit", () => {
    const ctx = setup();
    const booking = book(ctx);
    enterAndStart(ctx, booking.visit.id);
    ctx.clock.advanceMinutes(20);
    const [alert] = ctx.app.alerts.scan();
    ctx.app.visits.exit(ctx.security, booking.visit.id);
    expect(alert!.status).toBe("RESOLVED");
    expect(ctx.app.alerts.list(ctx.security)).toHaveLength(1); // resolved history is preserved
  });

  it("never raises an alert when the candidate returns late but before a scan", () => {
    const ctx = setup();
    const booking = book(ctx);
    enterAndStart(ctx, booking.visit.id);
    ctx.clock.advanceMinutes(20);
    ctx.app.visits.return(ctx.security, booking.visit.id);
    expect(ctx.app.alerts.scan()).toHaveLength(0);
    expect(ctx.store.alerts).toHaveLength(0);
    const dashboard = ctx.app.dashboard(ctx.hr);
    expect(dashboard.counts.overdueCandidates).toBe(0);
    expect(dashboard.counts.openAlerts).toBe(0);
  });

  it("raises an alert from the dashboard's on-read fallback", () => {
    const ctx = setup();
    const booking = book(ctx);
    enterAndStart(ctx, booking.visit.id);
    ctx.clock.advanceMinutes(20);
    const dashboard = ctx.app.dashboard(ctx.hr);
    expect(dashboard.counts.overdueCandidates).toBe(1);
    expect(dashboard.counts.openAlerts).toBe(1);
    expect(ctx.store.alerts).toHaveLength(1);
  });

  it("exposes alerts to both staff roles and rejects unknown ids", () => {
    const ctx = setup();
    const booking = book(ctx);
    enterAndStart(ctx, booking.visit.id);
    ctx.clock.advanceMinutes(20);
    ctx.app.alerts.scan();
    expect(ctx.app.alerts.list(ctx.security)).toHaveLength(1);
    expect(ctx.app.alerts.list(ctx.hr)).toHaveLength(1);
    expect(codeOf(() => ctx.app.alerts.acknowledge(ctx.hr, "AL-9999"))).toBe("NOT_FOUND:404");
  });

  it("does not alert for a visit that never entered", () => {
    const ctx = setup();
    book(ctx);
    ctx.clock.advanceMinutes(120);
    expect(ctx.app.alerts.scan()).toHaveLength(0);
  });

  it("does not alert for a returned visit after its deadline", () => {
    const ctx = setup();
    const booking = book(ctx);
    enter(ctx, booking.visit.id);
    ctx.app.visits.start(ctx.security, booking.visit.id);
    ctx.clock.advanceMinutes(10);
    ctx.app.visits.return(ctx.security, booking.visit.id);
    ctx.clock.advanceMinutes(10);
    expect(ctx.app.alerts.scan()).toHaveLength(0);
  });
});
