import { AppError } from "../../lib/errors.ts";
import { formatDateInTz, parseDateOnly, todayDateString } from "../../lib/time.ts";
import type { User, Visit } from "../../domain/types.ts";
import type { AppContext } from "../context.ts";
import { findInterview } from "../store.ts";
import { toVisitView, type VisitView } from "../views.ts";
import { scanOverdue, type AlertView } from "./alerts.ts";
import { assertRole, HR_ROLES } from "./auth.ts";

export type DashboardBucket =
  | "EXPECTED"
  | "INSIDE"
  | "IN_INTERVIEW_ON_TIME"
  | "IN_INTERVIEW_OVERDUE"
  | "RETURNED"
  | "EXITED_COMPLETE"
  | "EXITED_INCOMPLETE";

export interface DashboardVisit extends VisitView {
  bucket: DashboardBucket;
}

export interface DashboardCounts {
  totalInterviews: number;
  scheduledInterviews: number;
  expected: number;
  checkedIn: number;
  insideCompany: number;
  inInterview: number;
  completedInterviews: number;
  overdueCandidates: number;
  returned: number;
  exited: number;
  noShow: number;
  cancelled: number;
  visitorsToday: number;
  openAlerts: number;
}

export interface Dashboard {
  date: string;
  generatedAt: Date;
  counts: DashboardCounts;
  scheduledInterviews: VisitView[];
  visitorList: DashboardVisit[];
  insideCandidates: VisitView[];
  inInterview: VisitView[];
  completedInterviews: VisitView[];
  overdueCandidates: VisitView[];
  alerts: AlertView[];
}

function bucketFor(view: VisitView): DashboardBucket {
  switch (view.status) {
    case "EXPECTED":
      return "EXPECTED";
    case "INSIDE":
      return view.overdue ? "IN_INTERVIEW_OVERDUE" : "INSIDE";
    case "IN_INTERVIEW":
      return view.overdue ? "IN_INTERVIEW_OVERDUE" : "IN_INTERVIEW_ON_TIME";
    case "RETURNED":
      return "RETURNED";
    case "EXITED":
      return view.completed ? "EXITED_COMPLETE" : "EXITED_INCOMPLETE";
  }
}

function byTime(a: VisitView, b: VisitView): number {
  return (
    (a.scheduledStart?.getTime() ?? 0) - (b.scheduledStart?.getTime() ?? 0) ||
    a.id.localeCompare(b.id)
  );
}

/**
 * Today's operational picture. Kept as one read pass, with live overdue
 * computation as the worker's on-read fallback.
 */
export function getDashboard(
  ctx: AppContext,
  actor: User,
  options: { date?: string } = {},
): Dashboard {
  assertRole(actor, HR_ROLES);
  const now = ctx.clock();
  const date = options.date ?? todayDateString(now, ctx.timezone);
  if (parseDateOnly(date) === null) {
    throw new AppError("VALIDATION_ERROR", "Date must be a real calendar date in YYYY-MM-DD form.", {
      date: "Date must be a real calendar date in YYYY-MM-DD form.",
    });
  }

  // On-read fallback: raising alerts here is idempotent and keeps the alert
  // list correct even if the background worker is down.
  scanOverdue(ctx, now);

  const interviewsForDate = ctx.store.interviews.filter(
    (interview) => interview.scheduledDate === date,
  );
  const interviewsById = new Map(interviewsForDate.map((interview) => [interview.id, interview]));

  const todaysVisits: Visit[] = [];
  const seen = new Set<string>();
  for (const visit of ctx.store.visits) {
    if (seen.has(visit.id)) continue;
    if (interviewsById.has(visit.interviewId)) {
      seen.add(visit.id);
      todaysVisits.push(visit);
    }
  }
  const todaysViews = todaysVisits
    .map((visit) => toVisitView(ctx, visit, now))
    .sort(byTime);

  const activeToday = todaysViews.filter((view) => {
    const status = interviewsById.get(view.interviewId)?.status;
    return status !== "CANCELLED" && status !== "NO_SHOW";
  });

  const visitorMap = new Map<string, DashboardVisit>();
  for (const view of activeToday) {
    visitorMap.set(view.id, { ...view, bucket: bucketFor(view) });
  }
  for (const visit of ctx.store.visits) {
    if (visit.checkInAt && formatDateInTz(visit.checkInAt, ctx.timezone) === date) {
      if (!visitorMap.has(visit.id)) {
        const view = toVisitView(ctx, visit, now);
        visitorMap.set(visit.id, { ...view, bucket: bucketFor(view) });
      }
    }
  }
  const visitorList = [...visitorMap.values()].sort(byTime);

  const insideCandidates: VisitView[] = [];
  const inInterview: VisitView[] = [];
  const overdueCandidates: VisitView[] = [];
  for (const visit of ctx.store.visits) {
    const view = toVisitView(ctx, visit, now);
    if (view.status === "INSIDE" || view.status === "IN_INTERVIEW") {
      insideCandidates.push(view);
    }
    if (view.status === "IN_INTERVIEW") {
      inInterview.push(view);
    }
    if ((view.status === "INSIDE" || view.status === "IN_INTERVIEW") && view.overdue) {
      overdueCandidates.push(view);
    }
  }
  insideCandidates.sort(byTime);
  inInterview.sort(byTime);
  overdueCandidates.sort(byTime);

  const completedInterviews: VisitView[] = [];
  for (const visit of ctx.store.visits) {
    const interview = findInterview(ctx.store, visit.interviewId);
    if (!interview || interview.status !== "COMPLETED") continue;
    const closedAt = visit.returnAt ?? visit.exitAt;
    if (
      interview.scheduledDate === date ||
      (closedAt !== null && formatDateInTz(closedAt, ctx.timezone) === date)
    ) {
      completedInterviews.push(toVisitView(ctx, visit, now));
    }
  }
  completedInterviews.sort(byTime);

  const scheduledInterviews = activeToday
    .filter((view) => interviewsById.get(view.interviewId)?.status === "SCHEDULED")
    .map((view) => view);

  const countStatus = (status: string): number =>
    activeToday.filter((view) => view.status === status).length;
  const checkedIn = todaysViews.filter((view) => view.checkInAt !== null).length;

  const alertViews: AlertView[] = ctx.store.alerts
    .filter((alert) => alert.status !== "RESOLVED")
    .sort((a, b) => b.triggeredAt.getTime() - a.triggeredAt.getTime())
    .flatMap((alert) => {
      const visit = ctx.store.visits.find((candidate) => candidate.id === alert.visitId);
      return visit ? [{ alert, visit: toVisitView(ctx, visit, now) }] : [];
    });

  return {
    date,
    generatedAt: now,
    counts: {
      totalInterviews: interviewsForDate.length,
      scheduledInterviews: interviewsForDate.filter((interview) => interview.status === "SCHEDULED")
        .length,
      expected: countStatus("EXPECTED"),
      checkedIn,
      insideCompany: insideCandidates.length,
      inInterview: inInterview.length,
      completedInterviews: completedInterviews.length,
      overdueCandidates: overdueCandidates.length,
      returned: countStatus("RETURNED"),
      exited: countStatus("EXITED"),
      noShow: interviewsForDate.filter((interview) => interview.status === "NO_SHOW").length,
      cancelled: interviewsForDate.filter((interview) => interview.status === "CANCELLED").length,
      visitorsToday: visitorList.filter((view) => view.checkInAt !== null).length,
      openAlerts: alertViews.length,
    },
    scheduledInterviews,
    visitorList,
    insideCandidates,
    inInterview,
    completedInterviews,
    overdueCandidates,
    alerts: alertViews,
  };
}
