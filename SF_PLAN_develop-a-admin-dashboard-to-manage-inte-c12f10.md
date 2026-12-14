# Technical Design — Interview Candidate & Visitor Management Dashboard

Status: Proposed (no implementation code written)
Owner: Architect
Scope: Single-office internal web application for `HR_ADMIN` and `SECURITY`.

> Requirements source note: the brief supplied to the Architect truncates the Business Analyst document at FR-4. This design is reconstructed from the full "Restated problem", the supplied FR-1…FR-4, and the original problem statement. Each reconstructed requirement is flagged as an assumption in §9 so the BA/PO can confirm before build.

---

## 1. Goals and non-goals

**Goal.** One internal web app that answers, for today: *which interview slots exist, who actually arrived, who is currently inside for an interview, which interviews are complete, and which are running past their slot.*

**In scope (v1).**
- HR candidate roster and interview slot CRUD.
- Security front-door flow: expected list, photo capture, entry, interview-start, return, exit.
- Server-timestamped visitor log with actor attribution and append-only audit.
- Automatic overdue detection (default 15-minute slot, per-slot override) with alerts.
- HR dashboard aggregations.
- Role-based access (`HR_ADMIN`, `SECURITY`).

**Non-goals (v1).** Candidate self-service, interviewer/panel calendars, room allocation, multi-building/multi-tenant, biometrics/facial recognition, native mobile, payroll/access-control integration. (Except where an assumption explicitly contradicts — see §9.)

---

## 2. Architecture and technology choices

### 2.1 Shape

A **modular monolith**: one TypeScript codebase serving both the React UI and the HTTP API, plus **one small background worker process** for overdue scanning. A monolith is correct here — single office, small user count, one deployable, and the domain is tightly coupled. Splitting services would add operational cost with no benefit.

```
Browser (React, responsive)
        │  HTTPS, session cookie
        ▼
Next.js App Router  ── route handlers = API, server components = reads
        │
        ├── Prisma ORM ──► PostgreSQL
        ├── Photo storage abstraction ──► local volume (v1) / S3-compatible
        └── (shared) domain services ◄── overdue worker (separate process)
```

### 2.2 Technology decisions

| Concern | Choice | Rationale |
|---|---|---|
| Language | TypeScript (strict) | One language across UI, API, worker, tests. |
| Framework | Next.js (App Router) monolith | SSR + API route handlers in one deployable; server components keep dashboard reads server-side. |
| DB | PostgreSQL via Prisma | Real row locking, transactions, `timestamptz`, partial/unique indexes for idempotent alerts. SQLite is acceptable for local dev only. |
| Validation | Zod schemas shared client/server | Single source of truth for FR field rules; trim-before-validate. |
| Auth | Server-side sessions, HTTP-only `Secure` `SameSite=Lax` cookie; Argon2id password hash | Internal app, no external IdP in v1. |
| RBAC | Central guard in middleware + per-service authorization | Defense in depth: middleware blocks pages, service layer re-checks before mutation. |
| Photo storage | `StorageAdapter` interface; local disk volume in v1, S3-compatible later | Photos are PII; never stored as DB blobs, never public URLs. |
| Background work | Dedicated `worker` process polling every 30s + on-read fallback in dashboard | Simple, no external queue; on-read computation keeps UX correct if worker lags. |
| UI | React + Tailwind + shadcn/ui | Fast internal tooling, responsive web only. |
| Testing | Vitest (unit/service), Playwright (e2e), fake timers for time logic | Time logic is the core risk; must be testable deterministically. |
| Time | Store UTC (`timestamptz`); one configured office timezone for "today" and slot interpretation | Avoids DST/midnight bugs. |

### 2.3 Cross-cutting conventions

- **Server time is the only clock.** The client never supplies event timestamps; the server stamps every event/audit row.
- **State is derived, not trusted.** The visit lifecycle is an append-only event stream; current status is computed from events + now. A materialized status column is allowed for query speed but must be written inside the same transaction as the event.
- **Every mutation is one transaction** that writes the domain change, the materialized status, and the audit row together.
- **Idempotency** via unique constraints (see alerts and entry).

---

## 3. Domain model

```
User          (id, username, passwordHash, displayName, role, active, createdAt)
Candidate     (id: "C-0001", fullName, phone, email, roleAppliedFor, notes,
               status: ACTIVE|ARCHIVED, createdAt, updatedAt)
Interview     (id, candidateId, scheduledDate: DATE, startTime: TIME,
               durationMinutes default 15, status: SCHEDULED|CANCELLED|COMPLETED|NO_SHOW,
               notes, createdBy, createdAt, updatedAt)
Visit         (id, interviewId FK, candidateId, status: EXPECTED|INSIDE|IN_INTERVIEW|RETURNED|EXITED,
               durationSnapshotMinutes, checkInAt, interviewStartAt, returnAt, exitAt,
               checkInPhotoId, rowVersion, createdAt, updatedAt)
VisitEvent    (id, visitId, type: ENTRY|INTERVIEW_START|RETURN|EXIT, occurredAt, actorUserId,
               photoId?, note)          -- append-only
Photo         (id, visitId, storageKey, mimeType, bytes, sha256, capturedBy, createdAt)
AuditLog      (id, actorUserId, actorRole, action, entityType, entityId,
               previousState JSONB, newState JSONB, occurredAt)  -- append-only
Alert         (id, visitId, interviewId, type: SLOT_OVERDUE, triggeredAt,
               status: OPEN|ACKNOWLEDGED|RESOLVED, acknowledgedBy, resolvedAt,
               UNIQUE (visitId, type) WHERE status <> 'RESOLVED')
```

**Key modeling decisions**

- **Interview ≠ Visit.** `Interview` is the HR booking; `Visit` is the physical presence linked 1:1 to an interview. This keeps booking changes from corrupting the physical log.
- **`durationSnapshotMinutes`** is frozen at `INTERVIEW_START` so later slot edits cannot move the overdue deadline retroactively.
- **Events are append-only** and are the audit-grade source of truth; `Visit` timestamps are a denormalized projection for fast queries and are always derived from events.
- **Soft delete only** for candidates/interviews (archive/cancel); FK `RESTRICT` prevents deleting history.

---

## 4. Component and file-level layout

```
prisma/
  schema.prisma                 # models above; unique/index definitions
  migrations/
  seed.ts                       # 1 HR_ADMIN + 1 SECURITY demo users
src/
  lib/
    db.ts                       # Prisma client singleton
    auth.ts                     # login, session load, Argon2 verify
    rbac.ts                     # requireRole(), assertRole() helpers
    audit.ts                    # writeAudit(tx, ...) — always called in mutation tx
    ids.ts                      # candidate sequence ("C-0001"), interview ids
    time.ts                     # officeTz, startOfDay/endOfDay, deadline math
    validation/
      common.ts                 # trimString, phone, email, pagination
      candidate.ts              # FR-4 field rules
      interview.ts              # date, HH:mm, duration 5–480
      visit.ts                  # event transition preconditions
    storage.ts                  # StorageAdapter (local/S3); signed access route
    errors.ts                   # AppError -> HTTP status mapping (401/403/409/422)
  server/
    services/
      candidates.ts             # CRUD + archive; audit
      interviews.ts             # CRUD, conflict checks, cancel rules; audit
      visits.ts                 # state machine: ENTRY/START/RETURN/EXIT; audit
      alerts.ts                 # scanOverdue(), idempotent create, resolve
      dashboard.ts              # today aggregations (single SQL/Prisma queries)
      reports.ts                # daily visitor log
  app/
    (auth)/login/page.tsx
    middleware.ts               # 401 unauthenticated, 403 wrong role, route map
    api/
      auth/login/route.ts  auth/logout/route.ts
      candidates/route.ts  candidates/[id]/route.ts
      interviews/route.ts  interviews/[id]/route.ts  interviews/[id]/cancel/route.ts
      visits/expected/route.ts          # security expected list (today)
      visits/route.ts                   # visitor log
      visits/[id]/entry/route.ts        # photo + ENTRY
      visits/[id]/interview-start/route.ts
      visits/[id]/return/route.ts
      visits/[id]/exit/route.ts
      visits/[id]/photo/route.ts        # authenticated photo stream
      alerts/route.ts  alerts/[id]/acknowledge/route.ts
      dashboard/route.ts
      health/route.ts
    hr/                          # dashboard, candidates, interviews pages
      dashboard/page.tsx
      candidates/page.tsx  candidates/[id]/page.tsx
      interviews/page.tsx  interviews/[id]/page.tsx
    security/                    # expected list, arrival/capture, visitor log pages
      expected/page.tsx
      capture/[visitId]/page.tsx
      visitors/page.tsx
    components/                  # shared UI: tables, status badges, alert banner, photo capture
worker/
  overdue-worker.ts             # poll -> alerts.scanOverdue(); advisory lock
tests/
  unit/                          # time math, state machine, validation
  integration/                   # services against test DB
  e2e/                           # Playwright role journeys
```

### 4.1 Visit state machine (core component)

```
EXPECTED ──ENTRY(photo)──► INSIDE ──INTERVIEW_START──► IN_INTERVIEW ──RETURN──► RETURNED ──EXIT──► EXITED
                                                          │
                                                          └──EXIT (early departure)──► EXITED (no return; marked incomplete)
```

Transitions are enforced in `services/visits.ts` inside a transaction with `SELECT … FOR UPDATE` (or `rowVersion` optimistic check). Invalid transitions return **409 Conflict**, never silently mutate.

### 4.2 Overdue detection

- `INTERVIEW_START` sets `interviewStartAt` and `durationSnapshotMinutes`.
- Deadline = `interviewStartAt + durationSnapshotMinutes`.
- **Rule:** overdue when `now > deadline` (strictly greater) *and* no `RETURN`/`EXIT` event.
- **Worker** (`worker/overdue-worker.ts`) every 30s: SELECT open visits past deadline without an open alert, insert alerts. A PostgreSQL **partial unique index** on `(visitId, type) WHERE status <> 'RESOLVED'` plus `pg_try_advisory_lock` makes duplicate alerts impossible even with overlapping workers.
- **On-read fallback:** `dashboard.ts` computes overdue live, so a lagging/down worker degrades alert *latency*, not dashboard *correctness*.
- `RETURN`/`EXIT` auto-resolves an open alert inside the same transaction.

---

## 5. API surface (representative)

| Method | Path | Role | Notes |
|---|---|---|---|
| POST | `/api/auth/login` | public | 401 on bad creds |
| GET/POST | `/api/candidates` | HR | create validates FR-4 |
| PATCH/DELETE | `/api/candidates/[id]` | HR | delete = archive; 409 if future interviews |
| GET/POST | `/api/interviews` | HR | create; 422 past/invalid, 409 conflict |
| PATCH | `/api/interviews/[id]` | HR | blocked after INTERVIEW_START |
| POST | `/api/interviews/[id]/cancel` | HR | blocked if ENTRY exists |
| GET | `/api/visits/expected` | HR, SECURITY | today's expected/arrived list |
| POST | `/api/visits/[id]/entry` | SECURITY | multipart photo; transaction |
| POST | `/api/visits/[id]/interview-start` | SECURITY | sets deadline snapshot |
| POST | `/api/visits/[id]/return` | SECURITY | resolves alert |
| POST | `/api/visits/[id]/exit` | SECURITY | closes visit |
| GET | `/api/visits/[id]/photo` | HR, SECURITY | authenticated stream, no public URL |
| GET | `/api/alerts` | HR, SECURITY | open/acknowledged |
| POST | `/api/alerts/[id]/acknowledge` | HR, SECURITY | audit |
| GET | `/api/dashboard` | HR | today aggregates |

All errors use one envelope: `{ error: { code, message, fields? } }`; `errors.ts` maps validation → 422, auth → 401/403, conflicts → 409.

---

## 6. Implementation plan

**Milestone 0 — Foundation (½ day).** Init Next.js + TS strict + Tailwind; Prisma + Postgres; `schema.prisma` + first migration; `db.ts`, `errors.ts`, `time.ts`; seed users; `/login`; `auth.ts`; `middleware.ts` role routing; `/health`.

**Milestone 1 — HR roster + scheduling (1 day).** Zod rules in `validation/candidate.ts` / `interview.ts`; `services/candidates.ts`, `services/interviews.ts` with audit; API routes; HR pages (list/create/edit); conflict and past-slot checks; archive/cancel rules.

**Milestone 2 — Security visit flow (1 day).** `storage.ts` + authenticated photo route; `services/visits.ts` state machine with row locking; expected list; capture page; entry/interview-start/return/exit routes; visitor log page. Emit audit on every transition.

**Milestone 3 — Overdue alerts (½ day).** `services/alerts.ts` `scanOverdue()`; partial unique index + advisory lock; `worker/overdue-worker.ts` (systemd/pm2/Docker sidecar); auto-resolve on RETURN/EXIT; alert banner + acknowledge UI; on-read fallback.

**Milestone 4 — HR dashboard (½ day).** `services/dashboard.ts` single round of queries for: scheduled today, daily visitor list, currently inside, completed, overdue/over-slot. Status buckets mutually exclusive. Empty states; responsive tables.

**Milestone 5 — Hardening (1 day).** Unit tests for time math, state machine, validation; integration tests for services; Playwright journeys (HR books → security enters → starts → overdue alert → return → dashboard complete); audit integrity tests; accessibility pass; seed/demo script.

**Definition of done:** all FRs traceable to a route + service + test; every edge case in §11 has a test; `npm run lint && npm run typecheck && npm test` green; no public photo URLs; no mutation without an audit row.

---

## 7. Security and privacy

- Session cookie HTTP-only/Secure/SameSite; CSRF protection on state-changing routes (double-submit token or same-site + origin check).
- Argon2id hashing; password never logged; login rate limiting.
- RBAC enforced in middleware **and** service layer (middleware alone is bypassable via direct API calls in some deploys).
- Photos: access only through authenticated route with role check; storage keys unguessable; optional at-rest encryption; retention policy + cleanup job; access logged.
- Audit rows append-only; no update/delete endpoints; DB user for app has no `DELETE` on `audit_log` (or trigger).
- No facial recognition or biometric matching.

---

## 8. Constraints and assumptions

1. **Single office, single configured timezone.** Multi-tenant/multi-building is out of scope; adding it later requires a `siteId` on all entities.
2. **Small concurrency** (one front desk, a handful of HR users) — a monolith + Postgres is sufficient; no queue infrastructure.
3. **Overdue detection is bounded-latency, not real-time-to-the-second.** Worker interval is 30s; on-read computation covers the dashboard.
4. **Photo is mandatory for ENTRY** (per original requirement). If the camera/storage fails, entry is not recorded.
5. **No interviewer/room calendars** — two candidates may be booked in the same slot unless a capacity rule is later added.
6. **15 minutes is the default, not fixed** — per-slot override allowed (5–480 minutes), snapshotted at interview start.
7. **Requirements beyond FR-4 were reconstructed** (see §9) and must be confirmed.
8. **Deployment:** one app container + one worker container + Postgres + a persistent photo volume; HTTPS terminated at the edge.

---

## 9. Reconstructed requirements to confirm with BA/PO

Because the brief truncated at FR-4, confirm the following before build:

- Exact candidate fields and constraints (name 1–120 is given; phone/email/notes/role-applied rules assumed).
- Whether candidate phone/email must be unique.
- Allowed slot duration range and whether conflict detection per candidate is required.
- Whether a walk-in candidate with no booking can be admitted.
- Whether `EXIT` without `RETURN` is allowed (assumed yes, recorded as incomplete).
- Alert channels (in-app only assumed; email/SMS out of scope).
- Photo retention period.
- Whether security may acknowledge alerts or HR only (assumed both).

---

## 10. Riskiest part

**The visit lifecycle state machine combined with overdue alerting.** It is the product's core value and the easiest place to be subtly wrong: out-of-order or duplicate events, concurrent front-desk actions, slot edits after start, timezone/midnight boundaries, and duplicate or missed alerts. Mitigation is deliberate: append-only events, server-only timestamps, transactional state transitions with row locks, a frozen duration snapshot, a partial unique index + advisory lock for alert idempotency, an on-read fallback, and fake-timer tests covering the boundary cases in §11.

---

## 11. Edge cases

Every edge case listed by the BA (as recovered) plus additional ones that matter, mapped to the component that handles it and the behavior on hit.

| # | Edge case / failure mode | Where handled | What the code does |
|---|---|---|---|
| 1 | Unauthenticated access to page or API | `middleware.ts`, `auth.ts` | Page → redirect to `/login`; API → `401` envelope; no data touched. |
| 2 | Correct user, wrong role (e.g. SECURITY edits candidate) | `middleware.ts` + `rbac.ts` in service | `403`; mutation aborted before transaction; no state change. |
| 3 | SECURITY attempts create/edit/cancel/delete candidate/interview/slot | `services/candidates.ts`, `interviews.ts` guard | `403`; no write, no audit mutation (optional denied-action audit). |
| 4 | Session expires mid-form submit | `auth.ts`, `errors.ts` | `401`; client re-authenticates; because mutations are single transactions, no partial write. |
| 5 | Full name empty/whitespace or >120 chars after trim | `validation/candidate.ts` (Zod trim then length) | `422` with field error; nothing saved. |
| 6 | Invalid phone/email format | `validation/candidate.ts` | `422` field error. |
| 7 | Candidate phone/email already exists (if uniqueness required — §9) | `services/candidates.ts` + DB unique index | Catch unique violation → `409` with the conflicting field; no duplicate created. |
| 8 | Archive a candidate who has future interviews | `services/candidates.ts` | Block: `409` listing interviews; requires explicit cancel-then-archive flow. |
| 9 | Edit candidate while a visit is in progress | `services/candidates.ts` | Allow non-identity fields; identity edits audited; no effect on open visit snapshot. |
| 10 | Slot scheduled in the past | `validation/interview.ts` + service | `422`; rejected at create/update. |
| 11 | Duplicate/overlapping slot for the same candidate | `services/interviews.ts` conflict query | `409` with the clashing slot. |
| 12 | Slot duration ≤ 0, non-numeric, or absurdly large | `validation/interview.ts` (5–480) | `422` field error. |
| 13 | Malformed date or time (`2026-13-40`, `25:99`) | `validation/interview.ts` | `422`; never reaches DB. |
| 14 | Slot crosses midnight in office timezone | `time.ts` + `validation/interview.ts` | Reject or split per confirmed rule; deadline math is absolute-time so it cannot silently wrap. |
| 15 | DST transition on/around interview day | `time.ts` (UTC storage, tz-aware day bounds) | Day bounds computed in office tz; deadline is absolute UTC instant; unit-tested both DST directions. |
| 16 | Cancel an interview the candidate already checked in for | `services/interviews.ts` | Blocked `409` once ENTRY exists; operator must close the visit first. |
| 17 | Change slot time/duration after interview started | `services/interviews.ts` | Blocked; deadline uses `durationSnapshotMinutes` frozen at start, so even a forced edit cannot move the overdue baseline. |
| 18 | Candidate marked ENTRY twice (double-click / refresh) | `services/visits.ts` + unique open-visit constraint | Second call returns existing visit (`200`) or `409`; no duplicate event, no duplicate photo. |
| 19 | ENTRY with no photo / camera denied / storage failure | `api/.../entry` + `storage.ts` transaction | Entry is not recorded; `422`/`5xx` with retry prompt; any partially uploaded file is cleaned up. |
| 20 | Photo wrong MIME type or over size limit | `storage.ts` + validation | `422`; file rejected before persistence. |
| 21 | Walk-in candidate with no booking today | `services/visits.ts` / expected-list query | Per §9: blocked with "no booking today" and HR-create guidance (or admitted into an ad-hoc visit if confirmed). |
| 22 | INTERVIEW_START before ENTRY | `services/visits.ts` state machine | `409` invalid transition; no event written. |
| 23 | RETURN before INTERVIEW_START | `services/visits.ts` | `409`; candidate must be started first (or use EXIT). |
| 24 | EXIT without a preceding RETURN | `services/visits.ts` | Allowed from `INSIDE`/`IN_INTERVIEW`; visit closed as `EXITED` with `returnAt = null`; marked "incomplete" in reports; open alert resolved. |
| 25 | INTERVIEW_START after the slot window already elapsed (late start) | `services/visits.ts` | Accepted with warning; deadline is recomputed from actual start, not booked start. |
| 26 | Candidate returns exactly at the deadline (start + 15:00) | `services/alerts.ts` / `time.ts` | Explicit rule: overdue only when `now > deadline` (strict); return at exactly the boundary is on time; documented and unit-tested. |
| 27 | Return happens after deadline but before the worker scanned | `services/visits.ts` / `alerts.ts` | No alert is created because RETURN resolved the condition inside the same transaction; if a brief on-read overdue display already occurred it is corrected immediately. |
| 28 | Two security officers act on the same visit concurrently | `services/visits.ts` (`FOR UPDATE` / `rowVersion`) | First wins; second gets `409` stale-state; client refreshes; no interleaved events. |
| 29 | Duplicate/overlapping worker runs create duplicate alerts | `alerts.ts` partial unique index + advisory lock | Insert conflicts are ignored; exactly one open alert per visit. |
| 30 | Worker process is down or lagging | `dashboard.ts` on-read computation | Dashboard still shows correct overdue set; alerts backfill on worker restart; latency bounded and documented. |
| 31 | Open alert exists when candidate returns/exits | `services/visits.ts` + `alerts.ts` | Alert auto-set to `RESOLVED` in the same transaction; audit records resolution. |
| 32 | Alert acknowledged then candidate returns | `alerts.ts` | Acknowledged alert also resolved on RETURN/EXIT; acknowledgement ≠ resolution. |
| 33 | Candidate never shows up | `interviews.ts` end-of-day (job or on-read) | Slot transitions `SCHEDULED → NO_SHOW` after day close; distinguished from `COMPLETED`. |
| 34 | Visit stays open across midnight | `services/visits.ts`, `dashboard.ts`, `time.ts` | Visit remains open and is reported as "currently inside" regardless of entry date; daily visitor log attributes events to their actual date. |
| 35 | Same candidate has two interviews on one day | Model: 1 visit per interview | Two independent visits; each tracked/alerted separately; candidate counted once as a person, twice as interviews. |
| 36 | Return/exit recorded for the wrong candidate | Capture/confirm UI + `AuditLog` | UI shows candidate identity + confirmation; corrections are a supervisor action that appends a corrective event and is fully audited (no silent edit). |
| 37 | Events arrive out of order / client clock wrong | `services/visits.ts` | Server timestamps only; state machine rejects impossible order; sequence derived from events, not client time. |
| 38 | System clock skew between app and DB | `time.ts` policy | Single authoritative server/DB time (NTP); `now` injected for testability; no client-supplied times. |
| 39 | Dashboard "today" boundary at midnight / timezone | `time.ts`, `dashboard.ts` | `startOfDay`/`endOfDay` in office timezone; tests at 23:59/00:00. |
| 40 | Dashboard status buckets overlap (completed vs inside vs overdue) | `dashboard.ts` | Query defines mutually exclusive buckets; totals reconcile; property-tested. |
| 41 | Empty dashboard / no interviews today | `dashboard.ts` + pages | Empty states, zero counts, no crash. |
| 42 | Large daily volume / slow dashboard | Indexes on `(scheduledDate)`, `(visit.status)`, pagination | Bounded queries; page size caps; no N+1. |
| 43 | Stale dashboard counts from caching | `dashboard.ts` | No long-lived cache; short/no TTL; counts computed live per request. |
| 44 | Audit write fails during a mutation | `audit.ts` inside mutation transaction | Whole transaction rolls back; no state change without its audit row. |
| 45 | Attempt to edit/delete audit history | API surface + DB permissions | No update/delete routes; app DB role denied `DELETE` on `audit_log`. |
| 46 | Delete candidate/interview that has visit history | `services/*` + FK `RESTRICT` | Hard delete refused; archive/cancel only. |
| 47 | Candidate id collision under concurrent creates | `ids.ts` DB sequence | Atomic sequence; retry on conflict; immutable `C-0001` format. |
| 48 | Public/guessed photo URL access | `api/visits/[id]/photo` | Role-authenticated stream; storage key unguessable; no public bucket/URL. |
| 49 | Photo retained longer than policy | Retention job + `storage.ts` | Scheduled cleanup of orphaned/expired photos; deletion audited. |
| 50 | CSRF attempt on a state-changing route | Route handlers | Same-site cookie + origin/double-submit token check; rejected `403`. |

---

## 12. Traceability summary

| Requirement | Primary components |
|---|---|
| FR-1 auth/roles | `middleware.ts`, `auth.ts`, `rbac.ts` |
| FR-2 role permissions | `rbac.ts`, all services |
| FR-3 audit | `audit.ts`, `AuditLog`, every mutation tx |
| FR-4+ candidate/interview fields & CRUD | `validation/*`, `services/candidates.ts`, `services/interviews.ts` |
| Security entry/photo/visitor log | `services/visits.ts`, `storage.ts`, `api/visits/*` |
| Interview tracking + overdue alert | `services/visits.ts`, `services/alerts.ts`, `worker/overdue-worker.ts` |
| HR dashboard | `services/dashboard.ts`, `app/hr/dashboard` |
| Daily visitor list | `services/reports.ts`, `app/security/visitors` |
