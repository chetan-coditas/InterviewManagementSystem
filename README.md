# Interview Management System

An internal web application for HR admins and front-desk security to run the interview visitor lifecycle for a single office: schedule 15-minute interview slots, capture arrivals with a photo, track who is inside, raise an alert when a candidate is past their slot, and see today's operational picture.

## Quick start

```bash
npm install
npm start            # http://localhost:3000 (API + server-rendered dashboard)
npm test             # Vitest suite
npm run typecheck    # strict TypeScript check (same as npm run lint)
```

Environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `OFFICE_TZ` | `Asia/Kolkata` | Timezone used to interpret slot dates/times and "today" |
| `WORKER_INTERVAL_MS` | `30000` | Overdue scan interval (minimum 1000) |
| `DISABLE_WORKER` | unset | Set to `1` to run the web app without its in-process scanner |
| `FIXED_CLOCK` | unset | ISO instant used as a fixed server clock (demo/testing) |
| `IMS_SEED_DEV_USERS` | unset | Set to `1` in development to seed the two accounts below from env (ignored when `NODE_ENV=production`) |
| `IMS_HR_USERNAME` / `IMS_HR_PASSWORD` | unset | HR admin credentials used only when development seeding is enabled |
| `IMS_SECURITY_USERNAME` / `IMS_SECURITY_PASSWORD` | unset | Security credentials used only when development seeding is enabled |

No accounts are created by default, no passwords are embedded in source or rendered in the UI, and no credentials are printed at startup. For local development, provide your own values explicitly:

```bash
IMS_SEED_DEV_USERS=1 \
IMS_HR_USERNAME=hr IMS_HR_PASSWORD='<choose-a-password>' \
IMS_SECURITY_USERNAME=security IMS_SECURITY_PASSWORD='<choose-a-password>' \
npm run dev
```

Data is held in an in-memory store so the application and its tests run with no database or external services. The store is behind the `Store` interface in `src/server/store.ts`; a PostgreSQL/Prisma adapter can replace it without changing domain services or HTTP handlers. Restarting the process resets the data. Because the store is per-process in-memory, there is no standalone worker: the overdue/no-show scanner runs in-process with the web server (disable it with `DISABLE_WORKER=1`).

## What it does

- **Interview scheduling (HR).** Candidate roster CRUD with validation, duplicate phone/email prevention, and archive rules. Booking validates real dates/times, future slots, 5–480 minute durations (default **15**), midnight boundaries and per-candidate overlaps. Every booking creates the linked physical visit.
- **Security front door.** Today's expected-visitor list, mandatory photo capture on entry, start-interview, return and exit actions. Photos are stored out of the database and served only through an authenticated route.
- **Interview tracking.** The visit is an append-only event stream (`ENTRY`, `INTERVIEW_START`, `RETURN`, `EXIT`). The interview duration is snapshotted at start so later booking edits cannot move the overdue deadline.
- **Overdue alerting.** An interview in progress is overdue only when `now > interviewStartAt + durationSnapshotMinutes` (strictly after). The 30-second worker and an on-read fallback in the dashboard/alert list create exactly one open `SLOT_OVERDUE` alert per visit. Returning or exiting resolves it in the same transaction.
- **HR dashboard.** Scheduled interviews, daily visitor list, candidates currently inside, in-interview, completed interviews, overdue candidates, no-shows, cancellations and open alerts — with mutually exclusive visit buckets.
- **Access control.** Server-side sessions (HTTP-only `SameSite=Lax` cookie or `Authorization: Bearer`), role checks in middleware-equivalent HTTP guards **and** in every service method, same-origin checks on state-changing requests.

## Programmatic use

```ts
import { createApp } from "./src/server/app.ts";

let now = new Date("2026-06-15T04:00:00.000Z"); // 09:30 IST
const app = createApp({ clock: () => now, timezone: "Asia/Kolkata" });

const hr = app.ctx.store.users.find((u) => u.role === "HR_ADMIN")!;
const security = app.ctx.store.users.find((u) => u.role === "SECURITY")!;

const candidate = app.candidates.create(hr, { fullName: "Asha Rao" });
const interview = app.interviews.create(hr, {
  candidateId: candidate.id,
  scheduledDate: "2026-06-15",
  startTime: "10:00", // duration defaults to 15 minutes
});
const visit = app.ctx.store.visits.find((v) => v.interviewId === interview.id)!;

app.visits.entry(security, visit.id, { data: Buffer.from("..."), mimeType: "image/jpeg" });
app.visits.start(security, visit.id);
now = new Date(now.getTime() + 16 * 60_000);
const dashboard = app.dashboard(hr); // dashboard.counts.overdueCandidates === 1
```

## Visit lifecycle

```
EXPECTED ──ENTRY(photo)──► INSIDE ──INTERVIEW_START──► IN_INTERVIEW ──RETURN──► RETURNED ──EXIT──► EXITED
                                      └──────────────EXIT (early)──────────────► EXITED (incomplete)
```

- Invalid transitions return `409 INVALID_TRANSITION`; no event is written.
- A repeated `ENTRY` is idempotent (returns the existing visit; no second event/photo).
- `EXIT` without `RETURN` is allowed and reported as incomplete.
- Optimistic concurrency via `rowVersion`; pass `expectedVersion` to receive `409 STALE_STATE` if another officer changed the visit first.

## API

All errors use `{ "error": { "code", "message", "fields?" } }` with 401/403/404/409/422 status mapping.

| Method | Path | Role | Notes |
|---|---|---|---|
| POST | `/api/auth/login` | public | Returns `{ user, token }` and sets a session cookie |
| POST | `/api/auth/logout` | any | Invalidates session |
| GET | `/api/auth/me` | any | Current user |
| GET/POST | `/api/candidates` | HR | List (query/status/page/pageSize) / create |
| GET/PATCH/DELETE | `/api/candidates/:id` | HR | Read, update, archive (soft delete) |
| GET/POST | `/api/interviews` | HR | List by date/candidate/status / book |
| GET/PATCH | `/api/interviews/:id` | HR | Read / update (frozen after entry) |
| POST | `/api/interviews/:id/cancel` | HR | Blocked after entry |
| GET | `/api/visits/expected` | HR, Security | Daily expected list; `?pending=true`, `?date=YYYY-MM-DD` |
| GET | `/api/visits` | HR, Security | Daily visitor log (actual arrivals) |
| GET | `/api/visits/:id` | HR, Security | Visit detail with deadline/overdue |
| POST | `/api/visits/:id/entry` | Security | multipart `photo` file or JSON `{ data\|photoBase64, mimeType }` |
| POST | `/api/visits/:id/interview-start` | Security | Freezes duration snapshot |
| POST | `/api/visits/:id/return` | Security | Resolves any alert |
| POST | `/api/visits/:id/exit` | Security | Resolves any alert; may be incomplete |
| GET | `/api/visits/:id/photo` | HR, Security | Authenticated image stream |
| GET | `/api/alerts` | HR, Security | `?status=OPEN\|ACKNOWLEDGED\|RESOLVED` |
| POST | `/api/alerts/:id/acknowledge` | HR, Security | Acknowledgement is not resolution |
| GET | `/api/dashboard` | HR | Today's aggregates; `?date=YYYY-MM-DD` |
| GET | `/api/health` | public | Liveness |

Server-rendered pages: `/login`, `/hr/dashboard`, `/hr/candidates`, `/hr/interviews`, `/security/expected`, `/security/visitors`.

### Entry photo formats

Cookie-authenticated writes must include a same-origin `Origin` header. Bearer-token clients are exempt.

```bash
# multipart (browser form / curl -F)
curl -b cookies -H 'origin: http://localhost:3000' -F photo=@capture.jpg \
  http://localhost:3000/api/visits/V-0001/entry

# JSON base64
curl -b cookies -H 'origin: http://localhost:3000' -H 'content-type: application/json' \
  -d '{"data":"<base64>","mimeType":"image/jpeg"}' \
  http://localhost:3000/api/visits/V-0001/entry
```

JPEG, PNG and WebP up to 5 MB are accepted. A missing/invalid photo records no entry.

## Correctness rules worth knowing

- **Server time only.** Clients never supply event timestamps; the clock is injectable for deterministic tests.
- **"Today" and slot wall-times use `OFFICE_TZ`.** Deadlines are absolute UTC instants, so DST and midnight do not wrap silently. Slots that would run past midnight are rejected; a slot ending exactly at `00:00` is allowed.
- **Overdue is strict.** Returning at exactly `start + duration` is on time.
- **Never-started visits still count.** If security checks a candidate in but never starts the interview, the deadline runs from check-in.
- **Late starts use the actual start**, not the booked start, for the deadline.
- **Duration snapshot.** Changing a booking after entry is blocked; even a forced change cannot move an existing deadline.
- **Interview status advances.** RETURN or any EXIT closes the booking as `COMPLETED`; the dashboard's completed panel is driven by that status (early exits are marked incomplete).
- **Uploads are sniffed.** JPEG/PNG/WebP magic bytes must match the declared type; malformed base64/multipart bodies are rejected and photos are served with `X-Content-Type-Options: nosniff`.
- **Cookie writes require Origin.** Cookie-authenticated mutations are rejected without a same-origin `Origin`; logout is a POST.
- **Visit attribution.** A visit open across midnight stays "inside" and its daily log entry stays on the day it actually entered.
- **Audit trail.** Every mutation appends an `AuditLog` row; there are no update/delete endpoints for audit history.

## Project layout

```
src/
  domain/            types + pure visit state machine
  lib/               time/timezone math, validation, errors, ids, password hashing
  server/
    store.ts         Store interface + in-memory adapter + audit writer
    context.ts       clock/timezone/store wiring
    app.ts           service container used by HTTP and tests
    views.ts         visit read model (deadline, overdue, minutes, joins)
    services/        auth, candidates, interviews, visits, alerts, dashboard
    http/            zero-dependency router, multipart parser, HTML pages
    worker.ts        overdue + no-show scanner
    index.ts         web entrypoint
tests/               time, validation, state machine, services, HTTP journeys
```

## Testing

`npm test` runs Vitest. Coverage includes timezone/DST and midnight boundaries, the strict overdue boundary, every state transition, validation boundaries, duplicate/overlap prevention, archive/cancel rules, idempotent entry and alerts, alert resolution/acknowledgement, midnight-spanning visits, no-shows, dashboard bucket reconciliation, and full HTTP journeys (auth, RBAC, multipart upload, photo auth, overdue alert, CSRF).
