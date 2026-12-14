import { randomUUID } from "node:crypto";
import { formatSequence } from "../lib/ids.ts";
import { hashPassword } from "../lib/password.ts";
import type {
  Alert,
  AuditLog,
  Candidate,
  Interview,
  Photo,
  Role,
  Session,
  User,
  Visit,
  VisitEvent,
} from "../domain/types.ts";

export interface Store {
  users: User[];
  candidates: Candidate[];
  interviews: Interview[];
  visits: Visit[];
  visitEvents: VisitEvent[];
  photos: Photo[];
  auditLogs: AuditLog[];
  alerts: Alert[];
  sessions: Session[];
}

export interface SeedUser {
  username: string;
  password: string;
  displayName: string;
  role: Role;
}

function envValue(env: NodeJS.ProcessEnv, names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = env[name];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
}

/**
 * Development seeding is opt-in. The flag is ignored in production so a
 * deployment cannot accidentally create known accounts from `.env` leftovers.
 */
export function isDevSeedingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV === "production") return false;
  return env.IMS_SEED_DEV_USERS === "1" || env.SEED_DEV_USERS === "1";
}

/**
 * Read the development accounts from the environment. There are deliberately no
 * fallback credentials: enabling seeding without supplying every value fails
 * loudly instead of shipping a default password.
 */
export function seedUsersFromEnv(env: NodeJS.ProcessEnv = process.env): SeedUser[] {
  const hrUsername = envValue(env, ["IMS_HR_USERNAME", "HR_USERNAME"]);
  const hrPassword = envValue(env, ["IMS_HR_PASSWORD", "HR_PASSWORD"]);
  const securityUsername = envValue(env, ["IMS_SECURITY_USERNAME", "SECURITY_USERNAME"]);
  const securityPassword = envValue(env, ["IMS_SECURITY_PASSWORD", "SECURITY_PASSWORD"]);
  if (!hrUsername || !hrPassword || !securityUsername || !securityPassword) {
    throw new Error(
      "Development user seeding is enabled but credentials are missing. Set IMS_HR_USERNAME, IMS_HR_PASSWORD, IMS_SECURITY_USERNAME and IMS_SECURITY_PASSWORD.",
    );
  }
  return [
    {
      username: hrUsername,
      password: hrPassword,
      displayName: envValue(env, ["IMS_HR_DISPLAY_NAME", "HR_DISPLAY_NAME"]) ?? "HR Admin",
      role: "HR_ADMIN",
    },
    {
      username: securityUsername,
      password: securityPassword,
      displayName:
        envValue(env, ["IMS_SECURITY_DISPLAY_NAME", "SECURITY_DISPLAY_NAME"]) ?? "Front Desk Security",
      role: "SECURITY",
    },
  ];
}

export const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

export function createMemoryStore(options: { seedUsers?: boolean; users?: SeedUser[] } = {}): Store {
  const store: Store = {
    users: [],
    candidates: [],
    interviews: [],
    visits: [],
    visitEvents: [],
    photos: [],
    auditLogs: [],
    alerts: [],
    sessions: [],
  };
  if (options.seedUsers !== false) {
    const seeds =
      options.users ??
      (options.seedUsers === true || isDevSeedingEnabled() ? seedUsersFromEnv() : []);
    for (const seed of seeds) {
      const { hash, salt } = hashPassword(seed.password);
      store.users.push({
        id: randomUUID(),
        username: seed.username,
        passwordHash: hash,
        passwordSalt: salt,
        displayName: seed.displayName,
        role: seed.role,
        active: true,
        createdAt: new Date(0),
      });
    }
  }
  return store;
}

export interface IdSequences {
  candidate: number;
  interview: number;
  visit: number;
  event: number;
  photo: number;
  audit: number;
  alert: number;
}

const sequences = new WeakMap<Store, IdSequences>();

function sequencesFor(store: Store): IdSequences {
  let seq = sequences.get(store);
  if (!seq) {
    seq = { candidate: 0, interview: 0, visit: 0, event: 0, photo: 0, audit: 0, alert: 0 };
    sequences.set(store, seq);
  }
  return seq;
}

export function nextCandidateId(store: Store): string {
  const seq = sequencesFor(store);
  seq.candidate += 1;
  return formatSequence("C", seq.candidate);
}

export function nextInterviewId(store: Store): string {
  const seq = sequencesFor(store);
  seq.interview += 1;
  return formatSequence("I", seq.interview);
}

export function nextVisitId(store: Store): string {
  const seq = sequencesFor(store);
  seq.visit += 1;
  return formatSequence("V", seq.visit);
}

export function nextEventId(store: Store): string {
  const seq = sequencesFor(store);
  seq.event += 1;
  return formatSequence("E", seq.event);
}

export function nextPhotoId(store: Store): string {
  const seq = sequencesFor(store);
  seq.photo += 1;
  return formatSequence("P", seq.photo);
}

export function nextAuditId(store: Store): string {
  const seq = sequencesFor(store);
  seq.audit += 1;
  return formatSequence("AUD", seq.audit);
}

export function nextAlertId(store: Store): string {
  const seq = sequencesFor(store);
  seq.alert += 1;
  return formatSequence("AL", seq.alert);
}

export function findUserByUsername(store: Store, username: string): User | undefined {
  return store.users.find((user) => user.username.toLowerCase() === username.toLowerCase());
}

export function findUserById(store: Store, id: string): User | undefined {
  return store.users.find((user) => user.id === id);
}

export function findCandidate(store: Store, id: string): Candidate | undefined {
  return store.candidates.find((candidate) => candidate.id === id);
}

export function findInterview(store: Store, id: string): Interview | undefined {
  return store.interviews.find((interview) => interview.id === id);
}

export function findVisit(store: Store, id: string): Visit | undefined {
  return store.visits.find((visit) => visit.id === id);
}

export function findVisitByInterview(store: Store, interviewId: string): Visit | undefined {
  return store.visits.find((visit) => visit.interviewId === interviewId);
}

export function findOpenAlertForVisit(store: Store, visitId: string): Alert | undefined {
  return store.alerts.find(
    (alert) => alert.visitId === visitId && alert.type === "SLOT_OVERDUE" && alert.status !== "RESOLVED",
  );
}

export function findPhoto(store: Store, id: string): Photo | undefined {
  return store.photos.find((photo) => photo.id === id);
}

export interface AuditEntry {
  actorUserId: string | null;
  actorRole: Role | "SYSTEM";
  action: string;
  entityType: string;
  entityId: string;
  previousState?: unknown;
  newState?: unknown;
  occurredAt: Date;
}

export function writeAudit(store: Store, entry: AuditEntry): AuditLog {
  const row: AuditLog = {
    id: nextAuditId(store),
    actorUserId: entry.actorUserId,
    actorRole: entry.actorRole,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    previousState: entry.previousState ?? null,
    newState: entry.newState ?? null,
    occurredAt: entry.occurredAt,
  };
  store.auditLogs.push(row);
  return row;
}
