import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp, type App } from "../src/server/app.ts";
import { createServer as buildServer } from "../src/server/http/server.ts";
import type { Candidate, Interview, User, Visit } from "../src/domain/types.ts";
import type { Store } from "../src/server/store.ts";

export const TZ = "Asia/Kolkata";
export const DEFAULT_NOW = "2026-06-15T04:00:00.000Z"; // 09:30 in Asia/Kolkata

export interface TestClock {
  now: () => Date;
  current: () => Date;
  set: (iso: string | Date) => void;
  advanceMs: (ms: number) => void;
  advanceMinutes: (minutes: number) => void;
}

export function makeClock(iso: string = DEFAULT_NOW): TestClock {
  let current = new Date(iso);
  return {
    now: () => new Date(current),
    current: () => new Date(current),
    set: (next) => {
      current = typeof next === "string" ? new Date(next) : new Date(next);
    },
    advanceMs: (ms) => {
      current = new Date(current.getTime() + ms);
    },
    advanceMinutes: (minutes) => {
      current = new Date(current.getTime() + minutes * 60_000);
    },
  };
}

export interface Setup {
  app: App;
  clock: TestClock;
  store: Store;
  hr: User;
  security: User;
}

export function setup(options: { now?: string; timezone?: string } = {}): Setup {
  const clock = makeClock(options.now ?? DEFAULT_NOW);
  const app = createApp({ clock: clock.now, timezone: options.timezone ?? TZ });
  const store = app.ctx.store;
  const hr = store.users.find((user) => user.role === "HR_ADMIN")!;
  const security = store.users.find((user) => user.role === "SECURITY")!;
  return { app, clock, store, hr, security };
}

export function today(setup: Setup): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: setup.app.ctx.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(setup.clock.now());
}

export function addDays(dateStr: string, days: number): string {
  const date = new Date(`${dateStr}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function makeCandidate(
  setup: Setup,
  overrides: Partial<{ fullName: string; phone: string; email: string }> = {},
): Candidate {
  return setup.app.candidates.create(setup.hr, {
    fullName: overrides.fullName ?? "Asha Rao",
    phone: overrides.phone ?? "+91 98765 43210",
    email: overrides.email ?? "asha@example.com",
    roleAppliedFor: "Engineer",
  });
}

export interface Booking {
  candidate: Candidate;
  interview: Interview;
  visit: Visit;
}

export function book(
  setup: Setup,
  overrides: Partial<{
    scheduledDate: string;
    startTime: string;
    durationMinutes: number;
    candidate: Candidate;
  }> = {},
): Booking {
  const candidate = overrides.candidate ?? makeCandidate(setup);
  const interview = setup.app.interviews.create(setup.hr, {
    candidateId: candidate.id,
    scheduledDate: overrides.scheduledDate ?? today(setup),
    startTime: overrides.startTime ?? "10:00",
    durationMinutes: overrides.durationMinutes ?? 15,
  });
  const visit = setup.store.visits.find((candidateVisit) => candidateVisit.interviewId === interview.id)!;
  return { candidate, interview, visit };
}

export const PHOTO = {
  data: Buffer.from("fake-jpeg-image-bytes"),
  mimeType: "image/jpeg",
};

export function enter(
  setup: Setup,
  visitId: string,
  photo: { data: Buffer; mimeType: string } = PHOTO,
): Visit {
  return setup.app.visits.entry(setup.security, visitId, photo).visit;
}

export function enterAndStart(setup: Setup, visitId: string): Visit {
  enter(setup, visitId);
  return setup.app.visits.start(setup.security, visitId);
}

export async function startHttp(app: App): Promise<{ server: Server; baseUrl: string }> {
  const server = buildServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

export async function stopHttp(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

export interface HttpResult {
  status: number;
  json: any;
  text: string;
  headers: Headers;
}

export async function request(
  baseUrl: string,
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string;
    cookie?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<HttpResult> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  let body: BodyInit | undefined;
  if (options.body instanceof FormData) {
    body = options.body;
  } else if (options.body !== undefined) {
    headers["content-type"] = headers["content-type"] ?? "application/json";
    body = JSON.stringify(options.body);
  }
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.cookie = options.cookie;
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers,
    body,
    redirect: "manual",
  });
  const text = await response.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json, text, headers: response.headers };
}

export async function loginHttp(
  baseUrl: string,
  username = "hr",
  password = "hr12345",
): Promise<{ token: string; cookie: string }> {
  const result = await request(baseUrl, "/api/auth/login", {
    method: "POST",
    body: { username, password },
  });
  if (result.status !== 200) {
    throw new Error(`login failed (${result.status}): ${result.text}`);
  }
  const setCookie = result.headers.get("set-cookie") ?? "";
  return { token: result.json.token, cookie: setCookie.split(";")[0] ?? "" };
}
