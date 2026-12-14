import { createContext, type AppContext, type CreateAppOptions } from "./context.ts";
import type { Alert, Candidate, Interview, User, Visit } from "../domain/types.ts";
import { acknowledgeAlert, listAlerts, scanOverdue, type AlertView } from "./services/alerts.ts";
import {
  HR_ROLES,
  login,
  logout,
  requireRole,
  requireUser,
  userFromToken,
  type LoginResult,
  type PublicUser,
} from "./services/auth.ts";
import {
  archiveCandidate,
  createCandidate,
  getCandidate,
  listCandidates,
  updateCandidate,
  type CandidateList,
  type CandidateListFilters,
} from "./services/candidates.ts";
import { getDashboard, type Dashboard } from "./services/dashboard.ts";
import {
  cancelInterview,
  createInterview,
  getInterview,
  listInterviews,
  markNoShows,
  updateInterview,
  type InterviewList,
  type InterviewListFilters,
} from "./services/interviews.ts";
import {
  dailyVisitorLog,
  expectedVisits,
  getVisitPhoto,
  getVisitView,
  recordEntry,
  recordExit,
  recordReturn,
  startInterview,
  type EntryResult,
  type ExpectedVisit,
  type VisitorLog,
} from "./services/visits.ts";
import type { VisitView } from "./views.ts";

export interface App {
  ctx: AppContext;
  auth: {
    login: (input: unknown) => LoginResult;
    logout: (token: string | null | undefined) => void;
    userFromToken: (token: string | null | undefined) => User | null;
    requireUser: (token: string | null | undefined) => User;
    requireHr: (token: string | null | undefined) => User;
  };
  candidates: {
    list: (actor: User, filters?: CandidateListFilters) => CandidateList;
    get: (actor: User, id: string) => Candidate;
    create: (actor: User, input: unknown) => Candidate;
    update: (actor: User, id: string, input: unknown) => Candidate;
    archive: (actor: User, id: string) => Candidate;
  };
  interviews: {
    list: (actor: User, filters?: InterviewListFilters) => InterviewList;
    get: (actor: User, id: string) => Interview;
    create: (actor: User, input: unknown) => Interview;
    update: (actor: User, id: string, input: unknown) => Interview;
    cancel: (actor: User, id: string, reason?: string | null) => Interview;
    markNoShows: (now?: Date) => Interview[];
  };
  visits: {
    expected: (actor: User, options?: { date?: string; pendingOnly?: boolean }) => ExpectedVisit[];
    log: (
      actor: User,
      options?: { date?: string; page?: unknown; pageSize?: unknown },
    ) => VisitorLog;
    get: (actor: User, id: string) => VisitView;
    entry: (actor: User, visitId: string, photo: unknown) => EntryResult;
    start: (actor: User, visitId: string, options?: { expectedVersion?: unknown }) => Visit;
    return: (actor: User, visitId: string, options?: { expectedVersion?: unknown }) => Visit;
    exit: (actor: User, visitId: string, options?: { expectedVersion?: unknown }) => Visit;
    photo: (actor: User, visitId: string) => { data: Buffer; mimeType: string };
  };
  alerts: {
    scan: (now?: Date) => Alert[];
    list: (actor: User, filters?: { status?: string }) => AlertView[];
    acknowledge: (actor: User, id: string) => Alert;
  };
  dashboard: (actor: User, options?: { date?: string }) => Dashboard;
  tick: (now?: Date) => { alerts: Alert[]; noShows: Interview[] };
  toPublicUser: (user: User) => PublicUser;
}

export { HR_ROLES };

export function createApp(options: CreateAppOptions = {}): App {
  const ctx = createContext(options);
  const requireHr = (token: string | null | undefined) => requireRole(ctx, token, HR_ROLES);
  return {
    ctx,
    auth: {
      login: (input) => login(ctx, input),
      logout: (token) => logout(ctx, token),
      userFromToken: (token) => userFromToken(ctx, token),
      requireUser: (token) => requireUser(ctx, token),
      requireHr,
    },
    candidates: {
      list: (actor, filters) => listCandidates(ctx, actor, filters),
      get: (actor, id) => getCandidate(ctx, actor, id),
      create: (actor, input) => createCandidate(ctx, actor, input),
      update: (actor, id, input) => updateCandidate(ctx, actor, id, input),
      archive: (actor, id) => archiveCandidate(ctx, actor, id),
    },
    interviews: {
      list: (actor, filters) => listInterviews(ctx, actor, filters),
      get: (actor, id) => getInterview(ctx, actor, id),
      create: (actor, input) => createInterview(ctx, actor, input),
      update: (actor, id, input) => updateInterview(ctx, actor, id, input),
      cancel: (actor, id, reason) => cancelInterview(ctx, actor, id, reason),
      markNoShows: (now) => markNoShows(ctx, now),
    },
    visits: {
      expected: (actor, opts) => expectedVisits(ctx, actor, opts),
      log: (actor, opts) => dailyVisitorLog(ctx, actor, opts),
      get: (actor, id) => getVisitView(ctx, actor, id),
      entry: (actor, visitId, photo) => recordEntry(ctx, actor, visitId, photo),
      start: (actor, visitId, opts) => startInterview(ctx, actor, visitId, opts),
      return: (actor, visitId, opts) => recordReturn(ctx, actor, visitId, opts),
      exit: (actor, visitId, opts) => recordExit(ctx, actor, visitId, opts),
      photo: (actor, visitId) => getVisitPhoto(ctx, actor, visitId),
    },
    alerts: {
      scan: (now) => scanOverdue(ctx, now),
      list: (actor, filters) => listAlerts(ctx, actor, filters),
      acknowledge: (actor, id) => acknowledgeAlert(ctx, actor, id),
    },
    dashboard: (actor, opts) => getDashboard(ctx, actor, opts),
    tick: (now) => ({ alerts: scanOverdue(ctx, now), noShows: markNoShows(ctx, now) }),
    toPublicUser: (user) => ({
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
    }),
  };
}
