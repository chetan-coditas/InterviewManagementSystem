import type { Candidate, Interview, User } from "../../domain/types.ts";
import { formatTimeInTz } from "../../lib/time.ts";
import type { Dashboard, DashboardVisit } from "../services/dashboard.ts";
import type { CandidateList } from "../services/candidates.ts";
import type { ExpectedVisit, VisitorLog } from "../services/visits.ts";
import type { AlertView } from "../services/alerts.ts";

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtTime(date: Date | null, tz: string): string {
  if (!date) return "—";
  return formatTimeInTz(date, tz);
}

function badge(status: string): string {
  const cls = status.toLowerCase().replace(/_/g, "-");
  return `<span class="badge badge-${escapeHtml(cls)}">${escapeHtml(status.replace(/_/g, " "))}</span>`;
}

const STYLES = `
:root{--ink:#111827;--muted:#6b7280;--line:#e5e7eb;--bg:#f6f7fb;--card:#fff;--violet:#7c3aed;--red:#dc2626;--amber:#b45309;--green:#047857;--blue:#1d4ed8}
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--ink);background:var(--bg)}
a{color:var(--violet);text-decoration:none}a:hover{text-decoration:underline}
header.top{background:#171525;color:#fff;padding:14px 24px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
header.top .brand{font-weight:700;letter-spacing:.02em}header.top .brand small{color:#a5a1c2;font-weight:500;margin-left:8px}
nav.main{display:flex;gap:16px;flex-wrap:wrap;align-items:center}
nav.main a{color:#d9d5f2;font-weight:600;font-size:14px}nav.main a.active{color:#fff;border-bottom:2px solid #a78bfa;padding-bottom:2px}
.userbox{font-size:13px;color:#cfcbe8;display:flex;gap:12px;align-items:center}
main{max-width:1180px;margin:0 auto;padding:24px}
h1{font-size:22px;margin:0 0 6px}h2{font-size:16px;margin:0 0 12px}.sub{color:var(--muted);font-size:14px;margin:0 0 20px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:22px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
.card .label{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:700}
.card .value{font-size:28px;font-weight:750;margin-top:6px}.card.alert .value{color:var(--red)}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:18px}@media(max-width:860px){.grid{grid-template-columns:1fr}}
section.panel{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px;margin-bottom:20px;overflow:auto}
table{width:100%;border-collapse:collapse;font-size:14px}th{text-align:left;color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.05em;border-bottom:1px solid var(--line);padding:8px 10px}
td{border-bottom:1px solid #f0f1f5;padding:10px;vertical-align:middle}tr:last-child td{border-bottom:0}
.badge{display:inline-block;border-radius:999px;padding:2px 9px;font-size:12px;font-weight:700;background:#eef2ff;color:var(--blue)}
.badge-expected{background:#f3f4f6;color:#374151}.badge-inside{background:#ecfdf5;color:var(--green)}.badge-in-interview{background:#eff6ff;color:var(--blue)}
.badge-in-interview-overdue{background:#fef2f2;color:var(--red)}.badge-returned{background:#f5f3ff;color:var(--violet)}.badge-exited{background:#f3f4f6;color:#4b5563}
.badge-open{background:#fef2f2;color:var(--red)}.badge-acknowledged{background:#fffbeb;color:var(--amber)}.badge-resolved{background:#ecfdf5;color:var(--green)}
.banner{border:1px solid #fecaca;background:#fef2f2;color:#991b1b;border-radius:10px;padding:12px 16px;margin-bottom:18px;display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.banner.warn{border-color:#fde68a;background:#fffbeb;color:#92400e}
.form{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;align-items:end}
label{display:block;font-size:12px;font-weight:700;color:var(--muted);margin-bottom:5px;text-transform:uppercase;letter-spacing:.04em}
input,select,textarea{width:100%;padding:9px 11px;border:1px solid #d1d5db;border-radius:8px;font:inherit;background:#fff}
textarea{min-height:64px;resize:vertical}
button,.btn{display:inline-block;border:0;border-radius:8px;background:var(--violet);color:#fff;padding:9px 14px;font:inherit;font-weight:700;cursor:pointer;line-height:1.2}
button.secondary,.btn.secondary{background:#374151}button.danger{background:var(--red)}button.ghost{background:#eef2ff;color:#3730a3}
button.small{padding:6px 10px;font-size:12px}form.inline{display:inline-flex;gap:8px;align-items:center;margin:0}
.errors{border:1px solid #fecaca;background:#fef2f2;color:#991b1b;border-radius:10px;padding:12px 16px;margin-bottom:16px;font-size:14px}
.muted{color:var(--muted)}.nowrap{white-space:nowrap}.right{text-align:right}.empty{color:var(--muted);padding:18px 4px;font-size:14px}
.login-wrap{min-height:100vh;display:grid;place-items:center;background:linear-gradient(135deg,#171525,#312e55)}
.login-card{width:min(420px,92vw);background:#fff;border-radius:16px;padding:28px;box-shadow:0 20px 50px rgba(0,0,0,.35)}
.login-card h1{margin-bottom:4px}.login-card p{color:var(--muted);font-size:14px;margin:0 0 20px}.login-card .field{margin-bottom:14px}.login-card button{width:100%;padding:11px}
small.help{display:block;color:var(--muted);margin-top:6px;font-size:12px}
`;

function layout(options: {
  title: string;
  user: User;
  body: string;
  active?: string;
}): string {
  const { title, user, body, active } = options;
  const link = (href: string, label: string, key: string): string =>
    `<a href="${href}"${active === key ? ' class="active"' : ""}>${label}</a>`;
  const nav =
    user.role === "HR_ADMIN"
      ? [link("/hr/dashboard", "Dashboard", "dashboard"), link("/hr/candidates", "Candidates", "candidates"), link("/hr/interviews", "Interviews", "interviews")]
      : [link("/security/expected", "Expected visitors", "expected"), link("/security/visitors", "Visitor log", "visitors")];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} · Interview Management</title><style>${STYLES}</style></head>
<body><header class="top"><div class="brand">Interview Management <small>Front office</small></div>
<nav class="main">${nav.join("")}</nav>
<div class="userbox"><span>${escapeHtml(user.displayName)} · ${escapeHtml(user.role === "HR_ADMIN" ? "HR Admin" : "Security")}</span><form method="post" action="/logout" class="inline"><button type="submit" style="background:none;padding:0;color:#fff;font-weight:600">Sign out</button></form></div>
</header><main>${body}</main></body></html>`;
}

export function loginPage(options: { error?: string; username?: string } = {}): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in · Interview Management</title><style>${STYLES}</style></head>
<body><div class="login-wrap"><div class="login-card">
<h1>Interview Management</h1><p>Sign in to manage interviews and office visitors.</p>
${options.error ? `<div class="errors">${escapeHtml(options.error)}</div>` : ""}
<form method="post" action="/login">
<div class="field"><label for="username">Username</label><input id="username" name="username" value="${escapeHtml(options.username ?? "")}" autocomplete="username" required></div>
<div class="field"><label for="password">Password</label><input id="password" type="password" name="password" autocomplete="current-password" required></div>
<button type="submit">Sign in</button></form>
<small class="help">Accounts are provisioned by your administrator.</small>
</div></div></body></html>`;
}

function errorBlock(message?: string): string {
  return message ? `<div class="errors">${escapeHtml(message)}</div>` : "";
}

function alertBanner(alerts: AlertView[]): string {
  if (alerts.length === 0) return "";
  const rows = alerts
    .map(
      ({ alert, visit }) => `<div class="banner"><span><strong>Slot overdue:</strong> ${escapeHtml(visit.candidate.fullName)} (${escapeHtml(visit.interview.startTime)}, ${alert.status})</span>
<form class="inline" method="post" action="/alerts/${escapeHtml(alert.id)}/acknowledge"><button class="small secondary" type="submit">${alert.status === "OPEN" ? "Acknowledge" : "Acknowledged"}</button></form></div>`,
    )
    .join("");
  return rows;
}

function visitRowActions(view: { id: string; status: string }): string {
  if (view.status === "EXPECTED") {
    return `<form class="inline" method="post" enctype="multipart/form-data" action="/security/visits/${escapeHtml(view.id)}/entry">
<input type="file" name="photo" accept="image/jpeg,image/png,image/webp" required style="max-width:170px"><button class="small" type="submit">Capture &amp; enter</button></form>`;
  }
  if (view.status === "INSIDE") {
    return `<form class="inline" method="post" action="/security/visits/${escapeHtml(view.id)}/interview-start"><button class="small" type="submit">Start interview</button></form>`;
  }
  if (view.status === "IN_INTERVIEW") {
    return `<form class="inline" method="post" action="/security/visits/${escapeHtml(view.id)}/return"><button class="small" type="submit">Mark returned</button></form>
<form class="inline" method="post" action="/security/visits/${escapeHtml(view.id)}/exit"><button class="small danger" type="submit">Exit early</button></form>`;
  }
  if (view.status === "RETURNED") {
    return `<form class="inline" method="post" action="/security/visits/${escapeHtml(view.id)}/exit"><button class="small secondary" type="submit">Record exit</button></form>`;
  }
  return `<span class="muted">Closed</span>`;
}

export function dashboardPage(options: {
  user: User;
  dashboard: Dashboard;
  tz: string;
  date: string;
}): string {
  const { user, dashboard, tz, date } = options;
  const c = dashboard.counts;
  const cards = [
    ["Scheduled today", c.scheduledInterviews],
    ["Expected (not arrived)", c.expected],
    ["Checked in", c.checkedIn],
    ["Inside company", c.insideCompany],
    ["In interview", c.inInterview],
    ["Completed interviews", c.completedInterviews],
    ["Overdue slots", c.overdueCandidates, true],
    ["Visitors today", c.visitorsToday],
  ] as const;

  const visitorRows = dashboard.visitorList
    .map(
      (v: DashboardVisit) => `<tr>
<td class="nowrap"><strong>${escapeHtml(v.candidate.fullName)}</strong><br><small class="muted">${escapeHtml(v.candidate.id)}${v.candidate.roleAppliedFor ? ` · ${escapeHtml(v.candidate.roleAppliedFor)}` : ""}</small></td>
<td class="nowrap">${escapeHtml(v.interview.startTime)} <small class="muted">(${v.interview.durationMinutes} min)</small></td>
<td>${badge(v.overdue ? "IN_INTERVIEW_OVERDUE" : v.bucket)}</td>
<td class="nowrap">${fmtTime(v.checkInAt, tz)}</td><td class="nowrap">${fmtTime(v.interviewStartAt, tz)}</td>
<td class="nowrap">${fmtTime(v.returnAt, tz)}</td><td class="nowrap">${fmtTime(v.exitAt, tz)}</td>
<td class="nowrap">${v.overdue && v.deadline ? `<span class="badge badge-in-interview-overdue">deadline ${fmtTime(v.deadline, tz)}</span>` : "—"}</td></tr>`,
    )
    .join("");

  const overdueRows = dashboard.overdueCandidates
    .map(
      (v) => `<tr><td><strong>${escapeHtml(v.candidate.fullName)}</strong><br><small class="muted">${escapeHtml(v.candidate.id)}</small></td>
<td class="nowrap">${escapeHtml(v.interview.startTime)}</td><td class="nowrap">${fmtTime(v.interviewStartAt, tz)}</td>
<td class="nowrap">${fmtTime(v.deadline, tz)}</td><td class="nowrap"><span class="badge badge-in-interview-overdue">${v.minutesInInterview} min elapsed</span></td></tr>`,
    )
    .join("");

  const insideRows = dashboard.insideCandidates
    .map(
      (v) => `<tr><td><strong>${escapeHtml(v.candidate.fullName)}</strong><br><small class="muted">${escapeHtml(v.candidate.id)}</small></td>
<td class="nowrap">${escapeHtml(v.interview.startTime)}</td><td>${badge(v.overdue ? "IN_INTERVIEW_OVERDUE" : v.status)}</td>
<td class="nowrap">${fmtTime(v.checkInAt, tz)}</td><td class="nowrap">${v.minutesInside} min</td></tr>`,
    )
    .join("");

  const completedRows = dashboard.completedInterviews
    .map(
      (v) => `<tr><td><strong>${escapeHtml(v.candidate.fullName)}</strong><br><small class="muted">${escapeHtml(v.candidate.id)}</small></td>
<td class="nowrap">${escapeHtml(v.interview.scheduledDate)} ${escapeHtml(v.interview.startTime)}</td>
<td class="nowrap">${fmtTime(v.returnAt, tz)}</td><td class="nowrap">${fmtTime(v.exitAt, tz)}</td>
<td>${v.incomplete ? `<span class="badge badge-exited">Incomplete</span>` : `<span class="badge badge-returned">Complete</span>`}</td></tr>`,
    )
    .join("");

  const body = `<h1>HR dashboard</h1><p class="sub">Operational picture for ${escapeHtml(date)} (office timezone). Live overdue status is recalculated on every load.</p>
${alertBanner(dashboard.alerts)}
<div class="cards">${cards
    .map(
      ([label, value, isAlert]) =>
        `<div class="card${isAlert && value > 0 ? " alert" : ""}"><div class="label">${label}</div><div class="value">${value}</div></div>`,
    )
    .join("")}</div>
<div class="grid">
<section class="panel"><h2>Scheduled interviews &amp; visitor list</h2>
${visitorRows ? `<table><thead><tr><th>Candidate</th><th>Slot</th><th>Status</th><th>Arrived</th><th>Started</th><th>Returned</th><th>Exited</th><th>Deadline</th></tr></thead><tbody>${visitorRows}</tbody></table>` : `<div class="empty">No interviews or visitors recorded for this day.</div>`}</section>
<section class="panel"><h2>Overdue — inside longer than slot</h2>
${overdueRows ? `<table><thead><tr><th>Candidate</th><th>Slot</th><th>Started</th><th>Deadline</th><th>Over</th></tr></thead><tbody>${overdueRows}</tbody></table>` : `<div class="empty">No candidates are currently past their slot.</div>`}</section>
<section class="panel"><h2>Candidates inside for interview</h2>
${insideRows ? `<table><thead><tr><th>Candidate</th><th>Slot</th><th>Status</th><th>Arrived</th><th>Inside</th></tr></thead><tbody>${insideRows}</tbody></table>` : `<div class="empty">Nobody is inside right now.</div>`}</section>
<section class="panel"><h2>Completed interviews</h2>
${completedRows ? `<table><thead><tr><th>Candidate</th><th>Slot</th><th>Returned</th><th>Exited</th><th>Outcome</th></tr></thead><tbody>${completedRows}</tbody></table>` : `<div class="empty">No interviews completed yet.</div>`}</section>
</div>`;
  return layout({ title: "HR dashboard", user, body, active: "dashboard" });
}

export function candidatesPage(options: {
  user: User;
  date: string;
  list: CandidateList;
  error?: string;
  values?: Record<string, string>;
}): string {
  const { user, list, error, values = {} } = options;
  const rows = list.items
    .map(
      (candidate: Candidate) => `<tr><td><strong>${escapeHtml(candidate.fullName)}</strong><br><small class="muted">${escapeHtml(candidate.id)}</small></td>
<td>${escapeHtml(candidate.phone ?? "—")}</td><td>${escapeHtml(candidate.email ?? "—")}</td><td>${escapeHtml(candidate.roleAppliedFor ?? "—")}</td>
<td>${badge(candidate.status)}</td>
<td>${candidate.status === "ACTIVE" ? `<form class="inline" method="post" action="/hr/candidates/${escapeHtml(candidate.id)}/archive"><button class="small danger" type="submit">Archive</button></form>` : "—"}</td></tr>`,
    )
    .join("");
  const body = `<h1>Candidates</h1><p class="sub">Add candidates, then book one or more interview slots for them.</p>
${errorBlock(error)}
<section class="panel"><h2>Add candidate</h2><form class="form" method="post" action="/hr/candidates">
<div><label for="fullName">Full name</label><input id="fullName" name="fullName" value="${escapeHtml(values.fullName ?? "")}" maxlength="120" required></div>
<div><label for="phone">Phone</label><input id="phone" name="phone" value="${escapeHtml(values.phone ?? "")}" placeholder="+91 98765 43210"></div>
<div><label for="email">Email</label><input id="email" name="email" type="email" value="${escapeHtml(values.email ?? "")}"></div>
<div><label for="roleAppliedFor">Role applied for</label><input id="roleAppliedFor" name="roleAppliedFor" value="${escapeHtml(values.roleAppliedFor ?? "")}" maxlength="80"></div>
<div style="grid-column:1/-1"><label for="notes">Notes</label><textarea id="notes" name="notes" maxlength="1000">${escapeHtml(values.notes ?? "")}</textarea></div>
<div style="grid-column:1/-1"><button type="submit">Add candidate</button></div></form></section>
<section class="panel"><h2>Candidate roster (${list.total})</h2>
${rows ? `<table><thead><tr><th>Name</th><th>Phone</th><th>Email</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="empty">No candidates yet. Add the first one above.</div>`}</section>`;
  return layout({ title: "Candidates", user, body, active: "candidates" });
}

export function interviewsPage(options: {
  user: User;
  date: string;
  today: string;
  interviews: Interview[];
  candidates: Candidate[];
  visitStatus: Map<string, string>;
  error?: string;
  values?: Record<string, string>;
}): string {
  const { user, date, today, interviews, candidates, visitStatus, error, values = {} } = options;
  const optionsHtml = candidates
    .filter((candidate) => candidate.status === "ACTIVE")
    .map(
      (candidate) =>
        `<option value="${escapeHtml(candidate.id)}"${values.candidateId === candidate.id ? " selected" : ""}>${escapeHtml(candidate.fullName)} (${escapeHtml(candidate.id)})</option>`,
    )
    .join("");
  const names = new Map(candidates.map((candidate) => [candidate.id, candidate.fullName]));
  const rows = interviews
    .map((interview) => {
      const status = interview.status === "SCHEDULED" ? visitStatus.get(interview.id) ?? "EXPECTED" : interview.status;
      return `<tr><td><strong>${escapeHtml(names.get(interview.candidateId) ?? interview.candidateId)}</strong><br><small class="muted">${escapeHtml(interview.candidateId)}</small></td>
<td class="nowrap">${escapeHtml(interview.scheduledDate)} ${escapeHtml(interview.startTime)}</td><td>${interview.durationMinutes} min</td>
<td>${badge(status)}</td><td class="muted">${escapeHtml(interview.notes ?? "—")}</td>
<td>${interview.status === "SCHEDULED" ? `<form class="inline" method="post" action="/hr/interviews/${escapeHtml(interview.id)}/cancel"><button class="small danger" type="submit">Cancel</button></form>` : "—"}</td></tr>`;
    })
    .join("");
  const body = `<h1>Interview slots</h1><p class="sub">Each interview is a 15-minute slot by default. Times are office-local. Showing ${escapeHtml(date)}.</p>
${errorBlock(error)}
${candidates.some((candidate) => candidate.status === "ACTIVE") ? "" : `<div class="banner warn"><span>Add a candidate before booking an interview.</span><a class="btn secondary" href="/hr/candidates">Add candidate</a></div>`}
<section class="panel"><h2>Book a slot</h2><form class="form" method="post" action="/hr/interviews">
<div><label for="candidateId">Candidate</label><select id="candidateId" name="candidateId" required>${optionsHtml}</select></div>
<div><label for="scheduledDate">Date</label><input id="scheduledDate" name="scheduledDate" type="date" value="${escapeHtml(values.scheduledDate ?? today)}" required></div>
<div><label for="startTime">Start time</label><input id="startTime" name="startTime" type="time" value="${escapeHtml(values.startTime ?? "10:00")}" required></div>
<div><label for="durationMinutes">Duration (min)</label><input id="durationMinutes" name="durationMinutes" type="number" min="5" max="480" step="1" value="${escapeHtml(values.durationMinutes ?? "15")}" required></div>
<div style="grid-column:1/-1"><label for="notes">Notes</label><input id="notes" name="notes" value="${escapeHtml(values.notes ?? "")}" maxlength="1000"></div>
<div style="grid-column:1/-1"><button type="submit">Book interview</button></div></form></section>
<section class="panel"><h2>Bookings for ${escapeHtml(date)} (${interviews.length})</h2>
${rows ? `<table><thead><tr><th>Candidate</th><th>Slot</th><th>Duration</th><th>Visit status</th><th>Notes</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="empty">No interviews booked for this day.</div>`}</section>`;
  return layout({ title: "Interviews", user, body, active: "interviews" });
}

export function securityExpectedPage(options: {
  user: User;
  date: string;
  items: ExpectedVisit[];
  tz: string;
  error?: string;
}): string {
  const { user, date, items, tz, error } = options;
  const rows = items
    .map(
      ({ visit, pending }) => `<tr><td><strong>${escapeHtml(visit.candidate.fullName)}</strong><br><small class="muted">${escapeHtml(visit.candidate.id)}${visit.candidate.phone ? ` · ${escapeHtml(visit.candidate.phone)}` : ""}</small></td>
<td class="nowrap">${escapeHtml(visit.interview.startTime)} <small class="muted">(${visit.interview.durationMinutes} min)</small></td>
<td>${badge(visit.overdue ? "IN_INTERVIEW_OVERDUE" : visit.status)}</td>
<td class="nowrap">${fmtTime(visit.checkInAt, tz)}</td>
<td>${visit.checkInPhotoId ? `<a href="${escapeHtml(visit.photoUrl ?? "#")}">View photo</a>` : `<span class="muted">—</span>`}</td>
<td>${visitRowActions(visit)}</td></tr>`,
    )
    .join("");
  const pending = items.filter((item) => item.pending).length;
  const body = `<h1>Expected visitors</h1><p class="sub">${escapeHtml(date)} · ${items.length} interview visitor(s), ${pending} still to arrive. Capture a photo to record entry.</p>
${errorBlock(error)}
<section class="panel">
${rows ? `<table><thead><tr><th>Candidate</th><th>Slot</th><th>Status</th><th>Arrived</th><th>Photo</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="empty">No interview visitors scheduled for this day.</div>`}</section>`;
  return layout({ title: "Expected visitors", user, body, active: "expected" });
}

export function visitorLogPage(options: {
  user: User;
  date: string;
  log: VisitorLog;
  tz: string;
}): string {
  const { user, date, log, tz } = options;
  const rows = log.items
    .map(
      ({ visit, events }) => `<tr><td><strong>${escapeHtml(visit.candidate.fullName)}</strong><br><small class="muted">${escapeHtml(visit.candidate.id)}</small></td>
<td class="nowrap">${escapeHtml(visit.interview.startTime)}</td><td>${badge(visit.overdue ? "IN_INTERVIEW_OVERDUE" : visit.status)}</td>
<td class="nowrap">${fmtTime(visit.checkInAt, tz)}</td><td class="nowrap">${fmtTime(visit.returnAt, tz)}</td><td class="nowrap">${fmtTime(visit.exitAt, tz)}</td>
<td><small class="muted">${events.map((event) => `${escapeHtml(event.type)} ${fmtTime(event.occurredAt, tz)}`).join("<br>")}</small></td></tr>`,
    )
    .join("");
  const body = `<h1>Daily visitor log</h1><p class="sub">Physical arrivals recorded on ${escapeHtml(date)} (office timezone).</p>
<section class="panel"><form class="form" method="get" action="/security/visitors"><div><label for="date">Date</label><input id="date" name="date" type="date" value="${escapeHtml(date)}"></div><div><button type="submit">Show</button></div></form></section>
<section class="panel">${rows ? `<table><thead><tr><th>Visitor</th><th>Slot</th><th>Status</th><th>Arrived</th><th>Returned</th><th>Exited</th><th>Timeline</th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="empty">No visitor arrivals recorded for this day.</div>`}</section>`;
  return layout({ title: "Visitor log", user, body, active: "visitors" });
}

export function messagePage(options: {
  user?: User;
  title: string;
  message: string;
  status?: number;
}): string {
  const { user, title, message } = options;
  if (!user) {
    return `<!doctype html><html><head><title>${escapeHtml(title)}</title><style>${STYLES}</style></head><body><main><h1>${escapeHtml(title)}</h1><p class="sub">${escapeHtml(message)}</p><a class="btn" href="/login">Sign in</a></main></body></html>`;
  }
  const body = `<h1>${escapeHtml(title)}</h1><p class="sub">${escapeHtml(message)}</p><a class="btn secondary" href="${user.role === "HR_ADMIN" ? "/hr/dashboard" : "/security/expected"}">Back to dashboard</a>`;
  return layout({ title, user, body });
}
