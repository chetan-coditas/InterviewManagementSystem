import { createHash } from "node:crypto";
import { AppError } from "../../lib/errors.ts";
import { formatDateInTz, parseDateOnly, todayDateString } from "../../lib/time.ts";
import { parsePagination, validatePhoto, type PhotoInput } from "../../lib/validation.ts";
import {
  assertCanApplyEvent,
  eventStatusAfter,
} from "../../domain/stateMachine.ts";
import type { Photo, User, Visit } from "../../domain/types.ts";
import type { AppContext } from "../context.ts";
import {
  findInterview,
  findPhoto,
  findVisit,
  nextEventId,
  nextPhotoId,
  writeAudit,
} from "../store.ts";
import { toVisitView, type VisitView } from "../views.ts";
import { resolveAlertsForVisit } from "./alerts.ts";
import { assertRole, STAFF_ROLES } from "./auth.ts";

interface TransitionOptions {
  expectedVersion?: unknown;
}

function assertVersion(visit: Visit, expectedVersion: unknown): void {
  if (expectedVersion === undefined || expectedVersion === null) return;
  const numeric =
    typeof expectedVersion === "number"
      ? expectedVersion
      : typeof expectedVersion === "string" && /^\d+$/.test(expectedVersion)
        ? Number(expectedVersion)
        : Number.NaN;
  if (!Number.isInteger(numeric)) {
    throw new AppError("VALIDATION_ERROR", "expectedVersion must be a whole number.", {
      expectedVersion: "Must be a whole number.",
    });
  }
  if (numeric !== visit.rowVersion) {
    throw new AppError(
      "STALE_STATE",
      `This visit has changed since you loaded it (version ${numeric} vs ${visit.rowVersion}). Refresh and try again.`,
    );
  }
}

function getVisitForActor(ctx: AppContext, actor: User, id: string): Visit {
  assertRole(actor, STAFF_ROLES);
  const visit = findVisit(ctx.store, id);
  if (!visit) throw new AppError("NOT_FOUND", `Visit ${id} was not found.`);
  return visit;
}

function assertInterviewNotCancelled(ctx: AppContext, visit: Visit): void {
  const interview = findInterview(ctx.store, visit.interviewId);
  if (!interview) throw new AppError("NOT_FOUND", `Interview ${visit.interviewId} was not found.`);
  if (interview.status === "CANCELLED") {
    throw new AppError("INTERVIEW_CANCELLED", "The interview booking has been cancelled.");
  }
}

export interface EntryResult {
  visit: Visit;
  duplicate: boolean;
  photo: Photo | null;
}

/**
 * Record a candidate's physical arrival with a mandatory photo.
 *
 * Idempotent: a repeated click for an already-entered visit returns the existing
 * visit without appending another event or storing a second photo.
 */
export function recordEntry(
  ctx: AppContext,
  actor: User,
  visitId: string,
  photoInput: unknown,
): EntryResult {
  assertRole(actor, STAFF_ROLES);
  if (actor.role !== "SECURITY") {
    throw new AppError("FORBIDDEN", "Only security can capture arrival photos and record entry.");
  }
  const visit = findVisit(ctx.store, visitId);
  if (!visit) throw new AppError("NOT_FOUND", `Visit ${visitId} was not found.`);
  assertInterviewNotCancelled(ctx, visit);

  if (visit.status === "EXITED") {
    throw new AppError("VISIT_ALREADY_EXITED", "This visit is already closed.");
  }
  if (visit.status !== "EXPECTED") {
    return { visit, duplicate: true, photo: visit.checkInPhotoId ? findPhoto(ctx.store, visit.checkInPhotoId) ?? null : null };
  }

  const photoData: PhotoInput = validatePhoto(photoInput);
  const interview = findInterview(ctx.store, visit.interviewId);
  if (!interview) throw new AppError("NOT_FOUND", `Interview ${visit.interviewId} was not found.`);
  const now = ctx.clock();

  const photo: Photo = {
    id: nextPhotoId(ctx.store),
    visitId: visit.id,
    storageKey: `photos/${visit.id}/${Date.now()}-${Math.random().toString(36).slice(2)}`,
    mimeType: photoData.mimeType,
    bytes: photoData.data.length,
    sha256: createHash("sha256").update(photoData.data).digest("hex"),
    capturedBy: actor.id,
    createdAt: now,
    data: photoData.data,
  };
  ctx.store.photos.push(photo);

  const previous = { ...visit };
  assertCanApplyEvent(visit.status, "ENTRY");
  visit.status = eventStatusAfter("ENTRY");
  visit.checkInAt = now;
  visit.checkInPhotoId = photo.id;
  visit.durationSnapshotMinutes = interview.durationMinutes;
  visit.rowVersion += 1;
  visit.updatedAt = now;
  ctx.store.visitEvents.push({
    id: nextEventId(ctx.store),
    visitId: visit.id,
    type: "ENTRY",
    occurredAt: now,
    actorUserId: actor.id,
    photoId: photo.id,
    note: null,
  });
  writeAudit(ctx.store, {
    actorUserId: actor.id,
    actorRole: actor.role,
    action: "VISIT_ENTRY",
    entityType: "Visit",
    entityId: visit.id,
    previousState: previous,
    newState: visit,
    occurredAt: now,
  });
  return { visit, duplicate: false, photo };
}

export function startInterview(
  ctx: AppContext,
  actor: User,
  visitId: string,
  options: TransitionOptions = {},
): Visit {
  assertRole(actor, ["SECURITY"]);
  const visit = getVisitForActor(ctx, actor, visitId);
  assertInterviewNotCancelled(ctx, visit);
  assertVersion(visit, options.expectedVersion);
  if (visit.status !== "INSIDE") {
    if (visit.status === "EXPECTED") {
      throw new AppError(
        "INVALID_TRANSITION",
        "The candidate must be checked in before the interview can start.",
      );
    }
    assertCanApplyEvent(visit.status, "INTERVIEW_START");
  }
  const interview = findInterview(ctx.store, visit.interviewId);
  if (!interview) throw new AppError("NOT_FOUND", `Interview ${visit.interviewId} was not found.`);

  const now = ctx.clock();
  const previous = { ...visit };
  visit.status = eventStatusAfter("INTERVIEW_START");
  visit.interviewStartAt = now;
  visit.durationSnapshotMinutes = interview.durationMinutes;
  visit.rowVersion += 1;
  visit.updatedAt = now;
  ctx.store.visitEvents.push({
    id: nextEventId(ctx.store),
    visitId: visit.id,
    type: "INTERVIEW_START",
    occurredAt: now,
    actorUserId: actor.id,
    photoId: null,
    note: null,
  });
  writeAudit(ctx.store, {
    actorUserId: actor.id,
    actorRole: actor.role,
    action: "VISIT_INTERVIEW_STARTED",
    entityType: "Visit",
    entityId: visit.id,
    previousState: previous,
    newState: visit,
    occurredAt: now,
  });
  return visit;
}

function completeInterview(ctx: AppContext, visit: Visit, actor: User, now: Date): void {
  const interview = findInterview(ctx.store, visit.interviewId);
  if (!interview || interview.status !== "SCHEDULED") return;
  const previous = { ...interview };
  interview.status = "COMPLETED";
  interview.updatedAt = now;
  writeAudit(ctx.store, {
    actorUserId: actor.id,
    actorRole: actor.role,
    action: "INTERVIEW_COMPLETED",
    entityType: "Interview",
    entityId: interview.id,
    previousState: previous,
    newState: interview,
    occurredAt: now,
  });
}

export function recordReturn(
  ctx: AppContext,
  actor: User,
  visitId: string,
  options: TransitionOptions = {},
): Visit {
  assertRole(actor, ["SECURITY"]);
  const visit = getVisitForActor(ctx, actor, visitId);
  assertVersion(visit, options.expectedVersion);
  assertCanApplyEvent(visit.status, "RETURN");

  const now = ctx.clock();
  const previous = { ...visit };
  visit.status = eventStatusAfter("RETURN");
  visit.returnAt = now;
  visit.rowVersion += 1;
  visit.updatedAt = now;
  ctx.store.visitEvents.push({
    id: nextEventId(ctx.store),
    visitId: visit.id,
    type: "RETURN",
    occurredAt: now,
    actorUserId: actor.id,
    photoId: null,
    note: null,
  });
  resolveAlertsForVisit(ctx, visit, now, actor.id, actor.role);
  completeInterview(ctx, visit, actor, now);
  writeAudit(ctx.store, {
    actorUserId: actor.id,
    actorRole: actor.role,
    action: "VISIT_RETURNED",
    entityType: "Visit",
    entityId: visit.id,
    previousState: previous,
    newState: visit,
    occurredAt: now,
  });
  return visit;
}

export function recordExit(
  ctx: AppContext,
  actor: User,
  visitId: string,
  options: TransitionOptions = {},
): Visit {
  assertRole(actor, ["SECURITY"]);
  const visit = getVisitForActor(ctx, actor, visitId);
  assertVersion(visit, options.expectedVersion);
  if (visit.status === "EXITED") {
    throw new AppError("VISIT_ALREADY_EXITED", "This visit is already closed.");
  }
  assertCanApplyEvent(visit.status, "EXIT");

  const now = ctx.clock();
  const previous = { ...visit };
  visit.status = eventStatusAfter("EXIT");
  visit.exitAt = now;
  visit.rowVersion += 1;
  visit.updatedAt = now;
  ctx.store.visitEvents.push({
    id: nextEventId(ctx.store),
    visitId: visit.id,
    type: "EXIT",
    occurredAt: now,
    actorUserId: actor.id,
    photoId: null,
    note: null,
  });
  resolveAlertsForVisit(ctx, visit, now, actor.id, actor.role);
  completeInterview(ctx, visit, actor, now);
  writeAudit(ctx.store, {
    actorUserId: actor.id,
    actorRole: actor.role,
    action: "VISIT_EXITED",
    entityType: "Visit",
    entityId: visit.id,
    previousState: previous,
    newState: visit,
    occurredAt: now,
  });
  return visit;
}

export function getVisitView(ctx: AppContext, actor: User, id: string): VisitView {
  const visit = getVisitForActor(ctx, actor, id);
  return toVisitView(ctx, visit);
}

export function getVisitPhoto(
  ctx: AppContext,
  actor: User,
  visitId: string,
): { data: Buffer; mimeType: string } {
  const visit = getVisitForActor(ctx, actor, visitId);
  if (!visit.checkInPhotoId) {
    throw new AppError("NOT_FOUND", "No entry photo has been captured for this visit.");
  }
  const photo = findPhoto(ctx.store, visit.checkInPhotoId);
  if (!photo) throw new AppError("NOT_FOUND", "The entry photo is no longer available.");
  return { data: photo.data, mimeType: photo.mimeType };
}

export interface ExpectedVisit {
  visit: VisitView;
  pending: boolean;
}

/** Security's list of interviews scheduled for an office day. */
export function expectedVisits(
  ctx: AppContext,
  actor: User,
  options: { date?: string; pendingOnly?: boolean } = {},
): ExpectedVisit[] {
  assertRole(actor, STAFF_ROLES);
  const date = options.date ?? todayDateString(ctx.clock(), ctx.timezone);
  if (parseDateOnly(date) === null) {
    throw new AppError("VALIDATION_ERROR", "Date must be a real calendar date in YYYY-MM-DD form.", {
      date: "Date must be a real calendar date in YYYY-MM-DD form.",
    });
  }
  const result: ExpectedVisit[] = [];
  for (const visit of ctx.store.visits) {
    const interview = findInterview(ctx.store, visit.interviewId);
    if (!interview) continue;
    if (interview.scheduledDate !== date) continue;
    if (
      interview.status === "CANCELLED" ||
      interview.status === "NO_SHOW" ||
      interview.status === "COMPLETED"
    ) {
      continue;
    }
    if (options.pendingOnly && visit.status !== "EXPECTED") continue;
    result.push({ visit: toVisitView(ctx, visit), pending: visit.status === "EXPECTED" });
  }
  result.sort(
    (a, b) =>
      a.visit.interview.startTime.localeCompare(b.visit.interview.startTime) ||
      a.visit.id.localeCompare(b.visit.id),
  );
  return result;
}

export interface VisitorLogEntry {
  visit: VisitView;
  events: {
    id: string;
    type: string;
    occurredAt: Date;
    actorUserId: string;
    photoId: string | null;
  }[];
}

export interface VisitorLog {
  date: string;
  items: VisitorLogEntry[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * Physical visitor log for a day. Visits are attributed to the office day their
 * entry event actually happened on, even if the visit stays open past midnight.
 */
export function dailyVisitorLog(
  ctx: AppContext,
  actor: User,
  options: { date?: string; page?: unknown; pageSize?: unknown } = {},
): VisitorLog {
  assertRole(actor, STAFF_ROLES);
  const date = options.date ?? todayDateString(ctx.clock(), ctx.timezone);
  if (parseDateOnly(date) === null) {
    throw new AppError("VALIDATION_ERROR", "Date must be a real calendar date in YYYY-MM-DD form.", {
      date: "Date must be a real calendar date in YYYY-MM-DD form.",
    });
  }
  const { page, pageSize } = parsePagination(options);
  const visits = ctx.store.visits
    .filter((visit) => visit.checkInAt !== null && formatDateInTz(visit.checkInAt, ctx.timezone) === date)
    .sort((a, b) => (a.checkInAt?.getTime() ?? 0) - (b.checkInAt?.getTime() ?? 0))
    .map((visit) => ({
      visit: toVisitView(ctx, visit),
      events: ctx.store.visitEvents
        .filter((event) => event.visitId === visit.id)
        .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
        .map((event) => ({
          id: event.id,
          type: event.type,
          occurredAt: event.occurredAt,
          actorUserId: event.actorUserId,
          photoId: event.photoId,
        })),
    }));
  const start = (page - 1) * pageSize;
  return {
    date,
    items: visits.slice(start, start + pageSize),
    total: visits.length,
    page,
    pageSize,
  };
}


