export type Role = "HR_ADMIN" | "SECURITY";

export type CandidateStatus = "ACTIVE" | "ARCHIVED";

export interface User {
  id: string;
  username: string;
  passwordHash: string;
  passwordSalt: string;
  displayName: string;
  role: Role;
  active: boolean;
  createdAt: Date;
}

export interface Candidate {
  id: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  roleAppliedFor: string | null;
  notes: string | null;
  status: CandidateStatus;
  createdAt: Date;
  updatedAt: Date;
}

export type InterviewStatus = "SCHEDULED" | "CANCELLED" | "COMPLETED" | "NO_SHOW";

export interface Interview {
  id: string;
  candidateId: string;
  /** Calendar date in the office timezone, `YYYY-MM-DD`. */
  scheduledDate: string;
  /** Wall-clock start time in the office timezone, `HH:mm`. */
  startTime: string;
  durationMinutes: number;
  status: InterviewStatus;
  notes: string | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export type VisitStatus = "EXPECTED" | "INSIDE" | "IN_INTERVIEW" | "RETURNED" | "EXITED";

export interface Visit {
  id: string;
  interviewId: string;
  candidateId: string;
  status: VisitStatus;
  /** Frozen at INTERVIEW_START so later booking edits cannot move the deadline. */
  durationSnapshotMinutes: number | null;
  checkInAt: Date | null;
  interviewStartAt: Date | null;
  returnAt: Date | null;
  exitAt: Date | null;
  checkInPhotoId: string | null;
  /** Optimistic-concurrency token; incremented on every accepted transition. */
  rowVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

export type VisitEventType = "ENTRY" | "INTERVIEW_START" | "RETURN" | "EXIT";

export interface VisitEvent {
  id: string;
  visitId: string;
  type: VisitEventType;
  occurredAt: Date;
  actorUserId: string;
  photoId: string | null;
  note: string | null;
}

export interface Photo {
  id: string;
  visitId: string;
  storageKey: string;
  mimeType: string;
  bytes: number;
  sha256: string;
  capturedBy: string;
  createdAt: Date;
  /** In-memory adapter keeps the bytes; a disk/S3 adapter would put them in `storageKey`. */
  data: Buffer;
}

export interface AuditLog {
  id: string;
  actorUserId: string | null;
  actorRole: Role | "SYSTEM";
  action: string;
  entityType: string;
  entityId: string;
  previousState: unknown;
  newState: unknown;
  occurredAt: Date;
}

export type AlertStatus = "OPEN" | "ACKNOWLEDGED" | "RESOLVED";

export interface Alert {
  id: string;
  visitId: string;
  interviewId: string;
  type: "SLOT_OVERDUE";
  triggeredAt: Date;
  status: AlertStatus;
  acknowledgedBy: string | null;
  acknowledgedAt: Date | null;
  resolvedAt: Date | null;
  resolvedBy: string | null;
}

export interface Session {
  token: string;
  userId: string;
  createdAt: Date;
  expiresAt: Date;
}
