import { createServer as createNodeServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { AppError, toErrorEnvelope } from "../../lib/errors.ts";
import { todayDateString } from "../../lib/time.ts";
import type { User } from "../../domain/types.ts";
import type { App } from "../app.ts";
import { getBoundary, parseMultipart, type MultipartFile } from "./multipart.ts";
import {
  candidatesPage,
  dashboardPage,
  interviewsPage,
  loginPage,
  messagePage,
  securityExpectedPage,
  visitorLogPage,
} from "./html.ts";

const SESSION_COOKIE = "ims_session";
const MAX_BODY_BYTES = 6 * 1024 * 1024;

interface RouteMatch {
  params: Record<string, string>;
  req: IncomingMessage;
  url: URL;
  token: string | null;
}

type Result =
  | { type: "json"; status: number; body: unknown; headers?: Record<string, string> }
  | { type: "html"; status: number; html: string; headers?: Record<string, string> }
  | { type: "redirect"; status: number; location: string; headers?: Record<string, string> }
  | { type: "binary"; status: number; data: Buffer; contentType: string; headers?: Record<string, string> };

type Handler = (match: RouteMatch) => Promise<Result> | Result;

interface Route {
  method: string;
  regex: RegExp;
  keys: string[];
  handler: Handler;
}

function makeRoute(method: string, path: string, handler: Handler): Route {
  const keys: string[] = [];
  const pattern = path.replace(/:([A-Za-z]+)/g, (_whole, key: string) => {
    keys.push(key);
    return "([^/]+)";
  });
  return { method, regex: new RegExp(`^${pattern}/?$`), keys, handler };
}

function jsonResult(body: unknown, status = 200, headers?: Record<string, string>): Result {
  return { type: "json", status, body, headers };
}

function htmlResult(html: string, status = 200): Result {
  return { type: "html", status, html };
}

function redirect(location: string, status = 303): Result {
  return { type: "redirect", status, location };
}

function readCookies(req: IncomingMessage): Record<string, string> {
  const cookie = req.headers.cookie;
  const result: Record<string, string> = {};
  if (!cookie) return result;
  for (const part of cookie.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(value);
    } catch {
      result[name] = value;
    }
  }
  return result;
}

function bearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return null;
  return header.slice("Bearer ".length).trim() || null;
}

function sessionCookie(token: string): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${
    8 * 60 * 60
  }${secure}`;
}

function clearedCookie(): string {
  return `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`;
}

interface ParsedBody {
  raw: Buffer;
  json: unknown;
  fields: Record<string, string>;
  files: MultipartFile[];
}

function readRawBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        tooLarge = true;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        reject(new AppError("PHOTO_INVALID", "Request body is too large (maximum 6 MB)."));
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

async function readBody(req: IncomingMessage): Promise<ParsedBody> {
  const raw = await readRawBody(req);
  const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
  const body: ParsedBody = { raw, json: undefined, fields: {}, files: [] };
  if (raw.length === 0) return body;
  if (contentType.includes("application/json")) {
    try {
      body.json = JSON.parse(raw.toString("utf8"));
    } catch {
      throw new AppError("VALIDATION_ERROR", "Request body is not valid JSON.");
    }
  } else if (contentType.includes("multipart/form-data")) {
    const boundary = getBoundary(String(req.headers["content-type"] ?? ""));
    const parsed = parseMultipart(raw, boundary ?? "");
    body.fields = parsed.fields;
    body.files = parsed.files;
  } else if (contentType.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(raw.toString("utf8"));
    for (const [key, value] of params) body.fields[key] = value;
  } else {
    body.json = {
      data: raw,
      mimeType: contentType.split(";")[0]?.trim() || "application/octet-stream",
    };
  }
  return body;
}

function payloadOf(body: ParsedBody): unknown {
  if (body.json !== undefined) return body.json;
  return body.fields;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function queryParam(url: URL, name: string): string | undefined {
  return optionalString(url.searchParams.get(name));
}

function expectedVersion(body: ParsedBody): unknown {
  const source = (body.json ?? body.fields) as Record<string, unknown> | undefined;
  return source ? source.expectedVersion : undefined;
}

function photoFromBody(body: ParsedBody): unknown {
  if (body.files.length > 0) {
    const file = body.files.find((candidate) => candidate.fieldName === "photo") ?? body.files[0]!;
    return { data: file.data, mimeType: file.mimeType };
  }
  const source = body.json as Record<string, unknown> | undefined;
  if (source && typeof source === "object") {
    if (source.data !== undefined) {
      return { data: source.data, mimeType: source.mimeType };
    }
    if (typeof source.photoBase64 === "string") {
      return { data: source.photoBase64, mimeType: source.mimeType };
    }
    if (typeof source.photo === "string") {
      return { data: source.photo, mimeType: source.mimeType };
    }
  }
  if (typeof body.fields.photo === "string") {
    return { data: body.fields.photo, mimeType: body.fields.mimeType ?? body.fields.photoMimeType };
  }
  throw new AppError("PHOTO_REQUIRED", "A photo is required to record entry.", {
    photo: "Attach a JPEG, PNG or WebP photo.",
  });
}

function homeFor(user: User): string {
  return user.role === "HR_ADMIN" ? "/hr/dashboard" : "/security/expected";
}

function pageUser(app: App, match: RouteMatch, roles?: readonly User["role"][]): User | Result {
  const user = app.auth.userFromToken(match.token);
  if (!user) return redirect("/login");
  if (roles && !roles.includes(user.role)) return redirect(homeFor(user));
  return user;
}

function isUser(value: User | Result): value is User {
  return !("type" in value);
}

async function handleApi(app: App, route: Route, match: RouteMatch): Promise<Result> {
  try {
    return await route.handler(match);
  } catch (error) {
    if (!(error instanceof AppError)) console.error(error);
    const envelope = toErrorEnvelope(error);
    return jsonResult(envelope.body, envelope.status);
  }
}

function apiRoutes(app: App): Route[] {
  const token = (m: RouteMatch): string | null => m.token;
  return [
    makeRoute("GET", "/api/health", () =>
      jsonResult({ status: "ok", time: new Date().toISOString() }),
    ),
    makeRoute("POST", "/api/auth/login", async (m) => {
      const body = await readBody(m.req);
      const result = app.auth.login(payloadOf(body));
      return jsonResult({ user: result.user, token: result.token }, 200, {
        "set-cookie": sessionCookie(result.token),
      });
    }),
    makeRoute("POST", "/api/auth/logout", (m) => {
      app.auth.logout(m.token);
      return jsonResult({ ok: true }, 200, { "set-cookie": clearedCookie() });
    }),
    makeRoute("GET", "/api/auth/me", (m) => {
      const user = app.auth.requireUser(token(m));
      return jsonResult({ user: app.toPublicUser(user) });
    }),
    makeRoute("GET", "/api/candidates", (m) => {
      const actor = app.auth.requireHr(m.token);
      return jsonResult(
        app.candidates.list(actor, {
          query: queryParam(m.url, "q"),
          status: queryParam(m.url, "status"),
          page: queryParam(m.url, "page"),
          pageSize: queryParam(m.url, "pageSize"),
        }),
      );
    }),
    makeRoute("POST", "/api/candidates", async (m) => {
      const actor = app.auth.requireHr(m.token);
      const body = await readBody(m.req);
      return jsonResult({ candidate: app.candidates.create(actor, payloadOf(body)) }, 201);
    }),
    makeRoute("GET", "/api/candidates/:id", (m) => {
      const actor = app.auth.requireHr(m.token);
      return jsonResult({ candidate: app.candidates.get(actor, m.params.id!) });
    }),
    makeRoute("PATCH", "/api/candidates/:id", async (m) => {
      const actor = app.auth.requireHr(m.token);
      const body = await readBody(m.req);
      return jsonResult({ candidate: app.candidates.update(actor, m.params.id!, payloadOf(body)) });
    }),
    makeRoute("DELETE", "/api/candidates/:id", (m) => {
      const actor = app.auth.requireHr(m.token);
      return jsonResult({ candidate: app.candidates.archive(actor, m.params.id!) });
    }),
    makeRoute("GET", "/api/interviews", (m) => {
      const actor = app.auth.requireHr(m.token);
      return jsonResult(
        app.interviews.list(actor, {
          date: queryParam(m.url, "date"),
          candidateId: queryParam(m.url, "candidateId"),
          status: queryParam(m.url, "status"),
          page: queryParam(m.url, "page"),
          pageSize: queryParam(m.url, "pageSize"),
        }),
      );
    }),
    makeRoute("POST", "/api/interviews", async (m) => {
      const actor = app.auth.requireHr(m.token);
      const body = await readBody(m.req);
      const interview = app.interviews.create(actor, payloadOf(body));
      const visit =
        app.ctx.store.visits.find((candidate) => candidate.interviewId === interview.id) ?? null;
      return jsonResult({ interview, visitId: visit?.id ?? null, visit }, 201);
    }),
    makeRoute("GET", "/api/interviews/:id", (m) => {
      const actor = app.auth.requireHr(m.token);
      return jsonResult({ interview: app.interviews.get(actor, m.params.id!) });
    }),
    makeRoute("PATCH", "/api/interviews/:id", async (m) => {
      const actor = app.auth.requireHr(m.token);
      const body = await readBody(m.req);
      return jsonResult({ interview: app.interviews.update(actor, m.params.id!, payloadOf(body)) });
    }),
    makeRoute("POST", "/api/interviews/:id/cancel", async (m) => {
      const actor = app.auth.requireHr(m.token);
      const body = await readBody(m.req);
      const reason =
        body.json && typeof body.json === "object"
          ? optionalString((body.json as Record<string, unknown>).reason)
          : optionalString(body.fields.reason);
      return jsonResult({ interview: app.interviews.cancel(actor, m.params.id!, reason) });
    }),
    makeRoute("GET", "/api/visits/expected", (m) => {
      const actor = app.auth.requireUser(m.token);
      const date = queryParam(m.url, "date");
      const items = app.visits.expected(actor, {
        date,
        pendingOnly: m.url.searchParams.get("pending") === "true",
      });
      return jsonResult({ date: date ?? todayDateString(app.ctx.clock(), app.ctx.timezone), items });
    }),
    makeRoute("GET", "/api/visits", (m) => {
      const actor = app.auth.requireUser(m.token);
      return jsonResult(
        app.visits.log(actor, {
          date: queryParam(m.url, "date"),
          page: queryParam(m.url, "page"),
          pageSize: queryParam(m.url, "pageSize"),
        }),
      );
    }),
    makeRoute("GET", "/api/visits/:id", (m) => {
      const actor = app.auth.requireUser(m.token);
      return jsonResult({ visit: app.visits.get(actor, m.params.id!) });
    }),
    makeRoute("POST", "/api/visits/:id/entry", async (m) => {
      const actor = app.auth.requireUser(m.token);
      const body = await readBody(m.req);
      const result = app.visits.entry(actor, m.params.id!, photoFromBody(body));
      return jsonResult(
        { visit: result.visit, duplicate: result.duplicate },
        result.duplicate ? 200 : 201,
      );
    }),
    makeRoute("POST", "/api/visits/:id/interview-start", async (m) => {
      const actor = app.auth.requireUser(m.token);
      const body = await readBody(m.req);
      return jsonResult({
        visit: app.visits.start(actor, m.params.id!, { expectedVersion: expectedVersion(body) }),
      });
    }),
    makeRoute("POST", "/api/visits/:id/return", async (m) => {
      const actor = app.auth.requireUser(m.token);
      const body = await readBody(m.req);
      return jsonResult({
        visit: app.visits.return(actor, m.params.id!, { expectedVersion: expectedVersion(body) }),
      });
    }),
    makeRoute("POST", "/api/visits/:id/exit", async (m) => {
      const actor = app.auth.requireUser(m.token);
      const body = await readBody(m.req);
      return jsonResult({
        visit: app.visits.exit(actor, m.params.id!, { expectedVersion: expectedVersion(body) }),
      });
    }),
    makeRoute("GET", "/api/visits/:id/photo", (m) => {
      const actor = app.auth.requireUser(m.token);
      const photo = app.visits.photo(actor, m.params.id!);
      return {
        type: "binary",
        status: 200,
        data: photo.data,
        contentType: photo.mimeType,
        headers: { "cache-control": "private, no-store" },
      };
    }),
    makeRoute("GET", "/api/alerts", (m) => {
      const actor = app.auth.requireUser(m.token);
      return jsonResult({
        items: app.alerts.list(actor, { status: queryParam(m.url, "status") }),
      });
    }),
    makeRoute("POST", "/api/alerts/:id/acknowledge", (m) => {
      const actor = app.auth.requireUser(m.token);
      return jsonResult({ alert: app.alerts.acknowledge(actor, m.params.id!) });
    }),
    makeRoute("GET", "/api/dashboard", (m) => {
      const actor = app.auth.requireHr(m.token);
      return jsonResult(app.dashboard(actor, { date: queryParam(m.url, "date") }));
    }),
  ];
}

function pageRoutes(app: App): Route[] {
  return [
    makeRoute("GET", "/login", (m) => {
      const user = app.auth.userFromToken(m.token);
      if (user) return redirect(homeFor(user));
      return htmlResult(loginPage());
    }),
    makeRoute("POST", "/login", async (m) => {
      const body = await readBody(m.req);
      try {
        const result = app.auth.login({ username: body.fields.username, password: body.fields.password });
        return {
          type: "redirect",
          status: 303,
          location: result.user.role === "HR_ADMIN" ? "/hr/dashboard" : "/security/expected",
          headers: { "set-cookie": sessionCookie(result.token) },
        };
      } catch (error) {
        const message = error instanceof AppError ? error.message : "Sign in failed.";
        return htmlResult(loginPage({ error: message, username: body.fields.username }), 401);
      }
    }),
    makeRoute("POST", "/logout", (m) => {
      app.auth.logout(m.token);
      return { type: "redirect", status: 303, location: "/login", headers: { "set-cookie": clearedCookie() } };
    }),
    makeRoute("GET", "/", (m) => {
      const user = app.auth.userFromToken(m.token);
      return redirect(user ? homeFor(user) : "/login");
    }),
    makeRoute("GET", "/hr/dashboard", (m) => {
      const user = pageUser(app, m, ["HR_ADMIN"]);
      if (!isUser(user)) return user;
      const date = queryParam(m.url, "date") ?? todayDateString(app.ctx.clock(), app.ctx.timezone);
      const dashboard = app.dashboard(user, { date });
      return htmlResult(
        dashboardPage({ user, dashboard, tz: app.ctx.timezone, date }),
      );
    }),
    makeRoute("GET", "/hr/candidates", (m) => {
      const user = pageUser(app, m, ["HR_ADMIN"]);
      if (!isUser(user)) return user;
      const list = app.candidates.list(user, {
        query: queryParam(m.url, "q"),
        status: queryParam(m.url, "status"),
        pageSize: 100,
      });
      return htmlResult(
        candidatesPage({ user, date: todayDateString(app.ctx.clock(), app.ctx.timezone), list }),
      );
    }),
    makeRoute("POST", "/hr/candidates", async (m) => {
      const user = pageUser(app, m, ["HR_ADMIN"]);
      if (!isUser(user)) return user;
      const body = await readBody(m.req);
      try {
        app.candidates.create(user, body.fields);
        return redirect("/hr/candidates");
      } catch (error) {
        const message = error instanceof AppError ? error.message : "Could not add candidate.";
        const list = app.candidates.list(user, { pageSize: 100 });
        return htmlResult(
          candidatesPage({
            user,
            date: todayDateString(app.ctx.clock(), app.ctx.timezone),
            list,
            error: message,
            values: body.fields,
          }),
          422,
        );
      }
    }),
    makeRoute("POST", "/hr/candidates/:id/archive", (m) => {
      const user = pageUser(app, m, ["HR_ADMIN"]);
      if (!isUser(user)) return user;
      try {
        app.candidates.archive(user, m.params.id!);
        return redirect("/hr/candidates");
      } catch (error) {
        const message = error instanceof AppError ? error.message : "Could not archive candidate.";
        const list = app.candidates.list(user, { pageSize: 100 });
        return htmlResult(candidatesPage({ user, date: "", list, error: message }), 409);
      }
    }),
    makeRoute("GET", "/hr/interviews", (m) => {
      const user = pageUser(app, m, ["HR_ADMIN"]);
      if (!isUser(user)) return user;
      const today = todayDateString(app.ctx.clock(), app.ctx.timezone);
      const date = queryParam(m.url, "date") ?? today;
      const interviews = app.interviews.list(user, { date, pageSize: 100 }).items;
      const candidates = app.candidates.list(user, { pageSize: 100 }).items;
      const visitStatus = new Map<string, string>();
      for (const interview of interviews) {
        const visit = app.ctx.store.visits.find((candidate) => candidate.interviewId === interview.id);
        if (visit) visitStatus.set(interview.id, visit.status);
      }
      return htmlResult(
        interviewsPage({ user, date, today, interviews, candidates, visitStatus }),
      );
    }),
    makeRoute("POST", "/hr/interviews", async (m) => {
      const user = pageUser(app, m, ["HR_ADMIN"]);
      if (!isUser(user)) return user;
      const body = await readBody(m.req);
      try {
        app.interviews.create(user, body.fields);
        return redirect(`/hr/interviews?date=${encodeURIComponent(body.fields.scheduledDate ?? "")}`);
      } catch (error) {
        const message = error instanceof AppError ? error.message : "Could not book interview.";
        const today = todayDateString(app.ctx.clock(), app.ctx.timezone);
        const date = body.fields.scheduledDate || today;
        const interviews = app.interviews.list(user, { date, pageSize: 100 }).items;
        const candidates = app.candidates.list(user, { pageSize: 100 }).items;
        const visitStatus = new Map<string, string>();
        for (const interview of interviews) {
          const visit = app.ctx.store.visits.find((candidate) => candidate.interviewId === interview.id);
          if (visit) visitStatus.set(interview.id, visit.status);
        }
        return htmlResult(
          interviewsPage({
            user,
            date,
            today,
            interviews,
            candidates,
            visitStatus,
            error: message,
            values: body.fields,
          }),
          422,
        );
      }
    }),
    makeRoute("POST", "/hr/interviews/:id/cancel", (m) => {
      const user = pageUser(app, m, ["HR_ADMIN"]);
      if (!isUser(user)) return user;
      app.interviews.cancel(user, m.params.id!);
      return redirect("/hr/interviews");
    }),
    makeRoute("GET", "/security/expected", (m) => {
      const user = pageUser(app, m, ["SECURITY"]);
      if (!isUser(user)) return user;
      const date = queryParam(m.url, "date") ?? todayDateString(app.ctx.clock(), app.ctx.timezone);
      const items = app.visits.expected(user, { date });
      return htmlResult(securityExpectedPage({ user, date, items, tz: app.ctx.timezone }));
    }),
    makeRoute("POST", "/security/visits/:id/entry", async (m) => {
      const user = pageUser(app, m, ["SECURITY"]);
      if (!isUser(user)) return user;
      const body = await readBody(m.req);
      try {
        app.visits.entry(user, m.params.id!, photoFromBody(body));
        return redirect("/security/expected");
      } catch (error) {
        const message = error instanceof AppError ? error.message : "Could not record entry.";
        const date = todayDateString(app.ctx.clock(), app.ctx.timezone);
        const items = app.visits.expected(user, { date });
        return htmlResult(
          securityExpectedPage({ user, date, items, tz: app.ctx.timezone, error: message }),
          422,
        );
      }
    }),
    makeRoute("POST", "/security/visits/:id/interview-start", (m) => {
      const user = pageUser(app, m, ["SECURITY"]);
      if (!isUser(user)) return user;
      app.visits.start(user, m.params.id!);
      return redirect("/security/expected");
    }),
    makeRoute("POST", "/security/visits/:id/return", (m) => {
      const user = pageUser(app, m, ["SECURITY"]);
      if (!isUser(user)) return user;
      app.visits.return(user, m.params.id!);
      return redirect("/security/expected");
    }),
    makeRoute("POST", "/security/visits/:id/exit", (m) => {
      const user = pageUser(app, m, ["SECURITY"]);
      if (!isUser(user)) return user;
      app.visits.exit(user, m.params.id!);
      return redirect("/security/expected");
    }),
    makeRoute("POST", "/alerts/:id/acknowledge", (m) => {
      const user = pageUser(app, m);
      if (!isUser(user)) return user;
      app.alerts.acknowledge(user, m.params.id!);
      return redirect(user.role === "HR_ADMIN" ? "/hr/dashboard" : "/security/expected");
    }),
    makeRoute("GET", "/security/visitors", (m) => {
      const user = pageUser(app, m, ["SECURITY", "HR_ADMIN"]);
      if (!isUser(user)) return user;
      const date = queryParam(m.url, "date") ?? todayDateString(app.ctx.clock(), app.ctx.timezone);
      const log = app.visits.log(user, { date, pageSize: 100 });
      return htmlResult(visitorLogPage({ user, date, log, tz: app.ctx.timezone }));
    }),
  ];
}

function sendResult(res: ServerResponse, result: Result): void {
  const headers = result.headers ?? {};
  if (result.type === "json") {
    const body = JSON.stringify(result.body);
    res.writeHead(result.status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    });
    res.end(body);
    return;
  }
  if (result.type === "html") {
    res.writeHead(result.status, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    });
    res.end(result.html);
    return;
  }
  if (result.type === "redirect") {
    res.writeHead(result.status, { location: result.location, ...headers });
    res.end();
    return;
  }
  res.writeHead(result.status, {
    "content-type": result.contentType,
    "content-length": String(result.data.length),
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(result.data);
}

function csrfOriginOk(req: IncomingMessage, usesCookieAuth: boolean): boolean {
  if (req.method === "GET" || req.method === "HEAD") return true;
  const origin = req.headers.origin;
  if (!origin) return !usesCookieAuth;
  try {
    return new URL(origin).host.toLowerCase() === String(req.headers.host ?? "").toLowerCase();
  } catch {
    return false;
  }
}

export function createRequestListener(app: App): (req: IncomingMessage, res: ServerResponse) => void {
  const apis = apiRoutes(app);
  const pages = pageRoutes(app);
  return (req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      const bearer = bearerToken(req);
      const cookieToken = bearer ? null : (readCookies(req)[SESSION_COOKIE] ?? null);
      const token = bearer ?? cookieToken;
      const method = req.method ?? "GET";

      if (!csrfOriginOk(req, cookieToken !== null)) {
        sendResult(res, jsonResult({ error: { code: "FORBIDDEN", message: "Cross-origin request blocked." } }, 403));
        return;
      }

      const api = apis.find(
        (route) => route.method === method && route.regex.test(url.pathname),
      );
      if (api) {
        const raw = api.regex.exec(url.pathname)!;
        const params: Record<string, string> = {};
        api.keys.forEach((key, index) => {
          params[key] = decodeURIComponent(raw[index + 1] ?? "");
        });
        const result = await handleApi(app, api, { params, req, url, token });
        sendResult(res, result);
        return;
      }

      const page = pages.find(
        (route) => route.method === method && route.regex.test(url.pathname),
      );
      if (page) {
        const raw = page.regex.exec(url.pathname)!;
        const params: Record<string, string> = {};
        page.keys.forEach((key, index) => {
          params[key] = decodeURIComponent(raw[index + 1] ?? "");
        });
        try {
          const result = await page.handler({ params, req, url, token });
          sendResult(res, result);
        } catch (error) {
          if (!(error instanceof AppError)) console.error(error);
          const user = app.auth.userFromToken(token) ?? undefined;
          const status = error instanceof AppError ? error.status : 500;
          const message = error instanceof AppError ? error.message : "An unexpected error occurred.";
          sendResult(res, htmlResult(messagePage({ user, title: "Something went wrong", message }), status));
        }
        return;
      }

      const pathIsApi = url.pathname.startsWith("/api/");
      if (pathIsApi) {
        const envelope = toErrorEnvelope(new AppError("NOT_FOUND", "Route not found."));
        sendResult(res, jsonResult(envelope.body, envelope.status));
      } else {
        sendResult(res, htmlResult(messagePage({ title: "Not found", message: "The page you are looking for does not exist." }), 404));
      }
    })().catch((error) => {
      console.error(error);
      if (!res.headersSent) {
        sendResult(res, jsonResult({ error: { code: "INTERNAL_ERROR", message: "Unexpected error." } }, 500));
      } else {
        res.end();
      }
    });
  };
}

export function createServer(app: App): Server {
  return createNodeServer(createRequestListener(app));
}
