import { deadlineFor, isIncompleteExit, isInterviewCompleted, isVisitOverdue } from "../domain/stateMachine.ts";
import type { Candidate, Interview, Visit } from "../domain/types.ts";
import { interviewStartInstant } from "../lib/time.ts";
import type { AppContext } from "./context.ts";
import { findCandidate, findInterview } from "./store.ts";

export interface CandidateSummary {
  id: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  roleAppliedFor: string | null;
  notes: string | null;
}

export interface InterviewSummary {
  id: string;
  scheduledDate: string;
  startTime: string;
  durationMinutes: number;
  status: Interview["status"];
  notes: string | null;
}

export interface VisitView {
  id: string;
  interviewId: string;
  candidateId: string;
  status: Visit["status"];
  rowVersion: number;
  durationSnapshotMinutes: number | null;
  checkInAt: Date | null;
  interviewStartAt: Date | null;
  returnAt: Date | null;
  exitAt: Date | null;
  checkInPhotoId: string | null;
  photoUrl: string | null;
  deadline: Date | null;
  overdue: boolean;
  completed: boolean;
  incomplete: boolean;
  minutesInside: number;
  minutesInInterview: number;
  candidate: CandidateSummary;
  interview: InterviewSummary;
  scheduledStart: Date | null;
}

function candidateSummary(candidate: Candidate | undefined, fallbackId: string): CandidateSummary {
  return {
    id: candidate?.id ?? fallbackId,
    fullName: candidate?.fullName ?? "Unknown candidate",
    phone: candidate?.phone ?? null,
    email: candidate?.email ?? null,
    roleAppliedFor: candidate?.roleAppliedFor ?? null,
    notes: candidate?.notes ?? null,
  };
}

function interviewSummary(interview: Interview | undefined, fallbackId: string): InterviewSummary {
  return {
    id: interview?.id ?? fallbackId,
    scheduledDate: interview?.scheduledDate ?? "",
    startTime: interview?.startTime ?? "",
    durationMinutes: interview?.durationMinutes ?? 0,
    status: interview?.status ?? "CANCELLED",
    notes: interview?.notes ?? null,
  };
}

function minutesBetween(from: Date | null, to: Date | null): number {
  if (!from || !to) return 0;
  return Math.max(0, Math.floor((to.getTime() - from.getTime()) / 60_000));
}

export function toVisitView(ctx: AppContext, visit: Visit, now: Date = ctx.clock()): VisitView {
  const interview = findInterview(ctx.store, visit.interviewId);
  const candidate = findCandidate(ctx.store, visit.candidateId);
  const deadline = deadlineFor(visit);
  const insideEnd = visit.exitAt ?? now;
  const interviewEnd = visit.returnAt ?? visit.exitAt ?? now;
  return {
    id: visit.id,
    interviewId: visit.interviewId,
    candidateId: visit.candidateId,
    status: visit.status,
    rowVersion: visit.rowVersion,
    durationSnapshotMinutes: visit.durationSnapshotMinutes,
    checkInAt: visit.checkInAt,
    interviewStartAt: visit.interviewStartAt,
    returnAt: visit.returnAt,
    exitAt: visit.exitAt,
    checkInPhotoId: visit.checkInPhotoId,
    photoUrl: visit.checkInPhotoId ? `/api/visits/${visit.id}/photo` : null,
    deadline,
    overdue: isVisitOverdue(visit, now),
    completed: isInterviewCompleted(visit),
    incomplete: isIncompleteExit(visit),
    minutesInside: visit.checkInAt ? minutesBetween(visit.checkInAt, insideEnd) : 0,
    minutesInInterview: visit.interviewStartAt ? minutesBetween(visit.interviewStartAt, interviewEnd) : 0,
    candidate: candidateSummary(candidate, visit.candidateId),
    interview: interviewSummary(interview, visit.interviewId),
    scheduledStart:
      interview !== undefined
        ? interviewStartInstant(interview.scheduledDate, interview.startTime, ctx.timezone)
        : null,
  };
}
