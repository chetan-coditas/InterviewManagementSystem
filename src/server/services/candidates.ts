import { AppError } from "../../lib/errors.ts";
import { interviewStartInstant } from "../../lib/time.ts";
import {
  normalizePhone,
  parsePagination,
  validateCandidateCreate,
  validateCandidatePatch,
  type CandidateFields,
} from "../../lib/validation.ts";
import type { Candidate, User } from "../../domain/types.ts";
import type { AppContext } from "../context.ts";
import {
  findCandidate,
  nextCandidateId,
  writeAudit,
} from "../store.ts";
import { assertRole, HR_ROLES } from "./auth.ts";

export interface CandidateListFilters {
  query?: string;
  status?: string;
  page?: unknown;
  pageSize?: unknown;
}

export interface CandidateList {
  items: Candidate[];
  total: number;
  page: number;
  pageSize: number;
}

function assertUniqueValues(
  ctx: AppContext,
  values: { phone?: string | null; email?: string | null },
  excludeId?: string,
): void {
  for (const candidate of ctx.store.candidates) {
    if (candidate.id === excludeId) continue;
    if (
      values.phone &&
      candidate.phone &&
      normalizePhone(candidate.phone) === normalizePhone(values.phone)
    ) {
      throw new AppError("DUPLICATE_VALUE", "A candidate with this phone number already exists.", {
        phone: "A candidate with this phone number already exists.",
      });
    }
    if (
      values.email &&
      candidate.email &&
      candidate.email.toLowerCase() === values.email.toLowerCase()
    ) {
      throw new AppError("DUPLICATE_VALUE", "A candidate with this email already exists.", {
        email: "A candidate with this email already exists.",
      });
    }
  }
}

export function listCandidates(
  ctx: AppContext,
  actor: User,
  filters: CandidateListFilters = {},
): CandidateList {
  assertRole(actor, HR_ROLES);
  const { page, pageSize } = parsePagination(filters);
  const query = filters.query?.trim().toLowerCase() ?? "";
  const status = filters.status?.trim().toUpperCase() ?? "";
  if (status && status !== "ACTIVE" && status !== "ARCHIVED") {
    throw new AppError("VALIDATION_ERROR", "Status must be ACTIVE or ARCHIVED.", {
      status: "Status must be ACTIVE or ARCHIVED.",
    });
  }
  const filtered = ctx.store.candidates
    .filter((candidate) => (status ? candidate.status === status : true))
    .filter((candidate) =>
      query
        ? candidate.fullName.toLowerCase().includes(query) ||
          candidate.id.toLowerCase().includes(query) ||
          (candidate.email ?? "").toLowerCase().includes(query) ||
          (candidate.phone ?? "").includes(query)
        : true,
    )
    .sort((a, b) => a.fullName.localeCompare(b.fullName) || a.id.localeCompare(b.id));
  const start = (page - 1) * pageSize;
  return {
    items: filtered.slice(start, start + pageSize),
    total: filtered.length,
    page,
    pageSize,
  };
}

export function getCandidate(ctx: AppContext, actor: User, id: string): Candidate {
  assertRole(actor, HR_ROLES);
  const candidate = findCandidate(ctx.store, id);
  if (!candidate) throw new AppError("NOT_FOUND", `Candidate ${id} was not found.`);
  return candidate;
}

export function createCandidate(ctx: AppContext, actor: User, input: unknown): Candidate {
  assertRole(actor, HR_ROLES);
  const fields: CandidateFields = validateCandidateCreate(input);
  assertUniqueValues(ctx, fields);
  const now = ctx.clock();
  const candidate: Candidate = {
    id: nextCandidateId(ctx.store),
    fullName: fields.fullName,
    phone: fields.phone,
    email: fields.email,
    roleAppliedFor: fields.roleAppliedFor,
    notes: fields.notes,
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  };
  ctx.store.candidates.push(candidate);
  writeAudit(ctx.store, {
    actorUserId: actor.id,
    actorRole: actor.role,
    action: "CANDIDATE_CREATED",
    entityType: "Candidate",
    entityId: candidate.id,
    newState: candidate,
    occurredAt: now,
  });
  return candidate;
}

export function updateCandidate(
  ctx: AppContext,
  actor: User,
  id: string,
  input: unknown,
): Candidate {
  assertRole(actor, HR_ROLES);
  const candidate = findCandidate(ctx.store, id);
  if (!candidate) throw new AppError("NOT_FOUND", `Candidate ${id} was not found.`);
  const patch = validateCandidatePatch(input);
  assertUniqueValues(ctx, patch, id);
  const previous = { ...candidate };
  Object.assign(candidate, patch, { updatedAt: ctx.clock() });
  writeAudit(ctx.store, {
    actorUserId: actor.id,
    actorRole: actor.role,
    action: "CANDIDATE_UPDATED",
    entityType: "Candidate",
    entityId: candidate.id,
    previousState: previous,
    newState: candidate,
    occurredAt: ctx.clock(),
  });
  return candidate;
}

export function archiveCandidate(ctx: AppContext, actor: User, id: string): Candidate {
  assertRole(actor, HR_ROLES);
  const candidate = findCandidate(ctx.store, id);
  if (!candidate) throw new AppError("NOT_FOUND", `Candidate ${id} was not found.`);
  if (candidate.status === "ARCHIVED") {
    throw new AppError("ALREADY_ARCHIVED", `Candidate ${id} is already archived.`);
  }
  const now = ctx.clock();
  const future = ctx.store.interviews.filter(
    (interview) =>
      interview.candidateId === id &&
      interview.status === "SCHEDULED" &&
      interviewStartInstant(interview.scheduledDate, interview.startTime, ctx.timezone).getTime() >
        now.getTime(),
  );
  if (future.length > 0) {
    throw new AppError(
      "CANDIDATE_HAS_FUTURE_INTERVIEWS",
      `Candidate ${id} has ${future.length} future interview(s). Cancel them before archiving.`,
      { interviews: future.map((interview) => interview.id).join(", ") },
    );
  }
  const previous = { ...candidate };
  candidate.status = "ARCHIVED";
  candidate.updatedAt = now;
  writeAudit(ctx.store, {
    actorUserId: actor.id,
    actorRole: actor.role,
    action: "CANDIDATE_ARCHIVED",
    entityType: "Candidate",
    entityId: candidate.id,
    previousState: previous,
    newState: candidate,
    occurredAt: now,
  });
  return candidate;
}
