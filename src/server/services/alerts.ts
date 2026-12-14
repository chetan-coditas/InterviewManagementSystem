import { AppError, validationError } from "../../lib/errors.ts";
import { isVisitOverdue } from "../../domain/stateMachine.ts";
import type { Alert, AlertStatus, User, Visit } from "../../domain/types.ts";
import type { AppContext } from "../context.ts";
import {
  findOpenAlertForVisit,
  nextAlertId,
  writeAudit,
} from "../store.ts";
import { toVisitView, type VisitView } from "../views.ts";
import { assertRole, STAFF_ROLES } from "./auth.ts";

export interface AlertView {
  alert: Alert;
  visit: VisitView;
}

function assertAlertStatus(value: string | undefined): AlertStatus | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const status = value.trim().toUpperCase();
  if (status !== "OPEN" && status !== "ACKNOWLEDGED" && status !== "RESOLVED") {
    throw validationError({ status: "Status must be OPEN, ACKNOWLEDGED or RESOLVED." });
  }
  return status;
}

/**
 * Idempotently raise SLOT_OVERDUE alerts for every interview in progress whose
 * frozen deadline has strictly passed and that has no unresolved alert.
 *
 * Safe to call from the 30s worker and from dashboard reads: a visit can only
 * ever have one OPEN/ACKNOWLEDGED alert.
 */
export function scanOverdue(ctx: AppContext, now: Date = ctx.clock()): Alert[] {
  const created: Alert[] = [];
  for (const visit of ctx.store.visits) {
    if (!isVisitOverdue(visit, now)) continue;
    if (findOpenAlertForVisit(ctx.store, visit.id)) continue;
    const alert: Alert = {
      id: nextAlertId(ctx.store),
      visitId: visit.id,
      interviewId: visit.interviewId,
      type: "SLOT_OVERDUE",
      triggeredAt: now,
      status: "OPEN",
      acknowledgedBy: null,
      acknowledgedAt: null,
      resolvedAt: null,
      resolvedBy: null,
    };
    ctx.store.alerts.push(alert);
    writeAudit(ctx.store, {
      actorUserId: null,
      actorRole: "SYSTEM",
      action: "ALERT_TRIGGERED",
      entityType: "Alert",
      entityId: alert.id,
      newState: alert,
      occurredAt: now,
    });
    created.push(alert);
  }
  return created;
}

export function resolveAlertsForVisit(
  ctx: AppContext,
  visit: Visit,
  now: Date,
  actorUserId: string | null,
  actorRole: User["role"] | "SYSTEM",
): Alert[] {
  const resolved: Alert[] = [];
  for (const alert of ctx.store.alerts) {
    if (alert.visitId !== visit.id || alert.status === "RESOLVED") continue;
    const previous = { ...alert };
    alert.status = "RESOLVED";
    alert.resolvedAt = now;
    alert.resolvedBy = actorUserId;
    writeAudit(ctx.store, {
      actorUserId,
      actorRole,
      action: "ALERT_RESOLVED",
      entityType: "Alert",
      entityId: alert.id,
      previousState: previous,
      newState: alert,
      occurredAt: now,
    });
    resolved.push(alert);
  }
  return resolved;
}

export function listAlerts(
  ctx: AppContext,
  actor: User,
  filters: { status?: string } = {},
): AlertView[] {
  assertRole(actor, STAFF_ROLES);
  // Lazy on-read fallback so the alert list is correct even with no worker.
  scanOverdue(ctx, ctx.clock());
  const status = assertAlertStatus(filters.status);
  return ctx.store.alerts
    .filter((alert) => (status ? alert.status === status : true))
    .sort((a, b) => b.triggeredAt.getTime() - a.triggeredAt.getTime())
    .map((alert) => {
      const visit = ctx.store.visits.find((candidate) => candidate.id === alert.visitId);
      if (!visit) {
        throw new AppError("NOT_FOUND", `Visit ${alert.visitId} for alert ${alert.id} was not found.`);
      }
      return { alert, visit: toVisitView(ctx, visit) };
    });
}

export function acknowledgeAlert(ctx: AppContext, actor: User, id: string): Alert {
  assertRole(actor, STAFF_ROLES);
  const alert = ctx.store.alerts.find((candidate) => candidate.id === id);
  if (!alert) throw new AppError("NOT_FOUND", `Alert ${id} was not found.`);
  if (alert.status === "RESOLVED") {
    throw new AppError("ALREADY_RESOLVED", `Alert ${id} has already been resolved.`);
  }
  if (alert.status === "ACKNOWLEDGED") return alert;
  const now = ctx.clock();
  const previous = { ...alert };
  alert.status = "ACKNOWLEDGED";
  alert.acknowledgedBy = actor.id;
  alert.acknowledgedAt = now;
  writeAudit(ctx.store, {
    actorUserId: actor.id,
    actorRole: actor.role,
    action: "ALERT_ACKNOWLEDGED",
    entityType: "Alert",
    entityId: alert.id,
    previousState: previous,
    newState: alert,
    occurredAt: now,
  });
  return alert;
}
