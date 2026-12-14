import { AppError } from "../../lib/errors.ts";
import {
  formatDateInTz,
  formatTimeInTz,
  interviewEndInstant,
  interviewStartInstant,
  parseDateOnly,
  todayDateString,
} from "../../lib/time.ts";
import {
  parsePagination,
  validateInterviewCreate,
  validateInterviewPatch,
  type InterviewFields,
} from "../../lib/validation.ts";
import type { Interview, User } from "../../domain/types.ts";
import type { AppContext } from "../context.ts";
import {
  findCandidate,
  findInterview,
  findVisitByInterview,
  nextInterviewId,
  nextVisitId,
  writeAudit,
} from "../store.ts";
import { assertRole, HR_ROLES } from "./auth.ts";

export interface InterviewListFilters {
  date?: string;
  candidateId?: string;
  status?: string;
  page?: unknown;
  pageSize?: unknown;
}

export interface InterviewList {
  items: Interview[];
  total: number;
  page: number;
  pageSize: number;
}

interface Interval {
  start: Date;
  end: Date;
}

function validateSlot(ctx: AppContext, fields: InterviewFields, now: Date): Interval {
  const start = interviewStartInstant(fields.scheduledDate, fields.startTime, ctx.timezone);
  const end = interviewEndInstant(
    fields.scheduledDate,
    fields.startTime,
    fields.durationMinutes,
    ctx.timezone,
  );
  if (start.getTime() < now.getTime()) {
    throw new AppError(
      "SLOT_IN_PAST",
      "Interview start must be in the future.",
      { scheduledDate: "Interview start must be in the future." },
    );
  }
  const endsExactlyAtMidnight =
    formatDateInTz(end, ctx.timezone) !== fields.scheduledDate &&
    formatTimeInTz(end, ctx.timezone) === "00:00";
  if (formatDateInTz(end, ctx.timezone) !== fields.scheduledDate && !endsExactlyAtMidnight) {
    throw new AppError(
      "SLOT_CROSSES_MIDNIGHT",
      "An interview slot must not cross midnight in the office timezone.",
      { durationMinutes: "This start time and duration cross midnight." },
    );
  }
  return { start, end };
}

function findConflict(
  ctx: AppContext,
  candidateId: string,
  interval: Interval,
  excludeInterviewId?: string,
): Interview | undefined {
  return ctx.store.interviews.find((interview) => {
    if (interview.id === excludeInterviewId) return false;
    if (interview.candidateId !== candidateId) return false;
    if (interview.status === "CANCELLED") return false;
    const existingStart = interviewStartInstant(
      interview.scheduledDate,
      interview.startTime,
      ctx.timezone,
    );
    const existingEnd = interviewEndInstant(
      interview.scheduledDate,
      interview.startTime,
      interview.durationMinutes,
      ctx.timezone,
    );
    return (
      interval.start.getTime() < existingEnd.getTime() &&
      existingStart.getTime() < interval.end.getTime()
    );
  });
}

function assertNoConflict(
  ctx: AppContext,
  candidateId: string,
  interval: Interval,
  excludeInterviewId?: string,
): void {
  const conflict = findConflict(ctx, candidateId, interval, excludeInterviewId);
  if (conflict) {
    throw new AppError(
      "SLOT_CONFLICT",
      `This slot overlaps interview ${conflict.id} for the same candidate.`,
      { scheduledDate: `Overlaps interview ${conflict.id}.` },
    );
  }
}

export function createInterview(ctx: AppContext, actor: User, input: unknown): Interview {
  assertRole(actor, HR_ROLES);
  const fields = validateInterviewCreate(input);
  const candidate = findCandidate(ctx.store, fields.candidateId);
  if (!candidate) {
    throw new AppError("NOT_FOUND", `Candidate ${fields.candidateId} was not found.`);
  }
  if (candidate.status !== "ACTIVE") {
    throw new AppError("CANDIDATE_NOT_ACTIVE", `Candidate ${candidate.id} is archived.`);
  }
  const now = ctx.clock();
  const interval = validateSlot(ctx, fields, now);
  assertNoConflict(ctx, fields.candidateId, interval);

  const interview: Interview = {
    id: nextInterviewId(ctx.store),
    candidateId: fields.candidateId,
    scheduledDate: fields.scheduledDate,
    startTime: fields.startTime,
    durationMinutes: fields.durationMinutes,
    status: "SCHEDULED",
    notes: fields.notes,
    createdBy: actor.id,
    createdAt: now,
    updatedAt: now,
  };
  ctx.store.interviews.push(interview);
  ctx.store.visits.push({
    id: nextVisitId(ctx.store),
    interviewId: interview.id,
    candidateId: interview.candidateId,
    status: "EXPECTED",
    durationSnapshotMinutes: null,
    checkInAt: null,
    interviewStartAt: null,
    returnAt: null,
    exitAt: null,
    checkInPhotoId: null,
    rowVersion: 0,
    createdAt: now,
    updatedAt: now,
  });
  writeAudit(ctx.store, {
    actorUserId: actor.id,
    actorRole: actor.role,
    action: "INTERVIEW_CREATED",
    entityType: "Interview",
    entityId: interview.id,
    newState: interview,
    occurredAt: now,
  });
  return interview;
}

export function updateInterview(
  ctx: AppContext,
  actor: User,
  id: string,
  input: unknown,
): Interview {
  assertRole(actor, HR_ROLES);
  const interview = findInterview(ctx.store, id);
  if (!interview) throw new AppError("NOT_FOUND", `Interview ${id} was not found.`);
  if (interview.status === "CANCELLED") {
    throw new AppError("ALREADY_CANCELLED", `Interview ${id} is cancelled.`);
  }
  if (interview.status !== "SCHEDULED") {
    throw new AppError("CONFLICT", `Interview ${id} is ${interview.status} and cannot be edited.`);
  }
  const visit = findVisitByInterview(ctx.store, id);
  if (visit && (visit.status !== "EXPECTED" || visit.checkInAt !== null)) {
    throw new AppError(
      "ALREADY_STARTED",
      "The candidate has already checked in; interview bookings are frozen.",
    );
  }

  const patch = validateInterviewPatch(input);
  const merged: InterviewFields = {
    candidateId: patch.candidateId ?? interview.candidateId,
    scheduledDate: patch.scheduledDate ?? interview.scheduledDate,
    startTime: patch.startTime ?? interview.startTime,
    durationMinutes: patch.durationMinutes ?? interview.durationMinutes,
    notes: patch.notes !== undefined ? patch.notes : interview.notes,
  };

  const candidate = findCandidate(ctx.store, merged.candidateId);
  if (!candidate) {
    throw new AppError("NOT_FOUND", `Candidate ${merged.candidateId} was not found.`);
  }
  if (candidate.status !== "ACTIVE") {
    throw new AppError("CANDIDATE_NOT_ACTIVE", `Candidate ${candidate.id} is archived.`);
  }

  const now = ctx.clock();
  const scheduleChanged =
    merged.scheduledDate !== interview.scheduledDate ||
    merged.startTime !== interview.startTime ||
    merged.durationMinutes !== interview.durationMinutes;
  const interval = scheduleChanged
    ? validateSlot(ctx, merged, now)
    : {
        start: interviewStartInstant(interview.scheduledDate, interview.startTime, ctx.timezone),
        end: interviewEndInstant(
          interview.scheduledDate,
          interview.startTime,
          interview.durationMinutes,
          ctx.timezone,
        ),
      };
  if (scheduleChanged || merged.candidateId !== interview.candidateId) {
    assertNoConflict(ctx, merged.candidateId, interval, interview.id);
  }

  const previous = { ...interview };
  Object.assign(interview, merged, { updatedAt: now });
  if (visit) {
    visit.candidateId = merged.candidateId;
    visit.updatedAt = now;
  }
  writeAudit(ctx.store, {
    actorUserId: actor.id,
    actorRole: actor.role,
    action: "INTERVIEW_UPDATED",
    entityType: "Interview",
    entityId: interview.id,
    previousState: previous,
    newState: interview,
    occurredAt: now,
  });
  return interview;
}

export function cancelInterview(
  ctx: AppContext,
  actor: User,
  id: string,
  reason?: string | null,
): Interview {
  assertRole(actor, HR_ROLES);
  const interview = findInterview(ctx.store, id);
  if (!interview) throw new AppError("NOT_FOUND", `Interview ${id} was not found.`);
  if (interview.status === "CANCELLED") {
    throw new AppError("ALREADY_CANCELLED", `Interview ${id} is already cancelled.`);
  }
  if (interview.status !== "SCHEDULED") {
    throw new AppError("CONFLICT", `Interview ${id} is ${interview.status} and cannot be cancelled.`);
  }
  const visit = findVisitByInterview(ctx.store, id);
  if (visit && visit.status !== "EXPECTED") {
    throw new AppError(
      "CONFLICT",
      "The candidate has already checked in. Close the visit before cancelling the interview.",
    );
  }
  const now = ctx.clock();
  const previous = { ...interview };
  interview.status = "CANCELLED";
  interview.updatedAt = now;
  if (reason && typeof reason === "string" && reason.trim().length > 0) {
    interview.notes = reason.trim().slice(0, 1000);
  }
  writeAudit(ctx.store, {
    actorUserId: actor.id,
    actorRole: actor.role,
    action: "INTERVIEW_CANCELLED",
    entityType: "Interview",
    entityId: interview.id,
    previousState: previous,
    newState: interview,
    occurredAt: now,
  });
  return interview;
}

export function getInterview(ctx: AppContext, actor: User, id: string): Interview {
  assertRole(actor, HR_ROLES);
  const interview = findInterview(ctx.store, id);
  if (!interview) throw new AppError("NOT_FOUND", `Interview ${id} was not found.`);
  return interview;
}

export function listInterviews(
  ctx: AppContext,
  actor: User,
  filters: InterviewListFilters = {},
): InterviewList {
  assertRole(actor, HR_ROLES);
  const { page, pageSize } = parsePagination(filters);
  if (filters.date !== undefined && parseDateOnly(filters.date) === null) {
    throw new AppError("VALIDATION_ERROR", "Date must be a real calendar date in YYYY-MM-DD form.", {
      date: "Date must be a real calendar date in YYYY-MM-DD form.",
    });
  }
  const status = filters.status?.trim().toUpperCase();
  const filtered = ctx.store.interviews
    .filter((interview) => (filters.date ? interview.scheduledDate === filters.date : true))
    .filter((interview) =>
      filters.candidateId ? interview.candidateId === filters.candidateId : true,
    )
    .filter((interview) => (status ? interview.status === status : true))
    .sort(
      (a, b) =>
        a.scheduledDate.localeCompare(b.scheduledDate) ||
        a.startTime.localeCompare(b.startTime) ||
        a.id.localeCompare(b.id),
    );
  const start = (page - 1) * pageSize;
  return {
    items: filtered.slice(start, start + pageSize),
    total: filtered.length,
    page,
    pageSize,
  };
}

/**
 * End-of-day housekeeping: a slot from a previous office day whose candidate
 * never checked in becomes NO_SHOW. Expected visits stay as history.
 */
export function markNoShows(ctx: AppContext, now: Date = ctx.clock()): Interview[] {
  const today = todayDateString(now, ctx.timezone);
  const marked: Interview[] = [];
  for (const interview of ctx.store.interviews) {
    if (interview.status !== "SCHEDULED") continue;
    if (interview.scheduledDate >= today) continue;
    const visit = findVisitByInterview(ctx.store, interview.id);
    if (visit && visit.status !== "EXPECTED") continue;
    const previous = { ...interview };
    interview.status = "NO_SHOW";
    interview.updatedAt = now;
    writeAudit(ctx.store, {
      actorUserId: null,
      actorRole: "SYSTEM",
      action: "INTERVIEW_NO_SHOW",
      entityType: "Interview",
      entityId: interview.id,
      previousState: previous,
      newState: interview,
      occurredAt: now,
    });
    marked.push(interview);
  }
  return marked;
}
