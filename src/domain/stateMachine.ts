import { AppError } from "../lib/errors.ts";
import type { Visit, VisitEventType, VisitStatus } from "./types.ts";

/** Which current states each event may be applied to. */
export const ALLOWED_SOURCE_STATUSES: Record<VisitEventType, readonly VisitStatus[]> = {
  ENTRY: ["EXPECTED"],
  INTERVIEW_START: ["INSIDE"],
  RETURN: ["IN_INTERVIEW"],
  EXIT: ["INSIDE", "IN_INTERVIEW", "RETURNED"],
};

export const STATUS_AFTER_EVENT: Record<VisitEventType, VisitStatus> = {
  ENTRY: "INSIDE",
  INTERVIEW_START: "IN_INTERVIEW",
  RETURN: "RETURNED",
  EXIT: "EXITED",
};

export function canApplyEvent(status: VisitStatus, type: VisitEventType): boolean {
  return ALLOWED_SOURCE_STATUSES[type].includes(status);
}

export function assertCanApplyEvent(status: VisitStatus, type: VisitEventType): void {
  if (!canApplyEvent(status, type)) {
    const allowed = ALLOWED_SOURCE_STATUSES[type].join(", ");
    throw new AppError(
      "INVALID_TRANSITION",
      `Cannot apply ${type} to a visit in status ${status}. Allowed from: ${allowed}.`,
    );
  }
}

export function eventStatusAfter(type: VisitEventType): VisitStatus {
  return STATUS_AFTER_EVENT[type];
}

/**
 * Deadline frozen from the actual interview start (or, when security never
 * starts the interview, from check-in) plus the duration snapshot.
 */
export function deadlineFor(visit: Visit): Date | null {
  if (visit.durationSnapshotMinutes === null) return null;
  const startedAt = visit.interviewStartAt ?? visit.checkInAt;
  if (startedAt === null) return null;
  return new Date(startedAt.getTime() + visit.durationSnapshotMinutes * 60_000);
}

/** Strictly after the deadline while the candidate is still inside. */
export function isVisitOverdue(visit: Visit, now: Date): boolean {
  if (visit.status !== "INSIDE" && visit.status !== "IN_INTERVIEW") return false;
  const deadline = deadlineFor(visit);
  return deadline !== null && now.getTime() > deadline.getTime();
}

export function isInside(visit: Visit): boolean {
  return visit.status === "INSIDE" || visit.status === "IN_INTERVIEW";
}

/**
 * An interview is complete once the candidate returned from it. An early EXIT
 * without a RETURN closes the visit but is reported as incomplete.
 */
export function isInterviewCompleted(visit: Visit): boolean {
  return visit.returnAt !== null;
}

export function isIncompleteExit(visit: Visit): boolean {
  return visit.status === "EXITED" && visit.returnAt === null;
}

export function minutesBetween(from: Date, to: Date): number {
  return Math.max(0, Math.floor((to.getTime() - from.getTime()) / 60_000));
}
